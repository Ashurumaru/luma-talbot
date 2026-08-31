import { Bot, Context } from "grammy";
import { CHANNEL_ID, EXAMPLE_GRID_URL, SUB_GATE, TERMS_VERSION } from "./config";
import { draw, drawHere, move } from "./flow";
import { tr } from "./i18n";
import { bump } from "./kv";
import * as log from "./log";
import { notifyOwner } from "./owner";
import { bot as telegram } from "./telegram";
import {
  cacheSub,
  cachedSub,
  forgetSub,
  freeSpent,
  getLocale,
  hasConsent,
  hasEverPaid,
  hasLocale,
  isLocale,
  markConsented,
  markGrid,
  markLang,
  markSubscribed,
  recordConsent,
  setLocale,
  setStatus,
} from "./store";
import { CB } from "./ui";

/**
 * Трое ворот до первого приветствия. Порядок жёсткий и меняться не может —
 * он выстроен под юридическое требование, а не под удобство.
 *
 *   /start [метка]
 *     → метка в профиль (до всех ворот, см. attr.ts)
 *     → 1. язык                ru / en
 *     → 2. подписка на канал   обязательна
 *     → 3. документы и 18+     одно нажатие
 *     → приветствие
 *
 * Пройденные ворота не показываются повторно: вернувшийся видит приветствие
 * сразу. Подписка проверяется молча — если человек уже в канале, экран ворот
 * не рисуется вообще.
 */

export type Gate = "lang" | "gate" | "terms";

/**
 * Проверка подписки. Кэшируется на минуты: без кэша каждый апдейт стучится
 * в Telegram, с более длинным кэшем отписавшийся слишком долго ходит как свой.
 *
 * Бот обязан быть админом канала. Если он им не является, `getChatMember`
 * отвечает отказом — и тогда проверка падает ВНЯТНО: ошибка в лог, письмо
 * владельцу, счётчик. Пускаем при этом всех.
 *
 * Выбор именно такой, потому что ворота подписки — рычаг роста, а не защита:
 * запереть весь вход из-за того, что у бота отобрали права в канале, значит
 * превратить ошибку настройки в остановку продукта. Владелец узнает об этом
 * из личных сообщений в ту же минуту.
 */
export async function isSubscribed(chatId: number): Promise<boolean> {
  if (!CHANNEL_ID) return true;

  const cached = await cachedSub(chatId);
  if (cached !== null) return cached;

  try {
    const member = await telegram.api.getChatMember(CHANNEL_ID, chatId);
    const ok =
      member.status === "creator" ||
      member.status === "administrator" ||
      member.status === "member" ||
      (member.status === "restricted" && member.is_member);
    await cacheSub(chatId, ok);
    return ok;
  } catch (e) {
    log.error("sub.check", e, { chatId });
    await bump("sub_check_failed");
    await notifyOwner(
      `Не смог проверить подписку у ${chatId}: ${String(e)}. ` +
        `Проверь, что бот админ канала ${CHANNEL_ID}. Пока пускаю всех.`
    );
    return true;
  }
}

/**
 * Нужны ли этому человеку ворота подписки прямо сейчас.
 *
 * Правило одно: подписка нужна тому, кто получает обработку не за свои деньги.
 * Отсюда оба положения переключателя и отсюда же исключение для плативших.
 *
 * `before` — ворота стоят в онбординге, до первого результата. Растит канал.
 * `after_free` — в онбординге ворот нет, бесплатная выдаётся без них, а ворота
 * встают перед следующей обработкой. Растит конверсию в первый результат.
 *
 * Человек с оплаченным балансом не перепроверяется никогда ни в одном
 * положении: он заплатил, и требовать от него подписку — способ получить
 * возврат и жалобу вместо повторной покупки.
 */
export async function needsGate(
  chatId: number,
  at: "onboarding" | "generation"
): Promise<boolean> {
  if (!CHANNEL_ID) return false;
  // Оплативший не перепроверяется никогда: он заплатил, и требовать от него
  // подписку — способ получить возврат и жалобу вместо повторной покупки.
  if (await hasEverPaid(chatId)) return false;

  if (at === "onboarding") return SUB_GATE === "before" && !(await isSubscribed(chatId));

  // Перед обработкой ворота стоят по разные стороны от бесплатной:
  // `before` спрашивает до неё, `after_free` — после того, как она потрачена.
  const spent = await freeSpent(chatId);
  const here = SUB_GATE === "before" ? !spent : spent;
  return here && !(await isSubscribed(chatId));
}

/** Какие ворота человек ещё не прошёл. null — можно к приветствию. */
export async function pendingGate(chatId: number): Promise<Gate | null> {
  if (!(await hasLocale(chatId))) return "lang";
  // Ворота подписки в онбординге существуют только в положении `before`.
  if (await needsGate(chatId, "onboarding")) return "gate";
  // Согласие проверяется на каждом входе, а не только при первом старте:
  // сменилась версия документов — человек проходит эти ворота заново.
  if (!(await hasConsent(chatId, TERMS_VERSION))) return "terms";
  return null;
}

/**
 * Страж. Стоит перед всем продуктом: пока ворота не пройдены, до экранов
 * человек не доходит. Сами ворота регистрируются выше и сюда не попадают.
 */
