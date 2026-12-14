import os from "node:os";
import path from "node:path";

export type ReceiveMode = "off" | "paired" | "all";

export interface Config {
  url: string;
  name: string;
  receive: ReceiveMode;
  downloadDir: string;
  maxReceiveBytes: number;
  configDir: string;
  /** Where the background service listens. */
  socket: string;
  /** How long a transfer waits for its device, and then for Accept. */
  waitMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const receive = env.PAIRDROP_RECEIVE ?? "off";
  if (receive !== "off" && receive !== "paired" && receive !== "all") {
    throw new Error("PAIRDROP_RECEIVE must be off, paired or all");
  }
  const maxMb = Number(env.PAIRDROP_MAX_RECEIVE_MB ?? 500);
  if (!(maxMb > 0)) throw new Error("PAIRDROP_MAX_RECEIVE_MB must be a positive number");
  const configDir = env.PAIRDROP_CONFIG_DIR ?? path.join(os.homedir(), ".config", "pairdrop-mcp");
  const url = env.PAIRDROP_URL ?? "https://pairdrop.net";
  return {
    url: url.endsWith("/") ? url : url + "/",
    name: env.PAIRDROP_NAME ?? `Agent (${os.hostname()})`,
    receive,
    downloadDir: path.resolve(env.PAIRDROP_DOWNLOAD_DIR ?? path.join(os.homedir(), "pairdrop-downloads")),
    maxReceiveBytes: maxMb * 1024 * 1024,
    configDir,
    socket: env.PAIRDROP_SOCKET ?? path.join(configDir, "daemon.sock"),
    waitMs: 180_000,
  };
}
