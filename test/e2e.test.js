import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { safeName } from "../dist/receiver.js";
import { compareVersion } from "../dist/version.js";

test("file names cannot leave the download folder", () => {
  assert.equal(safeName("../../.bashrc"), "bashrc");
  assert.equal(safeName("..\\..\\x"), "x");
  assert.equal(safeName(".."), "file");
});

test("only major and minor version differences warn", () => {
  assert.equal(compareVersion("1.11.9"), undefined);
  assert.match(compareVersion("1.12.0"), /1\.12\.0/);
  assert.match(compareVersion("2.11.3"), /2\.11\.3/);
  assert.match(compareVersion(undefined), /unknown/);
});

// Needs a PairDrop server: PAIRDROP_TEST_URL=http://localhost:3000 npm test
const url = process.env.PAIRDROP_TEST_URL;

test("two MCP servers exchange files and text", { skip: !url }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdmcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const start = async (name, receive) => {
    const client = new Client({ name, version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve("dist/index.js")],
        env: {
          PAIRDROP_URL: url,
          PAIRDROP_NAME: name,
          PAIRDROP_RECEIVE: receive,
          PAIRDROP_CONFIG_DIR: path.join(dir, name),
          PAIRDROP_DOWNLOAD_DIR: path.join(dir, name, "in"),
        },
      }),
    );
    t.after(() => client.close());
    return async (tool, args = {}) => {
      const result = await client.callTool({ name: tool, arguments: args });
      if (result.isError) throw new Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
  };

  const a = await start("alpha", "off");
  await a("list_devices");
  const big = path.join(dir, "big.bin");
  fs.writeFileSync(big, crypto.randomBytes(5_300_000));

  // Unpaired, to the next device that appears.
  const queued = await a("send_files", { paths: [big], wait_seconds: 0 });
  assert.equal(queued.state, "waiting_for_device");
  const b = await start("bravo", "all");
  const sent = await a("transfer_status", { transfer_id: queued.id, wait_seconds: 30 });
  assert.equal(sent.state, "done", sent.error);
  const [file] = (await b("receive", { wait_seconds: 5 })).items;
  assert.ok(fs.readFileSync(file.path).equals(fs.readFileSync(big)));

  // Unpaired, by ID. A receiver with receiving off declines.
  const [bravo] = (await a("list_devices")).devices;
  const text = await a("send_text", { device: bravo.id, text: "héllo ✓" });
  assert.equal(text.state, "done", text.error);
  assert.equal((await b("receive", { wait_seconds: 5 })).items[0].text, "héllo ✓");
  const [alpha] = (await b("list_devices")).devices;
  const refused = await b("send_files", { device: alpha.id, paths: [big] });
  assert.equal(refused.state, "declined");

  // Pairing gives a stable alias.
  const { code } = await a("pair_device", { alias: "bee" });
  await b("pair_device", { alias: "ay", code });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const paired = await a("send_files", { device: "bee", paths: [big, big] });
  assert.equal(paired.state, "done", paired.error);
  assert.equal((await b("receive", { wait_seconds: 5 })).items.length, 2);
  await a("forget_device", { alias: "bee" });
  await assert.rejects(a("send_text", { device: "bee", text: "x" }), /not a paired alias/);
});
