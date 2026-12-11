import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initConfig, loadConfig, normalizeConfig } from "../src/config.js";

describe("config", () => {
  it("refuses short tokens", () => {
    assert.throws(() => normalizeConfig({ token: "short", roots: [{ name: "a", path: "." }] }), /at least/);
  });

  it("refuses missing or bad roots", () => {
    const token = "x".repeat(32);
    assert.throws(() => normalizeConfig({ token, roots: [] }), /at least one/);
    assert.throws(() => normalizeConfig({ token, roots: [{ name: "a b", path: "." }] }), /letters/);
    assert.throws(
      () => normalizeConfig({ token, roots: [{ name: "a", path: "." }, { name: "a", path: ".." }] }),
      /twice/,
    );
  });

  it("init writes a usable config and never overwrites it", () => {
    const dir = mkdtempSync(join(tmpdir(), "termux-mcp-cfg-"));
    try {
      const path = join(dir, "sub", "config.json");
      const first = initConfig(path);
      assert.equal(first.created, true);
      const loaded = loadConfig(path);
      assert.equal(loaded.token, first.config.token);
      assert.ok(loaded.token.length >= 40);
      const second = initConfig(path);
      assert.equal(second.created, false);
      assert.equal(JSON.parse(readFileSync(path, "utf8")).token, first.config.token);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
