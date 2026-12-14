#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PairDropClient } from "./client.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

const client = new PairDropClient(loadConfig());
const transport = new StdioServerTransport();
await createServer(client).connect(transport);
// Join now, so this device is visible before the first tool call.
client.ready().catch((error) => console.error("pairdrop-mcp: not connected:", error.message));

const exit = () => {
  client.stop();
  setTimeout(() => process.exit(0), 200);
};
process.stdin.on("end", exit);
process.on("SIGINT", exit);
process.on("SIGTERM", exit);
