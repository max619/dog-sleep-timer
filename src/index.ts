import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { COMMANDS, createBot } from "./bot.js";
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

const dbPath = process.env.DB_PATH ?? "data/sleeps.db";
mkdirSync(dirname(dbPath), { recursive: true });

const bot = createBot({
  token: required("BOT_TOKEN"),
  groupId,
  timeZone,
  store: new SleepStore(dbPath),
});

process.once("SIGTERM", () => bot.stop());
process.once("SIGINT", () => bot.stop());

// Only a convenience, and it fails while GROUP_ID is still 0 during setup, so it must not stop the bot.
await bot.api
  .setMyCommands(COMMANDS, { scope: { type: "chat", chat_id: groupId } })
  .catch(console.error);

await bot.start();
