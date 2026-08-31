import { Context, GrammyError, HttpError } from "grammy";
import { WEBHOOK_TIMEOUT_MS, findPack } from "./config";
import { install as installAdmin } from "./admin";
import * as attr from "./attr";
import { catchUp } from "./deliver";
import { countTopup, currentRef, drawHere, move, originRef, startGeneration } from "./flow";
import { classify, uploadPhoto } from "./intake";
import { isNotModified } from "./hub";
import { tr } from "./i18n";
import { bump } from "./kv";
import * as log from "./log";
import { record } from "./ledger";
import { notifyOwner } from "./owner";
import * as onboarding from "./onboarding";
import { isStyleId } from "./presets";
import { withChatLock } from "./queue";
import { bot } from "./telegram";
import {
  claimPayment,
  clearPhoto,
  credit,
  ensureUser,
  getLocale,
  getPhoto,
  getUser,
  isGenerating,
  markPaid,
  markPhoto,
  purgeUser,
  setPhoto,
  setStatus,
  setTopupFrom,
  touchUser,
} from "./store";
import {
  CB,
  frames,
  framesAcc,
  isOrigin,
  parsePayload,
  payloadOf,
  perFrameStars,
  stars,
} from "./ui";

export { bot };

/**
 * Роутер экранов. Каждая кнопка правит то самое сообщение, на котором стоит,
 * — новых сообщений от нажатий не появляется.
 *
 * Отдельным объектом в ленту уходят только четыре вещи: готовый кадр, счёт
 * Telegram, сетка примеров при первом старте и уведомление о ручном начислении.
 */

/**
 * Один апдейт — одна запись в логе и одно место в очереди чата.
 *
 * Очередь: апдейты одного человека приезжают параллельно. Альбом из четырёх
 * фотографий — это четыре одновременных запуска функции, и без очереди каждый
 * рисует свой экран, а человек получает четыре копии вместо одной. Плагин
 * `sequentialize` из grammY тут не помогает вовсе: он держит очередь в памяти
 * процесса, а процессов столько же, сколько апдейтов.
 *
 * Лог: у всего, что залогируется внутри, будет общий `rid`. По нему из ленты
 * Vercel выдёргивается вся история одного нажатия целиком — вместе с походом
 * в kie и отправкой в Telegram.
 */
bot.use(async (ctx, next) => {
  const chatId = ctx.chat?.id;

  await log.scope({ chatId, kind: kindOf(ctx) }, async () => {
    const ms = log.timer();
    try {
      if (chatId === undefined) return await next();
      await withChatLock(chatId, async () => {
        await next();
        await catchUpQuietly(chatId);
      });
    } catch (e) {
      // Ошибка разбирается здесь, а не в `bot.catch`: тот срабатывает уже за
      // пределами `log.scope`, и запись потеряла бы `rid` — то единственное,
      // по чему потом собирается вся история события.
      report(e);
      await apologise(ctx);
    } finally {
      await done(ms());
    }
  });
});

/**
 * Профиль и метка источника — раньше ворот и раньше любого экрана.
 *
 * Метка пишется до онбординга не для порядка: отвалившийся на подписке иначе
 * не попадёт ни в одну статистику, и ты не узнаешь, что именно этот ролик
 * приводит людей, которые не доходят до продукта.
 */
bot.use(async (ctx, next) => {
  const chatId = ctx.chat?.id;
  if (chatId === undefined) return next();

  const isNew = await ensureUser(chatId);
  await remember(ctx);

  const text = ctx.message?.text;
  if (text?.startsWith("/start")) {
    await bump("start");
    await attr.remember(chatId, text);
  }
  // «Пришло» считается ПОСЛЕ записи метки, иначе первый же человек уехал бы
  // в разрез «прямой заход» вместе со своим роликом.
  if (isNew) await attr.count(chatId, "came");
  await next();
});

/**
 * Трое ворот. Ставятся здесь, до всего продукта: пока язык не выбран, подписка
 * не проверена и документы не приняты, до экранов человек не доходит.
 */
onboarding.install(bot);

/**
 * Админка. Ставится после ворот и до разбора текста и фотографий: она
 * перехватывает сообщения админа, когда ждёт от него id человека или сумму,
 * и пропускает дальше всё остальное — админ такой же покупатель и делает
 * такие же кадры.
 */
