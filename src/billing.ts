import * as attr from "./attr";
import { FRAME_COST, FREE_DAILY_CAP } from "./config";
import { bump, dayKey } from "./kv";
import * as ledger from "./ledger";
import * as log from "./log";
import type { StyleId } from "./presets";
import {
  claimFree,
  credit,
  freeSpent,
  markFreeUsed,
  releaseFree,
  returnDailyFree,
  takeDailyFree,
  trySpend,
} from "./store";

/**
 * Деньги. Здесь и только здесь двигается баланс обработок и расходуется
 * бесплатная.
 *
 * Главное правило порядка: **списание идёт до обращения к провайдеру.**
 * Обратный порядок — сначала кадр, потом списание — даёт бесплатные кадры при
 * падении между шагами и не восстанавливается по логам.
 *
 * Второе правило: **возврат только при техническом сбое.** Провайдер отдал
 * ошибку, пустой ответ или молчал дольше таймаута — возвращаем. Кадр пришёл,
 * но не понравился — это не сбой, обработка списана. Решено на этапе скоупа.
 */

/** Чем списание закончилось. Отказ всегда называет причину: экраны у них разные. */
export type Charge =
  | { ok: true; cost: number; wasFree: boolean; balance: number }
  | { ok: false; reason: "empty" | "freeOut" };

/**
 * Снимает одну обработку.
 *
 * Бесплатная тратится первой: она обещана на входе и придержать её значит
 * взять деньги за то, что уже подарено.
 *
 * Порядок внутри бесплатной ветки важен. Право `free:<chatId>` берётся через
 * `SET NX` — из двух одновременных нажатий бесплатную получит ровно одно.
 * Суточный потолок берётся следом атомарным `INCR` с проверкой: между `GET`
 * и `SET` помещается второй процесс, и потолок в сто превращается в сто
 * тридцать. Не хватило места в потолке — право возвращается человеку целиком.
 */
export async function charge(chatId: number, style: StyleId): Promise<Charge> {
  if (!(await freeSpent(chatId))) {
    const free = await chargeFree(chatId, style);
    if (free !== null) return free;
  }

  const balance = await trySpend(chatId, FRAME_COST);
  if (balance === null) return { ok: false, reason: "empty" };

  await ledger.record(chatId, "spend", -FRAME_COST, style);
  await bump("frame_paid");
  return { ok: true, cost: FRAME_COST, wasFree: false, balance };
}

/**
 * Бесплатная ветка. `null` значит «бесплатной не досталось, иди в платную»:
 * право уже израсходовано или его перехватил параллельный процесс.
 */
async function chargeFree(chatId: number, style: StyleId): Promise<Charge | null> {
  if (!(await claimFree(chatId))) return null;

  const day = dayKey();
  if (!(await takeDailyFree(day, FREE_DAILY_CAP))) {
    // Потолок суток — страховка от того, что вирусный ролик за ночь выжжет
    // бюджет. Человек при этом ничего не теряет: право остаётся при нём.
    await releaseFree(chatId);
    await bump("free_capped");
    log.info("free.capped", { chatId, cap: FREE_DAILY_CAP });
    return { ok: false, reason: "freeOut" };
  }

  await ledger.record(chatId, "free", 0, style);
  await bump("frame_free");
  if (await markFreeUsed(chatId)) await attr.count(chatId, "free_users");
  return { ok: true, cost: 0, wasFree: true, balance: 0 };
}

/**
 * Возврат. Возвращается ровно то, что снято, а не текущая константа: цена
 * могла поменяться между списанием и провалом.
 *
 * Бесплатной возвращается право, а не баланс: подарок остаётся подарком.
 * Вместе с правом освобождается и место в суточном потолке — обработки,
 * которой не было, там быть не должно.
 */
export async function refund(
  chatId: number,
  cost: number,
  wasFree: boolean,
  reason: string
): Promise<void> {
  if (wasFree) {
    await releaseFree(chatId);
    await returnDailyFree(dayKey());
    await ledger.record(chatId, "back", 0, reason);
    await bump("free_refunded");
    return;
  }

  await credit(chatId, cost);
  await ledger.record(chatId, "back", cost, reason);
  await bump("frames_refunded", cost);
}
