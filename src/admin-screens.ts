import { InlineKeyboard } from "grammy";
import {
  GRANT_MAX,
  GrantReason,
  LEDGER_KEEP,
  TAKE_REASON,
  isKnownReason,
  signOf,
} from "./config";
import { Tr, esc } from "./i18n";
import type { ErrorNote, Fail, Op } from "./ledger";
import { PRESETS } from "./presets";
import type { Notice, Screen } from "./screens";
import { compose } from "./screens";
import type { Dash, Health, SourceRow } from "./stats";
import type { Person } from "./store";
import { ACB, CB, dur, frames, personName, styleName, tasks } from "./ui";

/**
 * Экраны админки. Как и продуктовые — чистые функции от состояния
 * к `{ text, reply_markup }`: ни одна строка не «дописывается сверху»,
 * поэтому любой экран рисуется в любой момент из одних только данных.
 *
 * Живут отдельным файлом от `screens.ts` намеренно. Там продукт, который видит
 * покупатель, здесь — инструмент, которым чинят его проблемы. Правила вёрстки
 * общие, словарь и плотность — разные: админу нужны числа, а не уговоры.
 */

/** Всё, что нужно любому экрану админки: переводчик и разовая строка. */
export interface Base extends Notice {
  T: Tr;
}

// ── Общее ────────────────────────────────────────────────────────────────────

/**
 * Новый ряд — только если в текущем что-то есть.
 *
 * Списки кончаются на `.row()`, потому что число строк в них заранее
 * неизвестно, и следующий безусловный `.row()` оставлял бы посреди клавиатуры
 * пустой ряд.
 */
function row(kb: InlineKeyboard): InlineKeyboard {
  const last = kb.inline_keyboard[kb.inline_keyboard.length - 1];
  return last !== undefined && last.length === 0 ? kb : kb.row();
}

/** «Назад» — всегда последней строкой, отдельным рядом, всегда с одной иконкой. */
function back(kb: InlineKeyboard, T: Tr, to: string): InlineKeyboard {
  return row(kb).text(T.t("button.back"), to);
}

function refresh(kb: InlineKeyboard, T: Tr, to: string): InlineKeyboard {
  return row(kb).text(T.t("admin.button.refresh"), to);
}

/** «@slavafan» или «id 483920112» — в тексте, с экранированием. */
function nameOf(T: Tr, p: Person): string {
  return esc(personName(T, p.username, p.chatId));
}

/** Стиль по имени, а не по id: в логе «flash» через месяц ничего не скажет. */
function styleOf(T: Tr, id: keyof typeof PRESETS | null): string {
  return id === null ? T.t("admin.noStyle") : `${PRESETS[id].icon} ${styleName(T, id)}`;
}

/**
 * Причина сбоя. Свои причины лежат в журнале идентификаторами и переводятся
 * здесь, чужие — сообщение провайдера — показываются как есть.
 */
function failReason(T: Tr, reason: string): string {
  return isKnownReason(reason) ? T.t(`admin.fail.${reason}`) : esc(reason);
}

/** «бесплатная» или «1 обработка» — сбой стоил либо права, либо баланса. */
function costOf(T: Tr, f: Fail): string {
  return f.wasFree ? T.t("admin.freeOne") : frames(T, f.cost);
}

/**
 * Лейбл кнопки-человека. Юзернейм в Telegram бывает до 32 символов, а кнопка
 * ломает ряд после 30 — поэтому имя подрезается, а баланс остаётся целиком:
 * ради него на кнопку и смотрят.
 */
function personButton(T: Tr, p: Person): string {
  const full = personName(T, p.username, p.chatId);
  const short = full.length > 14 ? `${full.slice(0, 13)}…` : full;
  return T.t("admin.button.person", { name: short, balance: T.num(p.balance) });
}

// ── Дашборд ──────────────────────────────────────────────────────────────────

export interface DashState extends Base {
  dash: Dash;
  /** Сколько людей в индексе. */
  users: number;
  /** Сколько сбоев лежит в логе. Число едет прямо на кнопку. */
  fails: number;
}

/**
 * Корень админки — сразу дашборд, а не меню разделов: экран, который только
 * раздаёт ссылки, тратит нажатие и не сообщает ничего.
 *
 * Воронка меряется людьми и показывает все трое ворот отдельно: онбординг
 * добавил три экрана перед первым результатом, и если сквозная проходимость
 * окажется ниже половины, дешевле переставить SUB_GATE, чем снимать новые
 * ролики. Понять это можно только увидев, на каких воротах теряются люди.
 */
