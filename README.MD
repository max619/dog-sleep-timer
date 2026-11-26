# dog-sleep-timer

A Telegram bot that tracks how much a dog sleeps. Terms are defined in [CONTEXT.md](CONTEXT.md).

## Commands

The pinned Status Message has one button that starts or ends a Timer. Everything else is a command:

| Command | What it does |
|---|---|
| `/status` | Posts a new Status Message (pin it) |
| `/awake`, `/awake 14:40` | Ends the Timer now, or at the most recent 14:40 |
| `/sleep 13:10 14:40` | Adds a Manual Entry that ended today |
| `/sleep yesterday 13:10 14:40` | Adds a Manual Entry that ended yesterday |
| `/sleep 22:30 06:30` | An earlier end time means the Sleep crossed midnight |
| `/sleeps` | Lists the last 7 days, with a delete button on each Sleep |
| `/stats` | Shows the last 7 Daily Totals, Barks per day and the Daily Average |
| `/export` | Sends every finished Sleep as a CSV file for the Dog Handler |

To correct a Sleep, delete it and add a Manual Entry.

## Setup

Requires Docker with Compose on the host.

1. Create a bot with [@BotFather](https://t.me/BotFather), and add it to a group with your Caretakers. Anyone in the group can change the record.
2. Run `cp .env.example .env`, then set `BOT_TOKEN` and `TIME_ZONE`. Leave `GROUP_ID=0` for now. On Linux, also run `mkdir -p data && sudo chown 1000:1000 data`, because the container's user must be able to write there.
3. Run `docker compose up -d --build`, send `/status` in the group, and read the group's ID from `docker compose logs bot` (`Ignoring update from chat -100...`).
4. Set `GROUP_ID` to that value and run `docker compose up -d`.
5. Send `/status` again and pin the message.

If Telegram upgrades the group to a supergroup, its ID changes. Repeat steps 3 and 4 with the new ID.

Changing `TIME_ZONE` later keeps every Sleep correct, but past Daily Totals are recalculated using the new midnight.

## Proxy

To reach Telegram through a SOCKS5 proxy, set `SOCKS_PROXY_URL` in `.env` and run `docker compose up -d`. Leave it empty to connect directly.

```sh
SOCKS_PROXY_URL=socks5h://user:password@proxy.example.com:1080
```

- `socks5h://` lets the proxy look up Telegram's address. `socks5://` looks it up on your machine, which fails if your DNS blocks Telegram.
- Percent-encode special characters in the username or password, for example `@` as `%40`.
- Inside the container, `127.0.0.1` is the container itself. A proxy on the host needs an address the container can reach, such as `host.docker.internal` on macOS.

## Backups

The history is one SQLite file, `data/sleeps.db`, so back it up to another machine. Add this to the host's crontab, replacing the path and the destination:

```cron
0 3 * * * cd /path/to/dog-sleep-timer && docker compose exec -T bot node dist/backup.js /data/backup.db && scp data/backup.db user@backup-host:backups/
```

## Development

Requires Node 24.

```sh
npm ci
npm test
```
