import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { inspect } from "node:util";
import { createBot, logError } from "./bot.js";
import { SleepStore } from "./sleeps.js";

// Speaks just enough SOCKS5 to record the login and target, then refuses the connection.
async function fakeProxy() {
  const seen: { username?: string; password?: string; host?: string; port?: number } = {};
  const server = createServer((socket) => {
    socket.once("data", () => {
      socket.write(Buffer.from([5, 2])); // Choose username and password authentication.
      socket.once("data", (auth) => {
        const usernameEnd = 2 + auth[1]!;
        seen.username = auth.subarray(2, usernameEnd).toString();
        seen.password = auth.subarray(usernameEnd + 1).toString();
        socket.write(Buffer.from([1, 0]));
        socket.once("data", (request) => {
          const hostEnd = 5 + request[4]!;
          seen.host = request.subarray(5, hostEnd).toString();
          seen.port = request.readUInt16BE(hostEnd);
          socket.end(Buffer.from([5, 1, 0, 1, 0, 0, 0, 0, 0, 0]));
        });
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, seen, port: (server.address() as AddressInfo).port };
}

test("Telegram requests go through the SOCKS5 proxy with its decoded login", async (t) => {
  const { server, seen, port } = await fakeProxy();
  t.after(() => server.close());
  const bot = createBot({
    token: "test",
    groupId: -100,
    timeZone: "UTC",
    store: new SleepStore(":memory:"),
    proxyUrl: `socks5h://dog:p%40ss@127.0.0.1:${port}`,
  });

  await assert.rejects(bot.api.getMe());
  assert.deepEqual(seen, { username: "dog", password: "p@ss", host: "api.telegram.org", port: 443 });
});

test("a failed request is logged without the token or the proxy password", async (t) => {
  const { server, port } = await fakeProxy();
  t.after(() => server.close());
  const bot = createBot({
    token: "123:SECRET-TOKEN",
    groupId: -100,
    timeZone: "UTC",
    store: new SleepStore(":memory:"),
    proxyUrl: `socks5h://dog:SECRET-PASSWORD@127.0.0.1:${port}`,
  });
  const error = await bot.api.getMe().catch((e) => e);
  assert.match(inspect(error), /SECRET-TOKEN/, "the raw error would leak the token");

  const log = t.mock.method(console, "error", () => {});
  logError(bot, error);
  const output = String(log.mock.calls[0]?.arguments[0]);
  assert.match(output, /bot\*\*\*/);
  assert.doesNotMatch(output, /SECRET/);
});
