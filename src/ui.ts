import { InlineKeyboard } from "grammy";
import {
  CHANNEL_URL,
  CURRENCY_EMOJI,
  GRANT_REASONS,
  GrantReason,
  PACKS,
  Pack,
  SINGLE_PRICE,
  SUPPORT_URL,
  TAKE_REASON,
  discountOf,
  perFrame,
} from "./config";
import type { Tr } from "./i18n";
import { PRESETS, STYLE_ORDER, StyleId, isStyleId } from "./presets";

/**
 * Валюта в строках, схема `callback_data` и клавиатуры.
 *
 * Всё, что тут собирается, собирается из таблиц `config.ts` и `presets.ts`.
 * Руками список стилей или пакетов не дублируется нигде: разъехаться им
 * тогда просто негде.
 */

// ── Валюта и числа ───────────────────────────────────────────────────────────

/** «2 739 ⭐» — цена всегда в звёздах. В тексте, где место есть. */
export function stars(T: Tr, n: number): string {
  return `${T.num(n)} ${CURRENCY_EMOJI}`;
}

/**
 * То же без разрядного пробела: «2739 ⭐». Только для кнопок.
 *
 * Лейбл лимитирован тридцатью символами по самой длинной локали, и разрядный
 * пробел съедает один из них ни за что: в столбце одинаковых по форме чисел
 * группировка ничего не проясняет, а перенос строки на узком экране ломает ряд.
 */
export function starsTight(T: Tr, n: number): string {
  return `${T.num(n).replace(/[\s  ]/g, "")} ${CURRENCY_EMOJI}`;
}

/** «3 обработки» — баланс всегда в обработках. Человек думает кадрами. */
export function frames(T: Tr, n: number): string {
  return T.plural("unit.frame", n);
}

/**
 * «списал 1 обработку», «добавил 5 обработок» — там, где глагол требует
 * винительного падежа.
 *
 * Отдельная форма, а не подстановка именительного: «Списал 1 обработка»
 * читается как машинный перевод, и первое, о чём подумает человек, — что
 * с деньгами тут так же небрежно. В английском обе формы совпадают, и это
 * ровно та причина, по которой падеж живёт в локали, а не в коде.
 */
export function framesAcc(T: Tr, n: number): string {
  return T.plural("unit.frameAcc", n);
}

export function tasks(T: Tr, n: number): string {
  return T.plural("unit.task", n);
}

/**
 * «29.9 ⭐ за кадр» — дробная цена пакета. Округляется до десятых: сотые доли
 * звезды человеку ничего не говорят, а «28.76» на кнопке ломает ряд.
 */
export function perFrameStars(T: Tr, pack: Pack): string {
  return `${T.num(Math.round(perFrame(pack) * 10) / 10)} ${CURRENCY_EMOJI}`;
}

/** «−23%». Ноль скидки не показывается вовсе: «−0%» читается как насмешка. */
export function discount(T: Tr, pack: Pack): string {
  return `−${T.num(Math.round(discountOf(pack) * 100))}%`;
}

/**
 * «42 секунды», «7 минут», «3 часа». Только для админки: человеку длительности
 * нигде не показывают.
 *
 * Единица выбирается по величине, а не пишется в вызове: время кадра меряется
 * секундами, возраст зависшей очереди — часами, и один и тот же экран обязан
 * прочитаться в обоих случаях.
 */
export function dur(T: Tr, ms: number): string {
  if (ms <= 0) return T.t("common.none");
  if (ms < 60_000) return T.plural("unit.second", Math.max(1, Math.round(ms / 1000)));
  if (ms < 60 * 60_000) return T.plural("unit.minute", Math.round(ms / 60_000));
  return T.plural("unit.hour", Math.round(ms / (60 * 60_000)));
}

export function styleName(T: Tr, id: StyleId): string {
  return T.t(`style.${id}.name`);
}

// ── Сквозные строки ──────────────────────────────────────────────────────────
/**
 * Ключевой факт повторяется на каждом экране воронки: человек не должен помнить,
 * сколько у него осталось и что первая бесплатно.
 */

/**
 * Одна строка про деньги на все экраны воронки. Три состояния, и все три —
 * ответ на один и тот же вопрос «сколько это мне стоит прямо сейчас»:
 * бесплатная на месте, обработки есть, обработок нет.
 *
 * Оффер дублируется до самой траты, а не только на входе: человек приходит
 * из ролика и до экрана оплаты может не дойти вовсе.
 */
