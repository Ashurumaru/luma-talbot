import { InlineKeyboard } from "grammy";
import {
  EXAMPLE_GRID_URL,
  PACKS,
  SINGLE_PRICE,
  SUPPORT_URL,
  TERMS_CONSENT_URL,
  TERMS_OFFER_URL,
  TERMS_PRIVACY_URL,
  exampleUrl,
} from "./config";
import { esc, tr } from "./i18n";
import type { Locale } from "./i18n";
import { PRESETS, STYLE_ORDER, StyleId } from "./presets";
import {
  Origin,
  deleteKeyboard,
  factLine,
  frames,
  gateKeyboard,
  helpKeyboard,
  homeKeyboard,
  langKeyboard,
  packsKeyboard,
  perFrameStars,
  stars,
  styleKeyboard,
  styleName,
  stylesKeyboard,
  termsKeyboard,
} from "./ui";

/**
 * Экраны покупателя. Каждый — чистая функция от состояния к
 * `{ text, reply_markup, photo? }`. Ничего не «дописывается сверху»: экран
 * всегда собирается целиком, поэтому его можно нарисовать в любой момент
 * из одного лишь состояния.
 *
 * `photo` делает экран медийным. Смешивать типы внутри одного сообщения
 * нельзя: текст медийного экрана живёт в `caption`, а лимит там 1024, а не 4096.
 * Границу между режимами держит `hub.ts`.
 */
export interface Screen {
  text: string;
  reply_markup?: InlineKeyboard;
  /** Ссылка на картинку. Есть — экран медийный, нет — текстовый. */
  photo?: string;
}

/** Пустая строка — единственный инструмент вертикального ритма. */
export function compose(...blocks: (string | string[] | undefined | false)[]): string {
  return blocks
    .filter((b): b is string | string[] => Boolean(b))
    .map((b) => (Array.isArray(b) ? b.filter(Boolean).join("\n") : b))
    .join("\n\n");
}

/** Разовая строка о том, что только что произошло. Часть состояния, не «дописка». */
export interface Notice {
  notice?: string;
}

/** Локаль — тоже состояние: экран без неё нельзя собрать. */
export interface Base extends Notice {
  locale: Locale;
}

/** Сколько денег у человека прямо сейчас. Повторяется на каждом экране воронки. */
export interface Money {
  balance: number;
  /** Бесплатная ещё не потрачена. Оффер дублируется до самой траты. */
  freeLeft: boolean;
}

/** Потолок скидки считается из лестницы, а не пишется в локали. */
const BEST_DISCOUNT = Math.round(
  Math.max(...PACKS.map((p) => 1 - p.stars / p.frames / (PACKS[0].stars / PACKS[0].frames))) * 100
);

// ── Онбординг ────────────────────────────────────────────────────────────────

/**
 * Первые ворота. Единственный экран, текст которого не надо понимать: он
 * двуязычный целиком, а кнопки подписаны каждая на своём языке. Строки в обеих
 * локалях одинаковы намеренно.
 */
export function lang(s: Base & { prefer?: string }): Screen {
  const T = tr(s.locale);
  return {
    text: compose(s.notice, T.t("lang.title")),
    reply_markup: langKeyboard(s.prefer ?? ""),
  };
}

/**
 * Вторые ворота. Самые дорогие во всей воронке: они единственные уводят
 * человека из бота, причём до того, как он увидел хоть один результат. Поэтому
 * тут прямо сказано, зачем это нужно, и обещан результат сразу после.
 */
export function gate(s: Base): Screen {
  const T = tr(s.locale);
  return {
    text: compose(
      s.notice,
      [T.t("gate.title"), T.t("gate.body")],
      T.t("gate.calm")
    ),
    reply_markup: gateKeyboard(T),
  };
}

/**
 * Третьи ворота. Ссылки идут строками внутри сообщения, а не кнопками: четыре
 * кнопки-ссылки уводят из бота четырьмя способами и разрывают экран.
 */
export function terms(s: Base): Screen {
  const T = tr(s.locale);
  return {
    text: compose(
      s.notice,
      [T.t("terms.title"), T.t("terms.body")],
      [
        T.t("terms.offer", { url: TERMS_OFFER_URL }),
        T.t("terms.privacy", { url: TERMS_PRIVACY_URL }),
        T.t("terms.consent", { url: TERMS_CONSENT_URL }),
      ],
      T.t("terms.age")
    ),
    reply_markup: termsKeyboard(T),
  };
}

