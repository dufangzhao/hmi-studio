# Backend Development Guidelines

> Actual verified conventions for `backend/` (`HmiPlatform.sln`, C# / ASP.NET Core `net10.0`, MIT/Apache-2.0 stack).  
> Cross-layer workflow and multi-agent rules live in [`.trellis/spec/shared/multi-agent-workflow.md`](../shared/multi-agent-workflow.md).

---

## Solution & Project Layout

| Project | Responsibility |
| :--- | :--- |
| `backend/Hmi.Core/` | Domain models (`camelCase` JSON), embedded Draft 2020-12 `schemas/*.schema.json` validator, `ProjectLoader`, `WidgetRules`, two-pass port-level BFS `TopologySolver`, `ProjectValidator` (`HMI001`–`HMI014`), `TagRefFinder`, `ProjectPaths`. |
| `backend/Hmi.Storage/` | Async storage abstractions (`IHistorianStore`, `IAuditSink`, `IAlarmStore`) + Phase 1 append-only `JsonlAuditSink` (Phase 2 adds SQLite WAL + PostgreSQL/TimescaleDB). |
| `backend/Hmi.Runtime/` | Thread-safe `InMemoryTagStore`, `SimulatorDriver` (with `<prefix>.cmdClose`/`cmdOpen` → `<prefix>.status` feedback linkage & rollback snapshot), `CommandGateway`. |
| `backend/Hmi.Server/` | ASP.NET Core minimal API host (default `http://127.0.0.1:5179`), `ProjectSession`, native `/ws` `RealtimeSocket` (100ms delta batching), `FileSystemWatcher` (150ms debounce + self-write hash echo suppression), SPA `wwwroot/` hosting. |
| `backend/Hmi.Cli/` | `hmi check <projectDir> [--json] [--manifests <path>]` and `hmi refs <projectDir> <tagId> [--json]`. |
| `backend/tests/Hmi.Core.Tests/` | xUnit unit & real Kestrel HTTP/WS integration tests (83 tests). |

---

## Pre-Development Checklist & Hard Rules

1. **Conservative electrical topology (`TopologySolver`)**:
   - Output three states: `energized`, `deenergized`, `unknown`.
   - Always validate duplicate `port.Id` (`HMI003`) and static `conduction.pairs` against electrical ports (`HMI001`). Even if bypassed directly, any unresolved or duplicate electrical conduction port must connect resolved electrical ports via an `uncertain` edge so downstream feeders report `unknown` rather than falsely claiming `deenergized`.
   - `topology_state.ports` keys use URI-encoded `nodeId` + `:` + URI-encoded `portId` (`TopologySolver.PortKey`).
2. **Command write security & audit integrity (`CommandGateway`)**:
   - `POST /api/commands/write` is the sole control write path. Enforce: tag exists, `access != "ro"`, `confirmed == true`, value compatible with `dataType`.
   - When `screenId` or `nodeId` is provided, verify both are present, node exists on that screen, `tagId` is currently bound to a `write` slot on that node, and any explicit `interlockTag` matches the node's current `interlock` binding (including rejecting explicit stale `interlockTag` when the node no longer has an `interlock` binding) → reject with `409 STALE_NODE_BINDING` (`result: "rejected_stale_binding"`).
   - Interlock tag value `!= false` or unreliable quality (`bad`/`uncertain`) → reject with `409 BLOCKED_INTERLOCK`.
   - Every attempt (allowed or rejected) must append to `IAuditSink`. If `audit.AppendAsync` throws after `SimulatorDriver.Write`, roll back affected simulated tags inside the session lock and return `500 AUDIT_WRITE_FAILED` (`result: "audit_error"`) carrying the same `requestId`.
3. **Production vs Dev startup & runtime gates (`ProjectSession`)**:
   - `production` mode: fail fast on startup on **any** `error` diagnostic (including `HMI004`/`HMI009`); forbid `PUT /api/screens/{id}` and `POST /api/simulator/set` (`403`).
   - `dev` mode: allow startup if a valid `ProjectSnapshot` loaded while surfacing semantic diagnostics via `/api/diagnostics`; corrupt JSON reloads preserve the last valid snapshot and broadcast `project_reload_error` with 1-based `line` and UTF-8 byte `column`.
4. **Windows-safe screen persistence & path security**:
   - `PUT /api/screens/{id}` holds a single `FileStream(path, Open, ReadWrite, FileShare.Read)` handle across disk read, SHA-256/`revision` check, path re-check, `.bak` flushed backup, in-place overwrite/truncate/flush, and `.bak` cleanup. Map Windows sharing/byte-range lock errors (`HResult & 0xffff` in `32, 33`) to `409 REVISION_CONFLICT` when the original file is intact or restored.
   - `GET /api/assets/{**path}` must validate containment via `ProjectPaths.Asset` (blocking `..`, rooted paths, and Windows directory junctions/reparse points) and set `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`.
5. **Testing conventions**:
   - Pass `TestContext.Current.CancellationToken` to async I/O calls in xUnit tests to avoid `xUnit1051` warnings.

---

## Quality Check Commands (Windows PowerShell 5.1)

```powershell
dotnet test backend/HmiPlatform.sln -c Release --nologo; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
dotnet run --project backend/Hmi.Cli -- check projects/dec-12mw-demo --manifests schemas/widget-manifests.bundle.json; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
