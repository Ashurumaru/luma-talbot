import {
  FRAME_COST_USD,
  FREE_DAILY_CAP,
  PACKS,
  RETRY_OVERHEAD,
  STAR_PAYOUT_USD,
  USD_RUB,
} from "./config";
import { dayKey, k, num, redis } from "./kv";
import { DIRECT } from "./attr";
import { STYLE_ORDER } from "./presets";
import { allSources, dailyFreeUsed, oldestPendingAt, pendingSize } from "./store";

/**
 * Счётчики и то, что из них считается.
 *
 * Список событий строится из тех же таблиц, что и экраны: правка реестра
 * стилей или пакетов не может разъехаться со статистикой, потому что второго
 * списка просто нет.
 *
 * Все метрики воронки считаются дважды: в целом и в разрезе метки источника.
 * Без второго разреза цифры показывают, что происходит, но не показывают,
 * что делать.
 */

/** Четыре числа, которые считаются по каждой метке. Больше по метке не нужно. */
export const SOURCE_EVENTS = ["came", "photo_users", "free_users", "paid_users"] as const;

const EVENTS: string[] = [
  // Воронка по людям: один человек с сорока кадрами — не сорок дошедших.
  "start",
  "start_new",
  "onboarded",
  "gate_lang",
  "gate_sub",
  "gate_terms",
  "gate_shown_lang",
  "gate_shown_gate",
  "gate_shown_terms",
  "photo_users",
  "gen_users",
  "free_users",
  "topup_users",
  "paid_users",
  "deleted",
  // События.
  "photo",
  "gen",
  "gen_failed",
  "frame_delivered",
  "frame_free",
  "frame_paid",
  "free_capped",
  "free_refunded",
  "frames_refunded",
  "frames_sold",
  "stars_earned",
  "invoice_sent",
  "topup_views",
  // Время живёт парой «сумма и количество»: гистограмму на счётчиках
  // не собрать, а среднее отвечает на единственный вопрос, который тут задают.
  "gen_ms",
  "gen_n",
  "kie_ms",
  "kie_n",
  "kie_err",
  "sub_check_failed",
  /** Апдейт не уложился в отведённое вебхуку время. Признак того, что бот тонет. */
  "update_slow",
  /** Чат не освободился за отведённое ожидание: очередь длиннее, чем мы ждём. */
  "lock_busy",
  ...STYLE_ORDER.map((id) => `gen_${id}`),
  ...PACKS.map((p) => `paid_${p.id}`),
];

export type Counters = Record<string, number>;

async function readCounters(keys: string[]): Promise<Counters> {
  const values = await redis.mget<unknown[]>(...keys);
  const out: Counters = {};
  EVENTS.forEach((e, i) => (out[e] = num(values?.[i])));
  return out;
}

/** Все счётчики за всё время. */
export async function totals(): Promise<Counters> {
  return readCounters(EVENTS.map((e) => k.stat(e)));
}

/** Все счётчики за один день пояса отчётов. */
export async function daily(day = dayKey()): Promise<Counters> {
  return readCounters(EVENTS.map((e) => k.statDay(e, day)));
}

// ── Воронка по источникам ────────────────────────────────────────────────────

export interface SourceRow {
  src: string;
  came: number;
  photo: number;
  /** Потратило бесплатную. Именно это, а не любой кадр: так задано скоупом. */
  free: number;
  paid: number;
}

/**
 * Четыре числа по каждой метке за один день: пришло, прислало фото, потратило
 * бесплатную, купило. Этого достаточно, чтобы понять, какой ролик приводит
 * зрителей, а какой покупателей. Это разные ролики, и разница обычно большая.
 */
export async function sourceFunnel(day = dayKey()): Promise<SourceRow[]> {
  // «Прямой заход» в множество меток не пишется — он и не метка. Но в разрезе
  // он обязан быть: без него сумма по строкам не сходится с общим числом,
  // и первый же вопрос «а где остальные?» остаётся без ответа.
  const sources = [...new Set([...(await allSources()), DIRECT])];

  const keys = sources.flatMap((src) => SOURCE_EVENTS.map((e) => k.statSrc(e, src, day)));
  const values = (await redis.mget<unknown[]>(...keys)) ?? [];

  return sources
    .map((src, i) => {
      const base = i * SOURCE_EVENTS.length;
      return {
        src,
        came: num(values[base]),
        photo: num(values[base + 1]),
        free: num(values[base + 2]),
        paid: num(values[base + 3]),
      };
    })
    .sort((a, b) => b.came - a.came || a.src.localeCompare(b.src));
}