installAdmin(bot);

/**
 * Диагноз одной ошибки. Их три, и путать нельзя: Telegram отказал — виноват
 * запрос, сеть отвалилась — виновата дорога, всё остальное — виноваты мы.
 *
 * «message is not modified» не ошибка вовсе: экран уже в нужном состоянии,
 * и это ровно то, чего мы добивались.
 */
function report(e: unknown): void {
  if (isNotModified(e)) return;

  if (e instanceof GrammyError) {
    log.error("telegram.error", e.description, { method: e.method });
  } else if (e instanceof HttpError) {
    log.error("network.error", e);
  } else {
    log.error("bot.error", e);
    // Стек нужен только у нашей собственной ошибки: у первых двух он ведёт
    // внутрь grammY и не говорит ничего.
    console.error(e);
  }
}

/**
 * Наружу ошибка не всплывает никогда: человеку — тост о том, что обработки
 * на месте. Не ответить на коллбэк нельзя — иначе на кнопке вечно крутятся
 * часики.
 */
async function apologise(ctx: Context): Promise<void> {
  if (!ctx.callbackQuery) return;
  try {
    const T = tr(await getLocale(ctx.chat?.id ?? 0));
    await ctx.answerCallbackQuery({ text: T.t("toast.error"), show_alert: true });
  } catch {
    /* ответить по коллбэку тоже не вышло — это уже не важно */
  }
}

/**
 * Апдейт длиннее срока вебхука — это не медленный ответ, а брошенная работа:
 * функция умрёт, не дописав. Считается отдельно, потому что отвечает на вопрос
 * «бот тормозит или тонет», а на него отвечать нужно до жалоб, а не после.
 */
const SLOW_UPDATE_MS = WEBHOOK_TIMEOUT_MS * 0.8;

async function done(took: number): Promise<void> {
  if (took < SLOW_UPDATE_MS) {
    log.info("update.done", { ms: took });
    return;
  }
  log.warn("update.slow", { ms: took, limit: SLOW_UPDATE_MS });
  await bump("update_slow");
}

/**
 * Что это был за апдейт — одной строкой для лога.
 *
 * Текст человека сюда не попадает: свободного ввода в продукте нет, а личная
 * переписка через лог не читается. Команда попадает первым словом и
 * подрезанной — «/фыва» отличить от «/start» надо.
 */
function kindOf(ctx: Context): string {
  if (ctx.callbackQuery) return `cb:${ctx.callbackQuery.data ?? "?"}`;
  if (ctx.preCheckoutQuery) return "precheckout";
  if (ctx.message?.successful_payment) return "payment";
  if (ctx.message?.photo) return "photo";
  if (ctx.message?.document) return "document";

  const text = ctx.message?.text;
  if (text === undefined) return "other";
  return text.startsWith("/") ? `cmd:${text.split(" ")[0].slice(0, 24)}` : "text";
}

/**
 * Имя нужно приветствию, а оно рисуется и вне входящего апдейта. Заодно
 * запоминается юзернейм: искать человека в админке иначе, чем по числовому id,
 * нечем — метода «дай id по юзернейму» у Bot API нет.
 */
async function remember(ctx: Context): Promise<void> {
  if (!ctx.chat) return;
  await touchUser(ctx.chat.id, ctx.from?.first_name, ctx.from?.username);
}

// ── Команды ──────────────────────────────────────────────────────────────────
/**
 * Команда — это сообщение в ленте, поэтому экран после неё всегда переезжает
 * вниз: остаться выше собственной команды он не может.
 */

/**
 * Сюда доходит только тот, кто прошёл ворота: профиль, метка и онбординг
 * отработали выше. Повторный /start ничего не сбрасывает и не дарит снова.
 */
bot.command("start", async (ctx) => {
  await move(ctx.chat.id, { id: "home" });
});

bot.command("help", async (ctx) => {
  await move(ctx.chat.id, { id: "help" });
});

bot.command("styles", async (ctx) => {
  await move(ctx.chat.id, { id: "styles" });
});

