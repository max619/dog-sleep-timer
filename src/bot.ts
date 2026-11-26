import { Bot, GrammyError, InlineKeyboard, InputFile } from "grammy";
import { inspect } from "node:util";
import { SocksProxyAgent } from "socks-proxy-agent";
import {
  BARK_REASONS,
  dailyTotal,
  parseManualEntry,
  stats,
  toCsv,
  type BarkReason,
  type Sleep,
  type SleepStore,
} from "./sleeps.js";
import {
  addDays,
  formatDate,
  formatDuration,
  latestOccurrence,
  localClock,
  localDate,
  parseClock,
  toInstant,
} from "./time.js";

export const COMMANDS = [
  { command: "status", description: "Post a new Status Message" },
  { command: "awake", description: "End the Timer now, or at a time: /awake 14:40" },
  { command: "sleep", description: "Add a Manual Entry: /sleep 13:10 14:40" },
  { command: "sleeps", description: "List the last 7 days, to delete a Sleep" },
  { command: "stats", description: "Show the last 7 Daily Totals, Barks and the Daily Average" },
  { command: "export", description: "Send every finished Sleep as a CSV file" },
];

// Network errors quote the request URL, which contains the token.
export function logError(bot: Bot, error: unknown) {
  console.error(inspect(error).replaceAll(bot.token, "***"));
}

type BotOptions = {
  token: string;
  groupId: number;
  timeZone: string;
  store: SleepStore;
  proxyUrl?: string;
  now?: () => number;
};

