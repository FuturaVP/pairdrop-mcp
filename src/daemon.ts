#!/usr/bin/env node
/**
 * The background service: one PairDrop device per user, shared by all agent sessions.
 * It never opens a path given by a client. Clients upload file contents, so what can
 * be sent is limited by what the client's own sandbox lets it read.
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PairDropClient } from "./client.js";
import { loadConfig } from "./config.js";
import { TransferManager, mimeOf, type SourceFile } from "./transfers.js";

const config = loadConfig();
const client = new PairDropClient(config);
const transfers = new TransferManager(client);
const spoolDir = path.join(config.configDir, "spool");
const spooled = new Map<string, SourceFile>();

const withHint = async (id: string, seconds: number) => {
  const transfer = await transfers.wait(id, seconds * 1000);
  const hint =
    transfer.state === "waiting_for_device"
      ? "Ask the user to open PairDrop on the device, then check transfer_status."
      : transfer.state === "waiting_for_accept"
        ? "Ask the user to press Accept on the device, then check transfer_status."
        : undefined;
  return { ...transfer, hint };
};

const discard = (files: SourceFile[]) => files.forEach((f) => fs.rmSync(f.path, { force: true }));

const operations: Record<string, (args: any) => Promise<object>> = {
  async list_devices() {
    await client.ready();
    const visible = [...client.peers.values()].map((p) => ({
      id: p.id,
      alias: client.aliasOf(p),
      name: p.name,
      deviceName: p.info.deviceName,
      paired: p.rooms.has("secret"),
      online: p.open,
    }));
    const seen = new Set(visible.map((d) => d.alias));
    const offline = client.store.all().filter((d) => !seen.has(d.alias)).map((d) => ({ alias: d.alias, paired: true, online: false }));
    return { devices: [...visible, ...offline] };
  },

  pair_device: (args) => client.pair(args.alias, args.code),

  async forget_device(args) {
    await client.forget(args.alias);
    return { forgotten: args.alias };
  },

  async send_files(args) {
    const files = (args.uploads as string[]).map((upload) => {
      const file = spooled.get(upload);
      if (!file) throw new Error("Unknown upload");
      spooled.delete(upload);
      return file;
    });
    try {
      const { id } = await transfers.start({ files }, args.device, () => discard(files));
      return await withHint(id, args.wait_seconds);
    } catch (error) {
      discard(files);
      throw error;
    }
  },

  async send_text(args) {
    const { id } = await transfers.start({ text: args.text }, args.device);
    return withHint(id, args.wait_seconds);
  },

  transfer_status: (args) => withHint(args.transfer_id, args.wait_seconds),

  async cancel_transfer(args) {
    transfers.cancel(args.transfer_id);
    return transfers.wait(args.transfer_id, 2000);
  },

  async receive(args) {
    if (config.receive === "off") {
      throw new Error("Receiving is off. Set PAIRDROP_RECEIVE to paired or all for the PairDrop service and restart it");
    }
    await client.ready();
    if (!client.inbox.length) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          client.off("incoming", done);
          resolve();
        };
        const timer = setTimeout(done, args.wait_seconds * 1000);
        client.on("incoming", done);
      });
    }
    return { items: client.takeInbox() };
  },
};

async function upload(request: http.IncomingMessage, name: string) {
  const id = randomUUID();
  const file = path.join(spoolDir, id);
  try {
    let received = 0;
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        received += chunk.length;
        done(received > config.maxUploadBytes ? new Error("File is too large to send") : null, chunk);
      },
    });
    await pipeline(request, limit, fs.createWriteStream(file, { flags: "wx", mode: 0o600 }));
    const size = fs.statSync(file).size;
    if (!size) throw new Error("Cannot send an empty file");
    spooled.set(id, { path: file, name: path.basename(name), size, mime: mimeOf(name) });
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }
  // Removed here if the client goes away before asking to send it.
  setTimeout(() => {
    const unused = spooled.get(id);
    if (unused) discard([unused]);
    spooled.delete(id);
  }, 600_000).unref();
  return { upload: id };
}

async function handle(request: http.IncomingMessage) {
  const url = new URL(request.url!, "http://daemon");
  if (url.pathname === "/upload") return upload(request, url.searchParams.get("name") ?? "file");
  const name = url.pathname.slice(1);
  if (!Object.hasOwn(operations, name)) throw new Error(`Unknown operation: ${name}`);
  let body = "";
  for await (const chunk of request.setEncoding("utf8")) body += chunk;
  const data = await operations[name](JSON.parse(body || "{}"));
  return client.warning ? { ...data, warning: client.warning } : data;
}

const isListening = () =>
  new Promise<boolean>((resolve) => {
    const probe = net.connect(config.socket, () => resolve(Boolean(probe.end())));
    probe.on("error", () => resolve(false));
  });

fs.mkdirSync(config.configDir, { recursive: true, mode: 0o700 });
if (await isListening()) {
  console.error(`pairdrop-mcp: a service is already listening on ${config.socket}`);
  process.exit(1);
}
fs.rmSync(config.socket, { force: true });
fs.rmSync(spoolDir, { recursive: true, force: true });
fs.mkdirSync(spoolDir, { mode: 0o700 });

const server = http.createServer((request, response) => {
  handle(request).then(
    (data) => response.end(JSON.stringify(data)),
    (error: Error) => response.writeHead(400).end(JSON.stringify({ error: error.message })),
  );
});
// Large uploads and long waits must not be cut off.
server.requestTimeout = 0;
process.umask(0o077);
server.listen(config.socket);

// Stay online: keep trying while the network or the PairDrop site is unreachable.
const connect = () => client.ready().catch((error) => console.error("pairdrop-mcp: not connected:", error.message));
void connect();
setInterval(connect, 30_000);

const exit = () => {
  client.stop();
  fs.rmSync(config.socket, { force: true });
  setTimeout(() => process.exit(0), 200);
};
process.on("SIGINT", exit);
process.on("SIGTERM", exit);
