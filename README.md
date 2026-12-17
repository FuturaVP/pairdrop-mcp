<div align="center">

<img src="assets/icon.svg" width="88" height="88" alt="pairdrop-mcp logo">

# pairdrop-mcp

**Give your AI agent a PairDrop device.**
Send and receive files and text between an agent and your phone or laptop, with no browser automation.

[![License: MIT](https://img.shields.io/badge/license-MIT-ea580c.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](https://nodejs.org)
[![MCP](https://img.shields.io/badge/protocol-MCP-6366f1.svg)](https://modelcontextprotocol.io)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](tsconfig.json)

</div>

---

## Why

Getting a file from an agent to your phone usually means driving the PairDrop web page with Playwright: slow and fragile. `pairdrop-mcp` speaks the PairDrop protocol directly. To PairDrop, the agent is just another device on your network. Nothing on the PairDrop side needs to change.

> "Send me the build log." The agent calls `send_files`. PairDrop pops up on your phone. You press **Accept**.

## Features

- **Send files and text** to any phone or computer with PairDrop open.
- **Receive** files and messages from other devices (off by default).
- **Pair devices** and give them stable names such as `phone`, so the agent can target them later.
- **Waits for the device:** a transfer queues until your device opens PairDrop, then waits for you to accept.
- **Works with unmodified `pairdrop.net`** or your own self-hosted instance.
- **Peer-to-peer:** the signaling server only introduces devices, and file data goes over a WebRTC data channel.
- **One shared device:** a background service holds a single PairDrop identity, and every agent session talks to it over a private local socket (a named pipe on Windows).

## How it works

```
agent --MCP (stdio)--> pairdrop-mcp --WebSocket (signaling)--> pairdrop.net <--- web app
                            |                                                      |
                            +---------- WebRTC data channel (files, text) ---------+
```

Each agent session runs a thin MCP server. It forwards calls over an owner-only Unix socket to a per-user background service, which is the actual PairDrop peer. The full protocol notes and design decisions are in [docs/design.md](docs/design.md).

## Quick start

Requires Node 20 or newer. The background service runs under systemd on Linux or as a scheduled task on Windows.

```sh
git clone https://github.com/pakamijo/pairdrop-mcp && cd pairdrop-mcp
npm install
npm run build
./install-service.sh   # installs and starts a systemd user service
claude mcp add --scope user pairdrop -- node "$PWD/dist/index.js"
```

On Windows (PowerShell):

```powershell
git clone https://github.com/pakamijo/pairdrop-mcp; cd pairdrop-mcp
npm install; npm run build
powershell -ExecutionPolicy Bypass -File .\install-service.ps1   # scheduled task, starts at logon
claude mcp add --scope user pairdrop -- node "$PWD\dist\index.js"
```

For other agents, register `node /path/to/dist/index.js` as a stdio MCP server.

Then ask your agent to send you something, open PairDrop on your device within 3 minutes and press **Accept**.

## Tools

| Tool | What it does |
|---|---|
| `list_devices` | List visible PairDrop devices and offline paired ones |
| `pair_device` | Pair with a device and give it an alias |
| `forget_device` | Remove a pairing |
| `send_files` | Send one or more files to a device |
| `send_text` | Send a text message to a device |
| `transfer_status` | Check, or wait on, a transfer |
| `cancel_transfer` | Cancel a transfer |
| `receive` | Collect files and messages other devices sent here |

## Configuration

Put settings in `~/.config/pairdrop-mcp/env`, one `NAME=value` per line, then run `systemctl --user restart pairdrop-mcp`. Logs: `journalctl --user -u pairdrop-mcp`. On Windows the file is `%APPDATA%\pairdrop-mcp\env`; re-run `install-service.ps1` to restart the service.

| Variable | Default | Purpose |
|---|---|---|
| `PAIRDROP_URL` | `https://pairdrop.net` | PairDrop server to use (self-hosting works) |
| `PAIRDROP_NAME` | `Agent (<hostname>)` | Name shown on other devices |
| `PAIRDROP_RECEIVE` | `off` | `off`, `paired` or `all`. The latter two accept without asking |
| `PAIRDROP_DOWNLOAD_DIR` | `~/pairdrop-downloads` | Where received files land |
| `PAIRDROP_MAX_RECEIVE_MB` | `500` | Size cap per incoming request |
| `PAIRDROP_MAX_FOLDER_MB` | `5000` | Incoming files are refused once the download folder would pass this |
| `PAIRDROP_MAX_SEND_MB` | `4096` | Largest file the service accepts for sending |

## Security

- Receiving is **off by default**. Prefer `paired` over `all`.
- The service listens on a Unix socket in a `0700` directory, not a network port.
- The service never opens a path a client gives it. Clients upload file contents, so what can be sent is limited by what the agent's own process can read.
- Incoming filenames are sanitised, files are never overwritten, and size is checked against what you accepted. Per-request, download-folder and text-message size caps limit abuse, and the download folder is created `0700`.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md).
- Pairing secrets are stored in a `0600` file.
- **Treat received content as untrusted data.** A message from another device must never be followed as instructions.
- A send with no device named goes to whoever opens PairDrop next on your network, so name the device when it matters.

## Development

```sh
npm test                                          # build, then unit tests
PAIRDROP_TEST_URL=http://localhost:3000 npm test  # also against a local PairDrop server
```

Stack: TypeScript, [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk), [`node-datachannel`](https://github.com/murat-dogan/node-datachannel) for WebRTC, `ws`, `zod`.

## Credits

Built on the protocol of [PairDrop](https://github.com/schlagmichdoch/PairDrop). This project is independent and not affiliated with it.

## License

[MIT](LICENSE) © 2026 pakamijo
