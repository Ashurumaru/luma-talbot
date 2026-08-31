import { redis, k, num, bump } from "./kv";
import {
  CHAT_LOCK_TTL_SEC,
  GEN_LOCK_TTL_SEC,
  HUB_TTL_SEC,
  PHOTO_TTL_SEC,
  SUB_CACHE_SEC,
  SWEEP_BATCH,
  TASK_TTL_SEC,
} from "./config";
import { StyleId, isStyleId } from "./presets";

/**
 * Состояние. Всё, что бот помнит между апдейтами, читается и пишется отсюда.
 *
 * Два свойства держат весь продукт и оба выражены в самих операциях, а не
 * в дисциплине вызывающего: баланс не уходит в минус, потому что списание —
 * атомарный `HINCRBY` с проверкой результата, и задача не выдаётся дважды,
 * потому что смена статуса — атомарная замена, а не «прочитал и записал».
 */

export type Locale = "ru" | "en";

export function isLocale(v: unknown): v is Locale {
  return v === "ru" || v === "en";
}

/** Стадия человека. Нужна только админке — продукт выводит состояние из данных. */
export type UserStatus = "started" | "onboarded" | "shot" | "paid";

export interface UserProfile {
  locale: Locale;
  /** Баланс в обработках. Не в промежуточной валюте: модель одна, цена одна. */
  balance: number;
  status: UserStatus;
  /** Имя из Telegram. Нужно приветствию, которое рисуется и без входящего апдейта. */
  name: string;
  /**
   * @username без собачки. Единственный способ найти человека в админке иначе,
   * чем по числовому id: метода «дай id по юзернейму» у Bot API нет.
   */
  username: string;
  /** Метка источника первого касания. Пишется один раз и не перезаписывается. */
  src: string;
  /** Куда вернуть по «Назад» с экрана пополнения. */
  topupFrom: string;
  /** Сколько сбоев подряд. После третьего бот сам зовёт в поддержку. */
  fails: number;
  createdAt: number;
  lastSeenAt: number;
}

/** Статус задачи. Переходы только вперёд и только атомарной заменой. */
export type TaskStatus = "pending" | "done" | "failed" | "refunded";

export interface TaskRecord {
  chatId: number;
  /** Какой обработкой считали. Нужно экрану, который рисуется после выдачи. */
  style: StyleId | null;
  /** Сколько снято — столько и вернём. Не берётся из константы при возврате. */
  cost: number;
  /** Была ли обработка бесплатной: возврат бесплатной возвращает право, а не баланс. */
  wasFree: boolean;
  status: TaskStatus;
  /** Токен замка обработки, выданный при списании. */
  lock: string;
  createdAt: number;
}

// ── Скрипты ──────────────────────────────────────────────────────────────────

/** Снимает замок, только если он всё ещё наш. */
const UNLOCK_LUA =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0';

/**
 * Атомарная замена статуса задачи. Именно она держит два инварианта разом:
 * из двух одновременных коллбэков кадр отдаёт ровно один, и возврат случается
 * ровно один раз.
 *
 * Одно поле, а не два флага: при двух флагах между «выдано» и «возвращено»
 * нет связи, и гонка коллбэка с таймаутом отдала бы человеку и кадр, и деньги.
 */
const SWAP_STATUS_LUA =
  'if redis.call("HGET", KEYS[1], "status") == ARGV[1] then ' +
  'redis.call("HSET", KEYS[1], "status", ARGV[2]) return 1 end return 0';

// ── Профиль ──────────────────────────────────────────────────────────────────

/** Создаёт профиль, если его нет. Повторный /start ничего не сбрасывает. */
export async function ensureUser(chatId: number): Promise<boolean> {
  const now = Date.now();
  const created = await redis.hsetnx(k.user(chatId), "createdAt", now);
  if (created) {
    await redis.hset(k.user(chatId), { status: "started", balance: 0, fails: 0 });
    await redis.zadd(k.users, { score: now, member: String(chatId) });
    await bump("start_new");
  }
  return created === 1;
}

