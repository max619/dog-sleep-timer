import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createBot } from "./bot.js";
import { SleepStore } from "./sleeps.js";

const GROUP = -100;
const ZONE = "UTC";
const NOW = Date.UTC(2026, 9, 27, 12);

function setup() {
  const store = new SleepStore(":memory:");
  const bot = createBot({ token: "test", groupId: GROUP, timeZone: ZONE, store, now: () => NOW });
  bot.botInfo = {
    id: 1,
    is_bot: true,
    first_name: "Bot",
    username: "dog_bot",
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  } as typeof bot.botInfo;
  const calls: { method: string; payload: any }[] = [];
  let failNext: { method: string; description: string } | undefined;
  bot.api.config.use((_prev, method, payload) => {
    calls.push({ method, payload });
    if (failNext?.method === method) {
      const { description } = failNext;
      failNext = undefined;
      return Promise.resolve({ ok: false, error_code: 400, description } as any);
    }
    return Promise.resolve({ ok: true, result: { message_id: 50 + calls.length } } as any);
  });

  let updateId = 0;
  const chat = { id: GROUP, type: "supergroup", title: "Home" };
  const from = { id: 7, is_bot: false, first_name: "Caretaker" };
  const command = (text: string, chatId = GROUP) => {
    const length = text.split(" ")[0]!.length;
    return bot.handleUpdate({
      update_id: ++updateId,
      message: {
        message_id: 1,
        date: 0,
        chat: { ...chat, id: chatId },
        from,
        text,
        entities: [{ type: "bot_command", offset: 0, length }],
      },
    } as any);
  };
  const tap = (data: string, chatId = GROUP) =>
    bot.handleUpdate({
      update_id: ++updateId,
      callback_query: {
        id: "1",
        from,
        chat_instance: "1",
        data,
        message: { message_id: 2, date: 0, chat: { ...chat, id: chatId } },
      },
    } as any);
  const sent = () => calls.filter((c) => c.method === "sendMessage").at(-1)?.payload;
  const edited = () => calls.filter((c) => c.method === "editMessageText").at(-1)?.payload;
  const fail = (method: string, description: string) => {
    failNext = { method, description };
  };
  return { store, calls, command, tap, sent, edited, fail };
}

test("other chats can neither read nor change anything", async () => {
  const { store, calls, command, tap } = setup();
  await command("/sleep 10:00 11:00", 999);
  await command("/stats", 999);
  await command("/export", 999);
  await tap("asleep", 999);
  assert.equal(store.all().length, 0);
  assert.equal(calls.length, 0);
});

test("the button toggles a Timer on the Status Message", async () => {
  const { store, command, tap, sent, edited } = setup();
  await command("/status");
  assert.equal(sent().text, "Awake · Today: 0h 0m · Barks: 0");
  assert.equal(sent().reply_markup.inline_keyboard[0][0].callback_data, "asleep");

  await tap("asleep");
  assert.equal(store.timer()?.startedAt, NOW);
  assert.equal(edited().text, "😴 Asleep since 12:00 · Today: 0h 0m · Barks: 0");
  assert.equal(edited().reply_markup.inline_keyboard[0][0].callback_data, "awake");
});

test("the Bark button asks for a reason, then records the Bark and shows today's count", async () => {
  const { store, calls, command, tap, edited } = setup();
  await command("/status");
  store.addBark(NOW - 86_400_000, "other"); // Yesterday's Bark is not counted today.

  await tap("bark");
  const menu = calls.at(-2)!.payload.reply_markup.inline_keyboard.flat();
  assert.deepEqual(
    menu.map((button: any) => button.callback_data),
    ["bark:trigger", "bark:attention", "bark:other", "bark:cancel"],
  );
  assert.equal(store.barks().length, 1, "opening the menu records nothing");

  await tap("bark:cancel");
  assert.equal(store.barks().length, 1);
  assert.equal(edited().reply_markup.inline_keyboard[0][1].callback_data, "bark");

  await tap("bark:trigger");
  await tap("bark:attention");
  await tap("bark:nonsense");
  assert.deepEqual(store.barks().slice(1).map((bark) => ({ ...bark })), [
    { barkedAt: NOW, reason: "trigger" },
    { barkedAt: NOW, reason: "attention" },
  ]);
  assert.equal(edited().text, "Awake · Today: 0h 0m · Barks: 2");
});

test("Barks saved before reasons existed become Other", () => {
  const path = join(mkdtempSync(join(tmpdir(), "barks-")), "db.sqlite");
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE barks (id INTEGER PRIMARY KEY, barked_at INTEGER NOT NULL)");
  old.exec("INSERT INTO barks (barked_at) VALUES (5)");
  old.close();
  assert.deepEqual(new SleepStore(path).barks().map((bark) => ({ ...bark })), [{ barkedAt: 5, reason: "other" }]);
});

