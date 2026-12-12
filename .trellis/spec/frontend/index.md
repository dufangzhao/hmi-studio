# Frontend Development Guidelines

> Actual verified conventions for `frontend/` (`React 18.3.1` + `TypeScript` + `Vite 7` + `@antv/x6` v3 + `@antv/x6-react-shape` v3).  
> Cross-layer workflow and multi-agent rules live in [`.trellis/spec/shared/multi-agent-workflow.md`](../shared/multi-agent-workflow.md).

---

## Directory Layout

| Path | Responsibility |
| :--- | :--- |
| `frontend/scripts/gen-widget-ref.mjs` | Single-source generator scanning `src/widgets/*/manifest.json` → `docs/widget-reference.md` + `schemas/widget-manifests.bundle.json` (deterministic, supports `--check`). |
| `frontend/src/contracts/` | TypeScript types strictly mirroring `schemas/*.schema.json` and backend REST/WS envelopes. |
| `frontend/src/core/` | Theme CSS token injector (`engineering-light`, `control-dark`), `import.meta.glob` widget/faceplate registry, quality/interlock helpers, pure `computeWidgetSwap()`. |
| `frontend/src/services/` | REST client with ETag and cancellation, `AuthStore`, native WebSocket client, `RealtimeStore` and browser alarm audio. |
| `frontend/src/canvas/` | AntV X6 v3 adapter, bidirectional `ScreenJson ↔ X6` serialization, viewport and pointer guards, `applyScreenSnapshot` and `ScreenHistory` for atomic AI changes. |
| `frontend/src/widgets/` | Decoupled widget library (`1 folder = 1 widget`: `manifest.json` + default-export `index.tsx`; shared internals live in `_shared/` without `manifest.json`). |
| `frontend/src/faceplates/` | Reusable modal control dialogs (`faceplates/<id>/index.tsx`, e.g., `switch-control`). |
| `frontend/src/editor/` | Edit-mode 3-pane UI (`EditorShell`, `EditorToolbar`, `WidgetLibrary`, `Inspector`, `PropsForm`, `TagBindingPanel`, `SwapWidgetDialog`). |
| `frontend/src/panels/` | Login and user management, alarm and audit drawers, and a locally bundled lazy ECharts trend dialog. |
| `frontend/src/ai/` | Docked AI assistant, editor tab, masked settings, model connection test, proposal diff and version validation. |
| `frontend/src/app/` | Main shell (`App.tsx`), `useProjectSession`, `screenSync`, `TopBar`, `banners`, `SimulatorDrawer`, `FaceplateHost`, `embedBridge`. |

---

## Pre-Development Checklist & Hard Rules

1. **AntV X6 v3 only**: Import `Graph`, `History`, `Keyboard`, `Selection`, `Snapline`, `Transform` directly from `@antv/x6`. **Never install deprecated v2 `@antv/x6-plugin-*` packages.**
2. **pnpm 11 builds & offline compliance**: `frontend/pnpm-workspace.yaml` explicitly allows only `esbuild` under `allowBuilds`. Zero external CDN fonts/icons/scripts; production builds keep `sourcemap: false`.
3. **Zero hardcoded color literals**: All widgets, faceplates, editor chrome, and app views must consume `var(--hmi-*)` semantic tokens defined in `src/core/themes.ts`. Telemetry values must use `font-variant-numeric: tabular-nums`.
4. **Conservative industrial safety on disconnect / stale state**:
   - Distinguish "unbound slot" from "bound slot whose runtime value is `undefined`" (e.g., after WS disconnect clears `RealtimeStore`) using `Object.hasOwn(values, slotKey)` and `useConnectionStatus()`.
   - Missing runtime values for bound `power-source.active` → conservative `unknown` (amber dashed + `?`), never `energized`.
   - Missing runtime values for bound `interlock`, or `connectionStatus !== 'connected'`, or post-reconnect screen verification still in flight → block command dispatch and cancel Step 2 confirmation.
   - `switch-control` Step 2 must freeze a snapshot (`action`, `tagId`, `interlockTag`, `nodeId`, `nodeLabel`) and auto-cancel immediately if bindings change via hot-reload; `readonly: true` hides Close/Open action buttons completely.