// ── home ─────────────────────────────────────────────────────────────────────

export interface HomeState extends Base, Money {
  /** Имя из Telegram. Персонализация только в приветствии — больше нигде. */
  name?: string;
  /** Фото уже лежит: до результата остаётся одно нажатие. */
  hasPhoto: boolean;
  /** Человек уже получал кадр. Корень для него — рабочий экран, а не приветствие. */
  shot: boolean;
}

/**
 * Корень. Он же приветствие — но только пока человек не получил первый кадр.
 *
 * После кадра корень становится рабочим экраном, на который возвращаются
 * по десять раз подряд, и «Привет, Слава» на каждом возврате из приветствия
 * превращается в навязчивость. Имя тут единственное место персонализации
 * во всём продукте, и оно должно остаться приятным.
 */
export function home(s: HomeState): Screen {
  const T = tr(s.locale);
  const greet = s.name && !s.shot;
  return {
    text: compose(
      s.notice,
      // Строку про то, что это за продукт, читают один раз. Тому, кто уже
      // снимал, корень нужен как рабочий экран, и повтор оффера над каждой
      // кнопкой превращает его в лендинг.
      greet
        ? [T.t("home.hello", { name: esc(s.name ?? "") }), T.t("home.lead")]
        : T.t("home.title"),
      // С фото человек уже в шаге от результата, без фото шаг — это фотография.
      T.t(s.hasPhoto ? "home.ready" : "home.ask"),
      factLine(T, s.balance, s.freeLeft)
    ),
    reply_markup: homeKeyboard(T, s.hasPhoto, s.shot),
  };
}

// ── welcome ──────────────────────────────────────────────────────────────────

export interface WelcomeState extends Base, Money {
  /** Имя из Telegram. Персонализация только в приветствии — больше нигде. */
  name?: string;
}

/**
 * Первое, что человек видит после трёх ворот, — и единственное сообщение,
 * которое там появляется.
 *
 * Экран медийный намеренно: сетка примеров и есть обещание продукта, а призыв
 * прислать селфи живёт у неё в подписи. Слать картинку отдельным подарком
 * нельзя — тогда сообщений становится два, и призыв уезжает под примеры,
 * туда, где его никто не читает.
 *
 * Показывается ровно один раз, сразу после онбординга: дальше корень — рабочий
 * экран, а не приветствие. Фото на этом шаге взяться неоткуда, ворота не
 * пропускают ни одного сообщения, поэтому клавиатура собирается для входа.
 */
export function welcome(s: WelcomeState): Screen {
  const T = tr(s.locale);
  return {
    text: compose(
      s.notice,
      [
        s.name ? T.t("welcome.hello", { name: esc(s.name) }) : T.t("welcome.title"),
        T.t("welcome.lead"),
      ],
      factLine(T, s.balance, s.freeLeft)
    ),
    reply_markup: homeKeyboard(T, false, false),
    ...(EXAMPLE_GRID_URL ? { photo: EXAMPLE_GRID_URL } : {}),
  };
}

// ── styles ───────────────────────────────────────────────────────────────────

export interface StylesState extends Base, Money {
  hasPhoto: boolean;
}

/**
 * Сетка шести эстетик. Медийный экран: продукт продаётся картинкой, и держать
 * его текстом — терять оффер. Пустой `EXAMPLE_GRID_URL` роняет его до текста,
 * но не роняет бота: примеры это контент, а не код.
 *
 * Текст живёт в `caption`, лимит 1024 — поэтому строка про стиль одна, короткая
 * и с запасом на длинную локаль.
 */
export function styles(s: StylesState): Screen {
  const T = tr(s.locale);
  const items = STYLE_ORDER.map((id) =>
    T.t("styles.item", {
      icon: PRESETS[id].icon,
      name: styleName(T, id),
      pick: T.t(`style.${id}.pick`),
    })
  );

  return {
    text: compose(
      s.notice,
      [T.t("styles.title"), T.t("styles.lead")],
      items,
      factLine(T, s.balance, s.freeLeft),
      !s.hasPhoto && T.t("styles.ask")
    ),
    reply_markup: stylesKeyboard(T, s.hasPhoto),
    ...(EXAMPLE_GRID_URL ? { photo: EXAMPLE_GRID_URL } : {}),
  };
}

// ── style:<id> ───────────────────────────────────────────────────────────────

export interface StyleState extends Base, Money {
  style: StyleId;
  hasPhoto: boolean;
}