bot.command("topup", async (ctx) => {
  const chatId = ctx.chat.id;
  await setTopupFrom(chatId, "home");
  await countTopup(chatId);
  await move(chatId, { id: "topup", from: "home" });
});

/**
 * Удаление данных. Единственное подтверждение во всём продукте: операция
 * необратима, и вместе с профилем сгорает неизрасходованный баланс — об этом
 * говорится ДО подтверждения, а не после.
 */
bot.command("delete", async (ctx) => {
  await move(ctx.chat.id, { id: "delete" });
});

bot.callbackQuery(CB.deleteGo, async (ctx) => {
  const chatId = ctx.chat!.id;
  // Локаль читается ДО удаления: после него профиля уже нет, а попрощаться
  // надо на языке человека.
  const T = tr(await getLocale(chatId));
  const before = await getUser(chatId);

  await ctx.answerCallbackQuery();
  await purgeUser(chatId);
  await bump("deleted");
  log.info("user.deleted", { chatId, balance: before.balance });

  // Экрана больше нет и собрать его не из чего: состояние удалено. Поэтому
  // прощание уходит обычным сообщением, без клавиатуры.
  await ctx.api
    .sendMessage(chatId, T.t("notice.deleted"))
    .catch((e) => log.error("delete.goodbye", e, { chatId }));
});

// ── Навигация ────────────────────────────────────────────────────────────────

bot.callbackQuery(CB.home, async (ctx) => {
  await ctx.answerCallbackQuery();
  await drawHere(ctx, { id: "home" });
});

bot.callbackQuery(CB.styles, async (ctx) => {
  await ctx.answerCallbackQuery();
  await drawHere(ctx, { id: "styles" });
});

/** «Ещё раз в другом стиле» ведёт туда же, куда галерея: сетка знает, что делать. */
bot.callbackQuery(CB.again, async (ctx) => {
  await ctx.answerCallbackQuery();
  await drawHere(ctx, { id: "styles" });
});

bot.callbackQuery(CB.help, async (ctx) => {
  await ctx.answerCallbackQuery();
  await drawHere(ctx, { id: "help" });
});

bot.callbackQuery(CB.STYLE_RE, async (ctx) => {
  const style = ctx.match![1];
  await ctx.answerCallbackQuery();
  if (!isStyleId(style)) return drawHere(ctx, { id: "styles" });
  await drawHere(ctx, { id: "style", style });
});

/**
 * Источник пополнения едет в callback_data: по «Назад» человек обязан вернуться
 * туда, откуда пришёл, а не вылететь на корень.
 */
bot.callbackQuery(CB.TOPUP_RE, async (ctx) => {
  const from = ctx.match![1];
  if (!isOrigin(from)) return ctx.answerCallbackQuery();
  await ctx.answerCallbackQuery();
  await setTopupFrom(ctx.chat!.id, from);
  await countTopup(ctx.chat!.id);
  await drawHere(ctx, { id: "topup", from });
});

/**
 * «Новое фото». Фото сбрасывается, баланс остаётся: он привязан к человеку,
 * а не к кадру.
 */
bot.callbackQuery(CB.newphoto, async (ctx) => {
  const chatId = ctx.chat!.id;
  const T = tr(await getLocale(chatId));
  await ctx.answerCallbackQuery({ text: T.t("toast.newphoto") });
  await clearPhoto(chatId);
  await drawHere(ctx, { id: "home" }, { notice: T.t("notice.newphoto") });
});

/**
 * Нажатие на стиль. От присланного фото до результата — одно нажатие, и это
 * оно. Двойное нажатие безопасно: замок обработки пускает одного, а кнопки
 * исчезают из перерисованного экрана «обрабатываю».
 */
bot.callbackQuery(CB.RUN_RE, async (ctx) => {
  const chatId = ctx.chat!.id;
  const style = ctx.match![1];
  await ctx.answerCallbackQuery();
  if (!isStyleId(style)) return drawHere(ctx, { id: "styles" });
  await startGeneration(chatId, style);
});

/**
 * Сбой добора не должен ронять обработку апдейта: человек нажал кнопку и своё
 * получил, а недошедший кадр подберёт следующий заход или крон.
 */