5. **Co-editing concurrency & ETag comparison**:
   - Always compare HTTP `ETag` (quoted) and WS `project_reloaded.etag` (unquoted) via `sameEtag()` / `normalizeEtag()` in `src/app/screenSync.ts`.
   - Never clobber in-flight edits during `PUT /api/screens/{id}` or auto-reload `GET`: track monotonic `editSeq`, defer active-screen WS reload frames while saving, and preserve local drafts when `editSeq` advances mid-request.
   - Render overlay alerts inside `.hmi-overlay-stack` inside the canvas stage (below `EditorToolbar`), never covering the Save button or stacking on top of each other.
6. **Embed resize & pointer activation**:
   - Observe the outer CSS-flex wrapper (`host.current`), never the inner X6 container mutated by `graph.resize()`.
   - Run-mode widgets should rely on `.hmi-widget-host[data-faceplate]` or the shared `faceplateActivation` guard so fast pan drags (`> 5px`) never trigger Faceplate modals and normal clicks fire once.
7. **Widget manifest sync**: After adding or editing any `src/widgets/*/manifest.json`, run `node frontend/scripts/gen-widget-ref.mjs` and verify `node frontend/scripts/gen-widget-ref.mjs --check` exits `0`.
8. **Login sessions and transport events**:
   - A successful login publishes a new `AuthStore.sessionVersion` before the follow-up `GET /api/auth/me`, including a fresh login as the same user. The app closes the prior AI scope and replaces the authenticated WebSocket for a loaded project at that point.
   - `WsClient.disconnect()` detaches the previous socket before closing it. Only the active socket can dispatch frames or a session-expired notification. A current `1008` still closes protected editor and AI surfaces.
   - In `apiClient.ts`, capture the cookie version when dispatching a request. A successful login or logout advances that version. Treat a protected `401` from a previous cookie version as `AbortError` and emit the normal expiry notification for a current protected `401`.
   - Regression coverage belongs at the transport and app boundaries. Hold the new `/me` response, deliver the former socket's `1008`, and confirm that the new user remains signed in. Deliver `1008` on the replacement socket to verify real expiry. For HTTP, deliver a former-session `401` across a successful login and verify that only a current `401` emits the expiry notification.
