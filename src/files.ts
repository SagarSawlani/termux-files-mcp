import { open, readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { Config } from "./config.js";
import { Sandbox, SandboxError } from "./sandbox.js";

export interface EntryInfo {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  size: number;
  modified: string;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".zip": "application/zip",
  ".json": "application/json",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".html": "text/html",
};

export function guessMime(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** Treats a buffer as binary if it has a NUL byte or isn't valid UTF-8. */
export function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(trimPartialUtf8(sample));
    return false;
  } catch {
    return true;
  }
}

/** Drops a multi-byte character cut off at the end of a sample, so it isn't mistaken for binary. */
function trimPartialUtf8(buf: Buffer): Buffer {
  let end = buf.length;
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const b = buf[end - i];
    if ((b & 0xc0) === 0x80) continue; // continuation byte
    if ((b & 0xc0) === 0xc0) {
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
      if (i < need) end -= i;
    }
    break;
  }
  return buf.subarray(0, end);
}

function entryType(s: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }) {
  if (s.isSymbolicLink()) return "symlink" as const;
  if (s.isDirectory()) return "dir" as const;
  if (s.isFile()) return "file" as const;
  return "other" as const;
}

export class FileService {
  constructor(
    private readonly sandbox: Sandbox,
    private readonly config: Config,
  ) {}

  listRoots() {
    return this.sandbox.roots.map((r) => ({ name: r.name, path: r.name, realPath: r.path }));
  }