test("stale buttons change nothing", async () => {
  const { store, tap } = setup();
  await tap("awake");
  assert.equal(store.all().length, 0);

  store.add(NOW - 1000, null);
  await tap("asleep");
  assert.equal(store.all().length, 1);
  assert.equal(store.timer()?.startedAt, NOW - 1000);
});

test("/status replaces the Status Message and retires the old buttons", async () => {
  const { store, calls, command } = setup();
  await command("/status");
  const first = store.statusMessageId();
  await command("/status");
  assert.notEqual(store.statusMessageId(), first);
  const retired = calls.find((c) => c.method === "editMessageReplyMarkup");
  assert.equal(retired?.payload.message_id, first);
});

test("a deleted Status Message is replaced, and an unchanged one is left alone", async () => {
  const { store, calls, command, tap, fail } = setup();
  await command("/status");
  const first = store.statusMessageId();

  fail("editMessageText", "Bad Request: message is not modified");
  await tap("awake");
  assert.equal(store.statusMessageId(), first);

  fail("editMessageText", "Bad Request: message to edit not found");
  await tap("awake");
  assert.notEqual(store.statusMessageId(), first);
  assert.equal(calls.filter((c) => c.method === "sendMessage").length, 2);
});

test("/awake ends the Timer at the stated time and rejects bad times", async () => {
  const { store, command, sent } = setup();
  await command("/awake");
  assert.equal(sent().text, "No Timer is running.");

  store.add(NOW - 2 * 3_600_000, null); // Started at 10:00.
  await command("/awake nonsense");
  assert.equal(sent().text, "Use /awake or /awake 14:40.");
  await command("/awake 09:00");
  assert.match(sent().text, /before the Timer started/);
  assert.ok(store.timer());

  await command("/awake 11:30");
  assert.equal(store.timer(), undefined);
  assert.equal(store.all()[0]?.endedAt, Date.UTC(2026, 9, 27, 11, 30));
  assert.match(sent().text, /10:00–11:30/);
});

test("/sleep saves, reports overlaps and accepts the /sleep@bot form", async () => {
  const { store, command, sent } = setup();
  await command("/sleep@dog_bot 10:00 11:00");
  assert.equal(store.all().length, 1);
  await command("/sleep 10:30 11:30");
  assert.match(sent().text, /^Overlaps .*10:00–11:00\. Nothing saved\.$/);
  assert.equal(store.all().length, 1);
  await command("/sleep nonsense");
  assert.match(sent().text, /^Use \/sleep/);
});

test("deleting takes a confirmation, and cancelling keeps the Sleep", async () => {
  const { store, command, tap, sent, edited } = setup();
  await command("/sleeps");
  assert.equal(sent().text, "No Sleeps in the last 7 days.");

  await command("/sleep 10:00 11:00");
  await command("/sleeps");
  const [button] = sent().reply_markup.inline_keyboard[0];
  assert.equal(button.callback_data, "delete:1");

  await tap("delete:1");
  assert.match(edited().text, /^Delete .*10:00–11:00\?$/);
  assert.equal(store.all().length, 1);

  await tap("cancel");
  assert.equal(edited().text, "Nothing deleted.");
  assert.equal(store.all().length, 1);

  await tap("confirm:1");
  assert.equal(store.all().length, 0);
  await tap("delete:1");
  assert.equal(edited().text, "That Sleep is already gone.");
});

test("/sleeps leaves out Sleeps older than 7 days", async () => {
  const { store, command, sent } = setup();
  store.add(Date.UTC(2026, 9, 20, 10), Date.UTC(2026, 9, 20, 11));
  store.add(Date.UTC(2026, 9, 21, 10), Date.UTC(2026, 9, 21, 11));
  await command("/sleeps");
  assert.equal(sent().reply_markup.inline_keyboard.length, 1);
});

test("/stats reports totals and the average", async () => {
  const { store, command, sent } = setup();
  await command("/stats");
  assert.equal(sent().text, "No Sleeps recorded yet.");

  store.add(Date.UTC(2026, 9, 26, 10), Date.UTC(2026, 9, 26, 12));
  store.addBark(Date.UTC(2026, 9, 26, 9), "trigger");
  store.addBark(Date.UTC(2026, 9, 26, 10), "trigger");
  store.addBark(Date.UTC(2026, 9, 26, 23, 59), "attention");
  await command("/stats");
  assert.equal(
    sent().text,
    "Mon 26 Oct: 2h 0m · Barks: 3 (Trigger 2, Attention 1, Other 0)\nTue 27 Oct: 0h 0m (so far) · Barks: 0\n\nDaily Average: 2h 0m (excludes today)",
  );
});

test("/export sends a CSV document", async () => {
  const { store, calls, command } = setup();
  store.add(Date.UTC(2026, 9, 26, 10), Date.UTC(2026, 9, 26, 12));
  await command("/export");
  assert.equal(calls.at(-1)?.method, "sendDocument");
  assert.equal(calls.at(-1)?.payload.document.filename, "sleeps.csv");
});
