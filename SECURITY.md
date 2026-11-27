# Security — MCP-to-Claude-Code

## Threat Model

This service bridges external AI systems (ChatGPT) to local execution capabilities (Claude Code, Hermes). The primary threats are:

1. **Unauthorized access** to local filesystem or executables
2. **Credential leakage** through logs, results, or error messages
3. **Path traversal** to escape the runtime sandbox
4. **Prompt injection** via task instructions reaching execution agents
5. **Denial of service** through resource exhaustion

## Implemented Controls (P1-R2)

### Network Isolation
- Server binds exclusively to `127.0.0.1` — no external network access
- No public endpoints exposed
- Remote connectivity deferred to P4 with explicit owner authorization

### Filesystem Sandboxing (F-001: Symlink-safe canonical path validation)

Path security was hardened in P1-R2 to resolve symlinks before boundary checks.

- `validatePath()` enforces all file access within `runtime/` directory
- Path traversal attacks blocked: `../`, `..\\`, URL-encoded `%2e%2e`
- **Symlink resolution (P1-R2):** `canonicalize()` calls `fs.realpathSync()` to resolve all symlinks before comparison. For non-existent target paths, it walks up to the nearest existing ancestor, resolves that, then reattaches the remaining segments. Both the input path and each allowed directory root are canonicalized.
- Consequence: a symlink inside `runtime/artifacts/` pointing to `/etc/passwd` is rejected because the canonical path lies outside the allowed boundary.
- `claude_files` tool sandboxed to `runtime/artifacts/` only (not full runtime root)
- Original source repositories are read-only (not yet connected in P1)

### Secret Redaction
- `redactSecrets()` applied to all task results, logs, and error messages before storage
- Patterns covered:
  - OpenAI API keys (`sk-*`)
  - GitHub Personal Access Tokens (`ghp_*`)
  - Bearer tokens
  - JWT tokens (`eyJ*`)
  - Key-value credential patterns (`token=`, `key=`, `secret=`, `password=`, `api_key=`)
  - Anthropic API keys (`ANTHROPIC_API_KEY=`)
- Redaction occurs at the TaskRunner level before database writes

### Artifact Access Boundaries (F-004)

File access via `claude_files` is restricted to registered artifacts only.

- Read mode requires a path within `runtime/artifacts/` validated by `validatePath()`
- When `project_id` is provided, `getArtifactByPath()` is called to verify the file is registered for that project; unregistered paths are denied with `isError: true`
- Cross-project isolation: project A cannot read project B artifacts
- Dangerous file extensions always blocked regardless of registration: `.db`, `.db-wal`, `.db-shm`, `.key`, `.pem`, `.env*`
- File size capped at 1 MB per read

### Input Validation
- All MCP tool parameters validated via Zod schemas at the boundary
- Task objectives capped at 2,000 characters
- Task instructions capped at 50,000 characters
- Timeout range enforced: 1-3,600 seconds
- Budget range enforced: 0-100 USD (`budget_usd: z.number().min(0).max(100)`)
- File reads capped at 1 MB

### HTTP Transport Hardening (F-007: Origin validation, body limits, session management)

The MCP HTTP endpoint was hardened in P1-R2 against DNS rebinding and session confusion attacks.

- **Origin validation:** `isAllowedOrigin()` applied as Express middleware on `app.use("/mcp", ...)` before all MCP handlers. Permits: `undefined` (non-browser / same-origin), `localhost`, `127.0.0.1`, `::1`, `[::1]`. Rejects all external origins and malformed URLs with 403.
- **DNS rebinding protection:** A malicious page loaded on a non-localhost domain cannot interact with the MCP endpoint even if it can resolve the hostname to 127.0.0.1, because the `Origin` header will not match.
- **Body limit:** `express.json({ limit: "1mb" })` prevents oversized payloads.
- **Method enforcement:** `GET /mcp → 405 Method Not Allowed` prevents accidental browser navigation that would create an unauthenticated session.
- **Session-per-client transport:** Each new client session creates a fresh `McpServer + StreamableHTTPServerTransport` pair. Sessions are tracked by UUID in a `Map<string, transport>`. Requests with an unknown `Mcp-Session-Id` return 404. `DELETE /mcp` closes and removes the session cleanly.

### Process Isolation
- External executables invoked via `execFile()` with argument arrays
- No shell interpolation — prevents command injection
- Execution timeouts enforced per task via AbortController
- Maximum concurrency enforced (default: 1)

### No Credential Storage
- No credentials in source code
- No credentials in version control
- `.env` file excluded from git via `.gitignore`
- `.env.example` contains only placeholder values
- Authentication tokens never logged or stored in task results

## Not Yet Implemented (Deferred)

### P2+
- MCP authentication (bearer token or OAuth)
- Project-level authorization scopes
- Rate limiting
- Execution lease management
- Hermes profile credential isolation
- Network access control for execution agents

### P4
- HTTPS/TLS for remote connections
- Client authentication for ChatGPT
- Credential revocation capability
- Connection health monitoring

## Security Testing Evidence (P1-R2 — 62 tests)

| Test | File | Result |
|------|------|--------|
| Path traversal: `../../etc/passwd` | tests/unit/security.test.ts | PASS — throws "Path traversal" |
| Path traversal: URL-encoded `%2e%2e` | tests/unit/security.test.ts | PASS — throws "encoded characters" |
| Path outside allowed dirs | tests/unit/security.test.ts | PASS — throws "outside allowed" |
| Path within allowed dir | tests/unit/security.test.ts | PASS — returns resolved path |
| Symlink pointing outside allowed dir (F-001) | tests/unit/security.test.ts | PASS — symlink resolved, rejected |
| Symlink parent escaping allowed dir (F-001) | tests/unit/security.test.ts | PASS — canonical path rejected |
| Redact OpenAI keys | tests/unit/security.test.ts | PASS — `sk-*` replaced |
| Redact GitHub PATs | tests/unit/security.test.ts | PASS — `ghp_*` replaced |
| Redact Bearer tokens | tests/unit/security.test.ts | PASS — Bearer header redacted |
| Preserve non-secret text | tests/unit/security.test.ts | PASS — unchanged |
| Artifact cross-project isolation (F-004) | tests/unit/artifacts.test.ts | PASS — proj A cannot see proj B |
| Unregistered artifact path denied (F-004) | tests/unit/artifacts.test.ts | PASS — returns undefined |
| Blocked file extensions (F-004) | tests/unit/artifacts.test.ts | PASS — .db/.key/.pem blocked |
| Origin: no header allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: localhost allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: 127.0.0.1 allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: ::1 allowed (F-007) | tests/unit/http-hardening.test.ts | PASS — returns true |
| Origin: external rejected (F-007) | tests/unit/http-hardening.test.ts | PASS — returns false |
| Origin: malformed rejected (F-007) | tests/unit/http-hardening.test.ts | PASS — returns false |
| Nonexistent task error | tests/integration/server.test.ts | PASS — isError: true |

## Mandatory Gates (P1-R2 Status)

| Gate | Status |
|------|--------|
| No unauthorized filesystem access | PASS |
| No exposed credentials | PASS |
| No unauthenticated public endpoint | PASS (localhost only + origin validation) |
| Valid structured communication | PASS |
| Symlink-safe path validation | PASS (F-001) |
| Artifact access allowlist enforced | PASS (F-004) |
| DNS rebinding protection | PASS (F-007) |
| Original source integrity | N/A (ASP not connected in P1) |
