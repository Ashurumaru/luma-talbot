/**
 * Самопроверка экономики. Гоняется без сети, без KV и без единого секрета.
 *
 * Здесь лестница пакетов из docs/scope.md §5.1 становится исполняемой: если
 * кто-то поправит цену пакета или ставку выплаты, проверка скажет, какое
 * правило сломалось, а не оставит это выручке.
 *
 *   npx tsx scripts/check-economy.ts
 */
import {
  FRAME_COST_USD,
  MAX_DISCOUNT,
  PACKS,
  RETRY_OVERHEAD,
  SINGLE_PRICE,
  STAR_PAYOUT_USD,
  STAR_PRICE_RUB,
  USD_RUB,
  discountOf,
  findPack,
  perFrame,
} from "../src/config";
import type { Pack } from "../src/config";

let failed = 0;
function check(ok: boolean, label: string): void {
  console.log(`${ok ? "  ok " : "FAIL "} ${label}`);
  if (!ok) failed++;
}

/** Сколько долларов реально доходит до владельца с одного пакета. */
function netto(pack: Pack): number {
  return pack.stars * STAR_PAYOUT_USD;
}

/** Себестоимость обработок в пакете с накидкой на брак. */
function cost(pack: Pack): number {
  return pack.frames * FRAME_COST_USD * RETRY_OVERHEAD;
}

// ── Лестница ─────────────────────────────────────────────────────────────────

console.log("Пакет     обработок   ⭐      ⭐/кадр   скидка   выручка   с/с      нетто    кратность\n");
for (const p of PACKS) {
  const rev = netto(p);
  const c = cost(p);
  console.log(
    `${p.id.padEnd(9)} ${String(p.frames).padStart(9)} ${String(p.stars).padStart(6)} ` +
      `${perFrame(p).toFixed(2).padStart(9)} ${(discountOf(p) * 100).toFixed(0).padStart(7)}% ` +
      `  $${rev.toFixed(3).padStart(6)}  $${c.toFixed(3)}  $${(rev - c).toFixed(3)}  ` +
      `×${(rev / c).toFixed(1)}`
  );
}
console.log("");

// ── Цена за обработку убывает монотонно ──────────────────────────────────────
/**
 * Это главное свойство лестницы: пакет побольше обязан быть выгоднее. Иначе
 * человек, посчитавший на калькуляторе, найдёт у нас арифметическую ошибку
 * раньше нас самих.
 */
for (let i = 1; i < PACKS.length; i++) {
  const prev = perFrame(PACKS[i - 1]);
  const cur = perFrame(PACKS[i]);
  check(
    cur < prev,
    `${PACKS[i].id}: ${cur.toFixed(2)} ⭐ за кадр дешевле, чем ${prev.toFixed(2)} у ${PACKS[i - 1].id}`
  );
  check(
    PACKS[i].frames > PACKS[i - 1].frames && PACKS[i].stars > PACKS[i - 1].stars,
    `${PACKS[i].id}: номинал больше предыдущего и по кадрам, и по звёздам`
  );
}
console.log("");

// ── Потолок скидки ───────────────────────────────────────────────────────────
/**
 * Скидка упирается в потолок ровно на верхнем пакете — так лестница и
 * задумана. Пакет на 25 идёт по 719 ⭐, а не по 649: при 649 скидка составила
 * бы 33% и пробила бы собственный потолок.
 */
const best = PACKS[PACKS.length - 1];
for (const p of PACKS) {
  check(
    discountOf(p) <= MAX_DISCOUNT + 1e-9,
    `${p.id}: скидка ${(discountOf(p) * 100).toFixed(0)}% не выше потолка ${MAX_DISCOUNT * 100}%`
  );
}
check(
  Math.abs(discountOf(best) - MAX_DISCOUNT) < 0.015,
  `потолок скидки приходится на верхний пакет (${(discountOf(best) * 100).toFixed(0)}%)`
);
check(discountOf(PACKS[0]) === 0, "разовая покупка идёт без скидки: от неё и считается лестница");
check(
  perFrame(PACKS[0]) === SINGLE_PRICE,
  `«обработка — ${SINGLE_PRICE} ⭐» это и есть разовый пакет`
);
console.log("");

