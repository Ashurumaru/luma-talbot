import { Redis } from "@upstash/redis";
import { DAILY_TTL_SEC, REPORT_TZ } from "./config";
import { k } from "./keys";
import * as log from "./log";

/**
 * Key-value без схем, ORM и миграций.
 *
 * Аккаунт Upstash у проекта свой, не общий с донором: у бесплатного тарифа есть
 * суточный лимит команд, два продукта на одном аккаунте делят его и мешают друг
 * другу в ключах, а инцидент в одном задевает второй.
 */
const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "";
const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "";

if (!url || !token) {
  throw new Error(
    "KV is unset: нужны UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (или KV_REST_API_URL / KV_REST_API_TOKEN)"
  );
}

export const redis = new Redis({ url, token });

// ── Ключи ────────────────────────────────────────────────────────────────────
// Карта живёт в keys.ts — ею пользуются и бот, и проверочные скрипты.
export { k };

export function num(v: unknown, fallback = 0): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : fallback;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/**
 * Дата в поясе отчётов, `2026-08-24`. Именно en-CA даёт год-месяц-день —
 * ключи такого вида сортируются как строки.
 */
const DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function dayKey(at: number = Date.now()): string {
  return DAY.format(at);
}

/**
 * Счётчики. Ошибка статистики не должна ронять сценарий.
 *
 * Пишутся два числа: за всё время и за сегодня. Срок дневному ключу ставится
 * только в момент его появления — иначе EXPIRE уходил бы на каждое событие.
 *
 * Третье число, в разрезе метки источника, пишет `attr.ts`: метка берётся из
 * профиля, а не из апдейта, и лезть за ней отсюда значило бы тянуть store
 * в модуль, от которого store зависит сам.
 */
export async function bump(event: string, by = 1): Promise<void> {
  try {
    const day = k.statDay(event, dayKey());
    await Promise.all([
      redis.incrby(k.stat(event), by),
      (async () => {
        const total = num(await redis.incrby(day, by));
        if (total === by) await redis.expire(day, DAILY_TTL_SEC);
      })(),
    ]);
  } catch (e) {
    log.error("kv.bump", e, { event });
  }
}

/** Тот же счётчик в разрезе метки источника. Метку приносит вызывающий. */
export async function bumpSrc(event: string, src: string, by = 1): Promise<void> {
  if (!src) return;
  try {
    const key = k.statSrc(event, src, dayKey());
    const total = num(await redis.incrby(key, by));
    if (total === by) await redis.expire(key, DAILY_TTL_SEC);
  } catch (e) {
    log.error("kv.bumpSrc", e, { event, src });
  }
}

/**
 * Сумма и количество одним событием: из них считается среднее время.
 * Гистограмму на счётчиках не собрать, а среднее время кадра отвечает на
 * единственный вопрос, который тут вообще задают, — «стало медленнее или нет».
 */
export async function measure(event: string, ms: number): Promise<void> {
  await Promise.all([bump(`${event}_ms`, ms), bump(`${event}_n`)]);
}
