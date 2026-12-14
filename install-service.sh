#!/bin/sh
# Installs or updates the PairDrop background service for the current user.
set -e
here=$(cd "$(dirname "$0")" && pwd)
dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$dir" "$HOME/.config/pairdrop-mcp"
cat > "$dir/pairdrop-mcp.service" <<UNIT
[Unit]
Description=PairDrop device for AI agents

[Service]
ExecStart=$(command -v node) "$here/dist/daemon.js"
# Settings such as PAIRDROP_RECEIVE=paired, one per line.
EnvironmentFile=-%h/.config/pairdrop-mcp/env
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable pairdrop-mcp
systemctl --user restart pairdrop-mcp
