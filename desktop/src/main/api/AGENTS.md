# Agent API and remote access — rules

## Agent API and remote access
- REST `/v1` + MCP `/mcp` are served by the main process, off by default and loopback-only unless the user picks a sharing mode, calling the same coordinator/services as IPC, so there is no second write path.
- API keys are stored only as SHA-256 and each key sees only its own jobs; the named-tunnel token lives only in the encrypted vault and reaches `cloudflared` via environment, never argv, config files or logs.
- Helper binaries (`cloudflared`, Caddy) are downloaded on first use, pinned by SHA-256 and re-verified before every start; a leftover is stopped only when both PID and executable path match the app's copy.
- Remote access is three independent units — loopback API, tunnel, domain HTTPS proxy — applied and monitored separately on the same queue, so one failing never stops the others and agents fall back with the same `Idempotency-Key`; the app never edits DNS or firewall settings.
- The app-managed HTTPS proxy forwards `/v1/*`, `/mcp`, `/oauth/*` and `/.well-known/oauth-*` to `127.0.0.1` (the OAuth paths so an agent can discover and run sign-in on the stable address too) and overwrites an ingress marker header the API requires for domain Host names, so nothing else can impersonate the domain route.
- The app's own health probes carry a random per-run in-memory token, and only `/v1/health` with that token is left out of the request log.
- A busy or reserved API port is reported with a suggested free port and changed only by the user, because agents keep the configured URL.
- Every result the stateless MCP revision lets a client cache (discover, tool and resource lists, resource reads) carries `ttlMs` and `cacheScope` from `shared/api/mcpProtocol.ts`, and anything that depends on the caller's scope is `private`; the legacy revisions get no such fields, because 2.x clients drop a server whose list lacks the hints (public issue #10) and a shared cache must never serve one key's tool list to another.
- An agent discards a file only through `ApiService.trashOutput` (REST `DELETE /v1/assets/{id}` and the MCP tool call the same method), which hands the move to the Library's own `Services.trash`; the method checks that the job is the caller's own and ended and that no open extend chain grows from the file or holds it, because a second delete path would skip the OS trash and a chain's next step refuses a source that sits in the trash.

## Employees and tasks (Build 4.0)
- Every employee/task operation is one method of `StaffApi` (`staff.ts`), called by both the REST route and the MCP tool with the caller's `KeyCtx`; the method itself checks the permission and whose task it is, because a rule kept in a route or a tool is missed by the other transport.
- A route added to `server.ts` must be described in `shared/api/openapiStaff.ts` and a tool in `shared/api/staffTools.ts` (a test compares both lists with what the server answers), because agents discover the API only from those two.
- Permissions are ordered `read ⊂ generate ⊂ staff` in `shared/api/scope.ts`; account names, profile file contents and the ZIP are returned only to `staff`, and `tools/list` shows a caller only the tools it may call, because an agent given a task must not learn which account works for an employee.
- A connected app gets `staff` only when the user ticks its own box on the consent page (never pre-ticked, never part of the plain list), and a refresh can never widen what was granted, because a hurried “Approve” must not hand over every employee's memory.
- A signed ZIP link names the key (or app) that made it and is checked against that key on every use, because a link must die when its key is revoked.