/**
 * Карточка одной эстетики: «до/после» и одна мысль о том, что именно меняется.
 *
 * Возражение снимается там, где возникает: человек смотрит на чужое лицо
 * и думает про своё, поэтому обещание «тот же человек, другой свет» стоит
 * прямо здесь, а не в справке — до справки он не дойдёт.
 */
export function style(s: StyleState): Screen {
  const T = tr(s.locale);
  const url = exampleUrl(s.style);

  return {
    text: compose(
      s.notice,
      [
        T.t("style.head", { icon: PRESETS[s.style].icon, name: styleName(T, s.style) }),
        T.t(`style.${s.style}.about`),
        T.t("style.same"),
      ],
      factLine(T, s.balance, s.freeLeft),
      !s.hasPhoto && T.t("style.ask")
    ),
    reply_markup: styleKeyboard(T, s.style, s.hasPhoto),
    ...(url ? { photo: url } : {}),
  };
}

// ── busy ─────────────────────────────────────────────────────────────────────

export interface BusyState extends Base {
  style: StyleId;
  balance: number;
  /** Пошла ли в дело бесплатная. Человек обязан видеть, за что списано. */
  wasFree: boolean;
}

/**
 * Клавиатуры нет намеренно: пока кадр готовится, нажимать нечего, и двойное
 * нажатие физически невозможно.
 */
export function busy(s: BusyState): Screen {
  const T = tr(s.locale);
  return {
    text: compose(
      s.notice,
      [T.t("busy.title"), T.t("busy.body")],
      [
        T.t(s.wasFree ? "busy.free" : "busy.paid", {
          style: styleName(T, s.style),
          left: frames(T, s.balance),
        }),
        T.t("busy.calm"),
      ]
    ),
  };
}

// ── topup ────────────────────────────────────────────────────────────────────

export interface TopupState extends Base, Money {
  /** Экран, с которого пришли. Иначе человек вылетает на корень. */
  from: Origin;
}

/**
 * Один экран вместо двух: рельс один, и выбор из одного варианта тратит
 * нажатие, не сообщая ничего.
 *
 * Абстрактная валюта переводится в результат прямо на кнопках, а возражение
 * «где взять звёзды» снимается тут же, курсивом: спрашивают его именно здесь.
 */
export function topup(s: TopupState): Screen {
  const T = tr(s.locale);
  const best = PACKS[PACKS.length - 1];

  return {
    text: compose(
      s.notice,
      [T.t("topup.title"), T.t("topup.lead", { price: stars(T, SINGLE_PRICE) })],
      [
        T.t("topup.offer", {
          discount: T.num(BEST_DISCOUNT),
          best: perFrameStars(T, best),
        }),
        factLine(T, s.balance, s.freeLeft, true),
      ],
      T.t("topup.objection")
    ),
    reply_markup: packsKeyboard(T, s.from),
  };
}

// ── help ─────────────────────────────────────────────────────────────────────

export interface HelpState extends Base, Money {}

/**
 * Длинная часть спрятана в `blockquote expandable`: разворачивают её единицы,
 * а отдельным экраном она стоила бы нажатия всем остальным.
 */
export function help(s: HelpState): Screen {
  const T = tr(s.locale);
  return {
    text: compose(
      s.notice,
      [T.t("help.title"), T.t("help.lead")],
      T.t("help.details"),
      // Строка про поддержку появляется только вместе с кнопкой: без адреса
      // обещать канал связи нечем.
      SUPPORT_URL ? T.t("help.support") : "",
      factLine(T, s.balance, s.freeLeft)
    ),
    reply_markup: helpKeyboard(T),
  };
}

// ── /delete ──────────────────────────────────────────────────────────────────

export interface DeleteState extends Base {
  balance: number;
}

/**
 * Единственное подтверждение во всём продукте: операция необратима, и вместе
 * с профилем сгорает неизрасходованный баланс. Сказать об этом надо ДО
 * подтверждения, а не после.
 */
export function deleteConfirm(s: DeleteState): Screen {
  const T = tr(s.locale);
  return {
    text: compose(
      s.notice,
      [T.t("delete.title"), T.t("delete.body")],
      [
        s.balance > 0
          ? T.t("delete.burns", { frames: frames(T, s.balance) })
          : T.t("delete.empty"),
        T.t("delete.calm"),
      ]
    ),
    reply_markup: deleteKeyboard(T),
  };
}