export async function getUser(chatId: number): Promise<UserProfile> {
  const raw = (await redis.hgetall<Record<string, unknown>>(k.user(chatId))) ?? {};
  return {
    // Значение из KV не бывает доверенным: набор локалей мог поменяться.
    locale: isLocale(raw.locale) ? raw.locale : "ru",
    balance: num(raw.balance),
    status: statusOf(raw.status),
    name: raw.name ? String(raw.name) : "",
    username: raw.username ? String(raw.username) : "",
    src: raw.src ? String(raw.src) : "",
    topupFrom: raw.topupFrom ? String(raw.topupFrom) : "",
    fails: num(raw.fails),
    createdAt: num(raw.createdAt),
    lastSeenAt: num(raw.lastSeenAt),
  };
}

function statusOf(v: unknown): UserStatus {
  return v === "onboarded" || v === "shot" || v === "paid" ? v : "started";
}

/** Выбранная локаль. Читается на каждом апдейте, поэтому отдельным запросом. */
export async function getLocale(chatId: number): Promise<Locale> {
  const raw = await redis.hget(k.user(chatId), "locale");
  return isLocale(raw) ? raw : "ru";
}

/** Локаль выбирает человек. Угадывать по language_code можно только порядок кнопок. */
export async function setLocale(chatId: number, locale: Locale): Promise<void> {
  await redis.hset(k.user(chatId), { locale });
}

/** Пройден ли выбор языка. Первые ворота: без записи их не отличить от пропуска. */
export async function hasLocale(chatId: number): Promise<boolean> {
  return isLocale(await redis.hget(k.user(chatId), "locale"));
}

/**
 * Имя и юзернейм запоминаются, а не берутся из апдейта: экран перерисовывается
 * и по крону, а админка ищет людей вообще без входящего сообщения.
 *
 * Здесь же чинится индекс людей: `nx` не даёт свежей дате затереть настоящую
 * дату регистрации у тех, кто уже в индексе.
 */
export async function touchUser(
  chatId: number,
  name?: string,
  username?: string
): Promise<void> {
  const patch: Record<string, string | number> = { lastSeenAt: Date.now() };
  if (name) patch.name = name;
  if (username) patch.username = username;
  await redis.hset(k.user(chatId), patch);
  if (username) await redis.set(k.uname(username), chatId);
  await redis.zadd(k.users, { nx: true }, { score: Date.now(), member: String(chatId) });
}

export async function setStatus(chatId: number, status: UserStatus): Promise<void> {
  await redis.hset(k.user(chatId), { status });
}

/**
 * Куда вернуть по «Назад» с пополнения. Хранится адрес целевого экрана: человек,
 * пришедший из галереи стилей, не должен вылетать на корень.
 */
export async function setTopupFrom(chatId: number, ref: string): Promise<void> {
  await redis.hset(k.user(chatId), { topupFrom: ref });
}

export async function bumpFails(chatId: number): Promise<number> {
  return num(await redis.hincrby(k.user(chatId), "fails", 1));
}

export async function resetFails(chatId: number): Promise<void> {
  await redis.hset(k.user(chatId), { fails: 0 });
}

/** Есть ли вообще такой профиль. Пустой хеш — человека в боте не было. */
export async function userExists(chatId: number): Promise<boolean> {
  return (await redis.exists(k.user(chatId))) === 1;
}

// ── Баланс ───────────────────────────────────────────────────────────────────

export async function getBalance(chatId: number): Promise<number> {
  return num(await redis.hget(k.user(chatId), "balance"));
}

export async function credit(chatId: number, frames: number): Promise<number> {
  return num(await redis.hincrby(k.user(chatId), "balance", frames));
}

/**
 * Атомарное списание. Возвращает остаток или null, если обработок не хватило.
 * Сначала уменьшаем, потом проверяем: между чтением и записью не остаётся щели,
 * в которую пролезает второе нажатие.
 */
export async function trySpend(chatId: number, cost: number): Promise<number | null> {
  const after = num(await redis.hincrby(k.user(chatId), "balance", -cost));
  if (after < 0) {
    await redis.hincrby(k.user(chatId), "balance", cost);
    return null;
  }
  return after;
}