export function createBot({ token, groupId, timeZone, store, proxyUrl, now = Date.now }: BotOptions) {
  const bot = new Bot(
    token,
    proxyUrl ? { client: { baseFetchConfig: { agent: new SocksProxyAgent(proxyUrl) } } } : undefined,
  );

  const describe = ({ startedAt, endedAt }: Sleep) => {
    const end = endedAt === null ? "now" : localClock(endedAt, timeZone);
    const date = formatDate(localDate(startedAt, timeZone));
    return `${date} ${localClock(startedAt, timeZone)}–${end}`;
  };

  const barksOn = (date: string) =>
    store.barks().filter(({ barkedAt }) => localDate(barkedAt, timeZone) === date);

  const barkSummary = (date: string) => {
    const barks = barksOn(date);
    if (barks.length === 0) return "Barks: 0";
    const count = (reason: BarkReason) => barks.filter((bark) => bark.reason === reason).length;
    return `Barks: ${barks.length} (Trigger ${count("trigger")}, Attention ${count("attention")}, Other ${count("other")})`;
  };

  const statusText = () => {
    const current = now();
    const today = localDate(current, timeZone);
    const total = `${formatDuration(dailyTotal(store.all(), today, current, timeZone))} · Barks: ${barksOn(today).length}`;
    const timer = store.timer();
    if (!timer) return `Awake · Today: ${total}`;
    const startDate = localDate(timer.startedAt, timeZone);
    const since = localClock(timer.startedAt, timeZone);
    // A date makes a forgotten Timer obvious.
    return `😴 Asleep since ${startDate === today ? since : `${formatDate(startDate)} ${since}`} · Today: ${total}`;
  };

  const statusKeyboard = () =>
    (store.timer()
      ? new InlineKeyboard().text("Awake", "awake")
      : new InlineKeyboard().text("Asleep", "asleep")
    ).text("Bark", "bark");

  const postStatus = async () => {
    const previous = store.statusMessageId();
    const sent = await bot.api.sendMessage(groupId, statusText(), { reply_markup: statusKeyboard() });
    store.setStatusMessageId(sent.message_id);
    // The old message may already be deleted, which is fine.
    if (previous) await bot.api.editMessageReplyMarkup(groupId, previous).catch(() => {});
  };

  const refreshStatus = async () => {
    const id = store.statusMessageId();
    if (!id) return postStatus();
    try {
      await bot.api.editMessageText(groupId, id, statusText(), { reply_markup: statusKeyboard() });
    } catch (error) {
      if (!(error instanceof GrammyError) || error.error_code !== 400) throw error;
      if (!error.description.includes("message is not modified")) await postStatus();
    }
  };

  // Being in the Household Group is what makes someone a Caretaker. The log line reveals the group's ID during setup.
  bot.use((ctx, next) => {
    if (ctx.chat?.id === groupId) return next();
    console.log(`Ignoring update from chat ${ctx.chat?.id}`);
  });

  bot.command("status", () => postStatus());

  bot.command("awake", async (ctx) => {
    const text = ctx.match.trim();
    const clock = parseClock(text);
    if (text && !clock) return void (await ctx.reply("Use /awake or /awake 14:40."));
    const timer = store.timer();
    const endedAt = clock ? latestOccurrence(clock, now(), timeZone) : now();
    const result = store.endTimer(endedAt);
    if (result === "no-timer") return void (await ctx.reply("No Timer is running."));
    if (result === "before-start") {
      return void (await ctx.reply(`That is before the Timer started: ${describe(timer!)}.`));
    }
    await refreshStatus();
    await ctx.reply(`Saved ${describe({ ...timer!, endedAt })}.`);
  });

  bot.command("sleep", async (ctx) => {
    const entry = parseManualEntry(ctx.match, now(), timeZone);
    if ("error" in entry) return void (await ctx.reply(entry.error));
    const conflict = store.add(entry.startedAt, entry.endedAt);
    if (conflict) return void (await ctx.reply(`Overlaps ${describe(conflict)}. Nothing saved.`));
    await refreshStatus();
    await ctx.reply(`Saved ${describe({ id: 0, ...entry })}.`);
  });

  bot.command("sleeps", async (ctx) => {
    const current = now();
    const cutoff = toInstant(
      addDays(localDate(current, timeZone), -6),
      { hour: 0, minute: 0 },
      timeZone,
    );
    const recent = store.all().filter((sleep) => (sleep.endedAt ?? current) > cutoff);
    if (recent.length === 0) return void (await ctx.reply("No Sleeps in the last 7 days."));
    const keyboard = InlineKeyboard.from(
      recent.map((sleep) => [InlineKeyboard.text(describe(sleep), `delete:${sleep.id}`)]),
    );
    await ctx.reply("Tap a Sleep to delete it.", { reply_markup: keyboard });
  });

  bot.command("stats", async (ctx) => {
    const current = now();
    const { days, average } = stats(store.all(), current, timeZone);
    if (days.length === 0) return void (await ctx.reply("No Sleeps recorded yet."));
    const today = localDate(current, timeZone);
    const lines = days.map(
      ({ date, total }) =>
        `${formatDate(date)}: ${formatDuration(total)}${date === today ? " (so far)" : ""} · ${barkSummary(date)}`,
    );
    const summary =
      average === null
        ? "Daily Average: needs one finished day"
        : `Daily Average: ${formatDuration(average)} (excludes today)`;
    await ctx.reply([...lines, "", summary].join("\n"));
  });

  bot.command("export", (ctx) =>
    ctx.replyWithDocument(
      new InputFile(new TextEncoder().encode(toCsv(store.all(), timeZone)), "sleeps.csv"),
    ),
  );

  bot.callbackQuery("asleep", async (ctx) => {
    // A stale button changes nothing and only refreshes the Status Message.
    const conflict = store.timer() ? undefined : store.add(now(), null);
    await refreshStatus();
    await ctx.answerCallbackQuery(conflict ? `Overlaps ${describe(conflict)}.` : undefined);
  });

  bot.callbackQuery("awake", async (ctx) => {
    store.endTimer(now());
    await refreshStatus();
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("bark", async (ctx) => {
    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard()
        .text("Trigger", "bark:trigger")
        .text("Asks for attention", "bark:attention")
        .text("Other", "bark:other")
        .row()
        .text("Cancel", "bark:cancel"),
    });
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(new RegExp(`^bark:(${BARK_REASONS.join("|")}|cancel)$`), async (ctx) => {
    const choice = ctx.match[1]!;
    if (choice !== "cancel") store.addBark(now(), choice as BarkReason);
    await refreshStatus();
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^delete:(\d+)$/, async (ctx) => {
    const sleep = store.get(Number(ctx.match[1]));
    if (!sleep) await ctx.editMessageText("That Sleep is already gone.");
    else {
      await ctx.editMessageText(`Delete ${describe(sleep)}?`, {
        reply_markup: new InlineKeyboard()
          .text("Yes, delete", `confirm:${sleep.id}`)
          .text("Cancel", "cancel"),
      });
    }
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^confirm:(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const sleep = store.get(id);
    store.remove(id);
    await ctx.editMessageText(sleep ? `Deleted ${describe(sleep)}.` : "That Sleep is already gone.");
    await refreshStatus();
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("cancel", async (ctx) => {
    await ctx.editMessageText("Nothing deleted.");
    await ctx.answerCallbackQuery();
  });

  // Without this, one failed Telegram call would stop polling.
  bot.catch((error) => logError(bot, error.error));

  return bot;
}
