import os from "node:os";
import path from "node:path";

export type ReceiveMode = "off" | "paired" | "all";

export interface Config {
  url: string;
  name: string;
  receive: ReceiveMode;
  downloadDir: string;
  maxReceiveBytes: number;
  /** Received files are refused once the download folder would exceed this. */
  maxFolderBytes: number;
  /** Largest file the service accepts from a client for sending. */
  maxUploadBytes: number;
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
  const maxFolderMb = Number(env.PAIRDROP_MAX_FOLDER_MB ?? 5000);
  if (!(maxFolderMb > 0)) throw new Error("PAIRDROP_MAX_FOLDER_MB must be a positive number");
  const maxUploadMb = Number(env.PAIRDROP_MAX_SEND_MB ?? 4096);
  if (!(maxUploadMb > 0)) throw new Error("PAIRDROP_MAX_SEND_MB must be a positive number");
  const windows = process.platform === "win32";
  const configDir =
    env.PAIRDROP_CONFIG_DIR ??
    (windows
      ? path.join(env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "pairdrop-mcp")
      : path.join(os.homedir(), ".config", "pairdrop-mcp"));
  // Node cannot listen on a socket file on Windows: use a per-user named pipe instead.
  const defaultSocket = windows
    ? `\\\\.\\pipe\\pairdrop-mcp-${os.userInfo().username.replace(/[^\w.-]/g, "_")}`
    : path.join(configDir, "daemon.sock");
  const url = env.PAIRDROP_URL ?? "https://pairdrop.net";
  return {
    url: url.endsWith("/") ? url : url + "/",
    name: env.PAIRDROP_NAME ?? `Agent (${os.hostname()})`,
    receive,
    downloadDir: path.resolve(env.PAIRDROP_DOWNLOAD_DIR ?? path.join(os.homedir(), "pairdrop-downloads")),
    maxReceiveBytes: maxMb * 1024 * 1024,
    maxFolderBytes: maxFolderMb * 1024 * 1024,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    configDir,
    socket: env.PAIRDROP_SOCKET ?? defaultSocket,
    waitMs: 180_000,
  };
}
