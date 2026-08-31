/**
 * Прогон критичных мест состояния на заглушке KV. Без сети и без секретов.
 *
 * Здесь проверяются шесть денежных инвариантов из CLAUDE.md и связи сроков
 * между собой. Ревью такие вещи не ловит: правка одного числа в config
 * не ломает ни типы, ни экраны — только деньги.
 *
 *   npx tsx scripts/check-state.ts
 */
import { FakeRedis } from "./fake-redis";

// Подменяем модуль KV до того, как его затянет store.
const kvPath = require.resolve("../src/kv");
const fake = new FakeRedis();
import { k } from "../src/keys";
require.cache[kvPath] = {
  id: kvPath,
  filename: kvPath,
  loaded: true,
  exports: {
    redis: fake,
    k,
    num: (v: unknown, f = 0) => (typeof v === "number" ? v : Number(v) || f),
    dayKey: () => "2026-08-31",
    bump: async () => {},
    bumpSrc: async () => {},
    measure: async () => {},
  },
} as any;

const S = require("../src/store") as typeof import("../src/store");
const {
  CHAT_LOCK_TTL_SEC,
  CHAT_LOCK_WAIT_MS,
  FREE_DAILY_CAP,
  GEN_LOCK_TTL_SEC,
  KIE_TIMEOUT_MS,
  PHOTO_TTL_SEC,
  SUB_CACHE_SEC,
  SWEEP_AFTER_SEC,
  TASK_TTL_SEC,
  TIMEOUT_SEC,
  WEBHOOK_TIMEOUT_MS,
} = require("../src/config") as typeof import("../src/config");

let failed = 0;
function check(ok: boolean, label: string): void {
  console.log(`${ok ? "  ok " : "FAIL "} ${label}`);
  if (!ok) failed++;
}

function head(title: string): void {
  console.log(`\n── ${title} ${"─".repeat(Math.max(0, 62 - title.length))}`);
}

const DAY = "2026-08-31";

