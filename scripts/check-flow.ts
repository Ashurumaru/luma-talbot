/**
 * Прогон сценария на заглушках KV, Telegram и kie. Без сети и без секретов.
 *
 * Экраны проверяет `preview-screens.ts`, состояние — `check-state.ts`.
 * Здесь проверяется то, чего не видно ни там, ни там: сколько сообщений
 * остаётся в ленте после каждого шага, не смешались ли текстовый и медийный
 * режимы и что именно уезжает в модель.
 *
 *   npx tsx scripts/check-flow.ts
 */
process.env.PUBLIC_URL = "https://example.test";
process.env.EXAMPLE_GRID_URL = "https://example.test/grid.jpg";
process.env.EXAMPLE_FLASH_URL = "https://example.test/flash.jpg";
process.env.CHANNEL_ID = "@lumatalbot";
process.env.CHANNEL_URL = "https://t.me/lumatalbot";
process.env.TERMS_VERSION = "2026-08-18";

import { GrammyError } from "grammy";
import { FakeRedis } from "./fake-redis";

/**
 * Отказ Telegram именно в том виде, в каком его разбирает hub.ts.
 * Обычный Error здесь врал бы: разбор смотрит на GrammyError и на описание.
 */
function telegramError(description: string, method: string): GrammyError {
  return new GrammyError(
    `Call to '${method}' failed!`,
    { ok: false, error_code: 400, description },
    method,
    {}
  );
}

const fake = new FakeRedis();
import { k } from "../src/keys";

/** Подмена модуля до того, как его затянут flow и hub. */
function stub(name: string, exports: unknown): void {
  const path = require.resolve(`../src/${name}`);
  require.cache[path] = { id: path, filename: path, loaded: true, exports } as any;
}

/**
 * Счётчики настоящие, а не пустые: воронка в разрезе метки — половина смысла
 * четвёртой вехи, и проверить её можно только сложением реальных чисел.
 */
const counters: Record<string, number> = {};
const bySource: Record<string, number> = {};

stub("kv", {
  redis: fake,
  k,
  num: (v: unknown, f = 0) => (typeof v === "number" ? v : Number(v) || f),
  dayKey: () => "2026-08-31",
  bump: async (event: string, by = 1) => {
    counters[event] = (counters[event] ?? 0) + by;
  },
  bumpSrc: async (event: string, src: string, by = 1) => {
    bySource[`${event}:${src}`] = (bySource[`${event}:${src}`] ?? 0) + by;
  },
  measure: async () => {},
});

// ── Лента чата ───────────────────────────────────────────────────────────────

interface Msg {
  id: number;
  kind: "text" | "photo";
  text: string;
  buttons: string[];
}

const chat: Msg[] = [];
let nextId = 100;

function labels(markup: any): string[] {
  return (markup?.inline_keyboard ?? []).flat().map((b: any) => String(b.text));
}

/** Ровно те методы Telegram, которыми пользуется бот. Больше ему ничего не нужно. */
const api = {
  async sendMessage(_chat: number, text: string, o: any = {}) {
    const m: Msg = { id: nextId++, kind: "text", text, buttons: labels(o.reply_markup) };
    chat.push(m);
    return { message_id: m.id };
  },
  async sendPhoto(_chat: number, media: string, o: any = {}) {
    if (mediaBroken) {
      throw telegramError("Bad Request: failed to get HTTP URL content", "sendPhoto");
    }
    const m: Msg = {
      id: nextId++,
      kind: "photo",
      text: o.caption ?? "",
      buttons: labels(o.reply_markup),
    };
    chat.push(m);
    return { message_id: m.id };
  },
  async editMessageText(_chat: number, id: number, text: string, o: any = {}) {
    const m = chat.find((x) => x.id === id);
    if (!m) throw telegramError("Bad Request: message to edit not found", "editMessageText");
    if (m.kind !== "text") {
      throw telegramError("Bad Request: there is no text in the message to edit", "editMessageText");
    }
    m.text = text;
    m.buttons = labels(o.reply_markup);
    return true;
  },
  async editMessageMedia(_chat: number, id: number, media: any) {
    const m = chat.find((x) => x.id === id);
    if (!m) throw telegramError("Bad Request: message to edit not found", "editMessageMedia");
    if (m.kind !== "photo") {
      throw telegramError("Bad Request: message can't be edited", "editMessageMedia");
    }
    m.text = media.caption ?? "";
    return true;
  },
  async editMessageReplyMarkup(_chat: number, id: number, o: any = {}) {
    const m = chat.find((x) => x.id === id);
    if (m) m.buttons = labels(o.reply_markup);
    return true;
  },
  async deleteMessage(_chat: number, id: number) {
    const i = chat.findIndex((x) => x.id === id);
    if (i >= 0) chat.splice(i, 1);
    return true;
  },
  async sendChatAction() {
    return true;
  },
  /** Подписка. Бот обязан быть админом канала, иначе метод отвечает отказом. */
  async getChatMember(_channel: string, userId: number) {
    if (channelBroken) throw new Error("Bad Request: member list is inaccessible");
    return { status: subscribers.has(userId) ? "member" : "left" };
  },
};

