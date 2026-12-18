# Connect to New-muse

New-muse runs on the user's Windows PC. It offers:

- an MCP server at `http://127.0.0.1:47821/mcp` (default port; the user can change it in Settings › API & agent);
- a REST API at `http://127.0.0.1:47821/v1`.

Every request needs the header `Authorization: Bearer msk_YOUR_KEY`. The user creates the key in New-muse › Settings › API & agent and sees it only once. Never ask the user to paste the key into chat if their client has a secure place for it; never put it in a URL.

## Agent on the same PC

Use the local address. Examples (replace `msk_YOUR_KEY`):

Claude Code:

```bash
claude mcp add --transport http new-muse http://127.0.0.1:47821/mcp --header "Authorization: Bearer msk_YOUR_KEY"
```

Cursor, LM Studio, Cline (`mcp.json`):

```json
{ "mcpServers": { "new-muse": { "url": "http://127.0.0.1:47821/mcp", "headers": { "Authorization": "Bearer msk_YOUR_KEY" } } } }
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.new-muse]
url = "http://127.0.0.1:47821/mcp"
http_headers = { Authorization = "Bearer msk_YOUR_KEY" }
```

VS Code (`.vscode/mcp.json`):

```json
{ "servers": { "new-muse": { "type": "http", "url": "http://127.0.0.1:47821/mcp", "headers": { "Authorization": "Bearer msk_YOUR_KEY" } } } }
```

## Agent in the cloud (Claude app, Lovable, Manus, n8n cloud)

These connect from the vendor's servers, so `127.0.0.1` does not work. The user turns on remote access in New-muse (Quick tunnel, a named tunnel or their own domain) and gives you the public address, for example `https://your-tunnel.trycloudflare.com/mcp`. A Quick tunnel address changes every time the app starts. The key is still required.

## OAuth (no key)

New-muse is its own OAuth 2.1 server (discovery, dynamic client registration, PKCE S256). Clients that support MCP OAuth — ChatGPT connectors, the Claude app, Claude Code, Codex (`codex mcp login new-muse`), Cursor, VS Code — need only the `/mcp` address. The user approves on a New-muse consent page by typing the 6-digit code shown in the New-muse window; there is no account or password. Access tokens last 1 hour with rotating refresh tokens; the user can disconnect an app in Settings › API & agent › Connected apps.

## Permissions

Each key or connected app holds one permission, chosen by the user in Settings › API & agent: View status only, Create and cancel (needed to generate and to give tasks to employees), or Manage employees (create and edit employees, their files and accounts). If a call answers `insufficient_scope`, tell the user which permission it needs; see `employees.md`.

## Check the connection

Call `muse_status`. Unauthorized means the key is missing or wrong; a connection error means New-muse is closed, the API server is off in Settings › API & agent, or the port differs.
