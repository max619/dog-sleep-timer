import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { COMMANDS, createBot, logError } from "./bot.js";
import { SleepStore } from "./sleeps.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const groupId = Number(required("GROUP_ID"));
if (!Number.isInteger(groupId)) throw new Error("GROUP_ID must be an integer");
const timeZone = required("TIME_ZONE");
new Intl.DateTimeFormat("en-US", { timeZone }); // Throws on an unknown zone, before any time is misread.

const proxyUrl = process.env.SOCKS_PROXY_URL || undefined;
// The message leaves out the value, because it can contain the proxy's password.
if (proxyUrl && !/^socks5h?:$/.test(URL.parse(proxyUrl)?.protocol ?? "")) {
  throw new Error("SOCKS_PROXY_URL must look like socks5h://user:password@host:1080");
}

const dbPath = process.env.DB_PATH ?? "data/sleeps.db";
mkdirSync(dirname(dbPath), { recursive: true });

const bot = createBot({
  token: required("BOT_TOKEN"),
  groupId,
  timeZone,
  store: new SleepStore(dbPath),
  proxyUrl,
});

process.once("SIGTERM", () => bot.stop());
process.once("SIGINT", () => bot.stop());

// Only a convenience, and it fails while GROUP_ID is still 0 during setup, so it must not stop the bot.
await bot.api
  .setMyCommands(COMMANDS, { scope: { type: "chat", chat_id: groupId } })
  .catch((error) => logError(bot, error));

await bot.start();
