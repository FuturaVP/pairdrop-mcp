import { EventEmitter, once } from "node:events";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { Config } from "./config.js";
import { DeviceStore } from "./store.js";
import { Peer, type Json } from "./peer.js";
import { Receiver, type Incoming } from "./receiver.js";
import { checkVersion } from "./version.js";

/** A headless PairDrop device: signaling, rooms, peers, pairing and inbox. */
export class PairDropClient extends EventEmitter {
  readonly peers = new Map<string, Peer>();
  readonly store: DeviceStore;
  readonly inbox: Incoming[] = [];
  warning?: string;
  private ws?: WebSocket;
  private rtcConfig: Json = {};
  private identity?: { id: string; hash: string };
  private pendingAlias?: string;
  private connecting?: Promise<void>;
  private stopped = false;
  private retryMs = 1000;

  constructor(readonly config: Config) {
    super();
    this.setMaxListeners(100);
    this.store = new DeviceStore(config.configDir);
  }

  /** Resolves once we have joined our rooms and had a moment to hear who is there. */
  ready(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN && !this.connecting) return Promise.resolve();
    this.connecting ??= this.connect().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  stop(): void {
    this.stopped = true;
    this.send({ type: "disconnect" });
    this.dropPeers();
    this.ws?.close();
  }

  aliasOf(peer: Peer): string | undefined {
    const secret = peer.rooms.get("secret");
    return secret ? this.store.all().find((d) => d.secret === secret)?.alias : undefined;
  }

  takeInbox(): Incoming[] {
    return this.inbox.splice(0);
  }

  /** With a code, joins it. Without one, returns a code to type on the other device. */
  async pair(alias: string, code?: string): Promise<{ status: string; code?: string }> {
    await this.ready();
    this.pendingAlias = alias;
    const reply = this.nextServerMessage(
      code ? ["pair-device-joined", "pair-device-join-key-invalid", "join-key-rate-limit"] : ["pair-device-initiated"],
    );
    this.send(code ? { type: "pair-device-join", pairKey: code.replace(/\D/g, "") } : { type: "pair-device-initiate" });
    const message = await reply;
    if (message.type === "pair-device-join-key-invalid") throw new Error("That pairing code is not valid");
    if (message.type === "join-key-rate-limit") throw new Error("Too many attempts. Wait before trying again");
    return code ? { status: "paired" } : { status: "waiting for the other device", code: message.pairKey };
  }

  async forget(alias: string): Promise<void> {
    await this.ready();
    const device = this.store.all().find((d) => d.alias === alias);
    if (!device) throw new Error(`No paired device called "${alias}"`);
    this.store.removeSecret(device.secret);
    this.send({ type: "room-secrets-deleted", roomSecrets: [device.secret] });
  }

  /** A listener, not repeated once(): two messages can arrive in the same tick. */
  private nextServerMessage(types: string[]): Promise<Json> {
    return new Promise((resolve, reject) => {
      const onMessage = (message: Json) => {
        if (!types.includes(message.type)) return;
        clearTimeout(timer);
        this.off("server", onMessage);
        resolve(message);
      };
      const timer = setTimeout(() => {
        this.off("server", onMessage);
        reject(new Error("The signaling server did not answer"));
      }, 10_000);
      this.on("server", onMessage);
    });
  }