export function dashboard(s: DashState): Screen {
  const { T } = s;
  const { people, money, frames: f, today } = s.dash;

  return {
    text: compose(
      s.notice,
      [
        T.t("admin.home.title"),
        T.t("admin.home.today", {
          start: T.plural("unit.newcomer", today.start),
          gen: T.plural("unit.frame", today.gen),
          paid: T.plural("unit.payment", today.paid),
          stars: T.num(today.stars),
        }),
      ],
      [
        T.t("admin.home.funnel.title"),
        T.t("admin.home.funnel.line", {
          start: T.num(people.start),
          lang: T.num(people.lang),
          sub: T.num(people.sub),
          terms: T.num(people.terms),
          photos: T.num(people.photo),
          gen: T.num(people.gen),
          paid: T.num(people.paid),
        }),
        T.t("admin.home.funnel.rate", {
          toGen: T.pct(people.gen, people.start),
          toPaid: T.pct(people.paid, people.start),
        }),
      ],
      [
        T.t("admin.home.money.title"),
        T.t("admin.home.money.stars", {
          stars: T.num(money.stars),
          rub: T.num(Math.round(money.rub)),
        }),
        T.t("admin.home.money.cost", {
          cost: money.cost.toFixed(2),
          share: T.pct(money.cost, money.netto),
        }),
        T.t("admin.home.money.frames", {
          sold: T.num(money.sold),
          spent: T.num(money.spent),
          refunded: T.num(money.refunded),
        }),
      ],
      [
        T.t("admin.home.frames.title"),
        T.t("admin.home.frames.line", {
          done: T.num(f.done),
          failed: T.num(f.failed),
          share: T.pct(f.failed, f.done + f.failed),
        }),
        T.t("admin.home.frames.free", {
          today: T.num(f.freeToday),
          cap: T.num(f.freeCap),
        }),
      ],
      T.t("common.bridge")
    ),
    reply_markup: dashboardKeyboard(T, s.fails, s.users),
  };
}

/**
 * Синяя — там, где проблема. Сбои есть — панель показывает на них; сбоев нет —
 * главным действием становится поиск человека, потому что заходят сюда ради него.
 */
function dashboardKeyboard(T: Tr, fails: number, users: number): InlineKeyboard {
  const kb = new InlineKeyboard().text(
    T.t("admin.button.fails", { count: T.num(fails) }),
    ACB.fails
  );
  if (fails > 0) kb.primary();
  kb.row().text(T.t("admin.button.find"), ACB.find);
  if (fails === 0) kb.primary();
  kb.text(T.t("admin.button.users", { count: T.num(users) }), ACB.users);
  kb.row().text(T.t("admin.button.health"), ACB.health);
  kb.text(T.t("admin.button.srcs"), ACB.srcs);
  refresh(kb, T, ACB.home);
  return back(kb, T, CB.home);
}

// ── Здоровье ─────────────────────────────────────────────────────────────────

export interface HealthState extends Base {
  health: Health;
  errors: ErrorNote[];
  fails: number;
}

/**
 * Отдельный экран от дашборда потому, что читают их в разных состояниях.
 * Дашборд смотрят с утра за кофе — он про то, как идут дела. Здоровье
 * открывают, когда пришла жалоба, и оно отвечает на один вопрос: бот сейчас
 * работает или тонет.
 *
 * Очередь стоит первой строкой: растущая очередь недобранных кадров — это
 * списанные обработки без картинки, то есть самая дорогая из поломок.
 */
