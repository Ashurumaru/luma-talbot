/**
 * Печатает все экраны в обеих локалях и проверяет их по Definition of Done
 * из CLAUDE.md. Гоняется без сети, без KV и без поднятого бота: экран —
 * чистая функция от состояния.
 *
 * Линтера в проекте нет, его роль выполняет этот скрипт.
 *
 *   npm run screens
 */
import "./preview-env";

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { InlineKeyboard } from "grammy";
import type { InlineKeyboardButton } from "grammy/types";
import {
  FAIL_START,
  FAIL_TIMEOUT,
  GRANT_AMOUNTS,
  GRANT_REASONS,
  LEDGER_KEEP,
  PACKS,
  SINGLE_PRICE,
  TAKE_REASON,
} from "../src/config";
import * as admin from "../src/admin-screens";
import type { ErrorNote, Fail, Op } from "../src/ledger";
import type { Dash, Health, SourceRow } from "../src/stats";
import type { Person } from "../src/store";
import { LOCALES, missingKeys, tr } from "../src/i18n";
import type { Locale } from "../src/i18n";
import { PRESETS, STYLE_ORDER } from "../src/presets";
import * as screens from "../src/screens";
import type { Screen } from "../src/screens";
import { ACB, CB, stars, starsTight, styleName } from "../src/ui";

let failed = 0;
function check(ok: boolean, label: string): void {
  if (!ok) {
    failed++;
    console.log(`   FAIL  ${label}`);
  }
}

// ── Что печатаем ─────────────────────────────────────────────────────────────

interface Item {
  id: string;
  title: string;
  /** Корневой экран: «Назад» на нём быть не должно. */
  root?: boolean;
  /** Главное действие — не кнопка, а фотография, которую человек сейчас пришлёт. */
  input?: boolean;
  /** Экран воронки: на нём обязан стоять ключевой факт про деньги. */
  funnel?: boolean;
  screen(locale: Locale): Screen;
}

const FREE = { balance: 0, freeLeft: true };
const PAID = { balance: 3, freeLeft: false };
const EMPTY = { balance: 0, freeLeft: false };

const ALL: Item[] = [
  {
    id: "lang",
    title: "Ворота 1: язык",
    root: true,
    input: true,
    screen: (locale) => screens.lang({ locale, prefer: "ru" }),
  },
  {
    id: "gate",
    title: "Ворота 2: подписка",
    root: true,
    screen: (locale) => screens.gate({ locale }),
  },
  {
    id: "terms",
    title: "Ворота 3: документы и 18+",
    root: true,
    screen: (locale) => screens.terms({ locale }),
  },
  {
    id: "welcome",
    title: "Приветствие: единственное сообщение после ворот",
    root: true,
    funnel: true,
    screen: (locale) => screens.welcome({ locale, ...FREE, name: "Слава" }),
  },
  {
    id: "home",
    title: "Вход: бесплатная на месте, фото нет",
    root: true,
    funnel: true,
    screen: (locale) => screens.home({ locale, ...FREE, name: "Слава", hasPhoto: false, shot: false }),
  },
  {
    id: "home.photo",
    title: "Вход: фото принято, до кадра одно нажатие",
    root: true,
    funnel: true,
    screen: (locale) =>
      screens.home({
        locale,
        ...PAID,
        name: "Слава",
        hasPhoto: true,
        shot: false,
        notice: tr(locale).t("notice.photoTaken"),
      }),
  },
  {
    id: "home.empty",
    title: "Вход после кадра: обработки кончились, имени уже нет",
    root: true,
    funnel: true,
    screen: (locale) => screens.home({ locale, ...EMPTY, name: "Слава", hasPhoto: true, shot: true }),
  },
  {
    id: "styles.browse",
    title: "Галерея: фото ещё нет",
    input: true,
    funnel: true,
    screen: (locale) => screens.styles({ locale, ...FREE, hasPhoto: false }),
  },
  {
    id: "styles.pick",
    title: "Галерея: фото есть, шесть кнопок запуска",
    funnel: true,
    screen: (locale) => screens.styles({ locale, ...PAID, hasPhoto: true }),
  },
  {
    id: "style.browse",
    title: "Карточка стиля: смотрим до/после",
    input: true,
    funnel: true,
    screen: (locale) => screens.style({ locale, ...FREE, style: "flash", hasPhoto: false }),
  },
  {
    id: "style.pick",
    title: "Карточка стиля: можно снимать",
    funnel: true,
    screen: (locale) => screens.style({ locale, ...PAID, style: "editorial", hasPhoto: true }),
  },
  {
    id: "busy.free",
    title: "Идёт бесплатная обработка",
    funnel: true,
    screen: (locale) => screens.busy({ locale, style: "flash", balance: 0, wasFree: true }),
  },
  {
    id: "busy.paid",
    title: "Идёт платная обработка",
    funnel: true,
    screen: (locale) => screens.busy({ locale, style: "golden", balance: 2, wasFree: false }),
  },
  {
    id: "topup",
    title: "Пакеты",
    funnel: true,
    screen: (locale) => screens.topup({ locale, ...EMPTY, from: "styles" }),
  },
  {
    id: "topup.free",
    title: "Пакеты: бесплатная ещё не потрачена",
    funnel: true,
    screen: (locale) => screens.topup({ locale, ...FREE, from: "home" }),
  },
  {
    id: "help",
    title: "Как это работает",
    funnel: true,
    screen: (locale) => screens.help({ locale, ...PAID }),
  },
  {
    id: "delete",
    title: "Удаление: баланс сгорит",
    screen: (locale) => screens.deleteConfirm({ locale, balance: 3 }),
  },
  {
    id: "delete.empty",
    title: "Удаление: терять нечего",
    screen: (locale) => screens.deleteConfirm({ locale, balance: 0 }),
  },
];