async function catchUpQuietly(chatId: number): Promise<void> {
  try {
    await catchUp(chatId);
  } catch (e) {
    log.error("catchUp", e, { chatId });
  }
}

// ── Оплата ───────────────────────────────────────────────────────────────────
/**
 * Счёт — отдельный объект в ленте: он свой у Telegram, и внутрь экрана его
 * не положить. Экран остаётся на месте: если человек передумает, пакеты рядом.
 */
bot.callbackQuery(CB.BUY_RE, async (ctx) => {
  const chatId = ctx.chat!.id;
  const T = tr(await getLocale(chatId));
  const pack = findPack(ctx.match![1]);

  if (!pack) {
    return ctx.answerCallbackQuery({ text: T.t("invoice.expired"), show_alert: true });
  }

  const label = frames(T, pack.frames);
  await ctx.answerCallbackQuery({ text: T.t("toast.invoice", { price: stars(T, pack.stars) }) });
  await ctx.api.sendInvoice(
    chatId,
    T.t("invoice.title", { frames: label }),
    T.t("invoice.description", { frames: label, per: perFrameStars(T, pack) }),
    payloadOf(pack.id, chatId),
    "XTR",
    [{ label, amount: pack.stars }]
  );
  await bump("invoice_sent");
});

/**
 * Подтверждение до списания. Отвечать обязательно и в пределах десяти секунд,
 * иначе Telegram отменит платёж сам.
 */
bot.on("pre_checkout_query", async (ctx) => {
  const ok = resolvePayload(ctx.preCheckoutQuery.invoice_payload) !== undefined;
  const T = tr(await getLocale(ctx.from.id));
  await ctx.answerPreCheckoutQuery(ok, ok ? undefined : T.t("invoice.expired"));
});

/** Только собственные ключи: мусор в payload не должен пройти как пакет. */
function resolvePayload(payload: string) {
  const parsed = parsePayload(payload);
  if (!parsed) return undefined;
  const pack = findPack(parsed.packId);
  return pack ? { pack, parsed } : undefined;
}

/**
 * Зачисление. Ключ идемпотентности ставится через `SET NX` ДО начисления,
 * и это `telegram_payment_charge_id` — он уникален для каждого платежа.
 *
 * Обработки уходят тому, кто заплатил, а не тому, чей id зашит в payload:
 * счёт можно переслать, и заплатить по нему может другой человек. Расхождение
 * не отменяет платёж, а всего лишь попадает в лог владельцу.
 */
bot.on("message:successful_payment", async (ctx) => {
  const chatId = ctx.chat.id;
  const payment = ctx.message.successful_payment;
  const found = resolvePayload(payment.invoice_payload);

  if (!found) {
    await notifyOwner(`Платёж с неизвестным payload от ${chatId}: ${payment.invoice_payload}`);
    return;
  }
  if (!(await claimPayment(payment.telegram_payment_charge_id))) {
    log.info("payment.duplicate", { chatId });
    return;
  }

  const { pack, parsed } = found;
  if (parsed.chatId !== chatId) {
    log.warn("payment.forwarded", { chatId, invoiced: parsed.chatId });
  }

  await credit(chatId, pack.frames);
  await setStatus(chatId, "paid");
  // Откуда взялись обработки, видно только из журнала: баланс — просто число.
  await record(chatId, "buy", pack.frames, pack.id);
  await bump(`paid_${pack.id}`);
  await bump("frames_sold", pack.frames);
  await bump("stars_earned", pack.stars);
  // Воронка меряется людьми: второй пакет того же человека — не второй платящий.
  if (await markPaid(chatId)) await attr.count(chatId, "paid_users");
  log.info("payment.done", { chatId, pack: pack.id, stars: pack.stars });
  await notifyOwner(
    `💸 ${chatId} купил ${pack.frames} обработок за ${pack.stars} ⭐`
  );

  // Чек Telegram уже лёг в ленту — экран переезжает под него, и переезжает
  // туда, откуда человек ушёл платить: воронка продолжается, а не начинается
  // заново.
  const T = tr(await getLocale(chatId));
  await move(chatId, await originRef(chatId), {
    notice: T.t("notice.paid", { frames: framesAcc(T, pack.frames) }),
  });
});

