# PairDrop MCP server: design

Status: 2026-12-14. All four phases are implemented. Phase 1 sent a file through `pairdrop.net` to a real device; the service has not been used that way yet.

## Problem

To send a file over PairDrop today, an agent has to drive the web page in a browser with Playwright. That is slow and fragile. We want agents to send (and later receive) files and text through MCP tools, with no browser on the agent's side.

## Goals

- Send files and text from an agent to a phone or computer that has PairDrop open.
- Work with the public `pairdrop.net` and an unmodified web app.
- Wait for a target device that is not visible yet.
- Keep a stable, human name for each paired device.

## Non-goals

- Waking a device or opening PairDrop on it.
- Forking or changing the PairDrop web app or server.
- Public rooms.
- The WebSocket fallback for devices without WebRTC.

## Environment

Agents run on machines in one office LAN. Target devices are normally on the same network. Internet access is needed to reach `pairdrop.net`.

Agents run in T3 Code. In its Full access mode there is no sandbox. To restrict files, run the whole of T3 Code and its agents in a container or VM, so the MCP server is inside too.

## Architecture

```
agent --MCP (stdio)--> pairdrop-mcp --WebSocket (signaling)--> pairdrop.net <--- web app
                            |                                                      |
                            +---------- WebRTC data channel (files, text) ---------+
```

Since phase 2 the peer lives in a background service, one per user. Each agent session runs a thin MCP server that talks to it over a Unix socket (`~/.config/pairdrop-mcp/daemon.sock`, owner only). The diagram's `pairdrop-mcp` is split across those two.

`pairdrop-mcp` is a headless PairDrop peer. The signaling server only introduces devices to each other. On the LAN, files go directly between them.

| Part | Responsibility |
|---|---|
| Signaling client | WebSocket, keepalive, rooms, reconnect |
| Peer manager | One WebRTC connection per visible device |
| Transfer engine | PairDrop transfer protocol, queue, progress |
| Device store | Pairing secrets and aliases |
| MCP layer | Tool definitions and input checks |

Stack: Node 20+, TypeScript, `@modelcontextprotocol/sdk`, `node-datachannel` for WebRTC.

## Protocol

Taken from the PairDrop source (v1.11.3, commit `7874a7a`): `server/ws-server.js`, `server/peer.js`, `public/scripts/network.js` and `util.js`. It is an internal protocol with no stability promise.

### Connecting

1. `GET https://pairdrop.net/config`. If it names a `signalingServer`, use that.
2. Open `wss://<server>/server?webrtc_supported=true`, adding the saved `peer_id` and `peer_id_hash` if we have them.
3. Receive `ws-config` (STUN/TURN settings) and `display-name` (our ID).
4. Send `join-ip-room` (same public IP) and `room-secrets` (paired devices).
5. Answer every `ping` with `pong`, or the server drops us after about 5 seconds.

### Version check

`/config` has no version. Read `cacheVersion` from `<PAIRDROP_URL>/service-worker.js` (`const cacheVersion = 'v1.11.3';`) on startup and after a reconnect.

- Compare it with the version we tested against, currently 1.11.3.
- If the major or minor number differs, add a warning with both versions to tool results. Patch differences are ignored.
- If the version cannot be read, warn that compatibility is unknown.
- A warning never blocks a transfer.
- This is the version of the web app the site serves. A separate `signalingServer` may run a different one.

### Finding and connecting to devices

- `peers` lists devices already in a room. We are the **caller**: create the data channel and the offer.
- `peer-joined` announces a newcomer. It is the caller and we answer.
- SDP and ICE travel as `signal` messages, addressed with `to`, `roomType` and `roomId`.
- One device can appear in both the IP room and a paired room. Keep one connection per peer ID and record both rooms.
- When a channel opens, send `display-name-changed` with `Agent (<hostname>)`.

Both caller and answerer roles are required.

### Sending files

1. Send `request` with `header` (name, MIME type, size per file), `totalSize` and `imagesOnly`. The thumbnail can be empty.
2. Wait for `files-transfer-response`. This is the Accept prompt on the device.
3. For each file, send `header`, then binary chunks of 64,000 bytes.
4. After about 1 MB, send `partition` and wait for `partition-received`.
5. Wait for `file-transfer-complete` before the next file.

Send one request at a time per device; the receiver declines a second one while the first is pending.

### Sending text

Send `text` with the UTF-8 text in base64, then wait for `message-transfer-complete`.

### Pairing

Either side can start. `pair-device-initiate` returns a 6-digit code, and `pair-device-join` uses one. Both sides then receive `pair-device-joined` with a `roomSecret`, which identifies the pair from then on. Handle `room-secret-regenerated` and `secret-room-deleted` by updating or removing the stored entry.

## MCP tools

| Tool | Input | Result |
|---|---|---|
| `list_devices` | none | Visible devices and offline paired ones: ID, alias, name, type, paired, online |
| `pair_device` | `alias`, optional `code` | Without a code, returns one to type on the device. With a code, joins |
| `forget_device` | `alias` | Removes the pairing |
| `send_files` | `paths`, optional `device`, `wait_seconds` | Transfer ID and state |
| `send_text` | `text`, optional `device`, `wait_seconds` | Transfer ID and state |
| `transfer_status` | `transfer_id` | State, progress, error |
| `cancel_transfer` | `transfer_id` | Final state |
| `receive` | optional `wait_seconds` | Files saved and texts received since the last call |

