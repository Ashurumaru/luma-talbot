import { Context } from "grammy";
import { BOT_TOKEN } from "./config";
import { uploadImage } from "./kie";
import * as log from "./log";
import { bot } from "./telegram";

/**
 * Разбор входящего. Вход один — фотография; всё остальное надо обработать
 * текстом, а не молчанием.
 *
 * Ни одна ветка отсюда не трогает баланс. Это не оговорка, а свойство: списание
 * живёт в `billing.ts` и вызывается только из запуска обработки.
 *
 * Байты селфи забираются нашим сервером и уходят в kie уже как загруженный
 * файл. Прямую ссылку Telegram отдавать нельзя — в её пути лежит токен бота.
 * В логи не попадают ни `file_id`, ни ссылка на залитое фото: ссылка
 * открывается без авторизации и, попав в лог, становится публичной. Пишутся
 * только факт и размер.
 */

/** Что именно прислал человек. Всё, кроме `photo`, кончается одной строкой текста. */
export type Intake =
  | { kind: "photo"; fileId: string; mgid: string }
  | { kind: "text"; text: string }
  | { kind: "command"; text: string }
  /** Видео, кружок, стикер, гифка, голосовое, документ не-картинка. */
  | { kind: "other" };

/**
 * Картинка, присланная файлом. Исходник без сжатия Telegram — качество выше,
 * и это плюс, а не проблема.
 */
function documentPhoto(ctx: Context): string | null {
  const doc = ctx.message?.document;
  if (!doc) return null;
  const mime = doc.mime_type ?? "";
  const name = doc.file_name ?? "";
  const looksImage = mime.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(name);
  // GIF приезжает документом с image/gif, но это не фотография: анимацию
  // модель не обработает, а человек ждал бы кадр.
  return looksImage && mime !== "image/gif" ? doc.file_id : null;
}

export function classify(ctx: Context): Intake {
  const msg = ctx.message;
  if (!msg) return { kind: "other" };

  const mgid = msg.media_group_id ? String(msg.media_group_id) : "";

  // Самый крупный размер: у Telegram они отсортированы по возрастанию.
  if (msg.photo && msg.photo.length > 0) {
    return { kind: "photo", fileId: msg.photo[msg.photo.length - 1].file_id, mgid };
  }

  const asDoc = documentPhoto(ctx);
  if (asDoc) return { kind: "photo", fileId: asDoc, mgid };

  if (typeof msg.text === "string") {
    const text = msg.text.trim();
    return text.startsWith("/") ? { kind: "command", text } : { kind: "text", text };
  }

  return { kind: "other" };
}

/**
 * Забирает файл у Telegram и кладёт в хранилище kie. Возвращает ссылку.
 *
 * Имя файла уникальное: заливка идемпотентна по имени, и повтор после сетевого
 * обрыва перезапишет тот же объект, а не создаст второй.
 */
export async function uploadPhoto(chatId: number, fileId: string): Promise<string> {
  const bytes = await downloadTelegramFile(fileId);
  const name = `${chatId}-${Date.now()}.jpg`;
  const url = await uploadImage(bytes, name);
  log.info("photo.uploaded", { chatId, bytes: bytes.length });
  return url;
}

async function downloadTelegramFile(fileId: string): Promise<Buffer> {
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) throw new Error("getFile: нет file_path");
  const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`);
  if (!res.ok) throw new Error(`download ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
