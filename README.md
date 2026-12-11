# termux-files-mcp

Let AI agents work on your Android phone through Termux: browse and read your files, and run any Termux command, the way Claude Code works on your PC.

It's a small [MCP](https://modelcontextprotocol.io) server that runs inside [Termux](https://termux.dev). Any agent that speaks MCP over HTTP can use it: Claude Code, OpenAI Codex, Google Antigravity, and others. With [Tailscale](https://tailscale.com), it works from anywhere, not just on your home Wi-Fi, without opening your phone to the internet.

```
 PC / laptop                                   Android phone
┌──────────────────────┐   Tailscale (private,  ┌───────────────────────────┐
│ Claude Code / Codex /│   encrypted network)   │ Termux                    │
│ Antigravity          │ ─────────────────────▶ │  termux-files-mcp :8765   │
│  (MCP client)        │  HTTP + Bearer token   │   └─ ~/storage/shared ... │
└──────────────────────┘                        └───────────────────────────┘
```

## What the agent can do

| Tool | What it does |
| --- | --- |
| `run_command` | Runs any shell command in Termux and returns its output and exit code: `ls`, `grep`, `pkg install -y ffmpeg`, `python script.py`, `termux-battery-status`, anything you could type yourself. On by default after `init`; set `"allowShell": false` to turn it off |
| `list_roots` | Shows the folders you've allowed, like `shared` |
| `list_dir` | Lists a folder: names, types, sizes, dates |
| `file_info` | Size, dates, MIME type, and whether a file is text |
| `read_file` | Reads text; returns images as images; other binary files as base64. Big files come in pieces (`offset` / `nextOffset`) |
| `search_files` | Finds files by name (`*.pdf`, `IMG_2024*`, `*.{jpg,png}`) and/or by text inside them |

The file tools are read-only and only work inside the folders you allow ("roots"). Paths look like `shared/Download/report.pdf`, where `shared` is a root name. They're handy for agents that can't run commands, and `read_file` hands photos to the agent as images it can look at.

