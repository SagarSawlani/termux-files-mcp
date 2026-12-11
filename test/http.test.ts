import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer, tokenMatches } from "../src/http.js";
import { makeFixture, TEST_TOKEN } from "./helpers.js";

describe("HTTP server", () => {
  const fx = makeFixture();
  let server: Server;
  let base: string;

  before(async () => {
    server = await startHttpServer({ ...fx.config, host: "127.0.0.1", port: 0 }, () => {});
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    fx.cleanup();
  });

  async function connect(token = TEST_TOKEN) {
    const client = new Client({ name: "test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    return client;
  }

  it("answers /health without a token", async () => {
    const r = await fetch(`${base}/health`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
  });

  it("rejects /mcp without the right token", async () => {
    const none = await fetch(`${base}/mcp`, { method: "POST", body: "{}" });
    assert.equal(none.status, 401);
    const wrong = await fetch(`${base}/mcp`, {
      method: "POST",
      body: "{}",
      headers: { authorization: "Bearer nope" },
    });
    assert.equal(wrong.status, 401);
  });

  it("lets a real MCP client list tools and call them", async () => {
    const client = await connect();
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(
        tools.map((t) => t.name).sort(),
        ["file_info", "list_dir", "list_roots", "read_file", "search_files"],
      );
      assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));

      const roots = await client.callTool({ name: "list_roots", arguments: {} });
      assert.match((roots.content as any)[0].text, /"shared"/);

      const read = await client.callTool({ name: "read_file", arguments: { path: "shared/Documents/notes.txt" } });
      assert.equal(read.isError, undefined);
      assert.match((read.content as any)[1].text, /hello phone/);

      const img = await client.callTool({ name: "read_file", arguments: { path: "shared/DCIM/pic.png" } });
      assert.equal((img.content as any)[1].type, "image");
    } finally {
      await client.close();
    }
  });

  it("returns a tool error, not a crash, for paths outside the roots", async () => {
    const client = await connect();
    try {
      const r = await client.callTool({ name: "read_file", arguments: { path: "shared/../secret/passwords.txt" } });
      assert.equal(r.isError, true);
      assert.doesNotMatch((r.content as any)[0].text, /do not read/);
    } finally {
      await client.close();
    }
  });

  it("tokenMatches", () => {
    assert.equal(tokenMatches(`Bearer ${TEST_TOKEN}`, TEST_TOKEN), true);
    assert.equal(tokenMatches(`bearer ${TEST_TOKEN}`, TEST_TOKEN), true);
    assert.equal(tokenMatches(TEST_TOKEN, TEST_TOKEN), false);
    assert.equal(tokenMatches(undefined, TEST_TOKEN), false);
  });
});
