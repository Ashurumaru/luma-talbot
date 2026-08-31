import {
  ADMIN_IDS,
  BOT_TOKEN,
  OWNER_CHAT_ID,
  PUBLIC_URL,
  TELEGRAM_WEBHOOK_SECRET,
} from "../src/config";
import { LOCALES, tr } from "../src/i18n";

/**
 * Ставит вебхук и меню команд. Отдельный процесс, а не работа бота: на вебхуке
 * это был бы лишний запрос к Telegram на каждом апдейте.
 *
 *   npm run set-webhook      поставить
 *   npm run drop-webhook     снять
 */
async function main(): Promise<void> {
  if (!BOT_TOKEN) throw new Error("BOT_TOKEN is unset");
  const drop = process.argv.includes("--drop");

  if (drop) {
    console.log(await call("deleteWebhook", { drop_pending_updates: true }));
    return;
  }

  if (!PUBLIC_URL) throw new Error("PUBLIC_URL is unset");
  console.log(
    await call("setWebhook", {
      url: `${PUBLIC_URL}/api/bot`,
      secret_token: TELEGRAM_WEBHOOK_SECRET || undefined,
      allowed_updates: ["message", "callback_query", "pre_checkout_query"],
      drop_pending_updates: true,
    })
  );

  // Меню на обоих языках: Telegram умеет область видимости по языку, и
  // англоязычный человек не должен читать русские подписки команд.
  const names = ["start", "styles", "topup", "help", "delete"] as const;
  for (const locale of LOCALES) {
    const T = tr(locale);
    const commands = names.map((command) => ({
      command,
      description: T.t(`command.${command}`),
    }));
    console.log(
      locale,
      await call("setMyCommands", {
        commands,
        // Русская локаль ставится ещё и по умолчанию: она же общая.
        ...(locale === "ru" ? {} : { language_code: locale }),
      })
    );
  }

  // Админка не в общем меню, а в личном: Telegram умеет область видимости
  // по чату. Иначе /admin висел бы в подсказках у всех — и его бы жали.
  const T = tr("ru");
  const commands = [
    ...names.map((command) => ({ command, description: T.t(`command.${command}`) })),
    { command: "admin", description: T.t("command.admin") },
  ];
  for (const chatId of [OWNER_CHAT_ID, ...ADMIN_IDS].filter(Boolean)) {
    console.log(
      chatId,
      await call("setMyCommands", { commands, scope: { type: "chat", chat_id: chatId } })
    );
  }

  console.log(await call("getWebhookInfo", {}));
}

async function call(method: string, body: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
