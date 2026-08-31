import { SRC_ALLOWED } from "./config";
import * as log from "./log";
import { rememberSource } from "./store";

/**
 * Метка источника трафика.
 *
 * Продвижение идёт из двух каналов сразу, и без разметки ссылок узнать, какой
 * из них приносит платящих, невозможно. Разметка ставится до первого ролика:
 * задним числом данные не восстановятся.
 *
 *   https://t.me/LumaTalbot?start=th01       →  /start th01
 *   https://t.me/LumaTalbot?start=rl_flash   →  /start rl_flash
 *
 * Метка пишется в профиль ДО ворот онбординга. Отвалившийся на подписке иначе
 * не попадёт ни в одну статистику, и ты не узнаешь, что именно этот ролик
 * приводит людей, которые не доходят до продукта.
 */

/**
 * Метка приходит из внешнего мира и в ключ Redis попадает только после
 * проверки по белому списку символов. Всё остальное отбрасывается молча:
 * человек не виноват, что кто-то собрал ссылку руками.
 */
export function parseSource(payload: string | undefined): string {
  const raw = (payload ?? "").trim();
  if (!raw) return "";
  if (!SRC_ALLOWED.test(raw)) {
    log.warn("attr.rejected", { length: raw.length });
    return "";
  }
  return raw;
}

/**
 * Аргумент команды `/start`. grammY отдаёт весь текст сообщения, а не только
 * хвост, поэтому режем сами.
 */
export function payloadOfStart(text: string | undefined): string {
  const parts = (text ?? "").trim().split(/\s+/);
  return parts.length > 1 ? parts[1] : "";
}

/**
 * Запоминает источник первого касания. Второй `/start` по другой ссылке
 * источник не переписывает: вопрос «какой ролик привёл человека» осмыслен,
 * «по какой ссылке он зашёл в третий раз» — нет.
 *
 * Возвращает true, если метка записалась именно сейчас.
 */
export async function remember(chatId: number, payload: string | undefined): Promise<boolean> {
  const src = parseSource(payloadOfStart(payload));
  if (!src) return false;
  const written = await rememberSource(chatId, src);
  log.info("attr.source", { chatId, src, first: written });
  return written;
}