export function health(s: HealthState): Screen {
  const { T } = s;
  const { queue, speed, errors, today } = s.health;

  const lines = s.errors.map((e) =>
    T.t("admin.health.log.line", {
      when: T.when(e.at),
      where: esc(e.where),
      rid: esc(e.rid),
      detail: esc(e.detail),
    })
  );

  return {
    text: compose(
      s.notice,
      [
        T.t("admin.health.title"),
        queue.size === 0
          ? T.t("admin.health.queue.calm")
          : T.t("admin.health.queue.busy", {
              tasks: tasks(T, queue.size),
              age: dur(T, queue.oldestMs),
            }),
      ],
      [
        T.t("admin.health.speed.title"),
        speed.frameMs === 0
          ? T.t("admin.health.speed.empty")
          : T.t("admin.health.speed.line", {
              frame: dur(T, speed.frameMs),
              kie: dur(T, speed.kieMs),
            }),
      ],
      [
        T.t("admin.health.today.title"),
        T.t("admin.health.today.line", {
          gen: T.num(today.gen),
          done: T.num(today.done),
          failed: T.num(today.failed),
        }),
      ],
      [
        T.t("admin.health.errors.title"),
        T.t("admin.health.errors.kie", {
          today: T.plural("unit.time", errors.kieToday),
          total: T.num(errors.kie),
        }),
        T.t("admin.health.errors.bot", {
          slow: T.num(errors.slow),
          busy: T.num(errors.busy),
        }),
        // Проверка подписки падает только тогда, когда у бота отобрали права
        // админа в канале. Строка появляется вместе с проблемой.
        errors.sub > 0
          ? T.t("admin.health.errors.sub", { count: T.plural("unit.time", errors.sub) })
          : "",
      ],
      [
        T.t("admin.health.log.title"),
        lines.length === 0 ? T.t("admin.health.log.empty") : lines.join("\n"),
      ],
      lines.length > 0 && T.t("admin.health.log.hint"),
      T.t("common.bridge")
    ),
    reply_markup: healthKeyboard(T, s.fails),
  };
}

/**
 * Синяя — там, где проблема, ровно как на дашборде. Сбои есть — она ведёт
 * в их лог: сломавшийся бот означает людей с пустыми руками, и первое дело
 * не чинить код, а вернуть им обработки.
 */
function healthKeyboard(T: Tr, fails: number): InlineKeyboard {
  const kb = new InlineKeyboard().text(
    T.t("admin.button.fails", { count: T.num(fails) }),
    ACB.fails
  );
  if (fails > 0) kb.primary();
  kb.row().text(T.t("admin.button.refresh"), ACB.health);
  if (fails === 0) kb.primary();
  return back(kb, T, ACB.home);
}

// ── Сбои ─────────────────────────────────────────────────────────────────────

export interface FailRow {
  fail: Fail;
  person: Person;
}

export interface FailsState extends Base {
  rows: FailRow[];
  total: number;
  /** Люди под списком, уже без повторов. */
  people: Person[];
}

/**
 * Лог сбоев. Отвечает на единственный вопрос, ради которого сюда заходят:
 * кому сейчас должны обработку. Поэтому в каждой строке стоит, ушёл ли
 * автовозврат: сбой с возвратом это статистика, сбой без возврата это долг.
 */
export function fails(s: FailsState): Screen {
  const { T } = s;
  const lines = s.rows.map((r) =>
    T.t("admin.fails.line", {
      when: T.when(r.fail.at),
      name: nameOf(T, r.person),
      style: styleOf(T, r.fail.style),
      cost: costOf(T, r.fail),
      reason: failReason(T, r.fail.reason),
      back: T.t(r.fail.back ? "admin.fails.returned" : "admin.fails.owed"),
    })
  );

  return {
    text: compose(
      s.notice,
      [
        T.t("admin.fails.title"),
        s.rows.length === 0
          ? T.t("admin.fails.empty")
          : T.t("admin.fails.lead", { shown: T.num(s.rows.length), total: T.num(s.total) }),
      ],
      lines.length > 0 && lines,
      lines.length > 0 && T.t("admin.fails.hint"),
      T.t("common.bridge")
    ),
    reply_markup: listKeyboard(T, s.people, ACB.fails),
  };
}

// ── Последние люди ───────────────────────────────────────────────────────────

export interface UsersState extends Base {
  rows: Person[];
  /** Кнопки под списком: первые несколько из тех же людей. */
  people: Person[];
  total: number;
}

export function users(s: UsersState): Screen {
  const { T } = s;
  const lines = s.rows.map((p) =>
    T.t("admin.users.line", {
      day: T.day(p.createdAt),
      name: nameOf(T, p),
      balance: frames(T, p.balance),
      status: T.t(`admin.status.${p.status}`),
    })
  );

  return {
    text: compose(
      s.notice,
      [
        T.t("admin.users.title"),
        s.rows.length === 0
          ? T.t("admin.users.empty")
          : T.t("admin.users.lead", { shown: T.num(s.rows.length), total: T.num(s.total) }),
      ],
      lines.length > 0 && lines,
      T.t("common.bridge")
    ),
    reply_markup: listKeyboard(T, s.people, ACB.users),
  };
}