// ── Админка ──────────────────────────────────────────────────────────────────
/**
 * Служебные экраны проверяются теми же правилами, что и продуктовые: лимит
 * в восемь кнопок, тридцать символов на лейбл и живой адрес за каждой кнопкой
 * ломаются одинаково, а чинить их в админке некому — туда никто не жалуется.
 *
 * Данные выдуманные, но по форме те же, что приходят из KV.
 */
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 7, 31, 12, 0);

const SLAVA: Person = {
  chatId: 483920112,
  locale: "ru",
  balance: 4,
  status: "paid",
  name: "Слава",
  username: "slavafan",
  src: "rl_flash",
  topupFrom: "styles",
  fails: 1,
  createdAt: NOW - 96 * HOUR,
  lastSeenAt: NOW - HOUR,
};

/** Без юзернейма и без имени: половина людей приходит именно такой. */
const ANON: Person = {
  chatId: 700100200,
  locale: "en",
  balance: 0,
  status: "started",
  name: "",
  username: "",
  src: "",
  topupFrom: "",
  fails: 0,
  createdAt: NOW - 3 * HOUR,
  lastSeenAt: NOW - 3 * HOUR,
};

const DASH: Dash = {
  people: { start: 128, lang: 121, sub: 84, terms: 80, photo: 64, gen: 41, paid: 8 },
  money: { stars: 4200, netto: 54.6, rub: 4641, cost: 12.3, sold: 155, spent: 96, refunded: 7 },
  frames: { done: 288, failed: 12, freeToday: 37, freeCap: 100 },
  today: { start: 12, gen: 34, paid: 3, stars: 940 },
};

const OPS: Op[] = [
  { at: NOW - 3 * HOUR, delta: 0, kind: "free", ref: "flash" },
  { at: NOW - 2 * HOUR, delta: 10, kind: "buy", ref: "p10" },
  { at: NOW - 2 * HOUR + 60000, delta: -1, kind: "spend", ref: "editorial" },
  { at: NOW - HOUR, delta: 1, kind: "back", ref: FAIL_TIMEOUT },
  { at: NOW - HOUR + 60000, delta: 3, kind: "grant", ref: "bonus", by: 1 },
  { at: NOW - 30 * 60000, delta: -1, kind: "take", ref: "fix", by: 1 },
];

const FAILS: Fail[] = [
  {
    at: NOW - HOUR,
    chatId: SLAVA.chatId,
    style: "flash",
    cost: 1,
    wasFree: false,
    reason: FAIL_TIMEOUT,
    back: true,
  },
  {
    at: NOW - 5 * HOUR,
    chatId: ANON.chatId,
    style: null,
    cost: 0,
    wasFree: true,
    reason: FAIL_START,
    back: false,
  },
];