// ── Фотография ───────────────────────────────────────────────────────────────
/**
 * Вход один. Отдельного шага «Готово» нет: фото приехало — под ним встаёт
 * сетка стилей, и до результата остаётся ровно одно нажатие.
 */
export async function onPhoto(ctx: Context, fileId: string, mgid: string): Promise<void> {
  const chatId = ctx.chat!.id;
  const T = tr(await getLocale(chatId));

  // Фото во время обработки не принимаем: ссылка уже уехала в kie, и менять
  // её на полпути — верный способ получить кадр не по тому селфи.
  if (await isGenerating(chatId)) {
    const notice = T.t("notice.busyPhoto");
    return move(chatId, await currentRef(chatId), { notice });
  }

  // Альбом: берём первое, остальные молча пропускаем — и говорим об этом
  // одной строкой, а не молчанием. Очередь на чат гарантирует, что «первое»
  // определяется один раз.
  const current = await getPhoto(chatId);
  if (mgid && current && current.mgid === mgid) {
    return move(chatId, { id: "styles" }, { notice: T.t("notice.albumFirst") });
  }

  try {
    const url = await uploadPhoto(chatId, fileId);
    await setPhoto(chatId, fileId, url, mgid);
  } catch (e) {
    await notifyOwner(`Заливка фото упала у ${chatId}: ${String(e)}`);
    return move(chatId, await currentRef(chatId), { notice: T.t("notice.photoFailed") });
  }

  if (await markPhoto(chatId)) await attr.count(chatId, "photo_users");
  await bump("photo");
  await move(chatId, { id: "styles" }, { notice: T.t("notice.photoTaken") });
}

// ── Всё остальное ────────────────────────────────────────────────────────────
/**
 * Видео, кружок, стикер, гифка, голосовое, документ не-картинка и текст.
 * Каждый случай получает короткую строку, а не молчание. Ни одна из этих веток
 * не трогает баланс.
 */
bot.on("message", async (ctx) => {
  const chatId = ctx.chat.id;
  await ensureUser(chatId);
  await remember(ctx);

  const intake = classify(ctx);
  const T = tr(await getLocale(chatId));

  switch (intake.kind) {
    case "photo":
      return onPhoto(ctx, intake.fileId, intake.mgid);
    case "command":
      // Неизвестная команда. Известные разобраны выше и сюда не доходят.
      return move(chatId, await currentRef(chatId), {
        notice: T.t("notice.unknownCommand"),
      });
    case "text":
      // Свободного ввода в продукте нет: описать кадр словами нельзя.
      return move(chatId, await currentRef(chatId), { notice: T.t("notice.textInstead") });
    case "other":
      return move(chatId, await currentRef(chatId), { notice: T.t("notice.notAPhoto") });
  }
});

/**
 * Кнопка, адрес которой роутер не знает. Такое случается ровно в одном случае:
 * человек нажал на экран из чата, оставшийся от прошлой версии бота. Ответить
 * обязаны — без `answerCallbackQuery` на кнопке вечно крутятся часики.
 *
 * Регистрируется последней, поэтому живые адреса сюда не доходят. Экран
 * перерисовывается на месте: старая копия становится текущим экраном
 * и собирается из состояния заново.
 */
bot.on("callback_query", async (ctx) => {
  log.warn("callback.unknown", { data: ctx.callbackQuery.data });
  const T = tr(await getLocale(ctx.chat?.id ?? 0));
  await ctx.answerCallbackQuery({ text: T.t("toast.outdated"), show_alert: true });
  if (ctx.chat === undefined) return;
  await drawHere(ctx, await currentRef(ctx.chat.id));
});

// ── Ошибки ───────────────────────────────────────────────────────────────────
/**
 * Внешняя сеть. Разбор и тост живут в среднем слое — там ещё жив `rid`, без
 * которого запись в ленте не склеивается с остальной историей события.
 */
bot.catch(async (err) => {
  // Сюда доходит только то, что случилось мимо среднего слоя: он ловит
  // и разбирает всё, что внутри. Своя ветка нужна всё равно — без `bot.catch`
  // grammY роняет апдейт наружу, и Telegram начинает слать его заново.
  report(err.error);
  await apologise(err.ctx);
});