export function factLine(T: Tr, balance: number, freeLeft: boolean, short = false): string {
  if (freeLeft) return T.t("common.free");
  if (balance > 0) return T.t("common.left", { frames: frames(T, balance) });
  // На экране пакетов цена стоит и в подзаголовке, и на каждой кнопке:
  // повторять её третий раз значит писать одно и то же три раза подряд.
  return short ? T.t("common.out") : T.t("common.empty", { price: stars(T, SINGLE_PRICE) });
}

// ── callback_data ────────────────────────────────────────────────────────────
/**
 * Схема «домен:действие:параметр», латиница и цифры. Кириллица заняла бы два
 * байта на символ, а лимит — 64. Самый длинный адрес продукта —
 * `nav:topup:editorial` (19 байт).
 *
 * Общего `nav:back` нет: «Назад» несёт адрес места назначения.
 *
 * Единственное исключение из правила «в callback только то, чего нет
 * в сессии» — источник пополнения: из адреса экрана он не виден, а вернуть
 * человека надо туда, откуда он ушёл платить. Второе исключение живёт
 * в админке, там про деньги.
 */

/** Экраны, с которых можно уйти в пополнение и куда «Назад» обязано вернуть. */
export type Origin = "home" | "styles" | StyleId;

const ORIGINS: string[] = ["home", "styles", ...STYLE_ORDER];

export function isOrigin(v: unknown): v is Origin {
  return typeof v === "string" && ORIGINS.includes(v);
}

const ids = (list: readonly string[]) => `(${list.join("|")})`;

export const CB = {
  lang: (locale: string) => `onb:lang:${locale}`,
  subcheck: "onb:subcheck",
  accept: "onb:accept",

  home: "nav:home",
  styles: "nav:styles",
  style: (id: StyleId) => `nav:style:${id}`,
  topup: (from: Origin) => `nav:topup:${from}`,
  help: "nav:help",

  run: (id: StyleId) => `gen:run:${id}`,
  again: "gen:again",
  newphoto: "gen:newphoto",

  buy: (packId: string) => `buy:${packId}`,

  /** Подтверждение удаления. Кнопкой сюда не попасть — только командой /delete. */
  deleteGo: "del:go",

  LANG_RE: /^onb:lang:(ru|en)$/,
  STYLE_RE: new RegExp(`^nav:style:${ids(STYLE_ORDER)}$`),
  TOPUP_RE: new RegExp(`^nav:topup:${ids(ORIGINS)}$`),
  RUN_RE: new RegExp(`^gen:run:${ids(STYLE_ORDER)}$`),
  BUY_RE: new RegExp(`^buy:${ids(PACKS.map((p) => p.id))}$`),
} as const;

/** callback_data экрана, который стоит за источником пополнения. */
export function originCb(from: Origin): string {
  if (from === "home") return CB.home;
  if (from === "styles") return CB.styles;
  return CB.style(from);
}

/** Источник пополнения из состояния. Мусор в KV не должен ронять «Назад». */
export function originOf(raw: string): Origin {
  if (isOrigin(raw)) return raw;
  return isStyleId(raw) ? raw : "home";
}

/**
 * Хвост `payload` счёта: `<packId>:<chatId>:<nonce>`. Он же носитель того, что
 * куплено, и из него же берётся ключ идемпотентности.
 */
export function payloadOf(packId: string, chatId: number): string {
  const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `pack:${packId}:${chatId}:${nonce}`;
}

export interface ParsedPayload {
  packId: string;
  chatId: number;
  nonce: string;
}

export function parsePayload(payload: string): ParsedPayload | null {
  const m = /^pack:([a-z0-9]+):(\d+):([a-z0-9]+)$/.exec(payload);
  if (!m) return null;
  return { packId: m[1], chatId: Number(m[2]), nonce: m[3] };
}

// ── Клавиатуры ───────────────────────────────────────────────────────────────
/**
 * Цвет — сигнал, а не украшение: одно главное действие на экран. Билдер grammY
 * принимает `.primary()` / `.success()` / `.danger()`, поэтому кнопки собираются
 * им, а не объектами.
 */

/** «Назад» — всегда последней строкой, отдельным рядом, всегда с одной иконкой. */
function back(kb: InlineKeyboard, T: Tr, to: string): InlineKeyboard {
  return kb.row().text(T.t("button.back"), to);
}

/** Внешняя ссылка рисуется только вместе с адресом. Значок ↗ клиент ставит сам. */
function urlRow(kb: InlineKeyboard, label: string, url: string): InlineKeyboard {
  return url ? kb.row().url(label, url) : kb;
}

// ── Онбординг ────────────────────────────────────────────────────────────────

