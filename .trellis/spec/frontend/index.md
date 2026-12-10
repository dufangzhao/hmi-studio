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
| `frontend/src/services/` | REST client (`apiClient.ts` with `If-Match`/`409 ScreenConflictError`), native WS client (`wsClient.ts`), fine-grained `RealtimeStore` (`useSyncExternalStore`). |
| `frontend/src/canvas/` | AntV X6 v3 adapter (`HmiCanvas.tsx`), bidirectional `ScreenJson ↔ X6` serialization, `viewportOptions`, `faceplateActivation` drag guard + dedupe. |
| `frontend/src/widgets/` | Decoupled widget library (`1 folder = 1 widget`: `manifest.json` + default-export `index.tsx`; shared internals live in `_shared/` without `manifest.json`). |
| `frontend/src/faceplates/` | Reusable modal control dialogs (`faceplates/<id>/index.tsx`, e.g., `switch-control`). |
| `frontend/src/editor/` | Edit-mode 3-pane UI (`EditorShell`, `EditorToolbar`, `WidgetLibrary`, `Inspector`, `PropsForm`, `TagBindingPanel`, `SwapWidgetDialog`). |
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

---

## Quality Check Commands (Windows PowerShell 5.1)

```powershell
node frontend/scripts/gen-widget-ref.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend exec tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend test -- --run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```
> Note: On Windows environments where default `%TEMP%` denies `esbuild` cleanup, point `TEMP`/`TMP` to an isolated directory outside the repo for `vite build` and clean it up afterward.
