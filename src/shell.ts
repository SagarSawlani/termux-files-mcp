import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { expandHome } from "./config.js";

export interface RunResult {
  command: string;
  cwd: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

export interface ShellOptions {
  /** Shell to run commands with. Defaults to $SHELL, then Termux's sh, then sh (or cmd.exe on Windows). */
  shell?: string;
  /** Most bytes kept from each of stdout and stderr. */
  maxOutputBytes: number;
  defaultTimeoutSeconds: number;
  maxTimeoutSeconds: number;
}

export function pickShell(configured?: string): { file: string; args: (cmd: string) => string[]; verbatim?: boolean } {
  if (process.platform === "win32" && !configured) {
    // cmd.exe needs the command passed untouched, wrapped in one pair of quotes.
    return { file: process.env.ComSpec || "cmd.exe", args: (c) => ["/d", "/s", "/c", `"${c}"`], verbatim: true };
  }
  const termuxSh = "/data/data/com.termux/files/usr/bin/sh";
  const file =
    configured || process.env.SHELL || (existsSync(termuxSh) ? termuxSh : "sh");
  return { file, args: (c) => ["-c", c] };
}

/** Keeps the first `max` bytes of a stream and counts the rest. */
class Capture {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  constructor(private readonly max: number) {}
  push(b: Buffer) {
    const room = this.max - this.size;
    if (room <= 0) {
      this.truncated = true;
      return;
    }
    if (b.length > room) {
      this.chunks.push(b.subarray(0, room));
      this.size += room;
      this.truncated = true;
    } else {
      this.chunks.push(b);
      this.size += b.length;
    }
  }
  text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/**
 * Runs one shell command, like typing it into Termux. Not sandboxed: it can do anything
 * the Termux user can. The process (and its children, on Unix) is killed at the timeout.
 */
export function runCommand(
  command: string,
  opts: ShellOptions & { cwd?: string; timeoutSeconds?: number; stdin?: string },
): Promise<RunResult> {
  const cwd = opts.cwd ? expandHome(opts.cwd) : homedir();
  const timeoutSeconds = Math.min(
    Math.max(1, opts.timeoutSeconds ?? opts.defaultTimeoutSeconds),
    opts.maxTimeoutSeconds,
  );
  const sh = pickShell(opts.shell);
  const started = Date.now();
  const out = new Capture(opts.maxOutputBytes);
  const err = new Capture(opts.maxOutputBytes);

  return new Promise((resolve, reject) => {
    if (!existsSync(cwd)) {
      reject(new Error(`Folder does not exist: ${cwd}`));
      return;
    }
    const child = spawn(sh.file, sh.args(command), {
      cwd,
      env: { ...process.env, HOME: process.env.HOME || homedir(), TERM: "dumb" },
      detached: process.platform !== "win32", // own process group, so a timeout can kill children too
      windowsHide: true,
      windowsVerbatimArguments: sh.verbatim,
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill(child.pid);
    }, timeoutSeconds * 1000);

    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        command,
        cwd,
        exitCode: code,
        signal,
        timedOut,
        durationMs: Date.now() - started,
        stdout: out.text(),
        stderr: err.text(),
        stdoutTruncated: out.truncated,
        stderrTruncated: err.truncated,
      });
    });

    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

function kill(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}