/**
 * Экран языка не содержит текста, который надо понимать: две кнопки, каждая
 * подписана на своём языке и своим флагом. Порядок можно угадать
 * по `language_code`, но выбор всё равно за человеком.
 *
 * Флаг — единственное место во всём продукте, где эмодзи цветной: он тут
 * не украшение, а замена тексту. Человек, попавший не в свою локаль, узнаёт
 * кнопку по картинке быстрее, чем читает надпись.
 */
export function langKeyboard(prefer: string): InlineKeyboard {
  const first = prefer.toLowerCase().startsWith("ru") ? "ru" : "en";
  const second = first === "ru" ? "en" : "ru";
  const label: Record<string, string> = { ru: "🇷🇺 Русский", en: "🇬🇧 English" };
  return new InlineKeyboard()
    .text(label[first], CB.lang(first))
    .text(label[second], CB.lang(second));
}

/**
 * Ворота подписки. Ссылка уводит из бота, поэтому она первой и без цвета,
 * а зелёная — возврат: главное действие экрана это «я вернулся, проверь».
 */
export function gateKeyboard(T: Tr): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (CHANNEL_URL) kb.url(T.t("button.channel"), CHANNEL_URL).row();
  return kb.text(T.t("button.subcheck"), CB.subcheck).success();
}

/**
 * Документы. Кнопка одна: три кнопки-ссылки плюс «Принимаю» съедают экран
 * и уводят из бота четырьмя разными способами. Ссылки живут строками в тексте.
 */
export function termsKeyboard(T: Tr): InlineKeyboard {
  return new InlineKeyboard().text(T.t("button.accept"), CB.accept).success();
}

// ── Продукт ──────────────────────────────────────────────────────────────────

/**
 * Корень. Что тут главное действие, зависит от того, лежит ли фото: с фото
 * до результата одно нажатие, без фото главное — прислать фото, а кнопка ведёт
 * смотреть примеры.
 */
export function homeKeyboard(T: Tr, hasPhoto: boolean, shot: boolean): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (hasPhoto) {
    // «Ещё раз» — только тому, кто уже снимал. Человеку, который просто
    // прислал селфи и вернулся на корень, «ещё раз» обещает повтор того,
    // чего не было.
    kb.text(T.t(shot ? "button.again" : "button.pick"), CB.again).primary().row();
    kb.text(T.t("button.newphoto"), CB.newphoto).row();
  } else {
    kb.text(T.t("button.gallery"), CB.styles).primary().row();
  }
  kb.text(T.t("button.topup"), CB.topup("home")).success().row();
  kb.text(T.t("button.help"), CB.help);
  return kb;
}

/**
 * Сетка шести стилей: 2×3 плюс «Назад» — ровно семь кнопок при потолке в восемь.
 *
 * Куда ведёт кнопка, решает состояние, а не отдельный экран: есть фото —
 * нажатие сразу запускает обработку, нет фото — открывает «до/после».
 * От присланного фото до результата обязано быть одно нажатие.
 */
export function stylesKeyboard(T: Tr, hasPhoto: boolean): InlineKeyboard {
  const kb = new InlineKeyboard();
  STYLE_ORDER.forEach((id, i) => {
    if (i > 0 && i % 2 === 0) kb.row();
    kb.text(styleButton(T, id), hasPhoto ? CB.run(id) : CB.style(id));
    // Синяя одна и стоит на первом стиле — том, которым продукт продаётся
    // в роликах. Шесть равнозначных кнопок без единого акцента заставляют
    // выбирать вслепую, а выбрать надо за секунду.
    //
    // В режиме просмотра цвета нет вовсе: там главное действие не кнопка,
    // а фотография, которую человек сейчас пришлёт.
    if (i === 0 && hasPhoto) kb.primary();
  });
  return back(kb, T, CB.home);
}

/** «✦ Ночная вспышка» — иконка из реестра, название из локали. */
export function styleButton(T: Tr, id: StyleId): string {
  return `${PRESETS[id].icon} ${styleName(T, id)}`;
}

/**
 * Карточка стиля. С фото — синяя кнопка запуска: это и есть то самое одно
 * нажатие. Без фото главное действие не кнопка, а фотография, поэтому цветных
 * нет, а «Следующий стиль» существует затем, чтобы экран не свёлся к одному
 * «Назад» — такой экран тупик.
 */
export function styleKeyboard(T: Tr, id: StyleId, hasPhoto: boolean): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (hasPhoto) kb.text(T.t("button.run"), CB.run(id)).primary().row();
  kb.text(T.t("button.nextStyle"), CB.style(nextStyle(id)));
  return back(kb, T, CB.styles);
}