export function install(bot: Bot<Context>): void {
  // ── Ворота 1: язык ─────────────────────────────────────────────────────────
  bot.callbackQuery(CB.LANG_RE, async (ctx) => {
    const chatId = ctx.chat!.id;
    const locale = ctx.match![1];
    if (!isLocale(locale)) return ctx.answerCallbackQuery();

    await setLocale(chatId, locale);
    if (await markLang(chatId)) await bump("gate_lang");
    const T = tr(locale);
    await ctx.answerCallbackQuery({ text: T.t("notice.langSaved") });
    await next(ctx, chatId);
  });

  // ── Ворота 2: подписка ─────────────────────────────────────────────────────
  bot.callbackQuery(CB.subcheck, async (ctx) => {
    const chatId = ctx.chat!.id;
    const T = tr(await getLocale(chatId));

    // Кэш сбрасывается до проверки: человек только что подписался, и ответ
    // минутной давности сказал бы ему, что он не подписан.
    await forgetSub(chatId);
    if (!(await isSubscribed(chatId))) {
      await ctx.answerCallbackQuery({ text: T.t("toast.subMissing"), show_alert: true });
      return drawHere(ctx, { id: "gate" }, { notice: T.t("notice.subMissing") });
    }

    if (await markSubscribed(chatId)) await bump("gate_sub");
    await ctx.answerCallbackQuery({ text: T.t("notice.subOk") });
    await next(ctx, chatId);
  });

  // ── Ворота 3: документы и 18+ ──────────────────────────────────────────────
  /**
   * Согласие фиксируется, а не подразумевается: в момент нажатия пишутся
   * идентификатор, время и версия документов. Без записи согласие юридически
   * не существует, и вся конструкция из трёх документов теряет смысл.
   */
  bot.callbackQuery(CB.accept, async (ctx) => {
    const chatId = ctx.chat!.id;
    await recordConsent(chatId, TERMS_VERSION);
    await setStatus(chatId, "onboarded");
    if (await markConsented(chatId)) await bump("gate_terms");
    log.info("consent.accepted", { chatId, version: TERMS_VERSION });

    const T = tr(await getLocale(chatId));
    await ctx.answerCallbackQuery({ text: T.t("notice.termsAccepted") });
    await next(ctx, chatId);
  });

  /**
   * Всё остальное не проходит, пока ворота не пройдены.
   *
   * Оплата — исключение: `pre_checkout_query` надо подтвердить за десять
   * секунд, а `successful_payment` начислить в любом случае. Держать деньги
   * человека на воротах нельзя ни секунды.
   */
  bot.use(async (ctx, next_) => {
    const chatId = ctx.chat?.id;
    if (chatId === undefined) return next_();
    if (ctx.preCheckoutQuery || ctx.message?.successful_payment) return next_();

    // Удаление данных проходит сквозь ворота: право забрать свои данные
    // не может зависеть от того, подписан человек на канал или нет.
    if (isDelete(ctx)) return next_();

    const gate = await pendingGate(chatId);
    if (gate === null) return next_();

    await bump(`gate_shown_${gate}`);
    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery();
      return drawHere(ctx, gateRef(gate, ctx));
    }
    // Сообщение уже легло в ленту — экран не может остаться выше него.
    await move(chatId, gateRef(gate, ctx));
  });
}

function isDelete(ctx: Context): boolean {
  if (ctx.callbackQuery?.data === CB.deleteGo) return true;
  return (ctx.message?.text ?? "").trim().startsWith("/delete");
}

/** Порядок кнопок языка угадывается по клиенту, но выбор всё равно за человеком. */
function gateRef(gate: Gate, ctx: Context) {
  if (gate === "lang") return { id: "lang" as const, prefer: ctx.from?.language_code ?? "" };
  return gate === "gate" ? { id: "gate" as const } : { id: "terms" as const };
}

/**
 * Следующий экран после пройденных ворот. Ворота идут одно за другим внутри
 * того же сообщения — новых сообщений онбординг не порождает вовсе.
 */
async function next(ctx: Context, chatId: number): Promise<void> {
  const gate = await pendingGate(chatId);
  if (gate !== null) return drawHere(ctx, gateRef(gate, ctx));

  await setStatus(chatId, "onboarded");
  await bump("onboarded");

  // Сетка примеров — подарок на входе и отдельный объект в ленте, а не экран.
  // Дарится ровно один раз и только здесь: показывать её раньше, пока человек
  // стоит на воротах, значит потратить оффер на того, кто ещё не вошёл.
  if (EXAMPLE_GRID_URL && (await markGrid(chatId))) {
    await telegram.api
      .sendPhoto(chatId, EXAMPLE_GRID_URL)
      .catch((e) => log.error("onboarding.exampleGrid", e, { chatId }));
    return move(chatId, { id: "home" });
  }

  await drawHere(ctx, { id: "home" });
}

/** Перерисовать ворота там, где ctx недоступен. Нужно продукту, не онбордингу. */
export async function showGate(chatId: number, gate: Gate): Promise<void> {
  await draw(chatId, gate === "gate" ? { id: "gate" } : { id: "terms" });
}
