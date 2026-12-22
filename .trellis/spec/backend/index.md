# Backend Development Guidelines

> Actual verified conventions for `backend/` (`HmiPlatform.sln`, C# / ASP.NET Core `net10.0`, MIT/Apache-2.0 stack).  
> Cross-layer workflow and multi-agent rules live in [`.trellis/spec/shared/multi-agent-workflow.md`](../shared/multi-agent-workflow.md).

---

## Solution & Project Layout

| Project | Responsibility |
| :--- | :--- |
| `backend/Hmi.Core/` | Domain models (`camelCase` JSON), embedded Draft 2020-12 `schemas/*.schema.json` validator, `ProjectLoader`, `WidgetRules`, two-pass port-level BFS `TopologySolver`, `ProjectValidator` (`HMI001`–`HMI014`), `TagRefFinder`, `ProjectPaths`. |
| `backend/Hmi.Storage/` | Async historian, audit, alarm and user repositories backed by SQLite WAL in the server. Retains the Phase 1 `JsonlAuditSink` implementation. |
| `backend/Hmi.Runtime/` | Thread-safe `InMemoryTagStore`, simulator feedback and rollback, `CommandGateway`, `HistorianCollector` for interval/change sampling and retention, and the hosted `AlarmEngine` state machine. |
| `backend/Hmi.Runtime/Modbus/` | Read-only Modbus TCP plans, polling, decoding and device status. Follow the [device and quality contract](../shared/tag-catalog.md#设备读取与数据质量) when changing polling or history. |
| `backend/Hmi.Server/` | ASP.NET Core minimal API host (default `http://127.0.0.1:5179`), session authentication and role gates, `ProjectSession`, WebSocket telemetry and alarm events, file hot reload, SPA hosting and AI endpoint wiring. |
| `backend/Hmi.Server/TagEndpoints.cs` | Local workbook parsing and draft validation. See the [tag catalog contract](../shared/tag-catalog.md) for limits, response formats, version checks and audit behavior. |
| `backend/Hmi.Ai/` | References `Hmi.Core` only. Handles OpenAI-compatible configuration, conversation and eight editor tools for read, validate and propose operations. |
| `backend/Hmi.Cli/` | `hmi check <projectDir> [--json] [--manifests <path>]` and `hmi refs <projectDir> <tagId> [--json]`. |
| `backend/tests/Hmi.Core.Tests/` | xUnit unit and real Kestrel HTTP/WebSocket integration tests, including SQLite persistence, role gates, hosted telemetry and the AI proxy. |

---

## Pre-Development Checklist & Hard Rules

1. **Conservative electrical topology (`TopologySolver`)**:
   - Output three states: `energized`, `deenergized`, `unknown`.
   - Always validate duplicate `port.Id` (`HMI003`) and static `conduction.pairs` against electrical ports (`HMI001`). Even if bypassed directly, any unresolved or duplicate electrical conduction port must connect resolved electrical ports via an `uncertain` edge so downstream feeders report `unknown` rather than falsely claiming `deenergized`.
   - `topology_state.ports` keys use URI-encoded `nodeId` + `:` + URI-encoded `portId` (`TopologySolver.PortKey`).
   - Resolve [equipment connection points](../shared/index.md#设备连接点) through the same rules for project validation and topology. A terminal keeps its ports independent. A position change preserves endpoint identity. Reject invalid points and dangling references before saving. Keep dynamic busbar rules separate.
2. **Command write security & audit integrity (`CommandGateway`)**:
   - `POST /api/commands/write` is the sole control write path. Require `operator` or higher and use the authenticated server principal for audit. Validate tag existence, write access, confirmation and value compatibility.
   - When `screenId` or `nodeId` is provided, verify both are present, node exists on that screen, `tagId` is currently bound to a `write` slot on that node, and any explicit `interlockTag` matches the node's current `interlock` binding (including rejecting explicit stale `interlockTag` when the node no longer has an `interlock` binding) → reject with `409 STALE_NODE_BINDING` (`result: "rejected_stale_binding"`).
   - Enforce [per-command roles, permissives and inhibits](../shared/control-policy.md). All read-only permissives must be true. All tag and screen inhibits must be false. Reject unavailable or unreliable conditions with `409 BLOCKED_INTERLOCK`. Check again after live device preparation.
   - For a command referencing a saved `push-button`, verify that the action is write (default), the target is its `cmd` binding, and the submitted boolean matches `writeValue` (default true). Navigation, popup links and opposite values return `409 STALE_NODE_BINDING`. Audit accepted and rejected requests. See [AuthoringRegressionTests](../../../backend/tests/Hmi.Core.Tests/AuthoringRegressionTests.cs).
   - Every attempt (allowed or rejected) must append to `IAuditSink`. If `audit.AppendAsync` throws after `SimulatorDriver.Write`, roll back affected simulated tags inside the session lock and return `500 AUDIT_WRITE_FAILED` (`result: "audit_error"`) carrying the same `requestId`.
3. **Production vs Dev startup & runtime gates (`ProjectSession`)**:
   - [Personal simulation workspaces](../shared/authoring-workspaces.md) use separate per-owner sessions. Only an explicitly enabled simulation host in production may serve scoped drafts. Keep the production root and every published version immutable.
   - `production` mode: fail fast on startup on **any** `error` diagnostic (including `HMI004`/`HMI009`); forbid `PUT /api/screens/{id}` and `POST /api/simulator/set` (`403`).
   - `dev` mode: allow startup if a valid `ProjectSnapshot` loaded while surfacing semantic diagnostics via `/api/diagnostics`; corrupt JSON reloads preserve the last valid snapshot and broadcast `project_reload_error` with 1-based `line` and UTF-8 byte `column`.
4. **Windows-safe screen persistence & path security**:
   - `PUT /api/screens/{id}` holds a single `FileStream(path, Open, ReadWrite, FileShare.Read)` handle across disk read, SHA-256/`revision` check, path re-check, `.bak` flushed backup, in-place overwrite/truncate/flush, and `.bak` cleanup. Map Windows sharing/byte-range lock errors (`HResult & 0xffff` in `32, 33`) to `409 REVISION_CONFLICT` when the original file is intact or restored.
   - `GET /api/assets/{**path}` must validate containment via `ProjectPaths.Asset` (blocking `..`, rooted paths, and Windows directory junctions/reparse points) and set `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`.
5. **Testing conventions**:
   - Pass `TestContext.Current.CancellationToken` to async I/O calls in xUnit tests to avoid `xUnit1051` warnings.
   - Set the process environment variable `HMI_TEST_CLI_DLL` to the absolute path of the freshly built `hmi.dll` before running the complete suite. Otherwise the CLI address validation test is skipped.
6. **Project file validation**:
   - `ProjectLoader` shares a cached JsonSchema per document type. Evaluate it and materialize the diagnostic list under the same per-schema lock. Keep file I/O, JSON parsing and model deserialization outside it. Concurrent callers must receive the same diagnostics as a single caller.
   - [ProjectLoaderConcurrencyTests](../../../backend/tests/Hmi.Core.Tests/ProjectLoaderConcurrencyTests.cs) compares the accepted models and exact diagnostic lists across eight workers. Include both omitted and explicit null fields. Check the candidate and PUT paths with [ModbusTagCatalogTests](../../../backend/tests/Hmi.Core.Tests/ModbusTagCatalogTests.cs).

---

## Quality Check Commands (Windows PowerShell 5.1)

```powershell
dotnet build backend/HmiPlatform.sln -c Release --nologo; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
dotnet test backend/HmiPlatform.sln -c Release --nologo; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
dotnet run --project backend/Hmi.Cli -- check projects/dec-12mw-demo --manifests schemas/widget-manifests.bundle.json; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## Phase 2 storage, authorization and authoring

### Scope

The server runs history sampling and alarm evaluation independently of browser connections. SQLite uses WAL for `tag_history`, `audit_logs`, `alarm_events`, `users` and `user_sessions`. Audit triggers reject `UPDATE` and `DELETE`, and simulator writes roll back when the audit append fails.

### API signatures

| Entry point | Contract |
|---|---|
| `GET /api/history/{tagId}` or `GET /api/history?tagId=…` | `from` and `to` use Unix milliseconds. `maxPoints` accepts 4–10,000. Returns chronological points and the alarm configuration. Use the query form for dot-segment IDs. |
| `GET /api/trend-analysis?tagId=…&tagId=…&from=…&to=…` | Read 1–8 numeric tags in one snapshot. Reject more than 100,000 samples in total. See [raw historical samples](../shared/trend-analysis.md). |
| `GET /api/devices/status` | Read the current device status snapshot in dev as engineer or admin. This endpoint never initiates a connection. Use `Cache-Control: no-store`. |
| `GET /api/audit`, `GET /api/alarms`, `POST /api/alarms/{id}/ack`, `POST /api/alarms/ack-selected`, `POST /api/alarms/ack-all` | Audit reads and alarm acknowledgement require `operator` or higher. Alarm read access follows the project read policy. See [event queries and scoped acknowledgement](../shared/alarm-trace.md). |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `/api/users` | Browser sessions use the `HttpOnly` `hmi_session` cookie. User management requires `admin`. |
| `PUT /api/screens/{id}`, `PUT /api/tags`, simulator and `/api/ai/*` endpoints | Require `dev` and `engineer` or higher. Authoring saves use `If-Match`. An accepted save with `X-Hmi-Action: ai.apply` records that action under the authenticated principal. |

### Configuration and events

- `HMI_DB_PATH` overrides the default `<project>/.hmi-runtime/hmi.db`. Production startup checks administrator credentials. In production, `HMI_REQUIRE_AUTH_FOR_READ=true` protects project reads and the WebSocket handshake.
- `HMI_AI_CONFIG_PATH` selects the AI configuration file. Projects under `projects/` use workspace-level `.hmi-runtime/ai-config.json` by default. Keep configuration outside portable projects. Responses expose a masked credential view, and endpoint changes require an explicitly supplied key if the new endpoint requires one.
- `/ws` initializes with `alarm_snapshot` and sends `alarm_event` updates. Alarm states are `active_unack`, `active_ack`, `returned_unack` and `cleared`. Acknowledge transitions and their audit entries share a transaction. Protected sockets are closed with `1008` on session expiry or revocation.
- `POST /api/ai/chat` accepts an active screen and an optional editor draft. Screen proposals return `baseEtag` and `fromDraft`. Tag proposals return `baseEtag` from the catalog used to compute the diff. Tools validate and return proposals for a separate user application step.

### Model discovery

Engineers and administrators in development mode can list models before they select one. The browser sends `POST /api/ai/models` with the current connection fields. A first-time request can use just `{"baseUrl":"http://127.0.0.1:11434/v1"}` for a keyless server. Optional fields are `apiKey`, `clearApiKey` and `timeoutSec` (10–180 seconds).

- Use `ResolveModelsAsync` for discovery. It leaves the configuration file untouched. The save, connection test and chat flows require a model name.
- A blank key reuses a stored key only for the same scheme, host, port and path after removing trailing slashes. A changed endpoint or `clearApiKey: true` suppresses reuse. Never put a key in the URL.
- The server calls `GET {baseUrl}/models` with redirects and cookies disabled. Return `{"models":["first","second"]}` from `data[].id` in provider order, dropping blank, duplicate and credential-bearing entries. An empty array is valid.
- Invalid input returns HTTP 400, upstream errors or invalid list responses return 502, and the server deadline returns 504. Propagate browser cancellation to the provider. Return trusted errors without reflecting provider response bodies.
- Run `AiModelsTests` against the local HTTP fixture. Check the effective authorization header, the response values, and the saved file bytes before and after discovery.

### Chat model and attachments

**Scope and request.** The editor and run drawer call `POST /api/ai/chat`. Optional top-level fields `model` and `attachments` apply to the current request. Existing text-only calls retain string content. For example, this request attaches a UTF-8 text file to a question.

```json
{
  "screenId": "main-power",
  "model": "demo/general",
  "messages": [{"role": "user", "content": "Summarize the file."}],
  "attachments": [{"name": "notes.txt", "mediaType": "text/plain", "dataBase64": "aGVsbG8="}]
}
```

**Provider contract.** Use the selected model throughout the tool loop. An omitted model uses the saved default. Preserve the configured endpoint and credentials. Attachments belong to the final user message only. Use `image_url` for PNG, JPEG and WebP, `file.file_data` for PDF and a named user text part for UTF-8 TXT, MD, CSV, JSON or LOG files. Send filenames and encoded contents in memory. Never resolve supplied names as local paths.

**Validation.** Reject invalid messages with HTTP 400 and `INVALID_AI_REQUEST`. Permit an empty last user message only with valid attachments. Accept at most four files, 5 MiB per file, 10 MiB combined and 256 KiB per text file. Require a plain filename, matching media type, standard Base64 without a data URL prefix, and a matching binary header or valid UTF-8.

**Regression checks.** In `AiTests`, capture the provider body for a plain question, a question with files, and an attachment-only message. Verify that a tool follow-up keeps the selected model, the next independent request uses the saved default, and an invalid file makes zero provider calls. A common failure is counting every message as a single part. A question plus one image has two ordered parts, with the text first.

### Validation and errors

| Condition | Result |
|---|---|
| Protected request without a valid session | `401` |
| Valid session below the required role or an authoring/simulator call outside dev | `403`; `/api/ai/*` is blocked in production before authentication |
| History bounds or `maxPoints` invalid | `400 INVALID_HISTORY_QUERY` |
| Point catalog validation or saved-screen reference check fails | `400 INVALID_TAGS` |
| Tag ETag absent or differs from disk, or the disk file is locked | `409 REVISION_CONFLICT` |

### Representative cases

- At normal load, historian reads preserve the first and last sample and retain extrema when reducing oversized series.
- Acknowledgement survives a restart of the same active alarm. A rejected viewer command and an accepted operator command each append an audit record.
- A valid tag proposal commits under its original ETag. A newer disk version causes the older proposal to be rejected.

### Regression checks

`GET /api/alarms` accepts optional `groupFilter` for a literal substring of the variable ID or message. Check the fields separately so a search cannot span the end of an ID and the beginning of a message. Apply this and `priority` before ordering and limiting the results. A history query with limit 1 must still return an older matching event when the most recent event does not match. Treat a percent sign literally.

Use [persistence tests](../../../backend/tests/Hmi.Core.Tests/PersistenceTests.cs) for WAL and append-only audit, [telemetry runtime tests](../../../backend/tests/Hmi.Core.Tests/TelemetryRuntimeTests.cs) for sampling and alarm states, [API tests](../../../backend/tests/Hmi.Core.Tests/Phase2ApiTests.cs) for roles and conflicts, and [AI tests](../../../backend/tests/Hmi.Core.Tests/AiTests.cs) for proposal versions and provider behavior. Browser acceptance uses a disposable project, SQLite data and a loopback model stub.

### Proposal version example

A proposal based on `v1` must send `If-Match: "v1"`. If a hot reload reports `v2`, mark the `v1` card stale and obtain a new proposal for `v2`.
