import type { VercelRequest, VercelResponse } from "@vercel/node";
import { CALLBACK_SECRET, FAIL_PROVIDER } from "../src/config";
import { parseTaskData, taskIdOf } from "../src/kie";
import { deliverTask, refundTask } from "../src/deliver";

import * as log from "../src/log";
import { withChatLock } from "../src/queue";
import { getTask } from "../src/store";

/**
 * Приём готового кадра от провайдера.
 *
 * Секрет обязателен — иначе эндпоинт открыт всему интернету, и чужой запрос
 * сможет выдать кадр или вернуть обработку.
 *
 * Отвечаем 200 всегда, даже на собственной ошибке: повторные попытки
 * провайдера нам не нужны, идемпотентность своя и держится на статусе задачи.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!authorized(req)) return res.status(403).json({ ok: false });

  return log.scope({ kind: "kie-callback" }, async () => {
    const ms = log.timer();
    try {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      const data = body?.data ?? body;
      const taskId = taskIdOf(body);
      if (!taskId) return skip(res, "no taskId");

      log.note({ taskId });
      const task = await getTask(taskId);
      // Запись задачи живёт двое суток. Её отсутствие значит либо чужой
      // коллбэк, либо очень поздний свой — и то и другое разбирать уже нечем.
      if (!task) return skip(res, "unknown task");
      // Двойной коллбэк: провайдер может позвать дважды.
      if (task.status !== "pending") return skip(res, `already ${task.status}`);

      log.note({ chatId: task.chatId, style: task.style });
      const info = parseTaskData(data);

      // Промежуточные состояния — не результат: задача ещё считается.
      if (info.state !== "success" && info.state !== "fail" && body?.code === 200) {
        return skip(res, `state ${info.state}`);
      }

      // Через очередь чата: коллбэк приходит через полминуты после нажатия,
      // ровно тогда, когда человек смотрит в бот и жмёт кнопки. Без очереди
      // выдача и нажатие правят один и тот же экран одновременно.
      await withChatLock(task.chatId, async () => {
        if (info.state === "success" && info.urls.length > 0) {
          await deliverTask(taskId, task, info.urls[0]);
        } else {
          // Сообщение провайдера, если он его прислал. Пусто — свой
          // идентификатор: в журнале не должно оказаться пустой причины.
          const said = info.failMsg ?? (body?.msg ? String(body.msg) : "");
          await refundTask(taskId, task, said || FAIL_PROVIDER);
        }
      });

      log.info("callback.done", { state: info.state, ms: ms() });
      return res.status(200).json({ ok: true });
    } catch (e) {
      log.error("kie.callback", e, { ms: ms() });
      return res.status(200).json({ ok: false });
    }
  });
}

/** Ничего не делали — и это нормально. Всегда двухсотка. */
function skip(res: VercelResponse, why: string) {
  log.info("callback.skipped", { why });
  return res.status(200).json({ ok: true, skipped: why });
}

/**
 * Секрет принимается и заголовком, и параметром: заголовок в `callBackUrl`
 * не положить, а провайдер зовёт нас именно по нему.
 */
function authorized(req: VercelRequest): boolean {
  if (!CALLBACK_SECRET) return true; // локальная разработка без секрета
  const fromQuery = req.query?.secret;
  const q = Array.isArray(fromQuery) ? fromQuery[0] : fromQuery;
  const header = req.headers["x-callback-secret"];
  const auth = req.headers.authorization;
  return (
    q === CALLBACK_SECRET ||
    header === CALLBACK_SECRET ||
    auth === `Bearer ${CALLBACK_SECRET}`
  );
}