// ── Дашборд ──────────────────────────────────────────────────────────────────

/**
 * Числа для экрана админки. Считаются здесь, а не в экране: экран умеет только
 * расставлять готовые числа по строкам, а «сколько нетто с одной звезды» —
 * это про экономику, и живёт оно рядом с остальной экономикой.
 */
export interface Dash {
  /** Воронка меряется людьми, а не событиями. */
  people: {
    start: number;
    lang: number;
    sub: number;
    terms: number;
    photo: number;
    gen: number;
    paid: number;
  };
  money: {
    stars: number;
    /** Нетто по звёздам, $. Ровно то, что доходит до владельца. */
    netto: number;
    /** То же в рублях по прикидочному курсу. */
    rub: number;
    /** Себестоимость запущенных кадров с накидкой на брак, $. */
    cost: number;
    sold: number;
    spent: number;
    refunded: number;
  };
  frames: { done: number; failed: number; freeToday: number; freeCap: number };
  today: { start: number; gen: number; paid: number; stars: number };
}

function costOf(s: Counters): number {
  return s.gen * FRAME_COST_USD * RETRY_OVERHEAD;
}

function paidEvents(s: Counters): number {
  return PACKS.reduce((n, p) => n + s[`paid_${p.id}`], 0);
}

export async function buildDash(): Promise<Dash> {
  const [all, now, freeToday] = await Promise.all([totals(), daily(), dailyFreeUsed(dayKey())]);
  const netto = all.stars_earned * STAR_PAYOUT_USD;

  return {
    people: {
      start: all.start_new,
      lang: all.gate_lang,
      sub: all.gate_sub,
      terms: all.gate_terms,
      photo: all.photo_users,
      gen: all.gen_users,
      paid: all.paid_users,
    },
    money: {
      stars: all.stars_earned,
      netto,
      rub: netto * USD_RUB,
      cost: costOf(all),
      sold: all.frames_sold,
      spent: all.frame_paid,
      refunded: all.frames_refunded,
    },
    frames: {
      done: all.frame_delivered,
      failed: all.gen_failed,
      freeToday,
      freeCap: FREE_DAILY_CAP,
    },
    today: {
      start: now.start_new,
      gen: now.gen,
      paid: paidEvents(now),
      stars: now.stars_earned,
    },
  };
}

// ── Здоровье ─────────────────────────────────────────────────────────────────

/**
 * Числа, отвечающие на один вопрос: работает бот прямо сейчас или тонет.
 *
 * Дашборд смотрит назад — сколько людей, сколько денег. Здоровье смотрит
 * на сейчас: не растёт ли очередь недобранных кадров, не стало ли медленнее,
 * не посыпался ли провайдер. Разносить это по разным экранам приходится
 * потому, что читают их в разных состояниях: первый — с утра за кофе,
 * второй — когда пришла жалоба.
 */
export interface Health {
  queue: {
    /** Задач без результата прямо сейчас. */
    size: number;
    /** Возраст самой старой из них, мс. 0 — очередь пуста. */
    oldestMs: number;
  };
  speed: {
    /** Среднее время кадра от списания до выдачи, мс. */
    frameMs: number;
    /** Среднее время ответа провайдера на любой запрос, мс. */
    kieMs: number;
  };
  errors: {
    kie: number;
    kieToday: number;
    /** Апдейтов, не уложившихся в срок вебхука, и чатов, не дождавшихся очереди. */
    slow: number;
    busy: number;
    /** Сколько раз не смогли проверить подписку: бот перестал быть админом канала. */
    sub: number;
  };
  today: { gen: number; done: number; failed: number };
}

/** Среднее без деления на ноль: кадров ещё не было — значит, и среднего нет. */
function mean(sum: number, count: number): number {
  return count > 0 ? Math.round(sum / count) : 0;
}

export async function buildHealth(): Promise<Health> {
  const [all, now, size, oldestAt] = await Promise.all([
    totals(),
    daily(),
    pendingSize(),
    oldestPendingAt(),
  ]);

  return {
    queue: { size, oldestMs: oldestAt > 0 ? Date.now() - oldestAt : 0 },
    speed: {
      frameMs: mean(all.gen_ms, all.gen_n),
      kieMs: mean(all.kie_ms, all.kie_n),
    },
    errors: {
      kie: all.kie_err,
      kieToday: now.kie_err,
      slow: all.update_slow,
      busy: all.lock_busy,
      sub: all.sub_check_failed,
    },
    today: { gen: now.gen, done: now.frame_delivered, failed: now.gen_failed },
  };
}
