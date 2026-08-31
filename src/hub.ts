import { Context, GrammyError } from "grammy";
import * as log from "./log";
import type { Screen } from "./screens";
import type { ScreenKind } from "./store";
import { bot } from "./telegram";
import { getScreen, setScreen, takeScreen } from "./store";

/**
 * Навигация. Весь интерфейс бота — одно сообщение, которое редактируется:
 * чат не растёт, человек смотрит в одну точку.
 *
 * Новое сообщение отправляется только там, где нужен отдельный объект в ленте:
 * готовый кадр, счёт Telegram, сетка примеров при первом старте, уведомление
 * о начислении. После каждого такого объекта экран переезжает вниз (`move`) —
 * иначе он остаётся выше и его не видно.
 *
 * Здесь же проходит граница медийного подпотока. Превратить текстовое
 * сообщение в медийное и обратно Telegram не даёт ни одним методом, поэтому
 * смена типа — это гашение старого экрана и отправка нового. Тип текущего
 * экрана лежит в состоянии рядом с его message_id: без него бот не знает,
 * каким методом править.
 */

const SEND_OPTIONS = {
  parse_mode: "HTML",
  link_preview_options: { is_disabled: true },
} as const;

/** Медийный экран несёт картинку. Текстовый — нет. Третьего не бывает. */
export function kindOf(screen: Screen): ScreenKind {
  return screen.photo ? "media" : "text";
}

/** «message is not modified» — штатная ситуация: экран уже в нужном состоянии. */
export function isNotModified(e: unknown): boolean {
  return e instanceof GrammyError && e.description.includes("message is not modified");
}

/** Сообщение удалили руками или оно старше 48 часов — редактировать нечего. */
function isGone(e: unknown): boolean {
  return (
    e instanceof GrammyError &&
    /message (to edit )?not found|message can'?t be edited|MESSAGE_ID_INVALID/i.test(
      e.description
    )
  );
}

/**
 * Telegram отказался забрать картинку по ссылке. Примеры лежат на чужом
 * хостинге и однажды переедут; терять из-за этого весь экран нельзя, поэтому
 * медийный экран в таком случае уходит текстом.
 */
function isBadMedia(e: unknown): boolean {
  return (
    e instanceof GrammyError &&
    /failed to get HTTP URL content|wrong file identifier|WEBPAGE_|IMAGE_PROCESS_FAILED|wrong remote file|PHOTO_INVALID/i.test(
      e.description
    )
  );
}

// ── Отправка ─────────────────────────────────────────────────────────────────

async function send(chatId: number, screen: Screen): Promise<void> {
  if (screen.photo) {
    try {
      const msg = await bot.api.sendPhoto(chatId, screen.photo, {
        caption: screen.text,
        parse_mode: "HTML",
        reply_markup: screen.reply_markup,
        disable_notification: true,
      });
      await setScreen(chatId, msg.message_id, "media");
      return;
    } catch (e) {
      // Картинка недоступна — экран всё равно обязан появиться.
      if (!isBadMedia(e)) throw e;
      log.warn("hub.mediaGone", { chatId });
    }
  }

  const msg = await bot.api.sendMessage(chatId, screen.text, {
    ...SEND_OPTIONS,
    reply_markup: screen.reply_markup,
    // Экран — элемент интерфейса, а не новость. Звенеть должны кадр и оплата.
    disable_notification: true,
  });
  await setScreen(chatId, msg.message_id, "text");
}

/**
 * Правка на месте. Возвращает false, если сообщения больше нет — тогда экран
 * присылается заново.
 *
 * Типы обязаны совпасть: вызывающий проверяет это до захода сюда.
 */
async function edit(chatId: number, messageId: number, screen: Screen): Promise<boolean> {
  try {
    if (screen.photo) {
      await bot.api.editMessageMedia(chatId, messageId, {
        type: "photo",
        media: screen.photo,
        caption: screen.text,
        parse_mode: "HTML",
      });
      // Клавиатура правится отдельно: `editMessageMedia` принимает разметку,
      // но при неизменной картинке Telegram отвечает «not modified» на всё
      // сразу, и кнопки остаются от прошлого экрана.
      await bot.api
        .editMessageReplyMarkup(chatId, messageId, { reply_markup: screen.reply_markup })
        .catch((e) => {
          if (!isNotModified(e)) throw e;
        });
      return true;
    }

    await bot.api.editMessageText(chatId, messageId, screen.text, {
      ...SEND_OPTIONS,
      reply_markup: screen.reply_markup,
    });
    return true;
  } catch (e) {
    if (isNotModified(e)) return true;
    if (isGone(e)) return false;
    if (isBadMedia(e)) {
      log.warn("hub.mediaGone", { chatId });
      return false;
    }
    throw e;
  }
}

/** Погасить экран: снять клавиатуру и удалить сообщение. */
async function extinguish(chatId: number, messageId: number): Promise<void> {
  // Клавиатура снимается до удаления: если удалить не выйдет, наверху
  // останется безобидный текст, а не вторая рабочая копия экрана.
  await bot.api.editMessageReplyMarkup(chatId, messageId).catch(() => {});
  await bot.api.deleteMessage(chatId, messageId).catch(() => {});
}

// ── Рисование ────────────────────────────────────────────────────────────────

/**
 * Перерисовать экран на месте. Если сообщения больше нет или сменился тип —
 * отправить новое. Вызывается из мест, где ctx недоступен: коллбэк kie,
 * аварийный крон.
 */
export async function draw(chatId: number, screen: Screen): Promise<void> {
  const current = await getScreen(chatId);

  if (current !== null && current.kind === kindOf(screen)) {
    if (await edit(chatId, current.messageId, screen)) return;
    await send(chatId, screen);
    return;
  }

  // Тип сменился: текстовое сообщение медийным не станет. Гасим и шлём новое.
  if (current !== null) {
    await takeScreen(chatId);
    await extinguish(chatId, current.messageId);
  }
  await send(chatId, screen);
}

/**
 * Перерисовать то самое сообщение, на котором стоит нажатая кнопка, и запомнить
 * его как текущий экран.
 *
 * «Усыновление» решает проблему устаревшего меню без отдельной ветки: если
 * человек нажал кнопку на старой копии экрана далеко вверху чата, эта копия
 * и становится экраном. Расхождения не будет — экран собирается целиком
 * из состояния.
 */
export async function drawHere(ctx: Context, screen: Screen): Promise<void> {
  const chatId = ctx.chat?.id;
  const message = ctx.callbackQuery?.message;
  if (chatId === undefined) return;
  if (message === undefined) return draw(chatId, screen);

  const hereKind: ScreenKind = "photo" in message ? "media" : "text";

  // Тип не совпал — правкой этого не решить: гасим и шлём новое.
  if (hereKind !== kindOf(screen)) {
    await takeScreen(chatId);
    await extinguish(chatId, message.message_id);
    return send(chatId, screen);
  }

  await setScreen(chatId, message.message_id, hereKind);
  if (await edit(chatId, message.message_id, screen)) return;
  await send(chatId, screen);
}

/**
 * Перенести экран вниз: под ним появилось что-то новое — кадр, чек, сообщение
 * самого человека.
 */
export async function move(chatId: number, screen: Screen): Promise<void> {
  const old = await takeScreen(chatId);
  if (old !== null) await extinguish(chatId, old.messageId);
  await send(chatId, screen);
}