9. **AI previews and application**:
   - Expose AI in regular `dev` mode for engineers and administrators. Render model output as text. A configured endpoint and model are enough to chat with a provider that accepts keyless requests. Cancel requests and clear conversation, settings and pending proposals on session changes.
   - Record screen content and the disk ETag when sending a turn. Recheck the content signature, screen, relevant ETag and validation errors both when rendering the card and when applying it, including a deferred run-to-edit application. A stale tag proposal keeps its original `baseEtag` and cannot use a newer ETag to write.
   - Apply screen changes to the draft in one X6 History transaction. Update surviving edges in place, keep surviving selections, and undo or redo metadata with cells. Saving a draft containing an unsaved AI transaction preserves the `ai.apply` audit marker. A completed save advances the checkpoint through the transaction included in that save.
   - Cover these contracts through the [App entry tests](../../../frontend/src/app/App.ai.test.tsx) and [real X6 transaction tests](../../../frontend/src/canvas/applyScreenSnapshot.test.ts). Backend API and storage details are in the [Phase 2 backend contracts](../backend/index.md#phase-2-storage-authorization-and-authoring).

---

## Quality Check Commands (Windows PowerShell 5.1)

```powershell
node frontend/scripts/gen-widget-ref.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend exec tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend test -- --run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
> Note: On Windows environments where default `%TEMP%` denies `esbuild` cleanup, point `TEMP`/`TMP` to an isolated directory outside the repo for `vite build` and clean it up afterward.

## Phase 3 widget library, theming and AI settings

Phase 3 expanded the widget library from 9 to 32 and delivered the two themes, AI sidebar and settings dialog approved for option D. Independent reviews `G-P3-3-R4` and `G-P3-D3-R2` passed. On 2026-12-12 the frontend suite passed all 582 tests across 41 files.

### Verified widget library (32)

| Category | Count | Widget ids |
|---|---|---|
| `electrical` | 14 | `power-source`, `busbar`, `breaker-qf`, `disconnector-qs`, `contactor-km`, `transformer-2w`, `thermal-relay`, `fuse`, `earth-switch`, `surge-arrester`, `cable-head`, `motor`, `generator`, `flow-arrow` |
| `control` | 6 | `push-button`, `selector-switch`, `nav-button`, `numeric-input`, `switch-pair`, `toggle-switch` |
| `display` | 7 | `analog-gauge`, `status-led`, `status-badge`, `numeric-box`, `trend-sparkline`, `clock-display`, `synchroscope` |
| `equipment` | 2 | `equipment-image`, `state-equipment` |
| `annotation` | 3 | `text-label`, `group-frame`, `image` |

- The manifest schema and `contracts/widget.ts` share the five categories listed above.
- The library panel uses a compact three-column grid with 24 px icons, short names, collapsible groups and search. Click and drag both use the manifest ID.
- Each widget folder contains a `manifest.json` and a default export in `index.tsx`. The generator reads these manifests to produce `docs/widget-reference.md` and `schemas/widget-manifests.bundle.json`.
- Command widgets (`push-button`, `selector-switch`, `numeric-input`, `switch-pair`, `toggle-switch`) declare `faceplate: "command-panel"` and open it via `data-faceplate`. `nav-button` only navigates screens. Confirmation, interlock validation and the actual write stay in the faceplate and the backend gateway.

### Widget style contract v1

- The optional manifest `style` block declares supported settings. Each node stores its choices in `props`. Keep `resolveWidgetStyle()`, `gen-widget-ref.mjs` and backend `ValidateNodeStyle` consistent.
- A legacy manifest without a `style` block inherits the four general dimensions `tone`, `variant`, `density` and `radius`. An explicit block limits those dimensions to its declared values. Native properties keep their own semantics, such as `transformer-2w.variant` selecting the device type.
- `showLabel`, `labelPosition` and `icon` require corresponding capability or property declarations. Preserve electrical and alarm indicators when rendering decorations.
- Canvas hosts use `data-style-*` attributes. Widgets can consume `data-tone`, `data-variant`, `data-density` and `data-radius` internally. A missing radius preserves the original shape. An explicit `md` uses the current theme token.

### Theme contract

- `engineering-light` and `control-dark` share all `--hmi-*` token names. `applyTheme()` writes `data-hmi-theme` and the complete token set to `<html>`, then applies the supplied overrides.
- The toolbar choice takes priority over `?theme=`, followed by the current screen's `themeOverride`, the project’s `defaultTheme` and finally `engineering-light`. In edit mode the screen override comes from the draft when present.
- Both themes use `sm` 6px, `md` 10px, `lg` 14px, `xl` 18px and `pill` 999px.
- `--hmi-accent` is decorative only. Energized / de-energized / unknown / good / alarm / interlock tokens keep their fixed industrial semantics and must never be reused as accent values.

### AI settings dialog contract

- `AiSettingsModal` uses a native modal `<dialog>`. Tab and Shift+Tab cycle inside it. Esc or a click on the backdrop closes it and returns focus to the trigger.
- While the dialog is open, the sidebar textarea, Send button and quick prompts are disabled and Ctrl+Enter is ignored. Closing, session expiry or a reopen aborts in-flight config reads, saves and connection tests.
- `apiKey` starts blank with `autoComplete="off"`. The backend returns a masked `apiKeyMasked` value. Keep the key out of `localStorage`, the URL and project JSON. Clearing a saved key requires `clearApiKey`.
- Warn users when changing `baseUrl` would drop the saved credential. Compare endpoint addresses after trimming trailing slashes.
- Require an HTTP or HTTPS endpoint, 1–12 tool steps, 10–180 seconds for the timeout and a temperature between 0 and 2. Disable Save and Test while the form is invalid.
- A connection test reports HTTP status, latency and message, and never renders a failed result as success (403 maps to the dev-mode/role message).
