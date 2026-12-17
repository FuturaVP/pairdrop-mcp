import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import type { Json, Peer } from "./peer.js";

export type Incoming =
  | { type: "file"; from: string; fromId: string; path: string; size: number; at: string }
  | { type: "text"; from: string; fromId: string; text: string; at: string };

export function safeName(name: string): string {
  const base = path.basename(String(name).replaceAll("\\", "/"));
  const clean = base.replace(/[\x00-\x1f\x7f]/g, "").replace(/^\.+/, "").slice(-200);
  return clean || "file";
}

/** Largest text message accepted, in bytes. */
const MAX_TEXT_BYTES = 1024 * 1024;

/** Total size of the regular files directly in a folder. */
function folderBytes(dir: string): number {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, e) => (e.isFile() ? sum + fs.statSync(path.join(dir, e.name)).size : sum), 0);
  } catch {
    return 0;
  }
}

/** Creates a new file, never overwriting and never following an existing link. */
function createUnique(dir: string, name: string): { fd: number; file: string } {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { name: stem, ext } = path.parse(name);
  for (let i = 0; ; i++) {
    const file = path.join(dir, i ? `${stem} (${i})${ext}` : name);
    try {
      return { fd: fs.openSync(file, "wx"), file };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

interface Current {
  fd: number;
  file: string;
  size: number;
  received: number;
  reported: number;
}

/** The receiving half of the transfer protocol for one device. */
export class Receiver {
  private queue: { name: string; size: number }[] = [];
  private total = 0;
  private done = 0;
  private current?: Current;

  constructor(
    private peer: Peer,
    private config: Config,
    private allowed: () => boolean,
    private deliver: (item: Incoming) => void,
  ) {
    peer.on("message", (message: Json) => this.guard(() => this.onMessage(message)));
    peer.on("chunk", (chunk: Buffer) => this.guard(() => this.onChunk(chunk)));
    peer.on("closed", () => this.reset());
  }

  private guard(step: () => void): void {
    try {
      step();
    } catch (error) {
      console.error("pairdrop-mcp: receiving failed:", (error as Error).message);
      this.reset();
      this.peer.close();
    }
  }

  private onMessage(message: Json): void {
    if (message.type === "request") this.onRequest(message);
    else if (message.type === "header") this.onHeader(message);
    else if (message.type === "partition") this.peer.sendJSON({ type: "partition-received", offset: message.offset });
    else if (message.type === "text" && this.allowed()) {
      const raw = String(message.text);
      if (raw.length > Math.ceil((MAX_TEXT_BYTES * 4) / 3) + 4) throw new Error("Text message is too large");
      const text = Buffer.from(raw, "base64").toString("utf8");
      this.deliver({ type: "text", ...this.sender(), text });
      this.peer.sendJSON({ type: "message-transfer-complete" });
    }
  }

  private onRequest(message: Json): void {
    const files: any[] = Array.isArray(message.header) ? message.header : [];
    const total = files.reduce((sum, f) => sum + Number(f?.size), 0);
    const accepted =
      this.allowed() &&
      !this.queue.length &&
      files.length > 0 &&
      files.every((f) => Number.isSafeInteger(f?.size) && f.size >= 0) &&
      total <= this.config.maxReceiveBytes &&
      folderBytes(this.config.downloadDir) + total <= this.config.maxFolderBytes;
    if (accepted) {
      this.queue = files.map((f) => ({ name: String(f.name), size: f.size }));
      this.total = total;
      this.done = 0;
    }
    this.peer.sendJSON({ type: "files-transfer-response", accepted });
  }

  private onHeader(message: Json): void {
    const expected = this.queue[0];
    if (!expected || this.current || message.name !== expected.name || message.size !== expected.size) {
      throw new Error("File header differs from the accepted request");
    }
    const { fd, file } = createUnique(this.config.downloadDir, safeName(expected.name));
    this.current = { fd, file, size: expected.size, received: 0, reported: 0 };
  }

  private onChunk(chunk: Buffer): void {
    const current = this.current;
    if (!current) return;
    current.received += chunk.length;
    if (current.received > current.size) throw new Error("Received more data than announced");
    fs.writeSync(current.fd, chunk);

    const progress = this.total ? (this.done + current.received) / this.total : 1;
    const finished = current.received === current.size;
    if (finished || progress - current.reported >= 0.01) {
      current.reported = progress;
      this.peer.sendJSON({ type: "progress", progress });
    }
    if (!finished) return;

    fs.closeSync(current.fd);
    this.current = undefined;
    this.done += current.size;
    this.queue.shift();
    this.deliver({ type: "file", ...this.sender(), path: current.file, size: current.size });
    this.peer.sendJSON({ type: "file-transfer-complete" });
  }

  private sender() {
    return { from: this.peer.name, fromId: this.peer.id, at: new Date().toISOString() };
  }

  /** Drops the unfinished file, if any. */
  private reset(): void {
    if (this.current) {
      fs.closeSync(this.current.fd);
      fs.rmSync(this.current.file, { force: true });
    }
    this.current = undefined;
    this.queue = [];
  }
}
