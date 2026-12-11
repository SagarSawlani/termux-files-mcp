import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { runCommand } from "../src/shell.js";
import { startHttpServer } from "../src/http.js";
import { makeFixture, TEST_TOKEN } from "./helpers.js";

// `node -e "..."` reads the same in sh and cmd.exe, so these run on any OS.
const opts = { maxOutputBytes: 1000, defaultTimeoutSeconds: 20, maxTimeoutSeconds: 30 };

describe("runCommand", () => {
  it("returns stdout, stderr and the exit code", async () => {
    const r = await runCommand(
      `node -e "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"`,
      opts,
    );
    assert.equal(r.stdout, "out");
    assert.equal(r.stderr, "err");
    assert.equal(r.exitCode, 3);
    assert.equal(r.timedOut, false);
  });

  it("runs in the folder it is given", async () => {
    const fx = makeFixture();
    try {
      const r = await runCommand(`node -e "process.stdout.write(process.cwd())"`, { ...opts, cwd: fx.shared });
      assert.equal(r.stdout.toLowerCase(), fx.shared.toLowerCase());
    } finally {
      fx.cleanup();
    }
  });

  it("passes stdin", async () => {
    const r = await runCommand(`node -e "process.stdin.pipe(process.stdout)"`, { ...opts, stdin: "piped in" });
    assert.equal(r.stdout, "piped in");
  });

  it("caps output and says so", async () => {
    const r = await runCommand(`node -e "process.stdout.write('y'.repeat(5000))"`, opts);
    assert.equal(r.stdout.length, 1000);
    assert.equal(r.stdoutTruncated, true);
  });

  it("kills commands that run too long", async () => {
    const r = await runCommand(`node -e "setTimeout(() => {}, 60000)"`, { ...opts, timeoutSeconds: 1 });
    assert.equal(r.timedOut, true);
    assert.ok(r.durationMs < 15000);
  });

  it("rejects a missing folder", async () => {
    await assert.rejects(runCommand("echo hi", { ...opts, cwd: "/definitely/not/here" }), /does not exist/);
  });
});

describe("run_command over MCP", () => {
  const fx = makeFixture();
  let servers: Server[] = [];

  async function start(allowShell: boolean) {
    const s = await startHttpServer({ ...fx.config, host: "127.0.0.1", port: 0, allowShell }, () => {});
    servers.push(s);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
      }),
    );
    return client;
  }

  after(async () => {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    fx.cleanup();
  });

  it("is hidden when allowShell is off", async () => {
    const client = await start(false);
    const { tools } = await client.listTools();
    assert.ok(!tools.some((t) => t.name === "run_command"));
    await client.close();
  });

  it("runs a command when allowShell is on", async () => {
    const client = await start(true);
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "run_command");
    assert.ok(tool);
    assert.equal(tool.annotations?.destructiveHint, true);

    const ok = await client.callTool({
      name: "run_command",
      arguments: { command: `node -e "console.log('from phone')"` },
    });
    assert.equal(ok.isError, undefined);
    const parsed = JSON.parse((ok.content as any)[0].text);
    assert.equal(parsed.exitCode, 0);
    assert.match(parsed.stdout, /from phone/);

    const bad = await client.callTool({ name: "run_command", arguments: { command: `node -e "process.exit(1)"` } });
    assert.equal(bad.isError, true);
    await client.close();
  });
});
