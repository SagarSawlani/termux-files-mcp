import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** A folder the server is allowed to expose, under a short name the agent can see. */
export interface RootConfig {
  name: string;
  path: string;
}

export interface Config {
  /** Address to listen on. 0.0.0.0 listens on every interface, including Tailscale. */
  host: string;
  port: number;
  /** Shared secret that every request must send as `Authorization: Bearer <token>`. */
  token: string;
  /** Folders the agent may read. Nothing outside these is reachable. */
  roots: RootConfig[];
  /** Largest number of bytes one read_file call returns. */
  maxReadBytes: number;
  /** Files bigger than this are skipped by content search. */
  maxSearchFileBytes: number;
  /** Hard cap on how many files one search may look at, so a search can't run for minutes. */
  maxSearchFilesScanned: number;
  /** Lets agents run any shell command in Termux (run_command). Off unless set to true. */
  allowShell: boolean;
  /** Shell used by run_command. Defaults to $SHELL, then sh. */
  shell?: string;
  /** Most bytes of stdout, and of stderr, that one command returns. */
  maxCommandOutputBytes: number;
  commandTimeoutSeconds: number;
  maxCommandTimeoutSeconds: number;
}

export const DEFAULTS = {
  host: "0.0.0.0",
  port: 8765,
  maxReadBytes: 1024 * 1024,
  maxSearchFileBytes: 2 * 1024 * 1024,
  maxSearchFilesScanned: 20000,
  maxCommandOutputBytes: 256 * 1024,
  commandTimeoutSeconds: 60,
  maxCommandTimeoutSeconds: 600,
} as const;

export const MIN_TOKEN_LENGTH = 24;

export function defaultConfigPath(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "termux-files-mcp", "config.json");
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Picks sensible starting roots. In Termux, `termux-setup-storage` creates
 * ~/storage/shared, which points at the phone's internal storage.
 */
export function defaultRoots(): RootConfig[] {
  const shared = join(homedir(), "storage", "shared");
  if (existsSync(shared)) return [{ name: "shared", path: shared }];
  return [{ name: "home", path: homedir() }];
}

/** Checks a config object and fills in defaults. Throws with a readable message if it is invalid. */
export function normalizeConfig(raw: Partial<Config>): Config {
  const token = process.env.TERMUX_MCP_TOKEN || raw.token || "";
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `The token must be at least ${MIN_TOKEN_LENGTH} characters. Run "termux-files-mcp init" to make one.`,
    );
  }
  const roots = raw.roots ?? [];
  if (!Array.isArray(roots) || roots.length === 0) {
    throw new Error("The config needs at least one entry in \"roots\".");
  }
  const seen = new Set<string>();
  for (const r of roots) {
    if (!r || typeof r.name !== "string" || typeof r.path !== "string" || !r.name || !r.path) {
      throw new Error("Each root needs a non-empty \"name\" and \"path\".");
    }
    if (!/^[A-Za-z0-9_-]+$/.test(r.name)) {
      throw new Error(`Root name "${r.name}" may only use letters, digits, "-" and "_".`);
    }
    if (seen.has(r.name)) throw new Error(`Root name "${r.name}" is used twice.`);
    seen.add(r.name);
  }
  const port = Number(process.env.TERMUX_MCP_PORT || raw.port || DEFAULTS.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port: ${port}`);

  return {
    host: process.env.TERMUX_MCP_HOST || raw.host || DEFAULTS.host,
    port,
    token,
    roots: roots.map((r) => ({ name: r.name, path: resolve(expandHome(r.path)) })),
    maxReadBytes: raw.maxReadBytes ?? DEFAULTS.maxReadBytes,
    maxSearchFileBytes: raw.maxSearchFileBytes ?? DEFAULTS.maxSearchFileBytes,
    maxSearchFilesScanned: raw.maxSearchFilesScanned ?? DEFAULTS.maxSearchFilesScanned,
    allowShell: raw.allowShell === true,
    shell: raw.shell || undefined,
    maxCommandOutputBytes: raw.maxCommandOutputBytes ?? DEFAULTS.maxCommandOutputBytes,
    commandTimeoutSeconds: raw.commandTimeoutSeconds ?? DEFAULTS.commandTimeoutSeconds,
    maxCommandTimeoutSeconds: raw.maxCommandTimeoutSeconds ?? DEFAULTS.maxCommandTimeoutSeconds,
  };
}

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) {
    throw new Error(`No config at ${path}. Run "termux-files-mcp init" first.`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>;
  return normalizeConfig(raw);
}

/** Writes a new config with a fresh token. Refuses to overwrite one that exists. */
export function initConfig(path: string): { config: Partial<Config>; created: boolean } {
  if (existsSync(path)) {
    return { config: JSON.parse(readFileSync(path, "utf8")), created: false };
  }
  const config = {
    host: DEFAULTS.host,
    port: DEFAULTS.port,
    token: generateToken(),
    roots: defaultRoots(),
    maxReadBytes: DEFAULTS.maxReadBytes,
    allowShell: true,
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Not supported on every filesystem; the file still works.
  }
  return { config, created: true };
}
