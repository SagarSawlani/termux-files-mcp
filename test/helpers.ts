import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfig, type Config } from "../src/config.js";

export const TEST_TOKEN = "test-token-0123456789abcdefghij";

/** A tiny fake phone: a "shared" root with some files, plus a secret folder outside it. */
export function makeFixture() {
  const base = mkdtempSync(join(tmpdir(), "termux-mcp-"));
  const shared = join(base, "shared");
  const secret = join(base, "secret");
  mkdirSync(join(shared, "Documents", "deep"), { recursive: true });
  mkdirSync(join(shared, "DCIM"), { recursive: true });
  mkdirSync(join(shared, ".hidden"), { recursive: true });
  mkdirSync(secret, { recursive: true });

  writeFileSync(join(shared, "Documents", "notes.txt"), "hello phone\nsecond line has Banana\n");
  writeFileSync(join(shared, "Documents", "deep", "plan.md"), "# Plan\nbuy banana bread\n");
  writeFileSync(join(shared, "Documents", "big.txt"), "x".repeat(3000));
  writeFileSync(join(shared, "Documents", "unicode.txt"), "héllo wörld ✓\n");
  // A 1x1 PNG
  writeFileSync(
    join(shared, "DCIM", "pic.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  writeFileSync(join(shared, "DCIM", "blob.bin"), Buffer.from([0, 1, 2, 3, 255, 254]));
  writeFileSync(join(shared, ".hidden", "banana.txt"), "hidden banana\n");
  writeFileSync(join(secret, "passwords.txt"), "do not read\n");

  // Symlinks need extra rights on Windows; tests that need one skip when this fails.
  let symlinks = true;
  try {
    symlinkSync(secret, join(shared, "escape-link"), "junction");
    symlinkSync(join(shared, "Documents"), join(shared, "docs-link"), "junction");
  } catch {
    symlinks = false;
  }

  const config: Config = normalizeConfig({
    token: TEST_TOKEN,
    roots: [{ name: "shared", path: shared }],
    port: 1,
    maxReadBytes: 1024,
  });

  return {
    base,
    shared,
    secret,
    symlinks,
    config,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
