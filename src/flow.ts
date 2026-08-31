import { Context } from "grammy";
import { CALLBACK_SECRET, FAIL_START, PUBLIC_URL } from "./config";
import { charge, refund } from "./billing";
import * as hub from "./hub";
import { tr } from "./i18n";
import { createTask } from "./kie";
import { bump } from "./kv";
import * as ledger from "./ledger";
import * as log from "./log";
import { needsGate } from "./onboarding";
import { notifyOwner } from "./owner";
import { promptOf } from "./presets";
import type { StyleId } from "./presets";
import * as screens from "./screens";
import type { Notice, Screen } from "./screens";
import * as store from "./store";
import { bot } from "./telegram";
import { Origin, originOf, styleName } from "./ui";

/**
 * Слой между состоянием и экранами. Экран — чистая функция, состояние живёт
 * в KV, а здесь только одно: по какому адресу что рисовать.
 *
 * Отдельного флага «где мы сейчас» нет: адрес приходит с кнопкой, всё
 * остальное выводится из данных. Поэтому любой экран можно нарисовать в любой
 * момент — и из коллбэка провайдера, и из крона, где никакого ctx нет.
 */
export type Ref =
  | { id: "lang"; prefer?: string }
  | { id: "gate" }
  | { id: "terms" }
  | { id: "welcome" }
  | { id: "home" }
  | { id: "styles" }
  | { id: "style"; style: StyleId }
  | { id: "busy"; style: StyleId; wasFree: boolean }
  | { id: "topup"; from: Origin }
  | { id: "help" }
  | { id: "delete" };

/** Всё, что нужно любому экрану воронки. Читается одним заходом в KV. */
async function context(chatId: number) {
  const [user, photo, freeSpent] = await Promise.all([
    store.getUser(chatId),
    store.hasPhoto(chatId),
    store.freeSpent(chatId),
  ]);
  return {
    locale: user.locale,
    balance: user.balance,
    freeLeft: !freeSpent,
    hasPhoto: photo,
    name: user.name,
    // «Снимал» и «платил» — обе стадии после первого кадра: платящим человек
    // становится, уже увидев результат.
    shot: user.status === "shot" || user.status === "paid",
  };
}

/** Собирает экран целиком из состояния. */
export async function render(
  chatId: number,
  ref: Ref,
  extra: Notice = {}
): Promise<Screen> {
  const c = await context(chatId);
  const notice = extra.notice;
  const base = { locale: c.locale, notice };
  const money = { balance: c.balance, freeLeft: c.freeLeft };

  switch (ref.id) {
    case "lang":
      return screens.lang({ ...base, prefer: ref.prefer });
    case "gate":
      return screens.gate(base);
    case "terms":
      return screens.terms(base);
    case "welcome":
      return screens.welcome({ ...base, ...money, name: c.name });
    case "home":
      return screens.home({ ...base, ...money, name: c.name, hasPhoto: c.hasPhoto, shot: c.shot });
    case "styles":
      return screens.styles({ ...base, ...money, hasPhoto: c.hasPhoto });
    case "style":
      return screens.style({ ...base, ...money, style: ref.style, hasPhoto: c.hasPhoto });
    case "busy":
      return screens.busy({
        ...base,
        style: ref.style,
        balance: c.balance,
        wasFree: ref.wasFree,
      });
    case "topup":
      return screens.topup({ ...base, ...money, from: ref.from });
    case "help":
      return screens.help({ ...base, ...money });
    case "delete":
      return screens.deleteConfirm({ ...base, balance: c.balance });
  }
}

/** Перерисовать экран на месте. Там, где ctx недоступен: коллбэк kie, крон. */
export async function draw(chatId: number, ref: Ref, extra: Notice = {}): Promise<void> {
  await hub.draw(chatId, await render(chatId, ref, extra));
}

/** Перерисовать то сообщение, на котором нажали кнопку. */
export async function drawHere(ctx: Context, ref: Ref, extra: Notice = {}): Promise<void> {
  await hub.drawHere(ctx, await render(ctx.chat!.id, ref, extra));
}

/** Перенести экран вниз: в ленте появился новый объект — кадр, чек, фото. */
export async function move(chatId: number, ref: Ref, extra: Notice = {}): Promise<void> {
  await hub.move(chatId, await render(chatId, ref, extra));
}

/** Экран, с которого человек ушёл в пополнение. Читается после оплаты. */
export async function originRef(chatId: number): Promise<Ref> {
  const from = originOf((await store.getUser(chatId)).topupFrom);
  if (from === "home") return { id: "home" };
  if (from === "styles") return { id: "styles" };
  return { id: "style", style: from };
}

/**
 * Где человек стоит сейчас. Нужно там, где адрес не приходит с кнопкой:
 * прислали что-то не то, и перерисовать надо тот экран, с которого писали.
 *
 * Ответ всегда один и тот же: с фото — сетка стилей, без фото — корень.
 * Глубже двух экранов продукт не уходит.
 */
export async function currentRef(chatId: number): Promise<Ref> {
  return (await store.hasPhoto(chatId)) ? { id: "styles" } : { id: "home" };
}

