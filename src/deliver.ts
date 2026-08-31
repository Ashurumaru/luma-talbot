import { InputFile } from "grammy";
import { FAILS_BEFORE_ALERT, SUPPORT_URL, SWEEP_AFTER_SEC, TIMEOUT_SEC } from "./config";
import { refund } from "./billing";
import { move } from "./flow";
import { tr } from "./i18n";
import { recordInfo } from "./kie";
import { bump, measure } from "./kv";
import * as ledger from "./ledger";
import * as log from "./log";
import { notifyOwner } from "./owner";
import { PRESETS } from "./presets";
import { bot } from "./telegram";
import {
  TaskRecord,
  bumpFails,
  claimTask,
  forgetPending,
  getChatTask,
  getLocale,
  getTask,
  releaseGenLock,
  repending,
  resetFails,
  setStatus,
  unclaimTask,
} from "./store";
import { framesAcc, styleName } from "./ui";

/**
 * Выдача кадра и возврат обработки.
 *
 * Кадр — отдельный объект в ленте: его пересылают, сохраняют, к нему
 * возвращаются. Поэтому он уходит новым сообщением, без клавиатуры, а экран
 * сразу переезжает под него.
 *
 * Оба денежных инварианта — «двойной колбэк отправляет один кадр» и «возврат
 * ровно один» — держатся одним механизмом: переводом статуса задачи из
 * `pending` атомарной заменой. Кто перевёл, тот и работает; остальные выходят
 * молча.
 */

// ── Выдача ───────────────────────────────────────────────────────────────────

export async function deliverTask(
  taskId: string,
  task: TaskRecord,
  imageUrl: string
): Promise<void> {
  // Статус меняется ДО отправки: из двух коллбэков дальше пройдёт один.
  if (!(await claimTask(taskId, "done"))) return;

  const T = tr(await getLocale(task.chatId));
  const style = task.style;

  try {
    await sendFrame(task.chatId, imageUrl, style === null ? "" : caption(T, style));
  } catch (e) {
    // Отдать не смогли — возвращаем задачу в очередь, чтобы добор попробовал
    // ещё раз. Деньги при этом не двигаются: кадр существует, он просто
    // не доехал.
    await unclaimTask(taskId, "done");
    await repending(taskId);
    await notifyOwner(`Не удалось отправить кадр ${taskId} в ${task.chatId}: ${String(e)}`);
    throw e;
  }

  await forgetPending(taskId);
  // Замок снимается до перерисовки: иначе экран соберётся в стадии «идёт работа».
  await releaseGenLock(task.chatId, task.lock);
  await resetFails(task.chatId);
  await setStatus(task.chatId, "shot");
  await bump("frame_delivered");

  // Время кадра меряется здесь, а не при списании: списание и выдача
  // происходят в разных процессах, и единственное, что их связывает, —
  // это отметка внутри самой задачи.
  const took = Date.now() - task.createdAt;
  await measure("gen", took);
  log.info("frame.delivered", { taskId, chatId: task.chatId, style, ms: took });

  await move(task.chatId, { id: "home" }, { notice: doneNotice(T, task) });
}

/** «✦ Ночная вспышка» — одна строка под кадром. Ни цены, ни служебных слов. */
function caption(T: ReturnType<typeof tr>, style: keyof typeof PRESETS): string {
  return T.t("frame.caption", { icon: PRESETS[style].icon, style: styleName(T, style) });
}

/**
 * Что человек прочтёт над кнопками после кадра. Бесплатная и платная
 * различаются: «списал обработку» после подарка читается как обман.
 */
function doneNotice(T: ReturnType<typeof tr>, task: TaskRecord): string {
  return task.wasFree
    ? T.t("notice.frameFree")
    : T.t("notice.frame", { cost: framesAcc(T, task.cost) });
}