/**
 * Список людей кнопками. Первый — синий: сверху лежит самое свежее, и почти
 * всегда открывают именно его.
 *
 * Пустой список без кнопок-людей был бы экраном с одним «Назад», то есть
 * тупиком, поэтому поиск на нём остаётся всегда.
 */
function listKeyboard(T: Tr, people: Person[], self: string): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const p of people) kb.text(personButton(T, p), ACB.card(p.chatId)).row();
  if (people.length > 0) kb.inline_keyboard[0][0].style = "primary";
  else kb.text(T.t("admin.button.find"), ACB.find).primary().row();
  refresh(kb, T, self);
  return back(kb, T, ACB.home);
}

// ── Источники ────────────────────────────────────────────────────────────────

export interface SourcesState extends Base {
  rows: SourceRow[];
}

/**
 * Воронка по меткам. Ролик, приводящий зрителей, и ролик, приводящий
 * покупателей, — это разные ролики, и разница обычно большая. Без этого
 * экрана продвижение идёт вслепую.
 */
export function sources(s: SourcesState): Screen {
  const { T } = s;
  const live = s.rows.filter((r) => r.came > 0);
  const lines = live.map((r) =>
    T.t("admin.srcs.line", {
      src: esc(r.src),
      start: T.num(r.came),
      photo: T.num(r.photo),
      free: T.num(r.free),
      paid: T.num(r.paid),
    })
  );

  return {
    text: compose(
      s.notice,
      [T.t("admin.srcs.title"), lines.length === 0 ? T.t("admin.srcs.empty") : T.t("admin.srcs.lead")],
      lines.length > 0 && lines,
      lines.length > 0 && T.t("admin.srcs.hint"),
      T.t("common.bridge")
    ),
    reply_markup: sourcesKeyboard(T),
  };
}

/**
 * Синяя — «Обновить». За другим сюда не заходят: экран показывает сегодняшние
 * числа, и смотрят на него ровно затем, чтобы увидеть, как они меняются.
 */
function sourcesKeyboard(T: Tr): InlineKeyboard {
  const kb = new InlineKeyboard().text(T.t("admin.button.refresh"), ACB.srcs).primary();
  return back(kb, T, ACB.home);
}

// ── Поиск ────────────────────────────────────────────────────────────────────

/**
 * Экран ввода: главное действие тут не кнопка, а сообщение, которое админ
 * сейчас напишет. Поэтому цветных кнопок нет, а мостик уводит в поле ввода.
 */
export function find(s: Base): Screen {
  const { T } = s;
  return {
    text: compose(
      s.notice,
      [T.t("admin.find.title"), T.t("admin.find.body")],
      T.t("admin.find.objection"),
      T.t("admin.find.bridge")
    ),
    reply_markup: new InlineKeyboard()
      .text(T.t("admin.button.usersPlain"), ACB.users)
      .row()
      .text(T.t("button.back"), ACB.home),
  };
}

// ── Карточка ─────────────────────────────────────────────────────────────────

export interface CardState extends Base {
  person: Person;
  ops: Op[];
  /** Сколько операций сохранено всего: карточка честно говорит, что показывает не всё. */
  opsTotal: number;
  fails: Fail[];
  /** Израсходована ли бесплатная. Первый вопрос на любую жалобу про деньги. */
  freeSpent: boolean;
  /** Лежит ли ещё селфи. Нет — кнопки просмотра нет вовсе. */
  hasPhoto: boolean;
  /**
   * Сколько предложить быстрым возвратом. 0 — возвращать нечего: сбоев не было
   * либо за последний уже начислили.
   */
  owed: number;
  /**
   * Ушёл ли автовозврат по этому сбою. Меняет смысл кнопки: вернуть долг —
   * это одно, добавить сверху за испорченное впечатление — совсем другое,
   * и подписать их одинаково значит однажды заплатить дважды.
   */
  owedReturned: boolean;
  /** Куда вернёт «Назад»: человека открывают из трёх мест. */
  backTo: string;
}

