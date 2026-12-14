import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PairDropClient } from "./client.js";
import type { Json, Peer } from "./peer.js";

const CHUNK = 64_000;
const PARTITION = 1_000_000;
const STALL_MS = 60_000;

export type State = "waiting_for_device" | "waiting_for_accept" | "sending" | "done" | "declined" | "failed" | "expired" | "cancelled";

export interface SourceFile {
  path: string;
  name: string;
  size: number;
  mime: string;
}

type Payload = { files: SourceFile[] } | { text: string };

export interface Transfer {
  id: string;
  state: State;
  target?: string;
  device?: { id: string; name: string };
  bytesSent: number;
  totalBytes: number;
  error?: string;
}

class Ended extends Error {
  constructor(readonly state: State, message: string) {
    super(message);
  }
}

const MIME: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".json": "application/json", ".pdf": "application/pdf",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".zip": "application/zip",
};

export const mimeOf = (name: string) => MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";

export function readSources(paths: string[]): SourceFile[] {
  if (!paths.length) throw new Error("No files given");
  return paths.map((p) => {
    const full = path.resolve(p);
    const stat = fs.statSync(full);
    if (!stat.isFile()) throw new Error(`Not a file: ${full}`);
    // The web app never completes an empty file.
    if (!stat.size) throw new Error(`Cannot send an empty file: ${full}`);
    return { path: full, name: path.basename(full), size: stat.size, mime: mimeOf(full) };
  });
}

export class TransferManager {
  private transfers = new Map<string, Transfer>();
  private aborts = new Map<string, AbortController>();
  private settled = new Map<string, Promise<void>>();
  private deviceQueues = new Map<string, Promise<void>>();

  constructor(private client: PairDropClient) {}

  get(id: string): Transfer {
    const transfer = this.transfers.get(id);
    if (!transfer) throw new Error(`Unknown transfer: ${id}`);
    return transfer;
  }

  cancel(id: string): Transfer {
    this.get(id);
    this.aborts.get(id)?.abort();
    return this.get(id);
  }