const HEALTH: Health = {
  queue: { size: 3, oldestMs: 7 * 60 * 1000 },
  speed: { frameMs: 42_000, kieMs: 1_200 },
  errors: { kie: 12, kieToday: 2, slow: 1, busy: 0, sub: 4 },
  today: { gen: 34, done: 31, failed: 3 },
};

const ERRORS: ErrorNote[] = [
  {
    at: NOW - 20 * 60000,
    rid: "a3f9d1",
    where: "kie.failed",
    detail: "kie /api/v1/jobs/createTask: 422 model name not supported",
    chatId: SLAVA.chatId,
  },
  {
    at: NOW - 3 * HOUR,
    rid: "7c1e04",
    where: "telegram.error",
    detail: "GrammyError: Bad Request: message to edit not found",
    chatId: ANON.chatId,
  },
];

const SOURCES: SourceRow[] = [
  { src: "rl_flash", came: 64, photo: 40, free: 31, paid: 6 },
  { src: "th01", came: 41, photo: 12, free: 9, paid: 0 },
  { src: "direct", came: 23, photo: 12, free: 8, paid: 2 },
];

ALL.push(
  {
    id: "admin",
    title: "Админка: дашборд",
    screen: (locale) =>
      admin.dashboard({ T: tr(locale), dash: DASH, users: 128, fails: 12 }),
  },
  {
    id: "admin.calm",
    title: "Админка: сбоев нет",
    screen: (locale) =>
      admin.dashboard({
        T: tr(locale),
        dash: { ...DASH, frames: { ...DASH.frames, failed: 0 } },
        users: 128,
        fails: 0,
      }),
  },
  {
    id: "admin.health",
    title: "Здоровье: очередь растёт, провайдер сыплется",
    screen: (locale) =>
      admin.health({ T: tr(locale), health: HEALTH, errors: ERRORS, fails: 12 }),
  },
  {
    id: "admin.health.calm",
    title: "Здоровье: всё тихо",
    screen: (locale) =>
      admin.health({
        T: tr(locale),
        health: {
          queue: { size: 0, oldestMs: 0 },
          speed: { frameMs: 0, kieMs: 0 },
          errors: { kie: 0, kieToday: 0, slow: 0, busy: 0, sub: 0 },
          today: { gen: 0, done: 0, failed: 0 },
        },
        errors: [],
        fails: 0,
      }),
  },
  {
    id: "admin.srcs",
    title: "Источники: какой ролик приводит покупателей",
    screen: (locale) => admin.sources({ T: tr(locale), rows: SOURCES }),
  },
  {
    id: "admin.srcs.empty",
    title: "Источники: меток ещё нет",
    screen: (locale) => admin.sources({ T: tr(locale), rows: [] }),
  },
  {
    id: "admin.fails",
    title: "Лог сбоев",
    screen: (locale) =>
      admin.fails({
        T: tr(locale),
        rows: [
          { fail: FAILS[0], person: SLAVA },
          { fail: FAILS[1], person: ANON },
        ],
        people: [SLAVA, ANON],
        total: 12,
      }),
  },
  {
    id: "admin.fails.empty",
    title: "Лог сбоев: пусто",
    screen: (locale) => admin.fails({ T: tr(locale), rows: [], people: [], total: 0 }),
  },
  {
    id: "admin.users",
    title: "Последние люди",
    screen: (locale) =>
      admin.users({ T: tr(locale), rows: [SLAVA, ANON], people: [SLAVA, ANON], total: 128 }),
  },
  {
    id: "admin.find",
    title: "Поиск человека",
    input: true,
    screen: (locale) => admin.find({ T: tr(locale) }),
  },
  {
    id: "admin.card",
    title: "Карточка: сбой уже возмещён ботом",
    screen: (locale) =>
      admin.card({
        T: tr(locale),
        person: SLAVA,
        ops: OPS,
        opsTotal: LEDGER_KEEP,
        fails: [FAILS[0]],
        freeSpent: true,
        hasPhoto: true,
        owed: 1,
        owedReturned: true,
        backTo: ACB.fails,
      }),
  },
  {
    id: "admin.card.owed",
    title: "Карточка: обработка человеку не вернулась",
    screen: (locale) =>
      admin.card({
        T: tr(locale),
        person: ANON,
        ops: [],
        opsTotal: 0,
        fails: [FAILS[1]],
        freeSpent: true,
        hasPhoto: false,
        owed: 1,
        owedReturned: false,
        backTo: ACB.users,
      }),
  },
  {
    id: "admin.reason",
    title: "За что начисляем",
    screen: (locale) =>
      admin.reason({ T: tr(locale), person: SLAVA, reasons: GRANT_REASONS }),
  },
  {
    id: "admin.amount",
    title: "Сколько начислить",
    screen: (locale) =>
      admin.amount({
        T: tr(locale),
        person: SLAVA,
        reason: "fail",
        amounts: GRANT_AMOUNTS,
      }),
  },
  {
    id: "admin.amount.take",
    title: "Сколько списать",
    screen: (locale) =>
      admin.amount({
        T: tr(locale),
        person: SLAVA,
        reason: TAKE_REASON,
        amounts: GRANT_AMOUNTS,
      }),
  }
);