  private async connect(): Promise<void> {
    const response = await fetch(new URL("config", this.config.url), { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Could not reach PairDrop: HTTP ${response.status}`);
    const serverConfig = (await response.json()) as Json;
    this.warning = await checkVersion(this.config.url);

    const base = serverConfig.signalingServer
      ? `${new URL(this.config.url).protocol}//${serverConfig.signalingServer}`
      : this.config.url;
    const url = new URL("server", base);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("webrtc_supported", "true");
    if (this.identity) {
      url.searchParams.set("peer_id", this.identity.id);
      url.searchParams.set("peer_id_hash", this.identity.hash);
    }

    const ws = new WebSocket(url, { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0" } });
    this.ws = ws;
    // The server pings every second. Silence means the link died, e.g. after a network change.
    const watchdog = setTimeout(() => ws.terminate(), 30_000).unref();
    ws.on("message", (data) => {
      watchdog.refresh();
      this.onServerMessage(JSON.parse(data.toString()));
    });
    ws.on("close", () => clearTimeout(watchdog));
    ws.on("error", (error) => console.error("pairdrop-mcp: signaling error:", error.message));
    ws.on("close", () => this.onClose(ws));

    const named = this.nextServerMessage(["display-name"]);
    named.catch(() => {});
    try {
      await once(ws, "open", { signal: AbortSignal.timeout(10_000) });
      await named;
    } catch (error) {
      ws.terminate();
      throw error;
    }
    this.send({ type: "join-ip-room" });
    this.send({ type: "room-secrets", roomSecrets: this.store.all().map((d) => d.secret) });
    this.retryMs = 1000;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  private onClose(ws: WebSocket): void {
    if (this.ws !== ws || this.stopped) return;
    this.dropPeers();
    setTimeout(() => {
      this.ready().catch(() => this.onClose(ws));
    }, this.retryMs).unref();
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
  }

  private dropPeers(): void {
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
  }

  private send(message: Json): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private onServerMessage(message: Json): void {
    switch (message.type) {
      case "ping":
        this.send({ type: "pong" });
        return;
      case "ws-config":
        this.rtcConfig = message.wsConfig.rtcConfig;
        break;
      case "display-name":
        this.identity = { id: message.peerId, hash: message.peerIdHash };
        break;
      case "peers":
        for (const info of message.peers) this.addPeer(info, message.roomType, message.roomId, true);
        break;
      case "peer-joined":
        this.addPeer(message.peer, message.roomType, message.roomId, false);
        break;
      case "peer-left":
        if (message.disconnect) this.removeRoom(message.peerId, message.roomType);
        break;
      case "signal":
        this.peers.get(message.sender.id)?.signal(message);
        break;
      case "pair-device-joined":
        this.store.add(this.pendingAlias ?? `device-${randomUUID().slice(0, 8)}`, message.roomSecret);
        this.pendingAlias = undefined;
        break;
      case "secret-room-deleted":
        this.store.removeSecret(message.roomSecret);
        for (const peer of this.peers.values()) {
          if (peer.rooms.get("secret") === message.roomSecret) this.removeRoom(peer.id, "secret");
        }
        break;
      case "room-secret-regenerated":
        this.store.replaceSecret(message.oldRoomSecret, message.newRoomSecret);
        this.send({ type: "room-secrets", roomSecrets: [message.newRoomSecret] });
        break;
    }
    this.emit("server", message);
  }

  private addPeer(info: Json, roomType: string, roomId: string, isCaller: boolean): void {
    // Devices without WebRTC would need the WebSocket fallback, which we do not support.
    if (!info.rtcSupported) return;
    let peer = this.peers.get(info.id);
    if (!peer) {
      const created: Peer = new Peer(info.id, { ...info.name }, isCaller, this.rtcConfig, (signal) => {
        const [type, id] = [...created.rooms][0] ?? [roomType, roomId];
        this.send({ type: "signal", to: created.id, roomType: type, roomId: id, ...signal });
      });
      peer = created;
      this.peers.set(info.id, peer);
      new Receiver(
        created,
        this.config,
        () => this.config.receive === "all" || (this.config.receive === "paired" && !!this.aliasOf(created)),
        (item) => {
          this.inbox.push(item);
          this.emit("incoming");
        },
      );
      created.on("open", () => {
        created.sendJSON({ type: "display-name-changed", displayName: this.config.name });
        this.emit("peer-open", created);
      });
      created.on("message", (message: Json) => {
        if (message.type === "display-name-changed" && message.displayName) {
          created.info.displayName = String(message.displayName);
        }
      });
    }
    peer.rooms.set(roomType, roomId);
    peer.connect();
  }

  private removeRoom(peerId: string, roomType: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.rooms.delete(roomType);
    if (peer.rooms.size) return;
    this.peers.delete(peerId);
    peer.close();
  }
}