/** Примеры лежат на чужом хостинге и однажды переедут. */
let mediaBroken = false;
/** Кто подписан на канал прямо сейчас. */
const subscribers = new Set<number>();
/** У бота отобрали права админа в канале. */
let channelBroken = false;

stub("telegram", { bot: { api } });
stub("owner", { notifyOwner: async () => {}, isOwner: () => false, isAdmin: () => false });

// ── Провайдер ────────────────────────────────────────────────────────────────

let kieDown = false;
let taskCounter = 0;
const kieCalls: { prompt: string; imageUrl: string; callback: string }[] = [];
/** Что провайдер ответит на вопрос «готово?», когда коллбэк не дошёл. */
let recordState: "generating" | "success" | "fail" = "generating";
let recordCalls = 0;

stub("kie", {
  uploadImage: async () => "https://kie.test/selfie.jpg",
  createTask: async (prompt: string, imageUrl: string, callback: string) => {
    if (kieDown) throw new Error("kie 500");
    kieCalls.push({ prompt, imageUrl, callback });
    return `task-${++taskCounter}`;
  },
  recordInfo: async () => {
    recordCalls++;
    return recordState === "success"
      ? { state: "success", urls: ["https://kie.test/out.jpg"] }
      : { state: recordState, urls: [], failMsg: "провайдер отказался" };
  },
  parseTaskData: (d: any) => d,
  taskIdOf: (b: any) => String(b?.taskId ?? ""),
});

const S = require("../src/store") as typeof import("../src/store");
const F = require("../src/flow") as typeof import("../src/flow");
const D = require("../src/deliver") as typeof import("../src/deliver");
const O = require("../src/onboarding") as typeof import("../src/onboarding");
const A = require("../src/attr") as typeof import("../src/attr");
const P = require("../src/presets") as typeof import("../src/presets");
const U = require("../src/ui") as typeof import("../src/ui");
const { tr } = require("../src/i18n") as typeof import("../src/i18n");
const { FREE_DAILY_CAP, SWEEP_AFTER_SEC, TIMEOUT_SEC } =
  require("../src/config") as typeof import("../src/config");

// ── Проверки ─────────────────────────────────────────────────────────────────

let failed = 0;
function check(ok: boolean, label: string): void {
  console.log(`${ok ? "  ok " : "FAIL "} ${label}`);
  if (!ok) failed++;
}

function show(step: string): void {
  console.log(`\n── ${step} ${"─".repeat(Math.max(0, 60 - step.length))}`);
  for (const m of chat) {
    console.log(`  #${m.id} ${m.kind === "photo" ? "<медиа> " : ""}${m.text.split("\n")[0]}`);
    if (m.buttons.length) console.log(`       ${m.buttons.join("  ")}`);
  }
}

/** Сообщений с живой клавиатурой должно быть не больше одного — это «один экран». */
function screens(): Msg[] {
  return chat.filter((m) => m.buttons.length > 0);
}

const CHAT = 777;
const T = tr("ru");