async function sendFrame(chatId: number, imageUrl: string, cap: string): Promise<void> {
  const options = { caption: cap, parse_mode: "HTML" as const };
  try {
    await bot.api.sendPhoto(chatId, imageUrl, options);
  } catch {
    // Telegram не смог забрать ссылку сам — грузим байты и отправляем файлом.
    const res = await fetch(imageUrl);
    if (!res.ok) throw new Error(`result fetch ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    await bot.api.sendPhoto(chatId, new InputFile(buf, "luma.jpg"), options);
  }
}

// ── Возврат ──────────────────────────────────────────────────────────────────

/**
 * Провал или таймаут. Возвращается ровно то, что снято: бесплатной — право,
 * платной — обработка на баланс.
 *
 * Возврат виден строкой на экране, а не отдельным сообщением: человеку нужны
 * две вещи сразу — что деньги на месте и что делать дальше. Экран при этом
 * переезжает вниз: пока кадр считался, человек мог что-то прислать, и правка
 * на месте ушла бы выше видимой части чата.
 */
export async function refundTask(
  taskId: string,
  task: TaskRecord,
  reason: string
): Promise<void> {
  if (!(await claimTask(taskId, "refunded"))) return;

  await refund(task.chatId, task.cost, task.wasFree, reason);
  await forgetPending(taskId);
  await releaseGenLock(task.chatId, task.lock);

  // Возврат — в историю человека, сам сбой — в общий лог. Первое объясняет
  // баланс, второе отвечает на вопрос, кому вообще положена компенсация.
  await ledger.logFail({
    at: Date.now(),
    chatId: task.chatId,
    style: task.style,
    cost: task.cost,
    wasFree: task.wasFree,
    reason,
    back: true,
  });

  const fails = await bumpFails(task.chatId);
  log.warn("frame.refunded", {
    taskId,
    chatId: task.chatId,
    style: task.style,
    cost: task.cost,
    free: task.wasFree,
    reason,
    fails,
  });
  await notifyOwner(
    `Обработка ${taskId} (${task.style ?? "?"}) у ${task.chatId} провалилась (${reason}). ` +
      `Вернул ${task.wasFree ? "бесплатную" : task.cost}. Подряд неудач: ${fails}.`
  );

  const T = tr(await getLocale(task.chatId));
  const notice =
    fails >= FAILS_BEFORE_ALERT
      ? repeatedFails(T)
      : T.t(task.wasFree ? "notice.refundFree" : "notice.refund");

  try {
    await move(task.chatId, { id: "home" }, { notice });
    if (fails >= FAILS_BEFORE_ALERT) {
      await notifyOwner(
        `⚠️ ${task.chatId}: ${fails} неудачи подряд. Разбираться руками, в переписке.`
      );
    }
  } catch (e) {
    log.error("refund.notify", e, { chatId: task.chatId });
  }
}

/**
 * Три сбоя подряд — это уже не «попробуй ещё раз», а разговор с человеком.
 * Кнопки поддержки на каждом экране нет и не будет: она нужна раз в жизни,
 * а мозолила бы глаза каждый заход. Поэтому адрес едет прямо в строке.
 *
 * Пустой `SUPPORT_URL` — «напиши мне» превращается в обещание без адреса,
 * поэтому текст меняется целиком. Владелец о сбое всё равно уже знает.
 */
function repeatedFails(T: ReturnType<typeof tr>): string {
  return SUPPORT_URL
    ? T.t("notice.repeatedFails.support", { url: SUPPORT_URL })
    : T.t("notice.repeatedFails.plain");
}

// ── Разбор задачи ────────────────────────────────────────────────────────────

/** Чем закончился разбор одной задачи. Крон складывает из этого отчёт. */
export type Settled = "delivered" | "refunded" | "pending" | "gone";

/**
 * Разбор одной задачи: кадр приехал — отдать, провалился или висит дольше
 * таймаута — вернуть. Один и тот же код на два входа, крон и добор по действию
 * человека: расходиться этим двум путям нельзя, иначе кадр выдаётся по-разному
 * в зависимости от того, кто первым спохватился.
 *
 * Ходить к провайдеру раньше `SWEEP_AFTER_SEC` незачем: коллбэк ещё в дороге,
 * а лимит kie — двадцать запросов на десять секунд, и тратить их на «ещё
 * рисуется» глупо.
 */
export async function settleTask(taskId: string, now = Date.now()): Promise<Settled> {
  const task = await getTask(taskId);
  if (!task || task.status !== "pending") {
    await forgetPending(taskId);
    return "gone";
  }

  const T = tr(await getLocale(task.chatId));

  if (now - task.createdAt > TIMEOUT_SEC * 1000) {
    await refundTask(taskId, task, T.t("admin.fail.timeout"));
    return "refunded";
  }
  if (now - task.createdAt < SWEEP_AFTER_SEC * 1000) return "pending";

  const info = await recordInfo(taskId);
  if (info.state === "success" && info.urls.length > 0) {
    await deliverTask(taskId, task, info.urls[0]);
    return "delivered";
  }
  if (info.state === "fail") {
    await refundTask(taskId, task, info.failMsg ?? T.t("admin.fail.generation"));
    return "refunded";
  }
  return "pending";
}

/**
 * Добор по действию человека. Коллбэк мог не дойти, а крон на бесплатном
 * Vercel ходит раз в сутки — ждать его со списанной обработкой человек
 * не должен. Любое действие в боте становится поводом спросить у провайдера,
 * готов ли кадр.
 *
 * Вызывается ПОСЛЕ обработчика, а не до: обработчик рисует свой экран, и уже
 * под ним появляется кадр, а экран переезжает вниз сам. Сделай наоборот —
 * обработчик перерисует сообщение, которое выдача только что удалила.
 */
export async function catchUp(chatId: number): Promise<void> {
  const taskId = await getChatTask(chatId);
  if (!taskId) return;
  await settleTask(taskId);
}