// ── Проверки ─────────────────────────────────────────────────────────────────

const STYLED = new Set(["primary", "success", "danger"]);
/** Разметка, которую Telegram не рендерит: человек увидит сами символы. */
const MARKDOWN = /^\s*(#{1,6}\s|[-*]\s|---\s*$)|\*\*/m;
const ALLOWED_TAGS = /^(b|i|u|s|a|code|pre|blockquote|tg-spoiler)$/;

/** Все живые адреса роутера. Кнопка, которая никуда не ведёт, — мёртвая кнопка. */
const ROUTES: (string | RegExp)[] = [
  CB.subcheck,
  CB.accept,
  CB.home,
  CB.styles,
  CB.help,
  CB.again,
  CB.newphoto,
  CB.deleteGo,
  CB.LANG_RE,
  CB.STYLE_RE,
  CB.TOPUP_RE,
  CB.RUN_RE,
  CB.BUY_RE,
  ACB.home,
  ACB.health,
  ACB.srcs,
  ACB.fails,
  ACB.users,
  ACB.find,
  ACB.CARD_RE,
  ACB.PHOTO_RE,
  ACB.REASON_RE,
  ACB.AMOUNT_RE,
  ACB.CUSTOM_RE,
  ACB.APPLY_RE,
];

function routed(data: string): boolean {
  return ROUTES.some((r) => (typeof r === "string" ? r === data : r.test(data)));
}

function rows(kb?: InlineKeyboard): InlineKeyboardButton[][] {
  return kb ? kb.inline_keyboard : [];
}

/**
 * Лимит текста зависит от типа сообщения: у медийного экрана текст живёт
 * в `caption`, а там 1024, а не 4096. Ошибиться тут — значит уронить экран
 * ровно на длинной локали.
 */
function limitOf(screen: Screen): number {
  return screen.photo ? 1024 : 4096;
}

function audit(item: Item, locale: Locale, screen: Screen): void {
  const id = `${item.id}/${locale}`;
  const kb = rows(screen.reply_markup);
  const buttons = kb.flat();
  const lines = screen.text.split("\n").filter((l) => l.trim() !== "");
  const last = lines[lines.length - 1] ?? "";
  const limit = limitOf(screen);
  const T = tr(locale);

  check(
    screen.text.length <= limit,
    `${id}: текст ${screen.text.length} символов, лимит ${limit}`
  );
  check(!MARKDOWN.test(screen.text), `${id}: в тексте markdown, Telegram его не рендерит`);

  for (const tag of screen.text.matchAll(/<\/?([a-z-]+)[^>]*>/g)) {
    check(ALLOWED_TAGS.test(tag[1]), `${id}: тег <${tag[1]}> вне списка Telegram HTML`);
  }

  // Продуктовое табу: бот подаётся как фотограф, а не как нейронка.
  for (const word of ["нейросет", "нейронк", "искусственн", "генерац", "промпт", "AI ", " ИИ"]) {
    check(
      !screen.text.toLowerCase().includes(word.toLowerCase()),
      `${id}: в тексте слово «${word.trim()}» — продукт подаётся как фотограф`
    );
  }

  // Мостик ⌄ остался там, где текст прямо велит нажать кнопку: в галерее
  // и на карточке стиля. Обязательным он не был никогда — «Выбирай кнопку
  // ниже» под каждым экраном не сообщает ничего и только съедает строку.
  // Единственное, что тут проверяется: стрелка не показывает в пустоту.
  if (buttons.length === 0) {
    check(!last.endsWith("⌄"), `${id}: мостик ⌄ есть, а клавиатуры нет`);
    return;
  }

  check(buttons.length <= 8, `${id}: кнопок ${buttons.length}, максимум 8`);
  // Пустой ряд получается сам собой там, где длина списка заранее неизвестна,
  // и на глаз он выглядит просто как лишний зазор между кнопками.
  check(
    kb.every((r) => r.length > 0),
    `${id}: в клавиатуре пустой ряд`
  );

  let primary = 0;
  let styled = 0;
  const seen = new Set<string>();
  for (const b of buttons) {
    check(b.text.length <= 30, `${id}: кнопка «${b.text}» — ${b.text.length} символов, лимит 30`);
    if (b.style === "primary") primary++;
    if (b.style && STYLED.has(b.style)) styled++;

    const data = (b as InlineKeyboardButton.CallbackButton).callback_data;
    if (data === undefined) continue;
    check(/^[\x21-\x7e]+$/.test(data), `${id}: callback_data «${data}» не латиница`);
    check(
      Buffer.byteLength(data, "utf8") <= 64,
      `${id}: callback_data «${data}» — ${Buffer.byteLength(data, "utf8")} байт, лимит 64`
    );
    check(routed(data), `${id}: кнопка «${b.text}» шлёт «${data}», а роутер такого не знает`);
    check(!seen.has(data), `${id}: две кнопки с одним callback_data «${data}»`);
    seen.add(data);
  }
  check(primary <= 2, `${id}: ${primary} синих кнопки, иерархия схлопывается`);
  // На экранах ввода главное действие — фотография, а не кнопка: красить нечего.
  if (!item.input) {
    check(styled >= 1, `${id}: ни одного главного действия — нет ни primary, ни success`);
  } else {
    check(styled === 0, `${id}: цветная кнопка спорит с полем ввода за главное действие`);
  }

  const backs = buttons.filter((b) => b.text === T.t("button.back"));
  if (item.root) {
    check(backs.length === 0, `${id}: на корневом экране не должно быть «Назад»`);
  } else {
    const tail = kb[kb.length - 1];
    check(
      backs.length === 1 && tail.length === 1 && tail[0].text === T.t("button.back"),
      `${id}: «Назад» должен быть один и отдельным рядом в самом низу`
    );
    check(buttons.length > 1, `${id}: экран с одной только кнопкой «Назад» — тупик`);
  }

  // Ключевой факт про деньги повторяется на каждом экране воронки: человек
  // не должен помнить, сколько у него осталось и что первая бесплатно.
  if (item.funnel) {
    const money =
      screen.text.includes(T.t("common.free")) ||
      screen.text.includes(T.t("common.left", { frames: "" }).replace(/\s*\{?\w*\}?\s*/, "").trim()) ||
      screen.text.includes("⭐") ||
      /\d/.test(screen.text);
    check(money, `${id}: экран воронки без цены и без остатка`);
  }
}

// ── Печать ───────────────────────────────────────────────────────────────────

const STYLE_MARK: Record<string, string> = { primary: "◆", success: "●", danger: "▲" };

for (const locale of LOCALES) {
  console.log(`\n${"═".repeat(76)}\n  ЛОКАЛЬ ${locale.toUpperCase()}\n${"═".repeat(76)}`);

  for (const item of ALL) {
    const screen = item.screen(locale);
    const head = `── ${item.title} · ${item.id} `;
    console.log(`\n${head}${"─".repeat(Math.max(0, 74 - head.length))}`);
    if (screen.photo) console.log("  [медийный экран, текст в caption]");
    console.log(screen.text);
    for (const row of rows(screen.reply_markup)) {
      console.log(
        "  " + row.map((b) => `[ ${STYLE_MARK[b.style ?? ""] ?? "·"} ${b.text} ]`).join(" ")
      );
    }
    audit(item, locale, screen);
  }
}

// ── Сквозные проверки ────────────────────────────────────────────────────────

for (const locale of LOCALES) {
  const T = tr(locale);

  // Все шесть стилей видны и названы: сетка собирается из реестра, а не руками.
  const grid = screens.styles({ locale, balance: 0, freeLeft: true, hasPhoto: true });
  const seen = [grid.text, ...rows(grid.reply_markup).flat().map((b) => b.text)].join("\n");
  for (const id of STYLE_ORDER) {
    check(seen.includes(styleName(T, id)), `styles/${locale}: стиль ${id} не попал на экран`);
    check(seen.includes(PRESETS[id].icon), `styles/${locale}: иконка ${id} не попала на экран`);
  }

  // Стоимость видна ДО нажатия: цена каждого пакета стоит на его кнопке.
  const topup = screens.topup({ locale, balance: 0, freeLeft: false, from: "home" });
  const packRows = rows(topup.reply_markup);
  check(
    packRows.length === PACKS.length + 1,
    `topup/${locale}: пакетов ${packRows.length - 1}, а в конфиге ${PACKS.length}`
  );
  for (const pack of PACKS) {
    const label = packRows.flat().find((b) => (b as any).callback_data === CB.buy(pack.id));
    check(Boolean(label), `topup/${locale}: у пакета ${pack.id} нет кнопки`);
    check(
      Boolean(label && label.text.includes(starsTight(T, pack.stars))),
      `topup/${locale}: цена пакета ${pack.id} не видна до нажатия`
    );
  }
  check(
    topup.text.includes(stars(T, SINGLE_PRICE)),
    `topup/${locale}: разовая цена не показана`
  );

  // Каждая карточка стиля рисуется и не упирается в лимит подписи.
  for (const id of STYLE_ORDER) {
    const card = screens.style({ locale, balance: 1, freeLeft: false, style: id, hasPhoto: true });
    check(
      card.text.length <= 1024,
      `style.${id}/${locale}: подпись ${card.text.length} символов, лимит 1024`
    );
    // «Следующий стиль» замыкает круг: галерея не кончается тупиком на шестом.
    const next = rows(card.reply_markup)
      .flat()
      .find((b) => String((b as any).callback_data ?? "").startsWith("nav:style:"));
    check(Boolean(next), `style.${id}/${locale}: нет перехода к следующему стилю`);
  }
}

// ── Тосты и разовые строки ───────────────────────────────────────────────────

for (const locale of LOCALES) {
  const T = tr(locale);
  console.log(`\n── Тосты · ${locale} ${"─".repeat(58)}`);
  for (const key of ["error", "outdated", "newphoto", "needPhoto", "subMissing", "freeOut", "busy"]) {
    console.log(`  ${T.t(`toast.${key}`)}`);
  }
  console.log(`  ${T.t("toast.invoice", { price: "299 ⭐" })}`);

  console.log(`\n── Меню команд · ${locale} ${"─".repeat(53)}`);
  for (const key of ["start", "styles", "topup", "help", "delete", "admin"]) {
    console.log(`  /${key} — ${T.t(`command.${key}`)}`);
  }
}

/**
 * Ключи, собранные из переменных: названия и описания стилей. Циклами их
 * не обойти нигде, кроме этого места, — а без обхода отсутствующая строка
 * всплыла бы прямо у человека на экране.
 */
for (const locale of LOCALES) {
  const T = tr(locale);
  for (const id of STYLE_ORDER) {
    for (const part of ["name", "pick", "about"]) T.t(`style.${id}.${part}`);
  }
  for (const reason of [...GRANT_REASONS, TAKE_REASON]) {
    for (const part of ["icon", "name", "about", "user"]) T.t(`admin.reason.${reason}.${part}`);
  }
  for (const status of ["started", "onboarded", "shot", "paid"]) T.t(`admin.status.${status}`);
  T.t("admin.fails.returned");
  T.t("admin.fails.owed");
  T.t("admin.grant.message");
  for (const key of ["frame", "frameAcc", "task", "newcomer", "payment", "second", "minute", "hour", "time"]) {
    T.plural(`unit.${key}`, 1);
    T.plural(`unit.${key}`, 3);
    T.plural(`unit.${key}`, 5);
  }
}

/**
 * Тосты и разовые строки живут в роутере, и промах по ключу вылезал бы только
 * в тот момент, когда человек уже упёрся в ошибку. Поэтому все статические
 * `T.t("...")` из исходников трогаются здесь, и в обеих локалях: строка может
 * быть в `ru` и не быть в `en` — это ровно тот случай, который надо ловить.
 */
const sources = [
  ...readdirSync("src")
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join("src", f)),
  join("scripts", "set-webhook.ts"),
];
let touched = 0;
for (const file of sources) {
  const body = readFileSync(file, "utf8");
  for (const m of body.matchAll(/\bT\.t\(\s*"([^"]+)"/g)) {
    for (const locale of LOCALES) tr(locale).t(m[1]);
    touched++;
  }
  for (const m of body.matchAll(/\bT\.plural\(\s*"([^"]+)"/g)) {
    for (const locale of LOCALES) tr(locale).plural(m[1], 1);
    touched++;
  }
}
console.log(`\nТронуто статических ключей локали: ${touched} × ${LOCALES.length} локали`);