/** Следующий стиль по кругу: галерея не кончается тупиком на шестом. */
export function nextStyle(id: StyleId): StyleId {
  const i = STYLE_ORDER.indexOf(id);
  return STYLE_ORDER[(i + 1) % STYLE_ORDER.length];
}

/**
 * Пакеты: по одному в ряд, по возрастанию. Скидка стоит прямо на кнопке —
 * стоимость видна до нажатия, а не после.
 */
export function packsKeyboard(T: Tr, from: Origin): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const pack of PACKS) {
    kb.text(packButton(T, pack), CB.buy(pack.id)).success().row();
  }
  return kb.text(T.t("button.back"), originCb(from));
}

/** «10 обработок · 299 ⭐ · −23%» — бейдж скидки только там, где она есть. */
export function packButton(T: Tr, pack: Pack): string {
  const off = discountOf(pack);
  return T.t(off > 0 ? "button.pack.off" : "button.pack.plain", {
    frames: frames(T, pack.frames),
    price: starsTight(T, pack.stars),
    discount: discount(T, pack),
  });
}

/** Из справки выход только вперёд, в целевое действие: экран с одним «Назад» — тупик. */
export function helpKeyboard(T: Tr): InlineKeyboard {
  const kb = new InlineKeyboard().text(T.t("button.gallery"), CB.styles).primary();
  // Живой человек — последней строкой перед «Назад», как любая внешняя ссылка.
  // Пустой SUPPORT_URL — кнопки нет вовсе: обещать канал связи, которого
  // не существует, хуже, чем промолчать.
  urlRow(kb, T.t("button.support"), SUPPORT_URL);
  return back(kb, T, CB.home);
}

/** Единственная красная кнопка в продукте. Необратимое подтверждается всегда. */
export function deleteKeyboard(T: Tr): InlineKeyboard {
  const kb = new InlineKeyboard().text(T.t("button.deleteGo"), CB.deleteGo).danger();
  return back(kb, T, CB.home);
}

// ── callback_data админки ────────────────────────────────────────────────────
/**
 * Отдельный префикс `adm:` — по нему роутер отсекает служебные адреса от
 * пользовательских одним взглядом, а не разбором каждого имени.
 *
 * Кого именно правим, едет прямо в адресе кнопки, а не берётся из состояния.
 * Это второе и последнее исключение из правила «в callback только то, чего нет
 * в сессии», и оно про деньги: админ мог нажать кнопку на экране, который уже
 * уехал вверх по чату, — сумма обязана уйти тому, чьё имя он там видел.
 *
 * Самый длинный адрес — `adm:g:1234567890:bonus:500`, 27 байт при лимите 64.
 */
const REASONS = `(${[...GRANT_REASONS, TAKE_REASON].join("|")})`;

export const ACB = {
  home: "adm:home",
  health: "adm:health",
  fails: "adm:fails",
  users: "adm:users",
  find: "adm:find",
  /** Воронка в разрезе меток источника. Без неё продвижение идёт вслепую. */
  srcs: "adm:srcs",
  /** Карточка человека. */
  card: (id: number) => `adm:u:${id}`,
  /** Селфи человека. Разбор жалобы «это не я» начинается с исходника. */
  photo: (id: number) => `adm:p:${id}`,
  /** За что начисляем. */
  reason: (id: number) => `adm:r:${id}`,
  /** Сколько. */
  amount: (id: number, reason: GrantReason) => `adm:s:${id}:${reason}`,
  /** Своя сумма: дальше ждём число сообщением. */
  custom: (id: number, reason: GrantReason) => `adm:c:${id}:${reason}`,
  /** Единственная кнопка, которая двигает баланс. */
  apply: (id: number, reason: GrantReason, amount: number) =>
    `adm:g:${id}:${reason}:${amount}`,

  CARD_RE: /^adm:u:(\d+)$/,
  PHOTO_RE: /^adm:p:(\d+)$/,
  REASON_RE: /^adm:r:(\d+)$/,
  AMOUNT_RE: new RegExp(`^adm:s:(\\d+):${REASONS}$`),
  CUSTOM_RE: new RegExp(`^adm:c:(\\d+):${REASONS}$`),
  APPLY_RE: new RegExp(`^adm:g:(\\d+):${REASONS}:(\\d+)$`),
} as const;

/** «@slavafan» или «id 483920112» — человек без юзернейма тоже должен быть назван. */
export function personName(T: Tr, username: string, chatId: number): string {
  return username ? `@${username}` : T.t("admin.idOnly", { id: String(chatId) });
}
