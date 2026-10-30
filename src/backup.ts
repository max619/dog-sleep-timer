import { backup, DatabaseSync } from "node:sqlite";

const [target] = process.argv.slice(2);
if (!target) throw new Error("Usage: node dist/backup.js <target-file>");

// SQLite's own backup stays consistent even if the bot writes mid-copy; a plain file copy may not.
await backup(new DatabaseSync(process.env.DB_PATH ?? "data/sleeps.db"), target);