`run_command` is **not** limited to the roots: it can do whatever Termux can, including changing and deleting files. Commands start in the Termux home folder; your phone's storage is at `~/storage/shared`. Commands can't be interactive (no editors or y/n prompts), and each one is killed after 60 seconds unless the agent asks for longer (up to 10 minutes). Install [Termux:API](https://wiki.termux.com/wiki/Termux:API) (`pkg install termux-api` plus the Termux:API app) and the agent can also read battery, location, clipboard, notifications, take photos, and more.

## Safety

- **Token required.** Every request to `/mcp` must send `Authorization: Bearer <token>`. `init` makes a random 256-bit token.
- **File tools are sandboxed.** `..`, absolute paths outside the roots, and symlinks that lead outside are all refused. Links that point outside are hidden from listings and searches.
- **Commands are full access.** With `run_command` on, anyone with your token can do anything Termux can on your phone, like SSH would. Keep the token secret, use Tailscale, and set `"allowShell": false` if you only want read-only file access. Your agent's own permission prompts (Claude Code asks before each tool call unless you allow it) are a second check.
- **File tools are read-only.** They can't write, move or delete.
- **Private network.** Use Tailscale so the server is only reachable from your own devices. Don't port-forward it on your router.

## Set up the phone

> If `node` fails with `CANNOT LINK EXECUTABLE ... libicu...so not found`, your packages are out of step. Run `pkg upgrade -y && pkg reinstall nodejs`.

1. **Install Termux** from [F-Droid](https://f-droid.org/packages/com.termux/) or [GitHub releases](https://github.com/termux/termux-app/releases). The Play Store build is outdated.
2. **Install the tools and give Termux storage access:**
   ```sh
   pkg upgrade -y && pkg install nodejs git gh
   termux-setup-storage        # tap "Allow"; creates ~/storage/shared
   ```
3. **Get the server and build it.** If the repo is private, sign in first with `gh auth login` (choose HTTPS, let it set up Git, log in with the browser):
   ```sh
   gh repo clone SagarSawlani/Claude_to_Termux
   cd Claude_to_Termux
   npm install
   npm run build
   ```
4. **Make a config and token:**
   ```sh
   node dist/index.js init
   ```
   This writes `~/.config/termux-files-mcp/config.json` and prints your token. Copy the token; you'll paste it into each agent. `node dist/index.js token` prints it again later.
5. **Start it:**
   ```sh
   node dist/index.js serve
   ```
   It prints the addresses it can be reached on. The one marked `(Tailscale)` is the one to use.

### Reach it from anywhere with Tailscale

1. Install the Tailscale app on the phone ([Play Store](https://play.google.com/store/apps/details?id=com.tailscale.ipn) or F-Droid) and on your PC. Sign in to the **same account** on both.
2. Turn Tailscale on on the phone. Its address starts with `100.` and is shown in the app, and by `tailscale status` on the PC.
3. On the PC, check it works:
   ```sh
   curl http://100.x.y.z:8765/health
   ```
   You should see `{"ok":true,...}`. With MagicDNS on, you can use the phone's name instead, like `http://my-phone:8765`.

### Keep it running

Android likes to kill background apps. To keep the server alive:

- Run `termux-wake-lock` (or tap "Acquire wakelock" in the Termux notification).
- In Android settings, set Termux's battery use to **Unrestricted** (wording differs by phone).
- To start it in the background: `sh scripts/termux-start.sh`. The log goes to `~/.config/termux-files-mcp/server.log`.
- To start it when the phone boots, install [Termux:Boot](https://f-droid.org/packages/com.termux.boot/), open it once, then:
  ```sh
  mkdir -p ~/.termux/boot
  printf '#!/data/data/com.termux/files/usr/bin/sh\nsh %s/scripts/termux-start.sh\n' "$PWD" > ~/.termux/boot/start-files-mcp
  chmod +x ~/.termux/boot/start-files-mcp
  ```

## Connect your agents

In the examples, replace `100.x.y.z` with your phone's Tailscale address. Keep the token out of files you share: put it in an environment variable called `PHONE_MCP_TOKEN` on your PC.

### Claude Code

```sh
claude mcp add --transport http phone http://100.x.y.z:8765/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

Or in a project's `.mcp.json` (Claude Code fills in `${PHONE_MCP_TOKEN}` from your environment):

```json
{
  "mcpServers": {
    "phone": {
      "type": "http",
      "url": "http://100.x.y.z:8765/mcp",
      "headers": { "Authorization": "Bearer ${PHONE_MCP_TOKEN}" }
    }
  }
}
```

Then ask something like "list the PDFs in my phone's Download folder" or "install ffmpeg on my phone and shrink the newest video in DCIM/Camera".

### OpenAI Codex

In `~/.codex/config.toml` ([docs](https://developers.openai.com/codex/mcp)):

```toml
[mcp_servers.phone]
url = "http://100.x.y.z:8765/mcp"
bearer_token_env_var = "PHONE_MCP_TOKEN"
```

Or: `codex mcp add phone --url http://100.x.y.z:8765/mcp --bearer-token-env-var PHONE_MCP_TOKEN`

### Google Antigravity

In Antigravity's `mcp_config.json` (open it from the MCP servers panel, "Manage MCP servers" then "View raw config"; [docs](https://antigravity.google/docs/mcp)). Antigravity wants `serverUrl`, not `url`:

```json
{
  "mcpServers": {
    "phone": {
      "serverUrl": "http://100.x.y.z:8765/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

### Other MCP clients

Any client that supports **Streamable HTTP** works: point it at `http://<phone>:8765/mcp` with the `Authorization: Bearer <token>` header.

## Configuration

`~/.config/termux-files-mcp/config.json`:

```json
{
  "host": "0.0.0.0",
  "port": 8765,
  "token": "…",
  "roots": [
    { "name": "shared", "path": "~/storage/shared" },
    { "name": "termux", "path": "~" }
  ],
  "maxReadBytes": 1048576,
  "allowShell": true
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `host` | `0.0.0.0` | Address to listen on. Set it to your Tailscale address (`100.x.y.z`) to refuse connections from Wi-Fi neighbours too. |
| `port` | `8765` | Port |
| `token` | made by `init` | Secret every request must send. At least 24 characters. |
| `roots` | `~/storage/shared` | Folders the agent may read, each with a short name |
| `maxReadBytes` | 1 MiB | Most bytes one `read_file` call returns |
| `maxSearchFileBytes` | 2 MiB | Bigger files are skipped by content search |
| `maxSearchFilesScanned` | 20000 | A search stops after looking at this many files |
| `allowShell` | `true` from `init`, otherwise `false` | Turns `run_command` on or off |
| `shell` | `$SHELL`, then `sh` | Shell that runs commands, like `/data/data/com.termux/files/usr/bin/bash` |
| `commandTimeoutSeconds` | 60 | How long a command may run unless the agent asks for more |
| `maxCommandTimeoutSeconds` | 600 | The most an agent can ask for |
| `maxCommandOutputBytes` | 256 KiB | Most output kept from each of stdout and stderr |

`TERMUX_MCP_TOKEN`, `TERMUX_MCP_HOST` and `TERMUX_MCP_PORT` override the file.

Note: Android doesn't let Termux read other apps' private folders (`Android/data`, `Android/obb`), so those show up empty or are skipped.

## Develop on a PC

```sh
npm install
npm test          # 40 tests: sandbox, file tools, commands, auth, and real MCP client round trips
npm run build
node dist/index.js init --config ./config.json
node dist/index.js serve --config ./config.json
```

The tests make a fake phone folder in your temp directory, so they run on Windows, macOS and Linux.

## Roadmap ideas

- Dedicated write tools (write, move, delete) for agents that can't use commands well
- Long-running commands in the background, with output read later
- A Claude Code plugin that bundles the config
- HTTPS through Tailscale Funnel, so claude.ai and other cloud-hosted clients can connect (they can't reach a private Tailscale address)
- An Android app wrapper so Termux isn't needed
