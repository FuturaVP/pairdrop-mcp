# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/pakamijo/pairdrop-mcp/security/advisories/new)
rather than a public issue. Include steps to reproduce and the affected version.
I'll acknowledge within a few days and aim to fix confirmed issues promptly.

## Scope and threat model

- The background service listens only on an owner-only Unix socket (a per-user named pipe on Windows), never a network port. Windows named pipes use the default access list, so on a shared Windows machine other local accounts may be able to connect.
- Receiving is off by default. With `PAIRDROP_RECEIVE=all`, any device that can reach the agent through PairDrop can push files, within the configured size caps.
- Content received from other devices is untrusted and must never be treated as instructions by an agent.
- The agent can send any file its own process can read. Use OS-level sandboxing to restrict that.
- Transfers are peer-to-peer over WebRTC, but the PairDrop signaling server (`pairdrop.net` by default, or your own via `PAIRDROP_URL`) brokers connections.
