import { Context } from "grammy";
import * as hub from "./hub";
import type { StyleId } from "./presets";
import * as screens from "./screens";
import type { Notice, Screen } from "./screens";
import * as store from "./store";
import { Origin, originOf } from "./ui";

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
    case "home":
      return screens.home({ ...base, ...money, name: c.name, hasPhoto: c.hasPhoto });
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