async function main(): Promise<void> {
  const chat = 777;

  head("Профиль");
  await S.ensureUser(chat);
  check((await S.getUser(chat)).status === "started", "профиль создан со статусом started");
  check((await S.getUser(chat)).locale === "ru", "локаль по умолчанию ru, пока человек не выбрал");
  check((await S.hasLocale(chat)) === false, "но ворота языка ещё не пройдены");

  await S.setLocale(chat, "en");
  check((await S.getLocale(chat)) === "en", "выбранная локаль запомнилась");
  check((await S.hasLocale(chat)) === true, "и ворота языка засчитаны");

  // Мусор в KV не должен пролезть в экран: набор локалей мог поменяться.
  await fake.hset(k.user(chat), { locale: "фарси" });
  check((await S.getLocale(chat)) === "ru", "неизвестная локаль из KV читается как ru");
  await S.setLocale(chat, "ru");

  await S.credit(chat, 24);
  await S.ensureUser(chat);
  check((await S.getBalance(chat)) === 24, "повторный /start не сбросил баланс");

  // ── Инвариант: баланс не уходит в минус ────────────────────────────────────
  head("Баланс не уходит в минус");
  check((await S.trySpend(chat, 10)) === 14, "первое списание 10: остаток 14");
  check((await S.trySpend(chat, 14)) === 0, "второе списание 14: остаток 0");
  check((await S.trySpend(chat, 1)) === null, "третье списание отклонено");
  check((await S.getBalance(chat)) === 0, "баланс не ушёл в минус");

  // Списание — одна атомарная операция с проверкой результата, а не
  // «прочитал, посчитал, записал»: между чтением и записью пролезает второе
  // нажатие, и человек уходит в минус.
  await S.credit(chat, 1);
  const race = await Promise.all([S.trySpend(chat, 1), S.trySpend(chat, 1)]);
  check(
    race.filter((r) => r !== null).length === 1,
    `две одновременные покупки за одну обработку: прошла одна (${race})`
  );
  check((await S.getBalance(chat)) === 0, "и баланс остался нулём, а не минус единицей");

  // ── Инвариант 1: двойное нажатие списывает один раз ────────────────────────
  head("Двойное нажатие");
  const locks = await Promise.all([S.acquireGenLock(chat), S.acquireGenLock(chat)]);
  const token = locks.find(Boolean)!;
  check(locks.filter(Boolean).length === 1, `замок обработки взят один раз (${locks})`);
  check((await S.isGenerating(chat)) === true, "стадия «идёт работа» выводится из замка");

  // Опоздавший возврат по старой задаче не должен снимать чужой замок.
  await S.releaseGenLock(chat, "l-чужой-токен");
  check((await S.acquireGenLock(chat)) === null, "чужой токен замок не снял");
  await S.releaseGenLock(chat, token);
  check((await S.isGenerating(chat)) === false, "свой токен замок снял");

  // ── Инварианты 2 и 3: один кадр и один возврат ─────────────────────────────
  head("Двойной колбэк и единственный возврат");
  await S.createTaskRecord("t1", chat, "flash", 1, false, "lock-1");
  const t1 = await S.getTask("t1");
  check(
    t1?.style === "flash" && t1.cost === 1 && t1.status === "pending",
    "стиль, цена и статус лежат в задаче, а не берутся из состояния при выдаче"
  );

  const sends = await Promise.all([S.claimTask("t1", "done"), S.claimTask("t1", "done")]);
  check(sends.filter(Boolean).length === 1, `двойной колбэк отдаёт кадр один раз (${sends})`);

  // Одно поле статуса вместо двух флагов: состояние «и выдано, и возвращено»
  // невыразимо в принципе, а не «не должно случаться».
  check(
    (await S.claimTask("t1", "refunded")) === false,
    "выданную задачу нельзя вернуть: переход только из pending"
  );
  check((await S.getTask("t1"))!.status === "done", "статус остался done");

  await S.createTaskRecord("t2", chat, "film", 1, false, "lock-2");
  const refunds = await Promise.all([
    S.claimTask("t2", "refunded"),
    S.claimTask("t2", "refunded"),
  ]);
  check(refunds.filter(Boolean).length === 1, `возврат происходит ровно один раз (${refunds})`);
  check(
    (await S.claimTask("t2", "done")) === false,
    "возвращённую задачу нельзя выдать: гонка коллбэка с таймаутом не даст и кадр, и деньги"
  );

  // Выдача не удалась — откат в pending, чтобы добор попробовал ещё раз.
  await S.createTaskRecord("t3", chat, "golden", 1, false, "lock-3");
  await S.claimTask("t3", "done");
  await S.unclaimTask("t3", "done");
  check((await S.getTask("t3"))!.status === "pending", "неудачная отправка вернула задачу в очередь");
  check((await S.claimTask("t3", "done")) === true, "и её снова можно выдать");

  // ── Инвариант 4: платёж зачисляется один раз ───────────────────────────────
  head("Платёж");
  const payload = "pack:p10:777:abc123";
  const pays = await Promise.all([S.claimPayment(payload), S.claimPayment(payload)]);
  check(pays.filter(Boolean).length === 1, `обработки зачисляются один раз на платёж (${pays})`);
  check(
    (await S.claimPayment("pack:p10:777:другой")) === true,
    "второй счёт того же пакета зачисляется отдельно: nonce у каждого свой"
  );

  // ── Инвариант 5: бесплатная одна на человека ───────────────────────────────
  head("Бесплатная обработка");
  const free = 900;
  await S.ensureUser(free);
  check((await S.freeSpent(free)) === false, "новый человек бесплатную ещё не тратил");
  const claims = await Promise.all([S.claimFree(free), S.claimFree(free)]);
  check(claims.filter(Boolean).length === 1, `бесплатная выдаётся один раз на человека (${claims})`);
  check((await S.freeSpent(free)) === true, "и это видно с любого экрана");

  // Обработка не пошла — право возвращается: тратится результат, а не попытка.
  await S.releaseFree(free);
  check((await S.claimFree(free)) === true, "после технического сбоя право на бесплатную вернулось");

  // Потолок суток: атомарный INCR, а не пара GET+SET. Между двумя командами
  // помещается второй процесс, и потолок в 100 превращается в 130.
  head("Суточный потолок бесплатных");
  const CAP = 3;
  const takes = await Promise.all([
    S.takeDailyFree(DAY, CAP),
    S.takeDailyFree(DAY, CAP),
    S.takeDailyFree(DAY, CAP),
    S.takeDailyFree(DAY, CAP),
    S.takeDailyFree(DAY, CAP),
  ]);
  check(
    takes.filter(Boolean).length === CAP,
    `пять одновременных заходов при потолке ${CAP}: прошли ${takes.filter(Boolean).length}`
  );
  check((await S.dailyFreeUsed(DAY)) === CAP, "счётчик не перевалил за потолок");
  await S.returnDailyFree(DAY);
  check((await S.dailyFreeUsed(DAY)) === CAP - 1, "несостоявшаяся выдача вернула место");
  check(FREE_DAILY_CAP > 0, `боевой потолок задан (${FREE_DAILY_CAP})`);

  // ── Согласие ───────────────────────────────────────────────────────────────
  head("Согласие");
  check((await S.hasConsent(chat, "v1")) === false, "без записи согласия нет");
  await S.recordConsent(chat, "v1");
  check((await S.hasConsent(chat, "v1")) === true, "согласие зафиксировано");
  check(
    (await S.hasConsent(chat, "v2")) === false,
    "сменилась версия документов — согласие спрашивается заново"
  );
  const consent = await S.getConsent(chat);
  check(
    consent !== null && consent.version === "v1" && consent.acceptedAt > 0,
    "записаны и версия, и время: без них согласие юридически не существует"
  );
  const twice = await Promise.all([S.markConsented(chat), S.markConsented(chat)]);
  check(twice.filter(Boolean).length === 1, `в воронке согласие считается один раз (${twice})`);

  // ── Подписка ───────────────────────────────────────────────────────────────
  head("Кэш подписки");
  check((await S.cachedSub(chat)) === null, "пустой кэш значит «не знаем», а не «не подписан»");
  await S.cacheSub(chat, true);
  check((await S.cachedSub(chat)) === true, "положительный ответ закэширован");
  const subTtl = await fake.ttl(k.sub(chat));
  check(
    subTtl > 0 && subTtl <= SUB_CACHE_SEC,
    `у кэша подписки есть срок (${subTtl} с при потолке ${SUB_CACHE_SEC})`
  );
  await S.cacheSub(chat, false);
  check((await S.cachedSub(chat)) === false, "отрицательный ответ тоже кэшируется");
  await S.forgetSub(chat);
  check((await S.cachedSub(chat)) === null, "«Я подписался» сбрасывает кэш: ответ нужен свежий");

  // ── Метка источника ────────────────────────────────────────────────────────
  head("Метка источника");
  const guest = 1200;
  await S.ensureUser(guest);
  check((await S.rememberSource(guest, "th01")) === true, "первая метка записалась");
  check(
    (await S.rememberSource(guest, "rl_flash")) === false,
    "второй /start по другой ссылке метку не перезаписал"
  );
  check((await S.getSource(guest)) === "th01", "источник первого касания остался прежним");
  check((await S.allSources()).includes("th01"), "метка попала в список встреченных");

  // ── Фото ───────────────────────────────────────────────────────────────────
  head("Фото");
  await S.setPhoto(chat, "file-1", "https://kie.test/a.jpg", "album-7");
  const photoTtl = await fake.ttl(k.photo(chat));
  check(
    photoTtl > 0 && photoTtl <= PHOTO_TTL_SEC,
    `у ссылки на фото есть срок (${photoTtl} с)`
  );
  check(
    PHOTO_TTL_SEC < 24 * 60 * 60,
    "срок короче обещанных kie суток хранения: мёртвая ссылка не должна дожить до нажатия"
  );
  const photo = await S.getPhoto(chat);
  check(
    photo?.fileId === "file-1" && photo.mgid === "album-7",
    "file_id и альбом лежат рядом со ссылкой: протухшую можно перезалить молча"
  );
  await S.refreshPhotoUrl(chat, "https://kie.test/b.jpg");
  const fresh = await S.getPhoto(chat);
  check(
    fresh?.kieUrl === "https://kie.test/b.jpg" && fresh.fileId === "file-1",
    "перезаливка обновила ссылку, не тронув file_id"
  );

  await S.credit(chat, 5);
  await S.clearPhoto(chat);
  check(
    (await S.hasPhoto(chat)) === false && (await S.getBalance(chat)) === 5,
    "«Новое селфи» сбросило фото и сохранило баланс: он привязан к человеку"
  );

  // ── Экран ──────────────────────────────────────────────────────────────────
  head("Экран");
  await S.setScreen(chat, 4242, "text");
  check((await S.getScreen(chat))?.messageId === 4242, "id экрана запомнился");
  check((await S.getScreen(chat))?.kind === "text", "и его тип — без него неизвестно, чем править");
  await S.setScreen(chat, 4243, "media");
  check((await S.getScreen(chat))?.kind === "media", "медийный экран отличается от текстового");

  // Переезд экрана вниз — одно действие, а не два. Двое одновременно читающих
  // один и тот же id удаляют одно сообщение дважды и присылают два новых.
  const takes2 = await Promise.all([S.takeScreen(chat), S.takeScreen(chat)]);
  check(
    takes2.filter((r) => r !== null).length === 1,
    `id экрана достался ровно одному (GETDEL, а не GET плюс DEL): ${JSON.stringify(takes2)}`
  );
  check((await S.getScreen(chat)) === null, "и после переезда экрана в состоянии нет");

  // ── Очередь на чат ─────────────────────────────────────────────────────────
  head("Очередь на чат");
  const line = await Promise.all([S.acquireChatLock(chat), S.acquireChatLock(chat)]);
  const mine = line.find(Boolean)!;
  check(line.filter(Boolean).length === 1, `в чат пущен один (${line})`);
  await S.releaseChatLock(chat, "c-чужой-токен");
  check((await S.acquireChatLock(chat)) === null, "чужой токен очередь не двинул");
  await S.releaseChatLock(chat, mine);
  const next = await S.acquireChatLock(chat);
  check(next !== null, "свой токен очередь отпустил");
  await S.releaseChatLock(chat, next!);

  // Замок обработки и замок очереди — разные ключи: кадр рисуется минуту,
  // а очередь держится секунды, и один ключ на двоих запер бы человека надолго.
  const busy = (await S.acquireGenLock(chat))!;
  const during = await S.acquireChatLock(chat);
  check(during !== null, "очередь берётся и во время обработки");
  await S.releaseChatLock(chat, during!);
  await S.releaseGenLock(chat, busy);

  // ── Очередь добора ─────────────────────────────────────────────────────────
  head("Очередь добора");
  const stale = await S.pendingOlderThan(Date.now() + 1000);
  check(stale.includes("t2"), `в очереди добора висят задачи: ${stale.join(",")}`);
  await S.forgetPending("t1");
  await S.forgetPending("t2");
  check((await S.pendingSize()) === 1, "выданные и возвращённые задачи ушли из очереди");
  const oldest = await S.oldestPendingAt();
  check(oldest > 0 && oldest <= Date.now(), `возраст старейшей читается (${oldest})`);
  await S.forgetPending("t3");
  check((await S.oldestPendingAt()) === 0, "пустая очередь не даёт возраста");

  // ── Удаление ───────────────────────────────────────────────────────────────
  head("/delete");
  const doomed = 1500;
  await S.ensureUser(doomed);
  await S.touchUser(doomed, "Слава", "slavafan");
  await S.credit(doomed, 7);
  await S.recordConsent(doomed, "v1");
  await S.setPhoto(doomed, "f", "https://kie.test/c.jpg");
  await S.claimFree(doomed);
  check((await S.findByUsername("slavafan")) === doomed, "человек ищется по юзернейму");

  await S.purgeUser(doomed);
  check((await S.userExists(doomed)) === false, "профиль удалён");
  check((await S.getBalance(doomed)) === 0, "баланс сгорел");
  check((await S.getConsent(doomed)) === null, "запись согласия удалена: онбординг заново");
  check((await S.hasPhoto(doomed)) === false, "фото удалено");
  check((await S.findByUsername("slavafan")) === null, "индекс юзернеймов почищен");
  check(
    (await S.recentUsers(10)).includes(doomed) === false,
    "и человек ушёл из индекса людей"
  );
  check(
    (await S.freeSpent(doomed)) === false,
    "право на бесплатную ушло вместе с профилем: наказывать передумавшего нечем"
  );

  // ── Сроки ──────────────────────────────────────────────────────────────────
  /**
   * Сроки связаны друг с другом, и разъехаться они могут молча: правка одного
   * числа в config ничего не сломает ни в типах, ни на экранах — только в деньгах.
   */
  head("Связь сроков");
  check(
    TASK_TTL_SEC >= 2 * 24 * 60 * 60,
    `запись задачи переживает два прихода суточного крона (${TASK_TTL_SEC} с)`
  );
  check(
    GEN_LOCK_TTL_SEC > TIMEOUT_SEC,
    "замок обработки живёт дольше таймаута: возврат успевает снять его сам"
  );
  check(
    SWEEP_AFTER_SEC * 1000 > WEBHOOK_TIMEOUT_MS,
    "аварийный добор начинается позже, чем умирает вебхук: живые задачи не дёргаем"
  );
  check(
    TIMEOUT_SEC > SWEEP_AFTER_SEC,
    "возврат по таймауту наступает позже добора: сначала спрашиваем, потом возвращаем"
  );
  check(
    CHAT_LOCK_TTL_SEC * 1000 >= WEBHOOK_TIMEOUT_MS,
    "замок чата переживает самый долгий обработчик"
  );
  check(
    CHAT_LOCK_WAIT_MS < WEBHOOK_TIMEOUT_MS,
    "ожидание очереди короче срока вебхука: ждать дольше собственной смерти незачем"
  );
  check(
    KIE_TIMEOUT_MS < WEBHOOK_TIMEOUT_MS,
    "потолок ожидания kie умещается внутри срока вебхука"
  );

  console.log(failed === 0 ? "\nВсё сошлось." : `\nПровалено проверок: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