  async listDir(path: string, opts: { showHidden?: boolean; limit?: number } = {}) {
    const limit = opts.limit ?? 500;
    const dir = await this.sandbox.resolve(path);
    const s = await stat(dir.real);
    if (!s.isDirectory()) throw new SandboxError(`Not a folder: ${path}`);

    const names = await readdir(dir.real);
    const entries: EntryInfo[] = [];
    let hidden = 0;
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      if (!opts.showHidden && name.startsWith(".")) {
        hidden++;
        continue;
      }
      const full = join(dir.real, name);
      try {
        // stat follows links, so a link to a folder shows as "dir". Links that leave the root are hidden.
        const real = await this.sandbox.check(dir.root, full);
        if (!real) continue;
        const st = await stat(real);
        entries.push({
          name,
          path: this.sandbox.joinDisplay(dir.display, name),
          type: entryType(st),
          size: st.isFile() ? st.size : 0,
          modified: st.mtime.toISOString(),
        });
      } catch {
        // Unreadable entries (common under Android/data) are skipped.
      }
    }
    entries.sort((a, b) => (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1));
    return {
      path: dir.display,
      total: entries.length,
      truncated: entries.length > limit,
      hiddenSkipped: hidden,
      entries: entries.slice(0, limit),
    };
  }

  async fileInfo(path: string) {
    const p = await this.sandbox.resolve(path);
    const s = await stat(p.real);
    const info: Record<string, unknown> = {
      name: basename(p.real) || p.root.name,
      path: p.display,
      type: entryType(s),
      size: s.size,
      modified: s.mtime.toISOString(),
      created: s.birthtime.toISOString(),
      mimeType: s.isFile() ? guessMime(p.real) : undefined,
    };
    if (s.isFile() && s.size > 0) {
      const fh = await open(p.real, "r");
      try {
        const buf = Buffer.alloc(Math.min(8192, s.size));
        await fh.read(buf, 0, buf.length, 0);
        info.isText = !looksBinary(buf);
      } finally {
        await fh.close();
      }
    }
    return info;
  }

  /**
   * Reads part or all of a file. Text comes back as text; images come back as an image
   * the agent can look at; anything else binary comes back as base64.
   */
  async readFile(
    path: string,
    opts: { offset?: number; length?: number; encoding?: "auto" | "text" | "base64" } = {},
  ) {
    const p = await this.sandbox.resolve(path);
    const s = await stat(p.real);
    if (!s.isFile()) throw new SandboxError(`Not a file: ${path}`);

    const offset = Math.max(0, opts.offset ?? 0);
    const max = this.config.maxReadBytes;
    const length = Math.min(opts.length ?? max, max, Math.max(0, s.size - offset));
    const buf = Buffer.alloc(length);
    const fh = await open(p.real, "r");
    try {
      await fh.read(buf, 0, length, offset);
    } finally {
      await fh.close();
    }

    const mimeType = guessMime(p.real);
    const encoding = opts.encoding ?? "auto";
    const binary = encoding === "base64" || (encoding === "auto" && looksBinary(buf));
    const end = offset + length;
    return {
      path: p.display,
      size: s.size,
      offset,
      bytesRead: length,
      truncated: end < s.size,
      nextOffset: end < s.size ? end : undefined,
      mimeType,
      encoding: binary ? ("base64" as const) : ("text" as const),
      content: binary ? buf.toString("base64") : buf.toString("utf8"),
      isImage: binary && mimeType.startsWith("image/") && offset === 0 && end >= s.size,
    };
  }

  /**
   * Walks a folder looking for names that match a glob and/or files that contain some text.
   * Stops at maxResults matches or after maxSearchFilesScanned files, whichever comes first.
   */
  async search(opts: {
    path: string;
    namePattern?: string;
    contentQuery?: string;
    caseSensitive?: boolean;
    maxResults?: number;
    maxDepth?: number;
    includeHidden?: boolean;
  }) {
    if (!opts.namePattern && !opts.contentQuery) {
      throw new SandboxError("Give a namePattern, a contentQuery, or both.");
    }
    const start = await this.sandbox.resolve(opts.path);
    const maxResults = opts.maxResults ?? 100;
    const maxDepth = opts.maxDepth ?? 12;
    const nameRe = opts.namePattern ? globToRegExp(opts.namePattern, !!opts.caseSensitive) : null;
    const needle = opts.contentQuery
      ? opts.caseSensitive
        ? opts.contentQuery
        : opts.contentQuery.toLowerCase()
      : null;

    const matches: Array<{ path: string; type: string; size: number; lines?: Array<{ line: number; text: string }> }> = [];
    let scanned = 0;
    let stoppedEarly = false;
    const visited = new Set<string>();
    const seenFiles = new Set<string>();

    const walk = async (realDir: string, depth: number): Promise<void> => {
      if (visited.has(realDir)) return; // guards against link loops
      visited.add(realDir);
      let names: string[];
      try {
        names = await readdir(realDir);
      } catch {
        return;
      }
      for (const name of names) {
        if (matches.length >= maxResults || scanned >= this.config.maxSearchFilesScanned) {
          stoppedEarly = true;
          return;
        }
        if (!opts.includeHidden && name.startsWith(".")) continue;
        const real = await this.sandbox.check(start.root, join(realDir, name));
        if (!real) continue;
        let st;
        try {
          st = await stat(real);
        } catch {
          continue;
        }
        // Name things by where they really are, so a link inside the root doesn't produce duplicates.
        const display = this.sandbox.display(start.root, real);
        if (st.isDirectory()) {
          if (visited.has(real)) continue;
          if (nameRe && !needle && nameRe.test(name)) {
            matches.push({ path: display, type: "dir", size: 0 });
          }
          if (depth < maxDepth) await walk(real, depth + 1);
          continue;
        }
        if (!st.isFile() || seenFiles.has(real)) continue;
        seenFiles.add(real);
        scanned++;
        if (nameRe && !nameRe.test(name)) continue;
        if (!needle) {
          matches.push({ path: display, type: "file", size: st.size });
          continue;
        }
        if (st.size > this.config.maxSearchFileBytes) continue;
        const lines = await grepFile(real, needle, !!opts.caseSensitive);
        if (lines.length) matches.push({ path: display, type: "file", size: st.size, lines });
      }
    };

    const s = await stat(start.real);
    if (!s.isDirectory()) throw new SandboxError(`Not a folder: ${opts.path}`);
    await walk(start.real, 0);
    return {
      path: start.display,
      matches,
      filesScanned: scanned,
      stoppedEarly,
    };
  }
}

/** Converts a simple glob (`*`, `?`, `{a,b}`) into a RegExp that matches a whole file name. */
export function globToRegExp(glob: string, caseSensitive = false): RegExp {
  let re = "";
  let inBraces = false;
  for (const ch of glob) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (ch === "{") {
      re += "(?:";
      inBraces = true;
    } else if (ch === "}" && inBraces) {
      re += ")";
      inBraces = false;
    } else if (ch === "," && inBraces) re += "|";
    else re += ch.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, caseSensitive ? "" : "i");
}

async function grepFile(path: string, needle: string, caseSensitive: boolean) {
  const out: Array<{ line: number; text: string }> = [];
  let buf: Buffer;
  try {
    const fh = await open(path, "r");
    try {
      const s = await fh.stat();
      buf = Buffer.alloc(s.size);
      await fh.read(buf, 0, s.size, 0);
    } finally {
      await fh.close();
    }
  } catch {
    return out;
  }
  if (looksBinary(buf)) return out;
  const lines = buf.toString("utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length && out.length < 5; i++) {
    const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
    if (hay.includes(needle)) out.push({ line: i + 1, text: lines[i].slice(0, 300) });
  }
  return out;
}