// ── Запуск обработки ─────────────────────────────────────────────────────────

/**
 * Адрес, по которому провайдер вернёт готовый кадр.
 *
 * Секрет едет заголовком, а не в query: строка запроса оседает в логах Vercel
 * и в истории планировщика. В `callBackUrl` заголовок положить некуда, поэтому
 * тут он всё-таки параметром — приёмник принимает оба способа, а планировщик,
 * которым секрет утекал бы чаще всего, ходит на `/api/sweep` с заголовком.
 */
function callbackUrl(): string {
  if (!PUBLIC_URL) throw new Error("PUBLIC_URL is unset");
  const secret = CALLBACK_SECRET ? `?secret=${encodeURIComponent(CALLBACK_SECRET)}` : "";
  return `${PUBLIC_URL}/api/kie-callback${secret}`;
}

/**
 * От нажатия до задачи в очереди. Порядок шагов — не стиль, а деньги.
 *
 *   замок → ворота → СПИСАНИЕ → экран «обрабатываю» → запрос к провайдеру
 *
 * Списание идёт ДО обращения к провайдеру: обратный порядок даёт бесплатные
 * кадры при падении между шагами и не восстанавливается по логам.
 *
 * Экран перерисовывается ДО `createTask`: сетевой запрос занимает секунду,
 * и всю эту секунду человек не должен смотреть в тишину. Тишина после нажатия
 * это баг.
 *
 * Замок обработки снимается не здесь, а при выдаче или возврате: он и есть
 * то, из чего экран узнаёт, что кадр ещё готовится.
 */
export async function startGeneration(chatId: number, style: StyleId): Promise<void> {
  const T = tr(await store.getLocale(chatId));

  const photo = await store.getPhoto(chatId);
  if (photo === null) {
    return move(chatId, { id: "home" }, { notice: T.t("notice.needPhoto") });
  }

  const lock = await store.acquireGenLock(chatId);
  // Замка нет — кадр уже готовится. Второе нажатие не списывает ничего.
  if (!lock) return draw(chatId, { id: "busy", style, wasFree: false });

  // Ворота подписки. Стоят после замка и до списания: человек, которого
  // отправили подписываться, не должен уйти с пустым балансом.
  if (await needsGate(chatId, "generation")) {
    await store.releaseGenLock(chatId, lock);
    return move(chatId, { id: "gate" }, { notice: T.t("notice.subForFree") });
  }

  const charged = await charge(chatId, style);
  if (!charged.ok) {
    await store.releaseGenLock(chatId, lock);
    if (charged.reason === "freeOut") {
      // Потолок исчерпан — человек видит не отказ, а честный текст и кнопку
      // пакета на том же экране.
      await store.setTopupFrom(chatId, "styles");
      return move(chatId, { id: "topup", from: "styles" }, { notice: T.t("notice.freeOut") });
    }
    await store.setTopupFrom(chatId, "styles");
    await countTopup(chatId);
    return move(chatId, { id: "topup", from: "styles" }, { notice: T.t("notice.needFrames") });
  }

  // Стиль и цена дописываются в текущее событие: всё, что залогируется ниже —
  // поход к провайдеру, отказ, возврат — придёт в ленту уже с ними.
  log.note({ style, cost: charged.cost, free: charged.wasFree });
  await move(chatId, { id: "busy", style, wasFree: charged.wasFree });
  await bot.api.sendChatAction(chatId, "upload_photo").catch(() => {});

  let taskId: string;
  try {
    taskId = await createTask(promptOf(style), photo.kieUrl, callbackUrl());
  } catch (e) {
    // До провайдера не дошло — возвращаем ровно то, что сняли, и отпускаем замок.
    await refund(chatId, charged.cost, charged.wasFree, FAIL_START);
    await store.releaseGenLock(chatId, lock);
    await bump("gen_failed");
    await ledger.logFail({
      at: Date.now(),
      chatId,
      style,
      cost: charged.cost,
      wasFree: charged.wasFree,
      reason: FAIL_START,
      back: true,
    });
    await notifyOwner(`createTask (${styleName(T, style)}) упал у ${chatId}: ${String(e)}`);
    // Здесь уже `draw`: экран «обрабатываю» переехал вниз строкой выше,
    // и его достаточно перерисовать на месте.
    return draw(chatId, { id: "home" }, { notice: T.t("notice.startFailed") });
  }

  await store.createTaskRecord(taskId, chatId, style, charged.cost, charged.wasFree, lock);
  log.info("gen.started", { taskId, style, cost: charged.cost, free: charged.wasFree });
  await bump("gen");
  await bump(`gen_${style}`);
  // Воронка меряется людьми: сороковой кадр одного человека — не сороковой дошедший.
  if (await store.markGenerated(chatId)) await bump("gen_users");
}

/** Показы считаем все, людей — по разу: воронка меряется людьми. */
export async function countTopup(chatId: number): Promise<void> {
  await bump("topup_views");
  if (await store.markTopupShown(chatId)) await bump("topup_users");
}