/** «оплата · пакет p10», «кадр · Ночная вспышка», «возврат · таймаут». */
function opText(T: Tr, op: Op): string {
  switch (op.kind) {
    case "buy":
      return T.t("admin.op.buy", { pack: esc(op.ref) });
    case "spend":
      return T.t("admin.op.spend", { style: styleOf(T, styleKey(op.ref)) });
    case "free":
      return T.t("admin.op.free", { style: styleOf(T, styleKey(op.ref)) });
    case "back":
      return T.t("admin.op.back", { reason: failReason(T, op.ref) });
    case "grant":
      return T.t("admin.op.grant", { reason: reasonName(T, op.ref) });
    case "take":
      return T.t("admin.op.take", { reason: reasonName(T, op.ref) });
  }
}

/** Реестр стилей мог поменяться между деплоями: мусор из журнала не должен падать. */
function styleKey(ref: string): keyof typeof PRESETS | null {
  return Object.prototype.hasOwnProperty.call(PRESETS, ref)
    ? (ref as keyof typeof PRESETS)
    : null;
}

/** То же и с причинами: набор причин тоже правится. */
function reasonName(T: Tr, ref: string): string {
  const known = ["fail", "bonus", "comp", "fix"];
  return known.includes(ref) ? T.t(`admin.reason.${ref}.name`) : esc(ref);
}

/**
 * «+5» / «−1». Знак обязателен: без него история не читается.
 *
 * Ноль — прочерк, а не «0»: бесплатная баланс не двигала, и цифра в столбце
 * знаковых чисел читалась бы как настоящая операция на ноль обработок.
 */
function opAmount(T: Tr, op: Op): string {
  return op.delta === 0 ? T.t("common.none") : T.signed(op.delta);
}

/**
 * Всё про человека на одном экране: кто он, сколько у него, что с этим
 * происходило и что у него ломалось. Разносить это по трём экранам нельзя —
 * начислять пришлось бы по памяти, а память врёт.
 */
export function card(s: CardState): Screen {
  const { T } = s;
  const p = s.person;
  const ops = s.ops.map((op) =>
    T.t("admin.card.op", {
      when: T.when(op.at),
      amount: opAmount(T, op),
      what: opText(T, op),
    })
  );
  const failLines = s.fails.map((f) =>
    T.t("admin.card.fail", {
      when: T.when(f.at),
      style: styleOf(T, f.style),
      cost: costOf(T, f),
      reason: failReason(T, f.reason),
      back: T.t(f.back ? "admin.fails.returned" : "admin.fails.owed"),
    })
  );

  return {
    text: compose(
      s.notice,
      [
        T.t("admin.card.title", { name: nameOf(T, p) }),
        T.t("admin.card.who", {
          id: String(p.chatId),
          name: p.name ? esc(p.name) : T.t("admin.card.noName"),
          day: T.day(p.createdAt),
          status: T.t(`admin.status.${p.status}`),
        }),
      ],
      [
        T.t("admin.card.balance", { balance: frames(T, p.balance) }),
        T.t("admin.card.free", {
          state: T.t(s.freeSpent ? "admin.card.freeSpent" : "admin.card.freeLeft"),
        }),
        p.src ? T.t("admin.card.src", { src: esc(p.src) }) : T.t("admin.card.srcNone"),
        p.fails > 0 ? T.t("admin.card.streak", { fails: T.num(p.fails) }) : "",
      ],
      [
        ops.length > 0
          ? T.t("admin.card.ops.title", { shown: T.num(ops.length), total: T.num(s.opsTotal) })
          : T.t("admin.card.ops.empty"),
        ...ops,
      ],
      failLines.length > 0 && [T.t("admin.card.fails.title"), ...failLines],
      s.opsTotal >= LEDGER_KEEP && T.t("admin.card.ops.trimmed", { keep: T.num(LEDGER_KEEP) }),
      T.t("common.bridge")
    ),
    reply_markup: cardKeyboard(T, p.chatId, s),
  };
}

/**
 * Быстрый возврат — единственная зелёная и первая по порядку: чаще всего сюда
 * заходят именно за ней, и трёх нажатий от корня хватает, чтобы вернуть
 * обработку. Сбоев нет — зелёной становится обычное начисление: экрана без
 * главного действия не бывает.
 */