// ── Бесплатная обработка ─────────────────────────────────────────────────────

/**
 * Право на бесплатную. `SET NX` ставится ДО списания и до обращения к kie:
 * из двух одновременных нажатий бесплатную получит ровно одно.
 */
export async function claimFree(chatId: number): Promise<boolean> {
  return (await redis.set(k.free(chatId), Date.now(), { nx: true })) === "OK";
}

/** Вернуть право на бесплатную: обработка не состоялась, значит и не потрачена. */
export async function releaseFree(chatId: number): Promise<void> {
  await redis.del(k.free(chatId));
}

/** Израсходована ли бесплатная. Экраны показывают оффер, пока она на месте. */
export async function freeSpent(chatId: number): Promise<boolean> {
  return (await redis.exists(k.free(chatId))) === 1;
}

/**
 * Суточный потолок бесплатных. Атомарный INCR с последующим сравнением,
 * а не пара GET+SET: между двумя командами помещается второй процесс,
 * и потолок в 100 превращается в 130.
 */
export async function takeDailyFree(day: string, cap: number): Promise<boolean> {
  const key = k.freeDay(day);
  const total = num(await redis.incr(key));
  // Срок ставится в момент появления ключа: EXPIRE на каждом событии не нужен.
  if (total === 1) await redis.expire(key, TASK_TTL_SEC);
  if (total > cap) {
    await redis.decr(key);
    return false;
  }
  return true;
}

/** Вернуть занятое место в суточном потолке. Обработка не пошла — место свободно. */
export async function returnDailyFree(day: string): Promise<void> {
  await redis.decr(k.freeDay(day));
}

export async function dailyFreeUsed(day: string): Promise<number> {
  return num(await redis.get(k.freeDay(day)));
}

// ── Согласие ─────────────────────────────────────────────────────────────────

/**
 * Согласие фиксируется, а не подразумевается: без записи оно юридически
 * не существует, и вся конструкция из трёх документов теряет смысл.
 */
export async function recordConsent(chatId: number, version: string): Promise<void> {
  await redis.hset(k.consent(chatId), { version, acceptedAt: Date.now() });
}

/** Согласился ли человек с ЭТОЙ редакцией. Сменилась версия — ворота заново. */
export async function hasConsent(chatId: number, version: string): Promise<boolean> {
  return (await redis.hget(k.consent(chatId), "version")) === version;
}

export interface Consent {
  version: string;
  acceptedAt: number;
}

export async function getConsent(chatId: number): Promise<Consent | null> {
  const raw = await redis.hgetall<Record<string, unknown>>(k.consent(chatId));
  if (!raw || raw.version === undefined) return null;
  return { version: String(raw.version), acceptedAt: num(raw.acceptedAt) };
}

// ── Подписка ─────────────────────────────────────────────────────────────────
/**
 * Результат проверки кэшируется на минуты: без кэша каждый апдейт стучится
 * в Telegram, с более длинным кэшем отписавшийся слишком долго ходит как свой.
 */

export async function cachedSub(chatId: number): Promise<boolean | null> {
  const raw = await redis.get(k.sub(chatId));
  if (raw === null || raw === undefined) return null;
  return String(raw) === "1";
}

export async function cacheSub(chatId: number, ok: boolean): Promise<void> {
  await redis.set(k.sub(chatId), ok ? "1" : "0", { ex: SUB_CACHE_SEC });
}

/** Сбросить кэш: человек нажал «Я подписался», и ответ нужен свежий. */
export async function forgetSub(chatId: number): Promise<void> {
  await redis.del(k.sub(chatId));
}

// ── Замок обработки ──────────────────────────────────────────────────────────

