# QubitHost MCP

MCP (Model Context Protocol) server for the [QubitHost](https://vm.qubithost.biz) API. Dependency-free, runs on Node.js 22+ over stdio.

It exposes the whole documented API (`https://vm.qubithost.biz/api/v1`) as tools:

| Tool | What it does |
| --- | --- |
| `qubithost_me` | Info about the current API key |
| `qubithost_list_servers` | All servers with status, CPU, RAM, disk, IP |
| `qubithost_get_server` | One server |
| `qubithost_start_server` / `stop` / `shutdown` / `restart` | Power management |
| `qubithost_set_hostname` | Rename a server |
| `qubithost_server_stats` | Load graph (hour/day/week) |
| `qubithost_server_console` | One-time WebSocket console URL |
| `qubithost_list_snapshots` / `create_snapshot` / `restore_snapshot` / `delete_snapshot` | Snapshots |
| `qubithost_list_backups` / `create_backup` | Backups |
| `qubithost_reseller_quota` / `options` | Reseller quota and available clusters/OS |
| `qubithost_reseller_create_servers` / `job` / `resize` / `delete_server` | Reseller server lifecycle |

## API key

Create a key in the QubitHost panel: **Settings → API** (full access for power/snapshot/console actions, read-only keys only for GET tools).

The server looks for the key in this order:

1. `QUBITHOST_API_KEY` environment variable
2. `QUBITHOST_API_KEY_FILE` environment variable (path to a file with the key)
3. `~/.qubithost/api_key`
4. `~/.config/qubithost/api_key`

## Cloudflare

QubitHost is behind Cloudflare's managed challenge, and requests with an `Authorization` header from plain HTTP clients (curl, Node) get a 403 challenge page. The server reuses the clearance cookie of the browser that already passed the check:

- Cookies and the matching user agent are cached in `~/.qubithost/cookies.json` (mode 600).
- On a 403 challenge the server re-decrypts fresh cookies from the browser profile (`~/Library/Application Support/Aside/Default/Cookies` + macOS keychain) and retries once.
- Overrides: `QUBITHOST_COOKIES_FILE`, `QUBITHOST_BROWSER_COOKIES`, `QUBITHOST_KEYCHAIN_SERVICE`, `QUBITHOST_KEYCHAIN_ACCOUNT`, `QUBITHOST_BROWSER_UA`.
- If refresh fails, open https://vm.qubithost.biz in the browser, pass the check, and retry.

## Run

```bash
node /Users/xdev/Projects/QubitHostMCP/src/server.mjs
```

## Install

### OpenCode

`scripts/install-opencode.mjs` adds `mcp.qubithost` to every `opencode.json` / `opencode.jsonc` under `~` (backing up each file first):

```bash
QUBITHOST_API_KEY=qh_... node scripts/install-opencode.mjs
# or, if the key is already in ~/.qubithost/api_key:
node scripts/install-opencode.mjs
```

The config entry looks like:

```json
{
  "mcp": {
    "qubithost": {
      "type": "local",
      "command": ["/Users/xdev/.local/share/vite-plus/bin/node", "/Users/xdev/Projects/QubitHostMCP/src/server.mjs"],
      "environment": { "QUBITHOST_API_KEY_FILE": "/Users/xdev/.qubithost/api_key" }
    }
  }
}
```

To remove it, delete the `qubithost` key from each config (backups are saved next to the files as `*.bak-qubithost-*`).

### Aside

Aside only lets the user add MCP servers in the app: **Settings › Connectors → Add**.
Choose **Command** and enter:

- Name: `qubithost`
- Command: `/Users/xdev/.local/share/vite-plus/bin/node /Users/xdev/Projects/QubitHostMCP/src/server.mjs`
- Environment variables: `QUBITHOST_API_KEY_FILE=/Users/xdev/.qubithost/api_key`

### Other MCP clients

```json
{
  "mcpServers": {
    "qubithost": {
      "command": "/Users/xdev/.local/share/vite-plus/bin/node",
      "args": ["/Users/xdev/Projects/QubitHostMCP/src/server.mjs"],
      "env": { "QUBITHOST_API_KEY_FILE": "/Users/xdev/.qubithost/api_key" }
    }
  }
}
```
