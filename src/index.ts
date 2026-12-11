#!/usr/bin/env node
import { networkInterfaces } from "node:os";
import type { AddressInfo } from "node:net";
import { defaultConfigPath, initConfig, loadConfig } from "./config.js";
import { startHttpServer } from "./http.js";

const HELP = `termux-files-mcp: let AI agents read your phone's files over MCP.

Usage:
  termux-files-mcp init   [--config <file>]   Make a config with a new secret token
  termux-files-mcp serve  [--config <file>]   Start the server
  termux-files-mcp token  [--config <file>]   Print the token
  termux-files-mcp help

Environment overrides: TERMUX_MCP_TOKEN, TERMUX_MCP_HOST, TERMUX_MCP_PORT
Default config: ${defaultConfigPath()}`;

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Lists this device's IPv4 addresses, marking the Tailscale one (100.64.0.0/10). */
function addresses(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      const [x, y] = a.address.split(".").map(Number);
      const tailscale = x === 100 && y >= 64 && y <= 127;
      out.push(`${a.address}${tailscale ? "  (Tailscale)" : ""}  [${name}]`);
    }
  }
  return out;
}

async function main() {
  const [cmd = "help", ...rest] = process.argv.slice(2);
  const configPath = argValue(rest, "--config") ?? defaultConfigPath();

  switch (cmd) {
    case "init": {
      const { config, created } = initConfig(configPath);
      if (!created) {
        console.log(`A config already exists at ${configPath}. Leaving it as it is.`);
        return;
      }
      console.log(`Wrote ${configPath}`);
      console.log(`Allowed folders: ${config.roots?.map((r) => `${r.name} -> ${r.path}`).join(", ")}`);
      console.log(`\nYour token (keep it secret, you'll paste it into each agent's config):\n\n  ${config.token}\n`);
      return;
    }
    case "token": {
      console.log(loadConfig(configPath).token);
      return;
    }
    case "serve": {
      const config = loadConfig(configPath);
      const server = await startHttpServer(config);
      const { port } = server.address() as AddressInfo;
      console.error(`termux-files-mcp listening on ${config.host}:${port}`);
      console.error(`Allowed folders: ${config.roots.map((r) => `${r.name} -> ${r.path}`).join(", ")}`);
      console.error("Reach it at http://<address>:" + port + "/mcp using one of:");
      for (const a of addresses()) console.error("  " + a);
      const stop = () => server.close(() => process.exit(0));
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      return;
    }
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      console.error(`Unknown command "${cmd}".\n\n${HELP}`);
      process.exit(2);
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