// ── Локали не расходятся ─────────────────────────────────────────────────────
/**
 * Ключи в двух файлах обязаны совпадать до одного. Отсутствующий ключ ловится
 * выше — но только у тех строк, до которых дошёл прогон. Дерево сравнивается
 * целиком, потому что строка, добавленная в `ru` и забытая в `en`, всплывает
 * не на прогоне, а у англоязычного человека посреди оплаты.
 *
 * Формы множественного числа исключены из сравнения намеренно: в русском их
 * четыре, в английском две, и требовать совпадения тут значило бы требовать
 * от английского несуществующих форм.
 */
const PLURAL_FORMS = new Set(["one", "few", "many", "other", "two", "zero"]);

function keyTree(node: unknown, prefix = ""): string[] {
  if (node === null || typeof node !== "object") return [prefix];
  const entries = Object.entries(node as Record<string, unknown>);
  // Таблица склонений — лист, а не ветка: её формы у каждого языка свои.
  if (entries.length > 0 && entries.every(([name]) => PLURAL_FORMS.has(name))) {
    return [`${prefix} (формы)`];
  }
  return entries.flatMap(([name, value]) =>
    keyTree(value, prefix ? `${prefix}.${name}` : name)
  );
}

const trees = LOCALES.map((locale) => ({
  locale,
  keys: new Set(
    keyTree(JSON.parse(readFileSync(join("locales", `${locale}.json`), "utf8")))
  ),
}));

