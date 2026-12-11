import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { FileService } from "./files.js";
import { runCommand } from "./shell.js";
import { SandboxError } from "./sandbox.js";

export const SERVER_NAME = "termux-files";
export const SERVER_VERSION = "0.1.0";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

function json(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

/** Turns expected errors (not found, outside a root) into a tool error the agent can read. */
async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err: any) {
    const message =
      err instanceof SandboxError
        ? err.message
        : err?.code === "EACCES" || err?.code === "EPERM"
          ? "Permission denied by Android. Check that Termux has storage access (termux-setup-storage)."
          : `Error: ${err?.message ?? String(err)}`;
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

export function createMcpServer(files: FileService, config: Config): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Access to the user's Android phone through Termux. File tools take paths like \"<root>/<path>\", " +
        "for example \"shared/Download/report.pdf\"; call list_roots first to see the root names." +
        (config.allowShell
          ? " run_command runs any shell command in Termux (home is the Termux home; the phone's shared " +
            "storage is ~/storage/shared). Termux:API commands such as termux-battery-status work if installed."
          : ""),
    },
  );

  server.registerTool(
    "list_roots",
    {
      title: "List phone folders",
      description: "Lists the top-level folders on the phone that you are allowed to read.",
      annotations: READ_ONLY,
    },
    async () => run(async () => json(files.listRoots())),
  );

  server.registerTool(
    "list_dir",
    {
      title: "List folder",
      description:
        "Lists the files and folders inside a folder on the phone, with size and last-modified time.",
      inputSchema: {
        path: z.string().describe('Folder to list, like "shared" or "shared/DCIM/Camera".'),
        show_hidden: z.boolean().optional().describe("Include names starting with a dot. Default false."),
        limit: z.number().int().min(1).max(5000).optional().describe("Most entries to return. Default 500."),
      },
      annotations: READ_ONLY,
    },
    async ({ path, show_hidden, limit }) =>
      run(async () => json(await files.listDir(path, { showHidden: show_hidden, limit }))),
  );

  server.registerTool(
    "file_info",
    {
      title: "File details",
      description: "Shows a file or folder's type, size, dates, MIME type and whether it is text.",
      inputSchema: { path: z.string().describe("File or folder to describe.") },
      annotations: READ_ONLY,
    },
    async ({ path }) => run(async () => json(await files.fileInfo(path))),
  );

  server.registerTool(
    "read_file",
    {
      title: "Read file",
      description:
        "Reads a file from the phone. Text files come back as text; images come back as images; " +
        "other binary files come back as base64. Large files are returned in pieces: " +
        "pass the returned nextOffset as offset to read the next piece.",
      inputSchema: {
        path: z.string().describe('File to read, like "shared/Documents/notes.txt".'),
        offset: z.number().int().min(0).optional().describe("Byte to start at. Default 0."),
        length: z.number().int().min(1).optional().describe("Bytes to read. Capped by the server limit."),
        encoding: z
          .enum(["auto", "text", "base64"])
          .optional()
          .describe('"auto" (default) picks text or base64 by looking at the content.'),
      },
      annotations: READ_ONLY,
    },
    async ({ path, offset, length, encoding }) =>
      run(async () => {
        const r = await files.readFile(path, { offset, length, encoding });
        const { content, ...meta } = r;
        if (r.isImage) {
          return {
            content: [
              { type: "text", text: JSON.stringify(meta, null, 2) },
              { type: "image", data: content, mimeType: r.mimeType },
            ],
          };
        }
        return {
          content: [
            { type: "text", text: JSON.stringify(meta, null, 2) },
            { type: "text", text: content },
          ],
        };
      }),
  );

  server.registerTool(
    "search_files",
    {
      title: "Search files",
      description:
        "Searches a folder and its subfolders by file name (glob like \"*.pdf\" or \"IMG_2024*\"), " +
        "by text inside files, or both. Content matches include up to 5 matching lines per file.",
      inputSchema: {
        path: z.string().describe('Folder to search in, like "shared" or "shared/Documents".'),
        name_pattern: z.string().optional().describe('Glob for file names, like "*.pdf" or "*.{jpg,png}".'),
        content_query: z.string().optional().describe("Text to look for inside files (plain text, not regex)."),
        case_sensitive: z.boolean().optional().describe("Default false."),
        max_results: z.number().int().min(1).max(1000).optional().describe("Default 100."),
        max_depth: z.number().int().min(0).max(50).optional().describe("How many folder levels down to go. Default 12."),
        include_hidden: z.boolean().optional().describe("Search inside dot-folders too. Default false."),
      },
      annotations: READ_ONLY,
    },
    async (a) =>
      run(async () =>
        json(
          await files.search({
            path: a.path,
            namePattern: a.name_pattern,
            contentQuery: a.content_query,
            caseSensitive: a.case_sensitive,
            maxResults: a.max_results,
            maxDepth: a.max_depth,
            includeHidden: a.include_hidden,
          }),
        ),
      ),
  );

  if (config.allowShell) {
    server.registerTool(
      "run_command",
      {
        title: "Run Termux command",
        description:
          "Runs a shell command in Termux on the phone, like typing it into the Termux app, and returns " +
          "stdout, stderr and the exit code. It is not limited to the allowed folders: it can do anything " +
          "Termux can, including installing packages (pkg install), editing or deleting files, and running " +
          "scripts. The working folder defaults to the Termux home (~). The phone's internal storage is at " +
          "~/storage/shared. Commands are not interactive: don't run editors or prompts that wait for input, " +
          "and pass -y to installers.",
        inputSchema: {
          command: z.string().min(1).describe('Shell command, like "ls -la ~/storage/shared/Download".'),
          cwd: z.string().optional().describe("Folder to run in. Default: Termux home. ~ is expanded."),
          timeout_seconds: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(`Kill the command after this long. Default ${config.commandTimeoutSeconds}, max ${config.maxCommandTimeoutSeconds}.`),
          stdin: z.string().optional().describe("Text to send to the command's standard input."),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      },
      async ({ command, cwd, timeout_seconds, stdin }) =>
        run(async () => {
          const r = await runCommand(command, {
            cwd,
            stdin,
            timeoutSeconds: timeout_seconds,
            shell: config.shell,
            maxOutputBytes: config.maxCommandOutputBytes,
            defaultTimeoutSeconds: config.commandTimeoutSeconds,
            maxTimeoutSeconds: config.maxCommandTimeoutSeconds,
          });
          const result = json(r);
          if (r.timedOut || (r.exitCode !== 0 && r.exitCode !== null)) result.isError = true;
          return result;
        }),
    );
  }

  return server;
}