`device` is optional. It is an alias or an ID from `list_devices`; without it, see *Waiting for a new device*. If it matches more than one device, return an error listing the matches. Never guess.

### Waiting for a new device

If `device` is omitted from `send_files` or `send_text`, the transfer goes to the next device that appears. For "send this to me", the agent waits while the user opens PairDrop, paired or not.

- Devices already visible when the call is made are ignored. The server first joins its rooms and collects that list.
- The first device to appear afterwards gets the request. Its name is reported in the transfer status.
- The wait is at most 3 minutes, then the transfer is `expired`.
- Anyone else behind the same public IP who opens PairDrop during the wait could receive it instead. For private content, name a paired device.

### Waiting

States: `waiting_for_device` → `waiting_for_accept` → `sending` → `done`, or `declined`, `failed`, `expired`, `cancelled`.

MCP clients limit how long one tool call may take, so a send blocks for at most `wait_seconds` (default 45). It then returns the current state while the transfer carries on. The transfer stays queued for at most 3 minutes waiting for the device, and the agent checks it with `transfer_status`.

When the device is not visible, the result says so in plain words, so the agent can ask the user to open PairDrop.

The queue is in the service's memory. It outlives agent sessions, but not a service restart. Finished transfers are kept for an hour. All sessions share one inbox, so `receive` in any session takes what arrived.

## Configuration and state

Settings belong to the service. Put them in `~/.config/pairdrop-mcp/env` and restart it.

| Setting | Default |
|---|---|
| `PAIRDROP_URL` | `https://pairdrop.net` |
| `PAIRDROP_NAME` | `Agent (<hostname>)` |
| `PAIRDROP_RECEIVE` | `off`. `paired` or `all` accept without a prompt |
| `PAIRDROP_DOWNLOAD_DIR` | `~/pairdrop-downloads` |
| `PAIRDROP_MAX_RECEIVE_MB` | 500, per request |

State lives in `~/.config/pairdrop-mcp/devices.json`, readable only by its owner (mode 0600). It holds pairing secrets, so it must never be committed or logged. Writes are atomic because several agent sessions may share it.

Each agent machine pairs with each target device separately.

## Security

- **File access comes from the agent's sandbox.** There is no folder allowlist. The MCP server reads each file and uploads a copy to the service, which never opens a path a client names. So the MCP server must run inside the same sandbox as the agent. The copy is deleted when the transfer ends.
- **The service is outside the sandbox.** Anything that can open its socket can send its own data, list devices, pair and read the inbox. A sandbox that should not have PairDrop must not expose the socket.
- **Not automatic with MCP.** Some clients sandbox the agent's shell commands but start MCP servers outside that sandbox. There, `send_files` would let the agent send files its shell cannot read. Setup docs must say how to start the server inside the sandbox for each client we support.
- **Without a sandbox** there is no file restriction: the agent can send anything its user account can read.
- **Network:** the sandbox must allow HTTPS and WebSocket to the signaling server, and UDP to devices on the LAN.
- **Pairing secrets** are held by the service. An unsandboxed agent can read them. A leaked secret lets someone else pose as this agent to that device. Remove the pairing to revoke it.
- **Unpaired devices:** anyone behind the same public IP appears in the list, and names can be imitated. Send by alias only to paired devices. Sending to an unpaired device requires its ID from `list_devices`.
- **Receiving (phase 3):** off by default. `paired` accepts only paired devices; `all` accepts anyone who can see the agent. Size limits and sanitised file names. Received content is untrusted data, not instructions to the agent.
- **Server trust:** as with the web app, we trust the signaling server to introduce the right devices.

## Failures

| Case | Behaviour |
|---|---|
| Signaling connection drops | Reconnect with backoff and rejoin rooms |
| Device leaves mid-transfer | `failed`; no resume, resend the whole file |
| Device declines | `declined`; no automatic retry |
| Join rate limit (10 per 10 s) | Report it and do not retry in a loop |
| No direct connection | Use the server's ICE settings, including TURN if provided |

## Testing

- Unit tests for chunking, state changes and file handling.
- Integration tests against a local PairDrop server with two peers.
- Manual tests against `pairdrop.net` with a computer and a phone, including a screen lock during a transfer.

## Phases

0. **Spike:** send one small file to a real browser through `pairdrop.net`. This checks that `node-datachannel` works with the web app.
1. **Send:** `list_devices`, pairing, `send_files`, `send_text`, waiting.
2. **Background service:** a queue that outlives agent sessions, and one device identity per machine.
3. **Receive:** accept incoming files and text.

## Decisions

- A send waits at most 3 minutes for its device.
- A send with no device named goes to the next device that appears.
- Sending to unpaired devices is allowed, using the ID from `list_devices`.
- Receiving from unpaired devices is possible with `PAIRDROP_RECEIVE=all`.
- Empty files are rejected, because the web app never completes them.

## Open questions

- Which license? PairDrop is GPL-3.0. Copying its code means using GPL-3.0; for a separate implementation, decide before publishing.
