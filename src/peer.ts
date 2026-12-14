import { EventEmitter } from "node:events";
import { RTCPeerConnection, RTCIceCandidate } from "node-datachannel/polyfill";

export type Json = Record<string, any>;

export interface PeerName {
  displayName?: string;
  deviceName?: string;
  type?: string;
}

/** One WebRTC data channel to one PairDrop device. */
export class Peer extends EventEmitter {
  readonly rooms = new Map<string, string>();
  private pc?: any;
  private channel?: any;
  private pendingIce: any[] = [];
  private signalChain: Promise<void> = Promise.resolve();

  constructor(
    readonly id: string,
    public info: PeerName,
    private isCaller: boolean,
    private rtcConfig: Json,
    private sendSignal: (signal: Json) => void,
  ) {
    super();
    this.setMaxListeners(50);
  }

  get open(): boolean {
    return this.channel?.readyState === "open";
  }

  get name(): string {
    return this.info.displayName ?? "Unknown device";
  }

  connect(): void {
    if (!this.isCaller || this.pc) return;
    const pc = this.createConnection();
    this.attach(pc.createDataChannel("data-channel", { ordered: true }));
    this.enqueue(async () => {
      await pc.setLocalDescription(await pc.createOffer());
      this.sendDescription(pc);
    });
  }

  signal(message: Json): void {
    if (message.sdp?.type === "offer" && this.pc?.remoteDescription) this.close();
    const pc = this.pc ?? this.createConnection();
    this.enqueue(async () => {
      if (message.sdp) {
        await pc.setRemoteDescription(message.sdp);
        for (const ice of this.pendingIce.splice(0)) await pc.addIceCandidate(ice);
        if (message.sdp.type === "offer") {
          await pc.setLocalDescription(await pc.createAnswer());
          this.sendDescription(pc);
        }
      } else if (message.ice) {
        const ice = new RTCIceCandidate(message.ice);
        if (pc.remoteDescription) await pc.addIceCandidate(ice);
        else this.pendingIce.push(ice);
      }
    });
  }

  send(data: string | Uint8Array): void {
    if (!this.open) throw new Error("The connection to the device was lost");
    this.channel.send(data);
  }

  sendJSON(message: Json): void {
    this.send(JSON.stringify(message));
  }

  close(): void {
    const { pc, channel } = this;
    this.pc = this.channel = undefined;
    this.pendingIce = [];
    channel?.close();
    pc?.close();
    if (pc) this.emit("closed");
  }

  private enqueue(step: () => Promise<void>): void {
    this.signalChain = this.signalChain.then(step).catch((error) => {
      console.error(`pairdrop-mcp: signaling with ${this.name} failed:`, error.message);
    });
  }

  private sendDescription(pc: any): void {
    const { type, sdp } = pc.localDescription;
    this.sendSignal({ sdp: { type, sdp } });
  }

  private createConnection(): any {
    const pc: any = new RTCPeerConnection(this.rtcConfig as any);
    this.pc = pc;
    pc.onicecandidate = (event: any) => {
      const c = event.candidate;
      if (c?.candidate) {
        this.sendSignal({ ice: { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex ?? 0 } });
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.pc === pc && pc.connectionState === "failed") this.close();
    };
    pc.ondatachannel = (event: any) => this.attach(event.channel);
    return pc;
  }

  private attach(channel: any): void {
    this.channel = channel;
    channel.binaryType = "arraybuffer";
    const opened = () => this.channel === channel && this.emit("open");
    channel.onopen = opened;
    channel.onmessage = (event: any) => {
      if (this.channel !== channel) return;
      if (typeof event.data !== "string") return this.emit("chunk", Buffer.from(event.data));
      try {
        this.emit("message", JSON.parse(event.data));
      } catch {
        console.error("pairdrop-mcp: ignored a malformed message");
      }
    };
    channel.onclose = () => this.channel === channel && this.close();
    // A channel from the remote side can already be open when we get it.
    if (channel.readyState === "open") queueMicrotask(opened);
  }
}
