import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { FileService, globToRegExp, looksBinary } from "../src/files.js";
import { Sandbox, SandboxError } from "../src/sandbox.js";
import { makeFixture } from "./helpers.js";

describe("sandbox", () => {
  const fx = makeFixture();
  const sandbox = new Sandbox(fx.config.roots);
  before(() => sandbox.init());
  after(() => fx.cleanup());

  it("resolves root-relative paths", async () => {
    const p = await sandbox.resolve("shared/Documents/notes.txt");
    assert.equal(p.display, "shared/Documents/notes.txt");
  });

  it("accepts a leading slash and backslashes", async () => {
    assert.equal((await sandbox.resolve("/shared/Documents")).display, "shared/Documents");
    assert.equal((await sandbox.resolve("shared\\Documents")).display, "shared/Documents");
  });

  it("accepts absolute paths inside a root", async () => {
    const p = await sandbox.resolve(join(fx.shared, "Documents", "notes.txt"));
    assert.equal(p.display, "shared/Documents/notes.txt");
  });

  it("rejects .. that climbs out of the root", async () => {
    await assert.rejects(sandbox.resolve("shared/../secret/passwords.txt"), SandboxError);
    await assert.rejects(sandbox.resolve("shared/Documents/../../secret"), SandboxError);
  });

  it("rejects absolute paths outside every root", async () => {
    await assert.rejects(sandbox.resolve(join(fx.secret, "passwords.txt")), SandboxError);
  });

  it("rejects unknown roots and empty paths", async () => {
    await assert.rejects(sandbox.resolve("nope/file"), SandboxError);
    await assert.rejects(sandbox.resolve(""), SandboxError);
  });

  it("reports missing files clearly", async () => {
    await assert.rejects(sandbox.resolve("shared/missing.txt"), /Not found/);
  });

  it("blocks links that point outside the root", async (t) => {
    if (!fx.symlinks) return t.skip("symlinks not available");
    await assert.rejects(sandbox.resolve("shared/escape-link/passwords.txt"), /outside/);
  });

  it("allows links that stay inside the root", async (t) => {
    if (!fx.symlinks) return t.skip("symlinks not available");
    const p = await sandbox.resolve("shared/docs-link/notes.txt");
    assert.equal(p.display, "shared/Documents/notes.txt");
  });
});

describe("FileService", () => {
  const fx = makeFixture();
  const sandbox = new Sandbox(fx.config.roots);
  const files = new FileService(sandbox, fx.config);
  before(() => sandbox.init());
  after(() => fx.cleanup());

  it("lists a folder with folders first and hidden names skipped", async () => {
    const r = await files.listDir("shared");
    const names = r.entries.map((e) => e.name);
    assert.ok(names.includes("Documents"));
    assert.ok(!names.includes(".hidden"));
    assert.equal(r.hiddenSkipped, 1);
    assert.equal(r.entries[0].type, "dir");
    if (fx.symlinks) assert.ok(!names.includes("escape-link"), "escaping link must not be listed");
  });

  it("shows hidden names when asked", async () => {
    const r = await files.listDir("shared", { showHidden: true });
    assert.ok(r.entries.some((e) => e.name === ".hidden"));
  });

  it("refuses to list a file", async () => {
    await assert.rejects(files.listDir("shared/Documents/notes.txt"), /Not a folder/);
  });

  it("reads a text file", async () => {
    const r = await files.readFile("shared/Documents/notes.txt");
    assert.equal(r.encoding, "text");
    assert.match(r.content, /hello phone/);
    assert.equal(r.truncated, false);
  });

  it("keeps UTF-8 text as text", async () => {
    const r = await files.readFile("shared/Documents/unicode.txt");
    assert.equal(r.encoding, "text");
    assert.match(r.content, /wörld ✓/);
  });

  it("reads big files in pieces using nextOffset", async () => {
    const first = await files.readFile("shared/Documents/big.txt");
    assert.equal(first.bytesRead, 1024);
    assert.equal(first.truncated, true);
    assert.equal(first.nextOffset, 1024);
    const last = await files.readFile("shared/Documents/big.txt", { offset: 2048 });
    assert.equal(last.bytesRead, 3000 - 2048);
    assert.equal(last.truncated, false);
  });

  it("returns binary files as base64 and flags images", async () => {
    const bin = await files.readFile("shared/DCIM/blob.bin");
    assert.equal(bin.encoding, "base64");
    assert.deepEqual([...Buffer.from(bin.content, "base64")], [0, 1, 2, 3, 255, 254]);
    assert.equal(bin.isImage, false);
    const png = await files.readFile("shared/DCIM/pic.png");
    assert.equal(png.isImage, true);
    assert.equal(png.mimeType, "image/png");
  });

  it("describes a file", async () => {
    const info = await files.fileInfo("shared/Documents/notes.txt");
    assert.equal(info.type, "file");
    assert.equal(info.isText, true);
    assert.equal(info.mimeType, "text/plain");
  });

  it("searches by name", async () => {
    const r = await files.search({ path: "shared", namePattern: "*.{md,png}" });
    const paths = r.matches.map((m) => m.path).sort();
    assert.deepEqual(paths, ["shared/DCIM/pic.png", "shared/Documents/deep/plan.md"]);
  });

  it("searches by content, case-insensitively, skipping hidden folders", async () => {
    const r = await files.search({ path: "shared", contentQuery: "banana" });
    const paths = r.matches.map((m) => m.path).sort();
    assert.ok(paths.includes("shared/Documents/notes.txt"));
    assert.ok(paths.includes("shared/Documents/deep/plan.md"));
    assert.ok(!paths.some((p) => p.includes(".hidden")));
    const notes = r.matches.find((m) => m.path === "shared/Documents/notes.txt")!;
    assert.equal(notes.lines?.[0].line, 2);
  });

  it("never searches through a link that leaves the root", async () => {
    const r = await files.search({ path: "shared", contentQuery: "do not read" });
    assert.equal(r.matches.length, 0);
  });

  it("respects maxResults", async () => {
    const r = await files.search({ path: "shared", namePattern: "*", maxResults: 2 });
    assert.equal(r.matches.length, 2);
    assert.equal(r.stoppedEarly, true);
  });

  it("needs a name pattern or a query", async () => {
    await assert.rejects(files.search({ path: "shared" }), SandboxError);
  });
});

describe("helpers", () => {
  it("globToRegExp", () => {
    assert.ok(globToRegExp("*.pdf").test("Report.PDF"));
    assert.ok(!globToRegExp("*.pdf", true).test("Report.PDF"));
    assert.ok(globToRegExp("IMG_????.jpg").test("IMG_2024.jpg"));
    assert.ok(globToRegExp("*.{jpg,png}").test("a.png"));
    assert.ok(!globToRegExp("a.b").test("axb"));
  });

  it("looksBinary", () => {
    assert.equal(looksBinary(Buffer.from("plain text")), false);
    assert.equal(looksBinary(Buffer.from([0x68, 0x00, 0x69])), true);
    assert.equal(looksBinary(Buffer.from([0xff, 0xfe, 0xfd])), true);
  });
});