function cardKeyboard(T: Tr, chatId: number, s: CardState): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (s.owed > 0) {
    kb.text(
      T.t(s.owedReturned ? "admin.button.extraFast" : "admin.button.returnFast", {
        amount: T.num(s.owed),
      }),
      ACB.apply(chatId, "fail", s.owed)
    )
      .success()
      .row();
  }
  kb.text(T.t("admin.button.grant"), ACB.reason(chatId));
  if (s.owed === 0) kb.success();
  kb.text(T.t("admin.button.take"), ACB.amount(chatId, TAKE_REASON)).danger();
  // Селфи — отдельным рядом и без цвета: это не действие с деньгами, а взгляд
  // на исходник. Жалоба «это не я» разбирается только отсюда.
  if (s.hasPhoto) kb.row().text(T.t("admin.button.photo"), ACB.photo(chatId));
  refresh(kb, T, ACB.card(chatId));
  return back(kb, T, s.backTo);
}

// ── За что начисляем ─────────────────────────────────────────────────────────

export interface ReasonState extends Base {
  person: Person;
  reasons: GrantReason[];
}

/**
 * Причина — обязательное поле, а не подпись «по желанию». Через месяц только
 * она и объяснит, почему баланс такой; поэтому она стоит отдельным экраном
 * до суммы, а не спрашивается после.
 */
export function reason(s: ReasonState): Screen {
  const { T } = s;
  return {
    text: compose(
      s.notice,
      [
        T.t("admin.reason.title"),
        T.t("admin.reason.who", {
          name: nameOf(T, s.person),
          balance: frames(T, s.person.balance),
        }),
      ],
      T.t("admin.reason.why"),
      s.reasons.map((r) =>
        T.t("admin.reason.item", {
          icon: T.t(`admin.reason.${r}.icon`),
          name: T.t(`admin.reason.${r}.name`),
          about: T.t(`admin.reason.${r}.about`),
        })
      ),
      T.t("common.bridge")
    ),
    reply_markup: reasonKeyboard(T, s.person.chatId, s.reasons),
  };
}

function reasonKeyboard(T: Tr, chatId: number, reasons: GrantReason[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const r of reasons) {
    kb.text(
      T.t("admin.button.reason", {
        icon: T.t(`admin.reason.${r}.icon`),
        name: T.t(`admin.reason.${r}.name`),
      }),
      ACB.amount(chatId, r)
    );
    if (r === reasons[0]) kb.success();
    kb.row();
  }
  return back(kb, T, ACB.card(chatId));
}

// ── Сколько ──────────────────────────────────────────────────────────────────

export interface AmountState extends Base {
  person: Person;
  reason: GrantReason;
  amounts: number[];
}

/**
 * Отдельного экрана подтверждения нет намеренно: кому и за что написано прямо
 * тут, а сумма стоит на самой кнопке. Седьмой экран в цепочке не сделал бы
 * операцию безопаснее — он сделал бы её длиннее, и её начали бы прокликивать.
 *
 * Страховка другая: любое начисление откатывается списанием, и обе операции
 * лежат в логе рядом.
 */
export function amount(s: AmountState): Screen {
  const { T } = s;
  const take = signOf(s.reason) < 0;

  return {
    text: compose(
      s.notice,
      [
        T.t(take ? "admin.amount.title.take" : "admin.amount.title.grant"),
        T.t("admin.amount.who", {
          name: nameOf(T, s.person),
          balance: frames(T, s.person.balance),
        }),
        T.t("admin.amount.why", { reason: T.t(`admin.reason.${s.reason}.name`) }),
      ],
      T.t(take ? "admin.amount.calm.take" : "admin.amount.calm.grant"),
      T.t("admin.amount.custom", { max: T.num(GRANT_MAX) }),
      T.t("admin.amount.bridge")
    ),
    reply_markup: amountKeyboard(T, s.person.chatId, s.reason, s.amounts, take),
  };
}

/**
 * Три в ряд: лейблы короткие, а лестница из шести кнопок в столбик выдавила бы
 * с экрана и «Свою сумму», и «Назад».
 */
function amountKeyboard(
  T: Tr,
  chatId: number,
  reason: GrantReason,
  amounts: number[],
  take: boolean
): InlineKeyboard {
  const kb = new InlineKeyboard();
  amounts.forEach((n, i) => {
    kb.text(
      T.t(take ? "admin.button.minus" : "admin.button.plus", { amount: T.num(n) }),
      ACB.apply(chatId, reason, n)
    );
    if (take) kb.danger();
    else kb.success();
    if (i % 3 === 2) kb.row();
  });
  row(kb).text(T.t("admin.button.custom"), ACB.custom(chatId, reason));
  return back(kb, T, reason === TAKE_REASON ? ACB.card(chatId) : ACB.reason(chatId));
}
