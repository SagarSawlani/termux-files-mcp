import { timingSafeEqual, createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { FileService } from "./files.js";
import { createMcpServer, SERVER_VERSION } from "./mcp.js";
import { Sandbox } from "./sandbox.js";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** Compares tokens in constant time so the token can't be guessed byte by byte. */
export function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return false;
  const a = createHash("sha256").update(m[1]).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolveBody(undefined);
      try {
        resolveBody(JSON.parse(text));
      } catch {
        reject(new SyntaxError("Body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Starts the HTTP server. Each MCP request gets a fresh, stateless MCP server, which keeps
 * things simple and survives the phone dropping and regaining its connection.
 */
export async function startHttpServer(config: Config, log: (msg: string) => void = console.error): Promise<Server> {
  const sandbox = new Sandbox(config.roots);
  await sandbox.init();
  const files = new FileService(sandbox, config);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/health") {
      return send(res, 200, { ok: true, version: SERVER_VERSION });
    }
    if (url.pathname !== "/mcp") {
      return send(res, 404, { error: "Not found. The MCP endpoint is /mcp." });
    }
    if (!tokenMatches(req.headers.authorization, config.token)) {
      log(`Rejected request from ${req.socket.remoteAddress}: missing or wrong token`);
      return send(res, 401, { error: "Unauthorized" }, { "www-authenticate": "Bearer" });
    }
    if (req.method !== "POST") {
      // Stateless mode has no server-initiated stream and no sessions to delete.
      return send(res, 405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }, { allow: "POST" });
    }

    let body: unknown;
    try {
      body = await readBody(req);
    } catch (err: any) {
      return send(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: err.message }, id: null });
    }

    const mcp = createMcpServer(files, config);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close().catch(() => {});
      mcp.close().catch(() => {});
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err: any) {
      log(`Error handling request: ${err?.stack ?? err}`);
      if (!res.headersSent) {
        send(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolveListen());
  });
  return server;
}