// ── Маржа ────────────────────────────────────────────────────────────────────
/**
 * Маржа обязана быть кратной на всей лестнице, а не только на разовой покупке:
 * скидка безопасна ровно настолько, насколько верна оценка выплаты за звезду.
 * Запас в три раза значит, что ошибка в оценке на треть ничего не ломает.
 */
const MIN_MULTIPLE = 3;
for (const p of PACKS) {
  const multiple = netto(p) / cost(p);
  check(
    multiple >= MIN_MULTIPLE,
    `${p.id}: нетто выше себестоимости в ${multiple.toFixed(1)} раза (нужно ≥ ${MIN_MULTIPLE})`
  );
}

const worst = Math.min(...PACKS.map((p) => netto(p) / cost(p)));
check(
  worst === netto(best) / cost(best),
  "худшая кратность приходится на верхний пакет — самый щедрый, как и задумано"
);
console.log("");

// ── Запас по ставке выплаты ──────────────────────────────────────────────────
/**
 * При какой выплате за звезду верхний пакет перестанет отбивать себестоимость.
 * Ставка $0,013 подтверждена на живом выводе, но она не наша: Telegram и
 * Fragment могут её изменить, и знать запас надо заранее.
 */
const breakEven = cost(best) / best.stars;
console.log(
  `Верхний пакет выходит в ноль при выплате $${breakEven.toFixed(5)} за звезду ` +
    `(сейчас $${STAR_PAYOUT_USD}, запас ×${(STAR_PAYOUT_USD / breakEven).toFixed(1)})\n`
);
check(STAR_PAYOUT_USD / breakEven >= MIN_MULTIPLE, "запас по ставке выплаты не меньше кратности");

// ── Целостность реестра ──────────────────────────────────────────────────────
/**
 * `id` пакета едет в `callback_data` и в `payload` счёта. Кириллица там заняла
 * бы два байта на символ, а повтор id означал бы две кнопки с одним адресом.
 */
const seen = new Set<string>();
for (const p of PACKS) {
  check(/^[a-z0-9]+$/.test(p.id), `${p.id}: id пакета — латиница и цифры`);
  check(!seen.has(p.id), `${p.id}: id пакета не повторяется`);
  seen.add(p.id);
  check(findPack(p.id) === p, `${p.id}: находится по id — иначе счёт не собрать`);
  check(Number.isInteger(p.stars) && p.stars > 0, `${p.id}: цена в звёздах — целое число`);
  check(Number.isInteger(p.frames) && p.frames > 0, `${p.id}: номинал в обработках — целое`);
}
check(findPack("нет-такого") === undefined, "мусор в payload не превращается в пакет");
console.log("");

// ── Прикидки ─────────────────────────────────────────────────────────────────
/**
 * Числа для рекламных материалов. В них пишется «от 39 ⭐», а не рублёвый
 * эквивалент: человек придёт с одной цифрой в голове и увидит другую.
 */
console.log(
  `Разовая: ${SINGLE_PRICE} ⭐ ≈ ${Math.round(SINGLE_PRICE * STAR_PRICE_RUB)} ₽ для человека, ` +
    `$${(SINGLE_PRICE * STAR_PAYOUT_USD).toFixed(3)} нам\n` +
    `Верхний: ${best.stars} ⭐ ≈ ${Math.round(best.stars * STAR_PRICE_RUB)} ₽ для человека, ` +
    `$${netto(best).toFixed(2)} нам, ` +
    `${Math.round(netto(best) * USD_RUB)} ₽ по прикидочному курсу\n`
);

console.log(failed === 0 ? "Экономика сходится." : `Провалено проверок: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
