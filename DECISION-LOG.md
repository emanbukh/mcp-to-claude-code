# Decision Log

## DECISION-001: Port 3000
Port 8787 occupied by workerd. Using 3000 (configurable via MCP_PORT).

## DECISION-002: Hermes Integration
Reuse existing ~/.local/bin/hermes with `hermes chat -q --oneshot --format stream-json`.

## DECISION-003: Profile Isolation
Dedicated IUCos Hermes profile recommended. Requires owner approval before creation.

## DECISION-004: ASP Repository
Available via Google Drive. Not required for P1. Using synthetic test data.

## DECISION-005: Dependency Management
Independent npm project with pinned @modelcontextprotocol/sdk. No imports from Hermes node_modules.

## DECISION-006: MCP SDK v1.32.x
Using latest official SDK. Streamable HTTP transport. SDK supports protocol versions up to 2025-11-25.

## DECISION-007: SQLite WAL Mode
WAL mode for concurrent reads during async task execution.

## DECISION-008: InMemoryTransport for Tests
Using SDK's InMemoryTransport for integration tests to avoid HTTP overhead and port allocation.

## DECISION-009: Express for HTTP
Express wraps the StreamableHTTPServerTransport. Minimal middleware. Bound to 127.0.0.1 only.

## DECISION-010: Session-Per-Client Transport Architecture
MCP SDK v1.32.x requires session-based initialization (protocol 2025-11-25).
Each client creates a new McpServer + StreamableHTTPServerTransport pair with a generated session ID.
Subsequent requests include Mcp-Session-Id header and are routed to the correct transport.
Session cleanup occurs on transport close or server shutdown.
