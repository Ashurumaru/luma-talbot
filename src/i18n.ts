import { REPORT_TZ } from "./config";
import ru from "../locales/ru.json";
import en from "../locales/en.json";

/**
 * Строки живут в locales/, в коде — только ключи.
 *
 * Локалей две, и обе боевые: английская не «когда-нибудь потом». Отсюда главное
 * отличие от донора — локаль не глобальная, а часть состояния человека. Поэтому
 * переводчик не функция, а объект, привязанный к локали: `const T = tr(locale)`.
 * Экран остаётся чистой функцией от состояния, просто локаль — тоже состояние.
 *
 * Плюрализация, числа, проценты и даты идут через Intl, а не через самодельный
 * `if (n === 1)`: в русском три формы, в английском две, а вызов один и тот же.
 */

export type Locale = "ru" | "en";

export const LOCALES: Locale[] = ["ru", "en"];

const BUNDLES: Record<Locale, unknown> = { ru, en };

/**
 * Ключи, которых не нашлось. Молча фолбэчиться нельзя, поэтому промах видно
 * трижды: в тексте (⟨key⟩), в логе и в `npm run screens`, который на непустом
 * множестве падает. Локаль в записи есть: строка может быть в `ru` и не быть
 * в `en`, и это ровно тот случай, который надо ловить.
 */
export const missingKeys = new Set<string>();

function miss(locale: Locale, key: string): string {
  missingKeys.add(`${locale}.${key}`);
  console.error(`i18n: нет строки ${locale}.${key}`);
  return `⟨${key}⟩`;
}

function lookup(locale: Locale, key: string): unknown {
  let node: unknown = BUNDLES[locale];
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

export type Params = Record<string, string | number>;

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/**
 * Всё, что пришло от пользователя, проходит через это перед `parse_mode: "HTML"`.
 * От локали не зависит и потому живёт снаружи переводчика.
 */
export function esc(text: string): string {
  return text.replace(/[&<>]/g, (ch) => HTML_ESCAPES[ch]);
}

export interface Tr {
  locale: Locale;
  /** Строка по ключу с подстановкой {name}. */
  t(key: string, params?: Params): string;
  /** «1 обработка» / «3 обработки» / «5 обработок». Форму выбирает Intl. */
  plural(key: string, count: number): string;
  /** Числа форматируются по локали, а не конкатенацией. */
  num(value: number): string;
  /** Доля в процентах. Ноль в знаменателе даёт прочерк, а не «NaN%». */
  pct(a: number, b: number): string;
  /** «24.08, 15:15». Только для админки: человеку время нигде не показывают. */
  when(at: number): string;
  /** «24.08» */
  day(at: number): string;
  /** «+50» / «−50». Минус типографский: дефис в столбце чисел не читается. */
  signed(value: number): string;
}

/**
 * Переводчик собирается один раз на локаль: `Intl.*` дорого создавать на каждый
 * вызов, а локалей всего две.
 */
const CACHE = new Map<Locale, Tr>();

export function tr(locale: Locale): Tr {
  const cached = CACHE.get(locale);
  if (cached) return cached;

  const plurals = new Intl.PluralRules(locale);
  const numbers = new Intl.NumberFormat(locale);
  const percents = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  /**
   * Пояс задан явно: Vercel считает в UTC, и «сегодня» на дашборде разъехалось
   * бы с «сегодня» в голове владельца ровно на три часа.
   */
  const dateTime = new Intl.DateTimeFormat(locale, {
    timeZone: REPORT_TZ,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: REPORT_TZ,
    day: "2-digit",
    month: "2-digit",
  });

  const api: Tr = {
    locale,

    t(key, params) {
      const value = lookup(locale, key);
      if (typeof value !== "string") return miss(locale, key);
      if (!params) return value;
      return value.replace(/\{(\w+)\}/g, (whole, name: string) =>
        name in params ? String(params[name]) : whole
      );
    },

    plural(key, count) {
      const forms = lookup(locale, key);
      if (forms === null || typeof forms !== "object") return miss(locale, key);
      const table = forms as Record<string, unknown>;
      const form = plurals.select(count);
      const word = table[form] ?? table.other;
      if (typeof word !== "string") return miss(locale, `${key}.${form}`);
      return `${numbers.format(count)} ${word}`;
    },

    num: (value) => numbers.format(value),

    pct(a, b) {
      if (b <= 0) return api.t("common.none");
      return `${percents.format((a / b) * 100)}%`;
    },

    when: (at) => (at > 0 ? dateTime.format(at) : "—"),
    day: (at) => (at > 0 ? date.format(at) : "—"),

    signed: (value) =>
      value < 0 ? `−${numbers.format(Math.abs(value))}` : `+${numbers.format(value)}`,
  };

  CACHE.set(locale, api);
  return api;
}
