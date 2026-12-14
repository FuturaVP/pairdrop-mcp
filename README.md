<img src="assets/icon.svg" width="64" height="64" alt="">

# pairdrop-mcp

An MCP server that makes an AI agent a [PairDrop](https://pairdrop.net) device, so it can send and receive files and text without a browser. See [docs/design.md](docs/design.md).

## Setup

Needs Node 20 or newer.

```sh
git clone https://github.com/pakamijo/pairdrop-mcp && cd pairdrop-mcp
npm install
npm run build
./install-service.sh   # the background service, a systemd user unit
claude mcp add --scope user pairdrop -- node "$PWD/dist/index.js"
```

For other agents, register `node /path/to/dist/index.js` as a stdio MCP server.

## Use

Ask the agent to send you something, then open PairDrop on your device within 3 minutes and press Accept. To name a device, ask the agent to pair with it.

The service is one PairDrop device that all agent sessions share. Put settings in `~/.config/pairdrop-mcp/env`, one `NAME=value` per line, then run `systemctl --user restart pairdrop-mcp`. Logs: `journalctl --user -u pairdrop-mcp`.

| Variable | Default |
|---|---|
| `PAIRDROP_URL` | `https://pairdrop.net` |
| `PAIRDROP_NAME` | `Agent (<hostname>)` |
| `PAIRDROP_RECEIVE` | `off` (`paired` or `all` accept without asking) |
| `PAIRDROP_DOWNLOAD_DIR` | `~/pairdrop-downloads` |
| `PAIRDROP_MAX_RECEIVE_MB` | `500` |

The agent can send any file its MCP server process can read. A send with no device named goes to whoever opens PairDrop next on your network.

## Tests

```sh
npm test                                          # unit tests
PAIRDROP_TEST_URL=http://localhost:3000 npm test  # also against a local PairDrop server
```