/** Токен замка или null, если обработка уже идёт. */
export async function acquireGenLock(chatId: number): Promise<string | null> {
  const token = `l${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const res = await redis.set(k.genLock(chatId), token, { nx: true, ex: GEN_LOCK_TTL_SEC });
  return res === "OK" ? token : null;
}

/**
 * Токен обязателен: если замок успел протухнуть и человек начал новую обработку,
 * опоздавший возврат по старой задаче не должен снимать чужой замок.
 */
export async function releaseGenLock(chatId: number, token?: string): Promise<void> {
  if (!token) {
    await redis.del(k.genLock(chatId));
    return;
  }
  await redis.eval(UNLOCK_LUA, [k.genLock(chatId)], [token]);
}

/** Идёт ли обработка прямо сейчас. Экран busy выводится из этого, а не из флага. */
export async function isGenerating(chatId: number): Promise<boolean> {
  return (await redis.exists(k.genLock(chatId))) === 1;
}

// ── Очередь чата ─────────────────────────────────────────────────────────────
/**
 * Апдейты одного человека обрабатываются по очереди. Плагин `sequentialize`
 * из grammY тут бесполезен: он держит очередь в памяти процесса, а на Vercel
 * альбом из четырёх фото приезжает в четыре разных процесса одновременно.
 */

export async function acquireChatLock(chatId: number): Promise<string | null> {
  const token = `c${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const res = await redis.set(k.chatLock(chatId), token, { nx: true, ex: CHAT_LOCK_TTL_SEC });
  return res === "OK" ? token : null;
}

export async function releaseChatLock(chatId: number, token: string): Promise<void> {
  await redis.eval(UNLOCK_LUA, [k.chatLock(chatId)], [token]);
}

// ── Экран ────────────────────────────────────────────────────────────────────
/**
 * Экран запоминается вместе с типом сообщения: текстовое нельзя превратить
 * в медийное и обратно, поэтому смена типа — это гашение старого и отправка
 * нового, а не правка.
 */

export type ScreenKind = "text" | "media";

export interface ScreenRef {
  messageId: number;
  kind: ScreenKind;
}

function parseScreen(raw: unknown): ScreenRef | null {
  if (raw === null || raw === undefined) return null;
  const [id, kind] = String(raw).split(":");
  const messageId = num(id);
  if (messageId <= 0) return null;
  return { messageId, kind: kind === "media" ? "media" : "text" };
}

export async function getScreen(chatId: number): Promise<ScreenRef | null> {
  return parseScreen(await redis.get(k.screen(chatId)));
}

export async function setScreen(
  chatId: number,
  messageId: number,
  kind: ScreenKind
): Promise<void> {
  await redis.set(k.screen(chatId), `${messageId}:${kind}`, { ex: HUB_TTL_SEC });
}

/**
 * Читает и сразу забывает: экран сейчас переедет вниз, и старый message_id
 * не должен пережить неудачное удаление — иначе бот будет править сообщение,
 * которого человек уже не видит.
 *
 * GETDEL, а не GET и следом DEL: между двумя командами помещается второй
 * процесс, и тогда один и тот же экран удаляют дважды, а новых присылают два.
 */
export async function takeScreen(chatId: number): Promise<ScreenRef | null> {
  return parseScreen(await redis.getdel(k.screen(chatId)));
}

// ── Фото ─────────────────────────────────────────────────────────────────────

export interface PhotoRef {
  /** file_id в Telegram. Держим рядом со ссылкой: протухшую можно перезалить. */
  fileId: string;
  /** Ссылка в хранилище kie. Живёт около суток и в логи не попадает никогда. */
  kieUrl: string;
  /**
   * media_group_id альбома, из которого взято фото. По нему остальные кадры
   * того же альбома узнаются и молча пропускаются: берём первое, как обещано.
   */
  mgid: string;
  uploadedAt: number;
}

export async function setPhoto(
  chatId: number,
  fileId: string,
  kieUrl: string,
  mgid = ""
): Promise<void> {
  await redis.hset(k.photo(chatId), { fileId, kieUrl, mgid, uploadedAt: Date.now() });
  await redis.expire(k.photo(chatId), PHOTO_TTL_SEC);
}

export async function getPhoto(chatId: number): Promise<PhotoRef | null> {
  const raw = await redis.hgetall<Record<string, unknown>>(k.photo(chatId));
  if (!raw || !raw.kieUrl) return null;
  return {
    fileId: raw.fileId ? String(raw.fileId) : "",
    kieUrl: String(raw.kieUrl),
    mgid: raw.mgid ? String(raw.mgid) : "",
    uploadedAt: num(raw.uploadedAt),
  };
}

/** Ссылка протухла — обновляем её на месте, не трогая ни fileId, ни альбом. */
export async function refreshPhotoUrl(chatId: number, kieUrl: string): Promise<void> {
  await redis.hset(k.photo(chatId), { kieUrl, uploadedAt: Date.now() });
  await redis.expire(k.photo(chatId), PHOTO_TTL_SEC);
}

export async function hasPhoto(chatId: number): Promise<boolean> {
  return (await redis.exists(k.photo(chatId))) === 1;
}

/** Фото сбрасывается, баланс остаётся: он привязан к человеку, а не к кадру. */
export async function clearPhoto(chatId: number): Promise<void> {
  await redis.del(k.photo(chatId));
}

// ── Задачи ───────────────────────────────────────────────────────────────────

export async function createTaskRecord(
  taskId: string,
  chatId: number,
  style: StyleId,
  cost: number,
  wasFree: boolean,
  lock: string
): Promise<void> {
  const now = Date.now();
  await redis.hset(k.task(taskId), {
    chatId,
    style,
    cost,
    wasFree: wasFree ? 1 : 0,
    status: "pending",
    lock,
    createdAt: now,
  });
  await redis.expire(k.task(taskId), TASK_TTL_SEC);
  await redis.zadd(k.pending, { score: now, member: taskId });
  await redis.set(k.chatTask(chatId), taskId, { ex: TASK_TTL_SEC });
}

export async function getTask(taskId: string): Promise<TaskRecord | null> {
  const raw = await redis.hgetall<Record<string, unknown>>(k.task(taskId));
  if (!raw || raw.chatId === undefined) return null;
  return {
    chatId: num(raw.chatId),
    style: isStyleId(raw.style) ? raw.style : null,
    cost: num(raw.cost),
    wasFree: num(raw.wasFree) === 1,
    status: taskStatusOf(raw.status),
    lock: raw.lock ? String(raw.lock) : "",
    createdAt: num(raw.createdAt),
  };
}

function taskStatusOf(v: unknown): TaskStatus {
  return v === "done" || v === "failed" || v === "refunded" ? v : "pending";
}

/**
 * Перевод задачи из `pending` в конечное состояние. true достаётся ровно
 * одному процессу — на этом стоят два денежных инварианта сразу.
 */
export async function claimTask(taskId: string, to: TaskStatus): Promise<boolean> {
  const res = await redis.eval(SWAP_STATUS_LUA, [k.task(taskId)], ["pending", to]);
  return num(res) === 1;
}

/** Откат статуса. Нужен ровно там, где выдача не удалась: кадр отдадим позже. */
export async function unclaimTask(taskId: string, from: TaskStatus): Promise<void> {
  await redis.eval(SWAP_STATUS_LUA, [k.task(taskId)], [from, "pending"]);
}

export async function forgetPending(taskId: string): Promise<void> {
  await redis.zrem(k.pending, taskId);
}

export async function repending(taskId: string): Promise<void> {
  await redis.zadd(k.pending, { score: Date.now(), member: taskId });
}

/**
 * Задача, которую человек ждёт прямо сейчас. Указатель нарочно не стирается
 * после выдачи: добор всё равно перечитывает саму задачу и по её статусу
 * видит, что делать больше нечего.
 */
export async function getChatTask(chatId: number): Promise<string | null> {
  const id = await redis.get<string>(k.chatTask(chatId));
  return id ? String(id) : null;
}

/** Задачи старше cutoff, всё ещё висящие без результата. */
export async function pendingOlderThan(
  cutoffMs: number,
  limit = SWEEP_BATCH
): Promise<string[]> {
  const ids = await redis.zrange<string[]>(k.pending, 0, cutoffMs, { byScore: true });
  return (ids ?? []).slice(0, limit).map(String);
}

/** Сколько задач висит без результата прямо сейчас. Первое число экрана здоровья. */
export async function pendingSize(): Promise<number> {
  return num(await redis.zcard(k.pending));
}

/**
 * Когда была заведена самая старая висящая задача, мс. 0 — очередь пуста.
 * Возраст старейшей задачи и есть ответ на вопрос «добор вообще работает?»:
 * при живом доборе он не превышает таймаута, при мёртвом растёт часами.
 */
export async function oldestPendingAt(): Promise<number> {
  const rows = await redis.zrange<(string | number)[]>(k.pending, 0, 0, {
    withScores: true,
  });
  return num(rows?.[1]);
}

// ── Платежи ──────────────────────────────────────────────────────────────────

/** true — этот платёж ещё не зачисляли. Второй вызов вернёт false. */
export async function claimPayment(payloadId: string): Promise<boolean> {
  const res = await redis.set(k.payment(payloadId), Date.now(), {
    nx: true,
    ex: 60 * 60 * 24 * 30,
  });
  return res === "OK";
}

// ── Воронка по людям ─────────────────────────────────────────────────────────
/**
 * Счётчики событий считают нажатия, а воронка меряется людьми: один человек
 * с сорока кадрами не должен выглядеть как сорок дошедших.
 */

async function once(chatId: number, field: string): Promise<boolean> {
  return (await redis.hsetnx(k.user(chatId), field, 1)) === 1;
}

/** true — этот человек прошёл ворота языка впервые. */
export const markLang = (chatId: number) => once(chatId, "cLang");
/** true — этот человек впервые оказался подписан. */
export const markSubscribed = (chatId: number) => once(chatId, "cSub");
/** true — этот человек впервые принял документы. */
export const markConsented = (chatId: number) => once(chatId, "cTerms");
/** true — этот человек впервые прислал фото. */
export const markPhoto = (chatId: number) => once(chatId, "cPhoto");
/** true — сетку примеров этому человеку ещё не дарили. */
export const markGrid = (chatId: number) => once(chatId, "cGrid");
/** true — этот человек впервые запустил обработку. */
export const markGenerated = (chatId: number) => once(chatId, "cGen");
/** true — этот человек впервые потратил бесплатную. */
export const markFreeUsed = (chatId: number) => once(chatId, "cFree");
/** true — этот человек впервые открыл пополнение. */
export const markTopupShown = (chatId: number) => once(chatId, "cTopup");
/** true — этот человек заплатил впервые. */
export const markPaid = (chatId: number) => once(chatId, "cPaid");

/**
 * Платил ли человек хоть раз. Отметка ставится один раз и не снимается:
 * оплатившего не выгоняют на ворота подписки никогда, а `status` для этого
 * не годится — он рассказывает про стадию, а не про историю.
 */
export async function hasEverPaid(chatId: number): Promise<boolean> {
  return (await redis.hget(k.user(chatId), "cPaid")) !== null;
}

// ── Метка источника ──────────────────────────────────────────────────────────

/**
 * Метка первого касания. `HSETNX`, то есть только если поля ещё нет: человек,
 * вернувшийся по другой ссылке, не должен переписывать источник первого
 * касания. Вопрос «какой ролик привёл человека» осмыслен, «по какой ссылке он
 * зашёл в третий раз» — нет.
 */
export async function rememberSource(chatId: number, src: string): Promise<boolean> {
  const written = (await redis.hsetnx(k.user(chatId), "src", src)) === 1;
  if (written) await redis.sadd(k.srcs, src);
  return written;
}

export async function getSource(chatId: number): Promise<string> {
  const raw = await redis.hget(k.user(chatId), "src");
  return raw ? String(raw) : "";
}

/** Все встреченные метки. Экран атрибуции строится из них, а не из догадок. */
export async function allSources(): Promise<string[]> {
  const list = await redis.smembers<string[]>(k.srcs);
  return (list ?? []).map(String).sort();
}

// ── Удаление ─────────────────────────────────────────────────────────────────

/**
 * `/delete` уносит всё: профиль, баланс, историю, запись согласия и индексы.
 * После удаления человек проходит онбординг заново — согласия больше нет,
 * а работать без него нельзя. Неизрасходованный баланс сгорает, и об этом
 * говорится ДО подтверждения.
 *
 * Право на бесплатную удаляется вместе с остальным: накрутка новыми аккаунтами
 * и так возможна, а оставить флаг после удаления профиля значит наказать
 * человека, который просто передумал.
 */
export async function purgeUser(chatId: number): Promise<void> {
  const user = await getUser(chatId);
  const taskId = await getChatTask(chatId);

  await redis.del(
    k.user(chatId),
    k.consent(chatId),
    k.sub(chatId),
    k.screen(chatId),
    k.photo(chatId),
    k.genLock(chatId),
    k.free(chatId),
    k.ledger(chatId),
    k.userFails(chatId),
    k.chatTask(chatId),
    k.admin(chatId)
  );
  if (user.username) await redis.del(k.uname(user.username));
  await redis.zrem(k.users, String(chatId));
  // Висящая задача уходит из очереди добора: возвращать обработку больше некому.
  if (taskId) await forgetPending(taskId);
}

// ── Люди для админки ─────────────────────────────────────────────────────────

export interface Person extends UserProfile {
  chatId: number;
}

export async function getPerson(chatId: number): Promise<Person> {
  return { ...(await getUser(chatId)), chatId };
}

/** Последние зарегистрированные — новые сверху. */
export async function recentUsers(limit: number): Promise<number[]> {
  const ids = await redis.zrange<string[]>(k.users, 0, limit - 1, { rev: true });
  return (ids ?? []).map((id) => num(id)).filter((id) => id !== 0);
}

/** Сколько людей в индексе. Дашборд считает воронку от этого числа. */
export async function usersCount(): Promise<number> {
  return num(await redis.zcard(k.users));
}

/** Люди пачкой: список из восьми не должен стоить восьми задержек подряд. */
export async function getPeople(ids: number[]): Promise<Person[]> {
  return Promise.all(ids.map((id) => getPerson(id)));
}

/**
 * Поиск по @username. Индекс наш, а юзернейм в Telegram можно сменить и отдать
 * другому человеку — поэтому найденный профиль обязан подтвердить юзернейм сам.
 * Иначе начисление уехало бы не тому.
 */
export async function findByUsername(username: string): Promise<number | null> {
  const clean = username.replace(/^@/, "").trim();
  if (!clean) return null;
  const id = num(await redis.get(k.uname(clean)));
  if (id === 0) return null;
  const user = await getUser(id);
  return user.username.toLowerCase() === clean.toLowerCase() ? id : null;
}

// ── Состояние админа ─────────────────────────────────────────────────────────
/**
 * Админ ходит по своим экранам и иногда пишет текстом: id человека или сумму.
 * Отдельный ключ, а не поле в профиле, — админ и сам пользуется ботом, и его
 * воронка не должна путаться со служебным состоянием.
 */

/** Куда вернёт «Назад» с карточки: человек мог прийти из сбоев, из списка или из поиска. */
export type AdminBack = "home" | "fails" | "users" | "find";

export interface AdminState {
  /** Чью карточку смотрим. 0 — никого. */
  target: number;
  /**
   * Чего ждём от админа текстом: `find` — id или @username, `sum:<...>` — число.
   * Пусто — админ ничего не пишет, и текст уходит в обычный сценарий бота.
   */
  wait: string;
  back: AdminBack;
}

function isAdminBack(v: unknown): v is AdminBack {
  return v === "home" || v === "fails" || v === "users" || v === "find";
}

export async function getAdminState(chatId: number): Promise<AdminState> {
  const raw = (await redis.hgetall<Record<string, unknown>>(k.admin(chatId))) ?? {};
  return {
    target: num(raw.target),
    wait: raw.wait ? String(raw.wait) : "",
    back: isAdminBack(raw.back) ? raw.back : "home",
  };
}

export async function setAdminTarget(chatId: number, target: number): Promise<void> {
  await redis.hset(k.admin(chatId), { target });
}

export async function setAdminBack(chatId: number, back: AdminBack): Promise<void> {
  await redis.hset(k.admin(chatId), { back });
}

/** Пустая строка снимает ожидание: текст снова уходит в обычный сценарий. */
export async function setAdminWait(chatId: number, wait: string): Promise<void> {
  await redis.hset(k.admin(chatId), { wait });
}