  async wait(id: string, ms: number): Promise<Transfer> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.settled.get(id), new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
    return this.get(id);
  }

  async start(payload: Payload, target?: string, onSettled?: () => void): Promise<Transfer> {
    await this.client.ready();
    const matches = this.matcher(target);
    const transfer: Transfer = {
      id: randomUUID(),
      state: "waiting_for_device",
      target,
      bytesSent: 0,
      totalBytes: "files" in payload ? payload.files.reduce((sum, f) => sum + f.size, 0) : Buffer.byteLength(payload.text),
    };
    const abort = new AbortController();
    this.transfers.set(transfer.id, transfer);
    this.aborts.set(transfer.id, abort);
    const settled = this.run(transfer, payload, matches, abort.signal).then(() => {
      onSettled?.();
      // Keep the result for an hour, so a long-running service does not grow without end.
      setTimeout(() => {
        this.transfers.delete(transfer.id);
        this.settled.delete(transfer.id);
      }, 3_600_000).unref();
    });
    this.settled.set(transfer.id, settled);
    return transfer;
  }

  /** Decides which devices a transfer may go to. Never guesses between several. */
  private matcher(target?: string): (peer: Peer) => boolean {
    if (!target) {
      const present = new Set(this.client.peers.keys());
      return (peer) => !present.has(peer.id);
    }
    if (this.client.store.all().some((d) => d.alias === target)) {
      const found = [...this.client.peers.values()].filter((p) => this.client.aliasOf(p) === target);
      if (found.length > 1) {
        throw new Error(`"${target}" matches several devices, use an ID: ${found.map((p) => `${p.id} (${p.name})`).join(", ")}`);
      }
      return (peer) => this.client.aliasOf(peer) === target;
    }
    if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(target)) return (peer) => peer.id === target;
    throw new Error(`"${target}" is not a paired alias or a device ID. Use list_devices`);
  }

  private async run(transfer: Transfer, payload: Payload, matches: (peer: Peer) => boolean, signal: AbortSignal) {
    try {
      const peer = await this.findPeer(matches, signal);
      transfer.device = { id: peer.id, name: peer.name };
      // A device takes one request at a time.
      const previous = this.deviceQueues.get(peer.id) ?? Promise.resolve();
      const current = previous.then(async () => {
        signal.throwIfAborted();
        try {
          if ("files" in payload) await this.sendFiles(transfer, peer, payload.files, signal);
          else await this.sendText(transfer, peer, payload.text, signal);
        } catch (error) {
          // The protocol has no cancel message; dropping the connection clears the prompt.
          if (!(error instanceof Ended && error.state === "declined")) {
            peer.close();
            peer.connect();
          }
          throw error;
        }
      });
      this.deviceQueues.set(peer.id, current.catch(() => {}));
      await current;
      transfer.state = "done";
    } catch (error) {
      if (signal.aborted) transfer.state = "cancelled";
      else {
        transfer.state = error instanceof Ended ? error.state : "failed";
        transfer.error = (error as Error).message;
      }
    } finally {
      this.aborts.delete(transfer.id);
    }
  }

  private findPeer(matches: (peer: Peer) => boolean, signal: AbortSignal): Promise<Peer> {
    const ready = [...this.client.peers.values()].find((p) => p.open && matches(p));
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.client.off("peer-open", onOpen);
        signal.removeEventListener("abort", onAbort);
      };
      const onOpen = (peer: Peer) => {
        if (!matches(peer)) return;
        finish();
        resolve(peer);
      };
      const onAbort = () => {
        finish();
        reject(new Error("Cancelled"));
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Ended("expired", "No matching device opened PairDrop in time"));
      }, this.client.config.waitMs);
      this.client.on("peer-open", onOpen);
      signal.addEventListener("abort", onAbort);
    });
  }

  /** Subscribes before the caller sends, so a fast reply cannot be missed. */
  private reply(peer: Peer, type: string, ms: number, signal: AbortSignal): Promise<Json> {
    const promise = new Promise<Json>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        peer.off("message", onMessage);
        peer.off("closed", onClosed);
        signal.removeEventListener("abort", onAbort);
      };
      const onMessage = (message: Json) => {
        if (message.type !== type) return;
        finish();
        resolve(message);
      };
      const fail = (error: Error) => {
        finish();
        reject(error);
      };
      const onClosed = () => fail(new Error("The device disconnected"));
      const onAbort = () => fail(new Error("Cancelled"));
      const timer = setTimeout(() => fail(new Ended("expired", `The device did not send "${type}" in time`)), ms);
      peer.on("message", onMessage);
      peer.on("closed", onClosed);
      signal.addEventListener("abort", onAbort);
    });
    promise.catch(() => {});
    return promise;
  }

  private async sendText(transfer: Transfer, peer: Peer, text: string, signal: AbortSignal) {
    transfer.state = "sending";
    const complete = this.reply(peer, "message-transfer-complete", STALL_MS, signal);
    peer.sendJSON({ type: "text", text: Buffer.from(text, "utf8").toString("base64") });
    await complete;
    transfer.bytesSent = transfer.totalBytes;
  }

  private async sendFiles(transfer: Transfer, peer: Peer, files: SourceFile[], signal: AbortSignal) {
    transfer.state = "waiting_for_accept";
    const response = this.reply(peer, "files-transfer-response", this.client.config.waitMs, signal);
    peer.sendJSON({
      type: "request",
      header: files.map(({ name, mime, size }) => ({ name, mime, size })),
      totalSize: transfer.totalBytes,
      imagesOnly: files.every((f) => f.mime.startsWith("image/")),
      thumbnailDataUrl: "",
    });
    const answer = await response;
    if (!answer.accepted) throw new Ended("declined", answer.reason ?? "The device declined the files");

    transfer.state = "sending";
    for (const file of files) await this.sendFile(transfer, peer, file, signal);
  }

  private async sendFile(transfer: Transfer, peer: Peer, file: SourceFile, signal: AbortSignal) {
    const handle = await fs.promises.open(file.path);
    try {
      const complete = this.reply(peer, "file-transfer-complete", this.client.config.waitMs + STALL_MS, signal);
      peer.sendJSON({ type: "header", size: file.size, name: file.name, mime: file.mime });
      let offset = 0;
      let partition = 0;
      while (offset < file.size) {
        signal.throwIfAborted();
        const buffer = Buffer.alloc(Math.min(CHUNK, file.size - offset));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        if (!bytesRead) throw new Error(`File changed while sending: ${file.path}`);
        offset += bytesRead;
        partition += bytesRead;
        transfer.bytesSent += bytesRead;
        const boundary = partition >= PARTITION && offset < file.size;
        const received = boundary ? this.reply(peer, "partition-received", STALL_MS, signal) : undefined;
        peer.send(buffer.subarray(0, bytesRead));
        if (boundary) {
          peer.sendJSON({ type: "partition", offset });
          await received;
          partition = 0;
        }
      }
      await complete;
    } finally {
      await handle.close();
    }
  }
}