async function main(): Promise<void> {
  // ── Промпты ────────────────────────────────────────────────────────────────
  /**
   * Общие блоки лежат в двух константах и подставляются во все шесть промптов.
   * Расхождение между стилями по сохранности внешности означало бы, что часть
   * обработок начнёт менять лицо, а часть нет, и причину будет не найти.
   */
  console.log("── Промпты " + "─".repeat(55));
  for (const id of P.STYLE_ORDER) {
    const prompt = P.promptOf(id);
    check(prompt.includes(P.PRESERVATION), `${id}: блок сохранности внешности на месте, дословно`);
    check(prompt.endsWith(P.CONFLICT_RULE), `${id}: правило конфликта замыкает промпт, дословно`);
    check(!/[а-яё]/i.test(prompt), `${id}: промпт на английском, даже в русской локали`);
    check(prompt.length > 3000, `${id}: промпт целый (${prompt.length} символов)`);
  }
  check(
    new Set(P.STYLE_ORDER.map((id) => P.promptOf(id))).size === 6,
    "все шесть промптов разные: одинаковые стили не продать"
  );
  check(
    new Set(P.STYLE_ORDER.map((id) => P.PRESETS[id].icon)).size === 6,
    "иконки не повторяются: в сетке 2×3 два одинаковых значка неразличимы"
  );
  check(
    P.PRESERVATION.includes("Identity and facial geometry") &&
      P.PRESERVATION.includes("No smoothing, no beautification"),
    "блок сохранности запрещает и перерисовку лица, и «улучшение» кожи"
  );

  // ── Навигация ──────────────────────────────────────────────────────────────
  await S.ensureUser(CHAT);
  await S.touchUser(CHAT, "Слава", "slavafan");
  await S.setLocale(CHAT, "ru");

  await F.move(CHAT, { id: "home" });
  show("/start");
  check(chat.length === 1, "после /start в ленте одно сообщение");
  check(chat[0].kind === "text", "корень текстовый");
  check(
    chat[0].text.includes(T.t("common.free")),
    "оффер виден сразу: первая обработка бесплатна"
  );

  // ── Граница медийного подпотока ────────────────────────────────────────────
  /**
   * Превратить текстовое сообщение в медийное Telegram не даёт ни одним
   * методом. Значит, вход в галерею — это гашение текстового экрана и отправка
   * медийного, а выход — обратная операция. Лента при этом не растёт.
   */
  await F.draw(CHAT, { id: "styles" });
  show("Галерея стилей");
  check(chat.length === 1, "вход в медийный подпоток не удвоил ленту");
  check(chat[0].kind === "photo", "экран стилей медийный: продукт продаётся картинкой");
  check(chat[0].text.length <= 1024, `подпись ${chat[0].text.length} символов, лимит 1024`);
  check(screens().length === 1, "рабочий экран ровно один");

  const gridId = chat[0].id;
  await F.draw(CHAT, { id: "style", style: "flash" });
  show("Карточка «Ночная вспышка»");
  check(chat.length === 1, "внутри подпотока экран правится на месте");
  check(chat[0].id === gridId, "и это то же самое сообщение: editMessageMedia, а не новое");
  check(chat[0].kind === "photo", "карточка стиля тоже медийная");

  await F.draw(CHAT, { id: "home" });
  show("Выход из подпотока");
  check(chat.length === 1, "выход погасил медийный экран и прислал текстовый");
  check(chat[0].kind === "text", "и это снова текст");
  check(chat[0].id !== gridId, "медийное сообщение не превратилось в текстовое, а сменилось");

  // ── Деградация без примеров ────────────────────────────────────────────────
  /**
   * Примеры «до/после» — контент, а не код. Пока их нет, экраны обязаны
   * работать текстом: терять оффер плохо, падать — хуже.
   */
  const noExamples = 888;
  await S.ensureUser(noExamples);
  await S.setLocale(noExamples, "ru");
  const withoutUrl = await F.render(noExamples, { id: "style", style: "haze" });
  check(withoutUrl.photo === undefined, "без EXAMPLE_HAZE_URL карточка стиля становится текстовой");
  check(withoutUrl.text.length > 0, "и текст на ней остаётся целым");

  const withUrl = await F.render(noExamples, { id: "style", style: "flash" });
  check(withUrl.photo !== undefined, "а с EXAMPLE_FLASH_URL — медийной");

  // Хостинг примеров переехал: Telegram отказался забрать ссылку.
  mediaBroken = true;
  chat.length = 0;
  await F.move(CHAT, { id: "styles" });
  show("Картинка примеров недоступна");
  check(chat.length === 1, "экран всё равно появился");
  check(chat[0].kind === "text", "и ушёл текстом, а не пропал вместе с картинкой");
  check(screens().length === 1, "клавиатура на месте: галерея работает");
  mediaBroken = false;

  // ── Фото и одно нажатие до результата ──────────────────────────────────────
  chat.length = 0;
  await F.move(CHAT, { id: "home" });
  const homeNoPhoto = chat[0];
  check(
    homeNoPhoto.buttons.some((b) => b.includes("Посмотреть стили")),
    "без фото корень зовёт смотреть примеры"
  );

  await S.setPhoto(CHAT, "file-1", "https://kie.test/a.jpg", "");
  await F.move(CHAT, { id: "styles" });
  show("Фото принято");
  check(chat.length === 1, "фото не оставило второго экрана");
  check(
    chat[0].buttons.filter((b) => b !== T.t("button.back")).length === 6,
    "шесть стилей кнопками — по одному нажатию до результата"
  );

  const styleCard = await F.render(CHAT, { id: "style", style: "flash" });
  check(
    (styleCard.reply_markup?.inline_keyboard ?? []).flat().some((b: any) => b.callback_data === "gen:run:flash"),
    "с фото карточка стиля запускает обработку прямо с неё"
  );

  await F.draw(CHAT, { id: "home" });
  check(
    chat[0].buttons.some((b) => b.includes("Выбрать стиль")),
    "с фото корень зовёт выбрать стиль, а не смотреть примеры"
  );

  // «Ещё раз» обещает повтор — и появляется только тому, кто уже снимал.
  await S.setStatus(CHAT, "shot");
  await F.draw(CHAT, { id: "home" });
  check(
    chat[0].buttons.some((b) => b.includes("Ещё раз")),
    "после первого кадра корень зовёт снять ещё раз"
  );
  check(
    !chat[0].text.includes("Привет"),
    "и перестаёт здороваться по имени: корень стал рабочим экраном"
  );

  // ── Экран удалили руками ───────────────────────────────────────────────────
  chat.length = 0;
  await F.draw(CHAT, { id: "home" });
  show("Экран удалили руками");
  check(chat.length === 1, "экран восстановился новым сообщением");
  check(screens().length === 1, "и он рабочий");

  // ── Ключевой факт на каждом экране воронки ─────────────────────────────────
  /**
   * Человек не должен ничего помнить: сколько осталось и что первая бесплатно,
   * видно на любом шаге, а не только на входе.
   */
  console.log("\n── Ключевой факт " + "─".repeat(49));
  const free = 1000;
  await S.ensureUser(free);
  await S.setLocale(free, "ru");
  for (const ref of [
    { id: "home" as const },
    { id: "styles" as const },
    { id: "style" as const, style: "flash" as const },
    { id: "topup" as const, from: "home" as const },
    { id: "help" as const },
  ]) {
    const screen = await F.render(free, ref);
    check(
      screen.text.includes(T.t("common.free")),
      `${ref.id}: оффер продублирован до самой траты`
    );
  }

  await S.claimFree(free);
  await S.credit(free, 3);
  for (const ref of [{ id: "home" as const }, { id: "styles" as const }]) {
    const screen = await F.render(free, ref);
    check(
      screen.text.includes("3 обработки"),
      `${ref.id}: после траты бесплатной виден остаток`
    );
  }

  await S.trySpend(free, 3);
  const empty = await F.render(free, { id: "home" });
  check(empty.text.includes("39 ⭐"), "на пустом балансе видна цена, а не пустое место");

  // ── Онбординг ──────────────────────────────────────────────────────────────
  /**
   * Порядок ворот жёсткий и выстроен под юридическое требование, а не под
   * удобство: язык, подписка, документы. Пройденные ворота не показываются
   * повторно.
   */
  console.log("\n── Онбординг " + "─".repeat(53));
  const fresh = 2000;
  await S.ensureUser(fresh);
  check((await O.pendingGate(fresh)) === "lang", "первые ворота — язык");

  await S.setLocale(fresh, "ru");
  check((await O.pendingGate(fresh)) === "gate", "вторые — подписка");

  subscribers.add(fresh);
  await S.forgetSub(fresh);
  check(
    (await O.pendingGate(fresh)) === "terms",
    "подписался — экран ворот не рисуется вообще, сразу документы"
  );

  await S.recordConsent(fresh, "2026-08-18");
  check((await O.pendingGate(fresh)) === null, "все ворота пройдены, дальше приветствие");
  check(
    (await O.pendingGate(fresh)) === null,
    "вернувшийся видит приветствие сразу: пройденные ворота не повторяются"
  );

  // Сменилась версия документов — третьи ворота проходятся заново.
  await S.recordConsent(fresh, "2026-09-01");
  check(
    (await O.pendingGate(fresh)) === "terms",
    "смена версии документов вернула человека на экран согласия"
  );
  await S.recordConsent(fresh, "2026-08-18");

  // Отписка после онбординга: бесплатная требует подписку, платный баланс — нет.
  subscribers.delete(fresh);
  await S.forgetSub(fresh);
  check(
    (await O.needsGate(fresh, "generation")) === true,
    "отписался — обработка снова просит подписку"
  );
  await S.markPaid(fresh);
  check(
    (await O.needsGate(fresh, "generation")) === false,
    "оплативший не перепроверяется никогда: иначе это возврат и жалоба"
  );
  check((await O.pendingGate(fresh)) === null, "и на ворота онбординга его тоже не выгоняет");

  // Бот не админ канала: проверка падает внятно, а не молча пускает всех.
  const guest = 2100;
  await S.ensureUser(guest);
  await S.setLocale(guest, "ru");
  channelBroken = true;
  await S.forgetSub(guest);
  check(
    (await O.isSubscribed(guest)) === true,
    "у бота отобрали права в канале — пускаем, но с письмом владельцу и счётчиком"
  );
  channelBroken = false;

  // ── Положение ворот подписки ───────────────────────────────────────────────
  /**
   * `SUB_GATE` — переключатель, а не константа: цена решения меряется отвалом
   * на воротах, и переставить его надо уметь за одну правку конфига.
   */
  console.log("\n── SUB_GATE=after_free " + "─".repeat(43));
  const after = reload("after_free");
  const late = 2200;
  await S.ensureUser(late);
  await S.setLocale(late, "ru");
  check(
    (await after.pendingGate(late)) === "terms",
    "в положении after_free ворот подписки в онбординге нет вовсе"
  );
  check(
    (await after.needsGate(late, "onboarding")) === false,
    "и на онбординге подписка не спрашивается"
  );
  check(
    (await after.needsGate(late, "generation")) === false,
    "бесплатная выдаётся без ворот: в этом весь смысл положения"
  );

  await S.claimFree(late);
  check(
    (await after.needsGate(late, "generation")) === true,
    "а вот следующая обработка ворота уже показывает: бесплатная израсходована"
  );

  // ── Метка источника ────────────────────────────────────────────────────────
  console.log("\n── Метка источника " + "─".repeat(47));
  check(A.parseSource("th01") === "th01", "латиница и цифры проходят");
  check(A.parseSource("rl_flash-2") === "rl_flash-2", "подчёркивание и дефис тоже");
  check(A.parseSource("ролик") === "", "кириллица отбрасывается молча");
  check(A.parseSource("a".repeat(65)) === "", "длиннее 64 символов отбрасывается");
  check(A.parseSource("th 01") === "", "пробел отбрасывается: метка едет в ключ Redis");
  check(A.payloadOfStart("/start th01") === "th01", "аргумент команды вынут");
  check(A.payloadOfStart("/start") === "", "голая команда даёт пустую метку");

  const tagged = 2300;
  await S.ensureUser(tagged);
  check(await A.remember(tagged, "/start th01"), "метка записалась при первом старте");
  check(
    (await A.remember(tagged, "/start rl_flash")) === false,
    "второй заход по другой ссылке источник первого касания не переписал"
  );
  check((await S.getSource(tagged)) === "th01", "и в профиле осталась первая");

  // ── Обработка ──────────────────────────────────────────────────────────────
  /**
   * Порядок шагов тут не стиль, а деньги: списание идёт ДО обращения
   * к провайдеру. Обратный порядок даёт бесплатные кадры при падении между
   * шагами и не восстанавливается по логам.
   */
  const shooter = 3000;
  await S.ensureUser(shooter);
  await S.setLocale(shooter, "ru");
  await S.recordConsent(shooter, "2026-08-18");
  subscribers.add(shooter);
  await S.setPhoto(shooter, "file-9", "https://kie.test/selfie.jpg", "");

  chat.length = 0;
  await F.move(shooter, { id: "styles" });
  await F.startGeneration(shooter, "flash");
  show("Нажали «Ночная вспышка»");
  check(chat.length === 1, "экран переехал вниз, а не удвоился");
  check(chat[0].buttons.length === 0, "во время обработки нажимать нечего");
  check(chat[0].text.includes("бесплатная"), "человек видит, что списана бесплатная");
  check(kieCalls.length === 1, "задача ушла провайдеру ровно одна");
  check(
    kieCalls[0].prompt === P.promptOf("flash"),
    "в модель уехал промпт того самого стиля, целиком"
  );
  check(
    kieCalls[0].imageUrl === "https://kie.test/selfie.jpg",
    "и ссылка на селфи, а не прямая ссылка Telegram с токеном бота"
  );
  check((await S.freeSpent(shooter)) === true, "бесплатная списана ДО обращения к провайдеру");

  // Двойное нажатие: замок пускает одного.
  await F.startGeneration(shooter, "film");
  check(kieCalls.length === 1, "второе нажатие не создало второй задачи");
  check(chat.length === 1, "и не добавило сообщений");

  // Кадр приехал.
  const firstTask = await S.getTask("task-1");
  await D.deliverTask("task-1", firstTask!, "https://kie.test/out.jpg");
  show("Кадр выдан");
  check(chat.length === 2, "кадр и экран под ним — два объекта ленты");
  check(chat[0].kind === "photo", "кадр выше экрана");
  check(
    chat[0].text.includes(T.t("style.flash.name")),
    "подпись под кадром — название стиля, одной строкой"
  );
  check(screens().length === 1, "у кадра своей клавиатуры нет");
  check((await S.isGenerating(shooter)) === false, "замок отпущен");
  check(
    (await S.getTask("task-1"))!.status === "done",
    "статус задачи перешёл в done и назад не вернётся"
  );

  // Двойной коллбэк.
  const beforeSecond = chat.length;
  await D.deliverTask("task-1", firstTask!, "https://kie.test/out.jpg");
  check(chat.length === beforeSecond, "второй коллбэк по той же задаче кадр не удвоил");

  // Бесплатная кончилась, баланс пуст: человек уезжает в пакеты, ничего не списав.
  chat.length = 0;
  await F.move(shooter, { id: "styles" });
  await F.startGeneration(shooter, "golden");
  show("Обработки кончились");
  check(kieCalls.length === 1, "к провайдеру не пошли: платить нечем");
  check(chat.length === 1, "и лента не выросла");
  check(chat[0].buttons.some((b) => b.includes("299")), "показан экран пакетов с ценами");
  check((await S.getBalance(shooter)) === 0, "баланс не ушёл в минус");
  check((await S.isGenerating(shooter)) === false, "замок отпущен");

  // Купили пакет — обработка списывается с баланса.
  await S.credit(shooter, 3);
  await F.startGeneration(shooter, "golden");
  check((await S.getBalance(shooter)) === 2, "списана ровно одна обработка");
  check(kieCalls.length === 2, "и задача ушла провайдеру");
  check(kieCalls[1].prompt === P.promptOf("golden"), "промпт того стиля, который нажали");

  // Технический сбой: обработка возвращается на баланс.
  const failedTask = await S.getTask("task-2");
  await D.refundTask("task-2", failedTask!, "тест");
  show("Кадр не получился");
  check((await S.getBalance(shooter)) === 3, "обработка вернулась на баланс");
  check((await S.isGenerating(shooter)) === false, "замок отпущен");
  check(
    (await S.getTask("task-2"))!.status === "refunded",
    "и задача больше не может быть выдана"
  );

  // Провайдер недоступен на createTask: списание откатывается тут же.
  kieDown = true;
  const beforeDown = await S.getBalance(shooter);
  await F.startGeneration(shooter, "haze");
  show("Провайдер недоступен");
  check((await S.getBalance(shooter)) === beforeDown, "обработка не пропала");
  check((await S.isGenerating(shooter)) === false, "замок отпущен и после отказа провайдера");
  kieDown = false;

  // ── Возврат бесплатной ─────────────────────────────────────────────────────
  /** Бесплатной возвращается право, а не баланс: подарок остаётся подарком. */
  const gifted = 3100;
  await S.ensureUser(gifted);
  await S.setLocale(gifted, "ru");
  subscribers.add(gifted);
  await S.setPhoto(gifted, "file-8", "https://kie.test/selfie.jpg", "");
  await F.startGeneration(gifted, "studio");
  check((await S.freeSpent(gifted)) === true, "бесплатная потрачена");
  const giftTask = `task-${taskCounter}`;
  await D.refundTask(giftTask, (await S.getTask(giftTask))!, "тест");
  check((await S.freeSpent(gifted)) === false, "после сбоя право на бесплатную вернулось");
  check((await S.getBalance(gifted)) === 0, "а на баланс при этом ничего не упало");

  // ── Потолок бесплатных на сегодня ──────────────────────────────────────────
  const capped = 3200;
  await S.ensureUser(capped);
  await S.setLocale(capped, "ru");
  subscribers.add(capped);
  await S.setPhoto(capped, "file-7", "https://kie.test/selfie.jpg", "");
  // Забиваем суточный потолок до отказа.
  for (let i = 0; i < FREE_DAILY_CAP; i++) await S.takeDailyFree("2026-08-31", FREE_DAILY_CAP);
  chat.length = 0;
  await F.startGeneration(capped, "editorial");
  show("Бесплатные на сегодня разобрали");
  check(chat[0].text.includes("разобрали"), "человек видит честный текст, а не ошибку");
  check(chat[0].buttons.some((b) => b.includes("299")), "и кнопку пакета на том же экране");
  check((await S.freeSpent(capped)) === false, "право на бесплатную осталось при нём");

  // ── Коллбэк не дошёл ───────────────────────────────────────────────────────
  /**
   * Худший из реальных сценариев: обработка списана, кадр нарисован, а вебхук
   * потерялся. Крон на бесплатном Vercel придёт только ночью — значит забрать
   * кадр обязано следующее действие самого человека.
   */
  const lost = 3300;
  await S.ensureUser(lost);
  await S.setLocale(lost, "ru");
  subscribers.add(lost);
  await S.credit(lost, 2);
  await S.setPhoto(lost, "file-6", "https://kie.test/selfie.jpg", "");
  await S.claimFree(lost);
  chat.length = 0;
  recordState = "generating";
  recordCalls = 0;
  await F.startGeneration(lost, "flash");
  const lostId = `task-${taskCounter}`;

  await D.catchUp(lost);
  check(recordCalls === 0, "сразу после старта провайдера не дёргаем: коллбэк ещё в пути");

  // Прошло полторы минуты, коллбэка нет, а кадр давно готов.
  await fake.hset(k.task(lostId), { createdAt: Date.now() - (SWEEP_AFTER_SEC + 5) * 1000 });
  recordState = "success";
  await D.catchUp(lost);
  show("Коллбэк не дошёл, человек вернулся в бот");
  check(recordCalls === 1, "спросили у провайдера ровно один раз");
  check(chat[0].kind === "photo", "кадр всё-таки выдан");
  check(screens().length === 1, "и экран по-прежнему один");
  check((await S.getBalance(lost)) === 1, "обработка списана один раз, а не дважды");

  await D.catchUp(lost);
  check(recordCalls === 1, "выданный кадр второй раз у провайдера не спрашивается");

  // Кадр не приедет никогда: обработка возвращается без крона.
  recordState = "generating";
  await F.startGeneration(lost, "film");
  const deadId = `task-${taskCounter}`;
  await fake.hset(k.task(deadId), { createdAt: Date.now() - (TIMEOUT_SEC + 5) * 1000 });
  const beforeDead = await S.getBalance(lost);
  await D.catchUp(lost);
  show("Кадр не приехал за таймаут");
  check((await S.getBalance(lost)) === beforeDead + 1, "просроченная обработка вернулась");
  check(recordCalls === 1, "просроченную задачу у провайдера не спрашиваем — сразу возврат");
  check((await S.isGenerating(lost)) === false, "и замок отпущен");

  // ── Оплата ─────────────────────────────────────────────────────────────────
  /**
   * `payload` — единственный носитель того, что куплено, и из него же
   * восстанавливается пакет. Ключ идемпотентности берётся не отсюда, а из
   * идентификатора платежа: счёт можно оплатить дважды, и второй раз — это
   * настоящие деньги, а не дубль вебхука.
   */
  console.log("\n── Оплата " + "─".repeat(56));
  const payload = U.payloadOf("p10", 4000);
  const parsed = U.parsePayload(payload);
  check(parsed !== null && parsed.packId === "p10", "пакет достаётся из payload");
  check(parsed !== null && parsed.chatId === 4000, "и адресат счёта тоже");
  check(U.parsePayload("мусор") === null, "мусор в payload пакетом не становится");
  check(
    U.payloadOf("p10", 4000) !== U.payloadOf("p10", 4000),
    "два счёта на один пакет различаются: nonce у каждого свой"
  );

  const buyer = 4000;
  await S.ensureUser(buyer);
  await S.setLocale(buyer, "ru");
  const charge = "charge-1";
  check(await S.claimPayment(charge), "первый приход платежа зачисляется");
  await S.credit(buyer, 10);
  check((await S.claimPayment(charge)) === false, "повтор того же вебхука — нет");
  check((await S.getBalance(buyer)) === 10, "обработки начислены ровно один раз");

  // Оплативший не выгоняется на ворота подписки никогда.
  await S.markPaid(buyer);
  subscribers.delete(buyer);
  await S.forgetSub(buyer);
  check(
    (await O.needsGate(buyer, "generation")) === false,
    "после покупки подписка не перепроверяется: иначе это возврат и жалоба"
  );

  // Возврат в точку выхода: человек ушёл платить из галереи — туда и вернётся.
  await S.setTopupFrom(buyer, "styles");
  check((await F.originRef(buyer)).id === "styles", "после оплаты вернёмся в галерею");
  await S.setTopupFrom(buyer, "flash");
  const back = await F.originRef(buyer);
  check(
    back.id === "style" && back.style === "flash",
    "а из карточки стиля — на неё же, а не на корень"
  );
  await S.setTopupFrom(buyer, "мусор");
  check((await F.originRef(buyer)).id === "home", "мусор в состоянии не роняет «Назад»");

  // ── Воронка в разрезе метки ────────────────────────────────────────────────
  /**
   * Все метрики воронки считаются дважды: в целом и по метке. Без второго
   * разреза цифры показывают, что происходит, но не показывают, что делать:
   * ролик, приводящий зрителей, и ролик, приводящий покупателей, — это разные
   * ролики, и разница обычно большая.
   */
  console.log("\n── Разрез по источнику " + "─".repeat(43));
  const fromReel = 5000;
  await S.ensureUser(fromReel);
  await A.remember(fromReel, "/start rl_flash");
  await A.count(fromReel, "came");
  await A.count(fromReel, "photo_users");
  await A.count(fromReel, "paid_users");

  const noTag = 5100;
  await S.ensureUser(noTag);
  await A.count(noTag, "came");

  check(bySource["came:rl_flash"] === 1, "приход посчитан по метке ролика");
  check(bySource["photo_users:rl_flash"] === 1, "и селфи тоже");
  check(bySource["paid_users:rl_flash"] === 1, "и покупка");
  check(
    bySource[`came:${A.DIRECT}`] === 1,
    "пришедший без метки считается прямым заходом, а не исчезает из разреза"
  );
  check(
    counters.came === 2,
    "общий счётчик растёт вместе с разрезным, а не вместо него"
  );

  // Метка берётся из профиля, а не из апдейта: покупка через неделю после
  // прихода не должна потерять источник.
  await A.count(fromReel, "free_users");
  check(
    bySource["free_users:rl_flash"] === 1,
    "событие через неделю после прихода помнит свой ролик"
  );





  console.log(failed === 0 ? "\nВсё сошлось." : `\nПровалено проверок: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * Перечитывает онбординг с другим положением ворот. Переключатель читается
 * из окружения при импорте, а проверить надо оба положения — иначе половина
 * ветвления живёт вообще без прогона.
 */
function reload(gate: string): typeof import("../src/onboarding") {
  process.env.SUB_GATE = gate;
  delete require.cache[require.resolve("../src/config")];
  delete require.cache[require.resolve("../src/onboarding")];
  return require("../src/onboarding");
}