for (const a of trees) {
  for (const b of trees) {
    if (a === b) continue;
    for (const key of a.keys) {
      check(b.keys.has(key), `${b.locale}: нет ключа «${key}», а в ${a.locale} он есть`);
    }
  }
}
console.log(`Ключей в каждой локали: ${trees[0].keys.size}`);

/**
 * Самая длинная локаль решает всё. Лимит в тридцать символов на кнопку
 * проверяется у каждой отдельно выше, а здесь видно, где запас тоньше всего:
 * следующая правка текста упрётся именно туда.
 */
let tightest = { where: "", room: 99 };
for (const locale of LOCALES) {
  for (const item of ALL) {
    for (const row of rows(item.screen(locale).reply_markup)) {
      for (const b of row) {
        const room = 30 - b.text.length;
        if (room < tightest.room) tightest = { where: `${locale}: «${b.text}»`, room };
      }
    }
  }
}
console.log(`Самая длинная кнопка — ${tightest.where}, запас ${tightest.room} символов`);

// Отсутствующий ключ не фолбэчится молча: прогон экранов на нём падает.
check(missingKeys.size === 0, `нет строк: ${[...missingKeys].join(", ")}`);

console.log(
  failed === 0
    ? "\n◆ синяя · ● зелёная · ▲ красная · · без стиля\nВсе экраны прошли Definition of Done."
    : `\nПровалено проверок: ${failed}`
);
process.exit(failed === 0 ? 0 : 1);
