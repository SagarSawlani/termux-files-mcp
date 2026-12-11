import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { RootConfig } from "./config.js";

/**
 * A path the agent asked for, after it has been checked against the allowed roots.
 * `real` is the path on disk; `display` is what the agent sees, like "shared/Download/a.pdf".
 */
export interface ResolvedPath {
  root: RootConfig;
  real: string;
  display: string;
}

export class SandboxError extends Error {}

export function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Keeps every file operation inside the configured roots. The agent names files
 * either as "<root>/<path inside it>" or as an absolute path that lies inside a root.
 * Symlinks are followed and then checked again, so a link can't lead outside.
 */
export class Sandbox {
  private realRoots = new Map<string, string>();

  constructor(public readonly roots: RootConfig[]) {}

  /** Resolves each root's own symlinks once (e.g. ~/storage/shared -> /storage/emulated/0). */
  async init(): Promise<void> {
    for (const r of this.roots) {
      try {
        this.realRoots.set(r.name, await realpath(r.path));
      } catch {
        // A root that doesn't exist yet stays unresolved; requests into it will fail cleanly.
        this.realRoots.set(r.name, resolve(r.path));
      }
    }
  }

  private realRoot(root: RootConfig): string {
    return this.realRoots.get(root.name) ?? resolve(root.path);
  }

  /** Turns what the agent typed into a checked path on disk. */
  async resolve(input: string): Promise<ResolvedPath> {
    const raw = (input ?? "").trim().replace(/\\/g, "/");
    if (!raw || raw === "/" || raw === ".") {
      throw new SandboxError(
        `Give a path that starts with a root name. Roots: ${this.roots.map((r) => r.name).join(", ")}`,
      );
    }

    let root: RootConfig | undefined;
    let candidate: string | undefined;

    const stripped = raw.replace(/^\/+/, "");
    const [first, ...rest] = stripped.split("/");
    root = this.roots.find((r) => r.name === first);
    if (root) {
      candidate = resolve(root.path, ...rest.filter(Boolean));
      if (!isWithin(resolve(root.path), candidate)) {
        throw new SandboxError(`Path leaves the "${root.name}" root: ${input}`);
      }
    } else if (isAbsolute(input) || isAbsolute(raw)) {
      const abs = resolve(input);
      root = this.roots.find(
        (r) => isWithin(resolve(r.path), abs) || isWithin(this.realRoot(r), abs),
      );
      candidate = abs;
    }

    if (!root || !candidate) {
      throw new SandboxError(
        `"${input}" is not inside an allowed folder. Roots: ${this.roots.map((r) => r.name).join(", ")}`,
      );
    }

    let real: string;
    try {
      real = await realpath(candidate);
    } catch (err: any) {
      if (err?.code === "ENOENT") throw new SandboxError(`Not found: ${input}`);
      if (err?.code === "EACCES" || err?.code === "EPERM") {
        throw new SandboxError(`Permission denied: ${input}`);
      }
      throw err;
    }

    const rootReal = this.realRoot(root);
    if (!isWithin(rootReal, real)) {
      throw new SandboxError(`Path points outside the "${root.name}" root (via a link): ${input}`);
    }
    return { root, real, display: this.display(root, real) };
  }

  /** The agent-facing name for a real path inside a root. */
  display(root: RootConfig, real: string): string {
    const rel = relative(this.realRoot(root), real).split(sep).join("/");
    return rel ? `${root.name}/${rel}` : root.name;
  }

  /** Checks a path found while walking a folder (it may be a symlink). Returns null if it escapes. */
  async check(root: RootConfig, path: string): Promise<string | null> {
    try {
      const real = await realpath(path);
      return isWithin(this.realRoot(root), real) ? real : null;
    } catch {
      return null;
    }
  }

  joinDisplay(parent: string, name: string): string {
    return parent ? `${parent}/${name}` : name;
  }
}
