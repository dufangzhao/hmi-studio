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
| `frontend/src/tags/` | Signal and device drafts, references, import previews and CSV exports. Follow the [tag catalog contract](../shared/tag-catalog.md) for identifier handling, validation and saves. |
| `frontend/src/app/` | Main shell (`App.tsx`), `useProjectSession`, `screenSync`, `TopBar`, `banners`, `SimulatorDrawer`, `FaceplateHost`, `embedBridge`. |

---

## Pre-Development Checklist & Hard Rules

**Local HMI connectivity.** Use the socket and fresh data frames to confirm service availability. The browser's [online flag](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine) can be false while a local HMI is reachable. On an offline event invalidate the previous values, then keep bounded reconnect attempts active. An online hint may expedite the next attempt. Avoid a duplicate connection when the scheduled retry fires. The [realtime store tests](../../../frontend/src/services/realtimeStore.test.ts) exercise both paths.

**Device status and trends.** Display the [device snapshot](../shared/tag-catalog.md#设备读取与数据质量) separately from the browser connection. [useDeviceStatus](../../../frontend/src/tags/useDeviceStatus.ts) refreshes the visible device page two seconds after each response. Discard old data on timeout, disconnect, session change or a different catalog version. Label unsaved parameters as drafts. In [TrendDialog](../../../frontend/src/panels/TrendDialog.tsx), exclude invalid samples from axis bounds, leave a gap at each invalid sample and show a dot for an isolated valid sample. Verify a short recovery between two outages with the [trend tests](../../../frontend/src/panels/TrendDialog.test.ts) and an actual rendered chart.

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
   - Use the same standalone run view for the default project and [personal workspaces](../shared/authoring-workspaces.md). `fitPage` uses the saved dimensions on load, resize and Fit. Keep the original editor and embed behavior. Project IDs, screen IDs and node IDs must never select custom chrome, styles or device behavior.
   - Check popup links on the mounted canvas. A click on a navigation button in popup mode or on the configured converter must reach the widget after the drag check. Commands and switches retain their existing activation checks. See [faceplateActivation.test.ts](../../../frontend/src/canvas/faceplateActivation.test.ts).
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

## Canvas selection, layout and clipboard

- Route toolbar actions and [editor shortcuts](../../../frontend/src/canvas/editorShortcuts.ts) through [the same canvas commands](../../../frontend/src/canvas/selectionEditing.ts). Limit the clipboard to the active editing session. Clear it when the user, screen or editing session changes. Text inputs, inline label editing, dialogs, composition and AI picking keep their own keyboard behavior.
- Copy current geometry and stored configuration, including tag bindings. Allocate unique cell IDs. Translate only internal edges and their bends and rebind both endpoints to the pasted nodes. Protect locked objects and avoid silently severing links across the selection. Group an edit into a single history entry. Test dragging a pasted pair, undo, redo, saving and reopening. Verify that the corresponding PLC variable IDs remain unchanged.
- Treat each flat group as one layout unit. Test alignment with two units and equal gaps with three differently sized units. Keep the endpoints fixed. A failed operation must leave the draft and undo history unchanged. Verify order after reloading nodes that originally had the same layer number.
- When several nodes have the same `zIndex`, keep their original order in the active editor, including nodes created since the last save. The order of clicks and the order of X6 restore events may differ from the order on screen. Start with three overlapping nodes A, B, C. Group A and B, clear selection, then click B. A copy must appear as A, B, C, A′, B′ from back to front. Cutting or deleting and then undoing must restore A, B, C. Check the displayed order and the saved node array, with and without an initial save.
- Exercise group, ungroup, duplicate and undo from both the toolbar and keyboard. Compare group IDs, cell IDs, port references and bend positions in the saved screen. A move must translate internal bends exactly once. The [shared screen contract](../shared/index.md#画面组合与变量显示) defines how to handle legacy files.
- For a variable dropped on an existing node follow [the binding rules](#dragging-a-variable-to-a-widget). For blank space and the add button use the [variable-to-widget mapping](../../../frontend/src/editor/variableWidget.ts). Use the canvas coordinate transform for drops. Verify a scaled drop and an add from the button.

### Grouped readings and device numbering

- [Telemetry card group fill](../../../frontend/src/editor/telemetryCardGroups.ts) takes numeric readable tags in catalog order, grouped by the exact pair of device ID and nonblank group. Reject duplicate IDs within the selection and groups over 32 rows. Commit rows and `row1` through `row32` bindings together in one edit. Keep other keys and the original tag identifiers. A single undo must restore both rows and bindings.
- When cloning one bound monitoring card, [detectBatchCloneDefaults](../../../frontend/src/editor/batchClone.ts) considers the numbered parts of the IDs, caption and catalog siblings. Preserve the cabinet prefix in `3D_3KM_IA` when both `4D_3KM_IA` and `3D_4KM_IA` exist. Show the inferred rule for user review. Offer a contiguous count only as a shortcut. Validate the entire plan again on apply. Keep this inference separate from command and interlock rules.
- Independent readings are the default for a bound single card. Reject accidental reuse of a tag across the new rows and other monitoring cards. Allow explicitly shared inputs with a warning. Always check units, data type compatibility and read access. Report shared inputs separately from placement overflow. Verify the [20-card example](../../../docs/personal-projects.md#第七项练习--20-台风机遥测与批量组态) including undo and redo, an incomplete second cabinet and a missing row.
- A bad, uncertain, absent, null or mismatched sample on a bound row must not appear as a healthy value. Show the count of affected rows on that card. Test an isolated outage and recovery including a valid zero. Preserve the exact identifier in `hmi:open-trend` and the history query, including whitespace around imported IDs.

### Dragging a variable to a widget

- Start only from the variable library in an editable session. [The drag handler](../../../frontend/src/editor/useVariableDrop.tsx) remembers the source while the browser hides the payload during dragover. At drop, check the exact `application/x-hmi-tag-id` payload. Ignore external text. A drag must leave no highlight after cancellation.
- [Inspect the live canvas](../../../frontend/src/canvas/variableDrop.ts) under the pointer, including unsaved widgets. An object hit takes priority over blank-space creation. Use the topmost node. Never bind to a different selected node, pass through a locked item or spread the binding across the selected group.
- [bindingOptions(node, tag, tags)](../../../frontend/src/editor/variableBinding.ts) filters fixed and configured dynamic keys through `resolveWidgetSlot` and `isTagCompatible`. Accept only readable tags and read slots. Exclude interlocks and write targets. Check the current session, screen, node, tags and choice again before applying `bindVariableToNode(node, tag, key, tags)`. Keep a single undo step and the current tag catalog.

| Drop condition | Expected result |
| --- | --- |
| One free compatible input | Bind directly. Replace sample display text and units where applicable. Preserve the configured gauge range and colors |
| Several compatible inputs or a different existing binding | Request the exact input or replacement. Show old and new variables. Cancel leaves the draft and history alone |
| Same variable on the only candidate, missing tag, unsupported type, lock or stale choice | No change and no newly created widget |
| Empty canvas | Create a read-only display at the mouse location |

Test a temperature on a sparkline, a Boolean on a motor with run and fault inputs, and a replacement in a duplicate. Assert node counts, read slots, custom titles, units, unchanged control bindings and wires, undo, redo and save/reopen. A rejected drop that creates a box over the device is a regression.

## Variable pickers and project checks

- Use “变量” for tag labels and “数据源” for the source of those variables. The ADS entry is “从PLC读取变量（ADS）”. The reload button is “重新读取变量”. Preserve existing identifiers, user names and original spreadsheet headers. Keep the display labels in [columns.ts](../../../frontend/src/tags/import/columns.ts) separate from the CSV v1 headers and matching protection columns in [csv.ts](../../../frontend/src/tags/import/csv.ts).
- Use the native single-select and [shared picker styles](../../../frontend/src/index.css) so option selection, forms and accessibility continue working when custom picker styling is unavailable. A focused option inside the expanded menu receives keyboard events. In surrounding dialog or global Escape handlers, use `if (isOpenSelectTarget(event.target)) return` before preventing the default or closing the parent. See [selectInteraction.ts](../../../frontend/src/components/selectInteraction.ts). Verify the first Escape cancels the choice and keeps the parent open. On a grouped list, click its heading and check that the arrow keys still move through the options.
- In [AdsImportPanel](../../../frontend/src/tags/import/AdsImportPanel.tsx), “全选搜索结果” adds only matching, readable leaves returned for the current search. A group checkbox can explicitly select other members. Test a match on the group type alone, select that group, clear the selection and verify that selecting matches adds no descendants. Preserve manually selected items when adding matching leaves. See [search tests](../../../frontend/src/tags/import/AdsImportPanel.test.tsx).
- Show one “工程检查” button in the top bar. It opens the report for the saved project. A missing report must have a distinct state from a report with zero errors. The alarm count is independent of this report. Verify the button remains accessible in both run and edit modes.

## Variable types, section hints and table preferences

- Use [tagTypeLabel and formatAdsTypeDisplay](../../../frontend/src/tags/tagType.ts) for user-facing types. Show `float · REAL` and `double · LREAL` in the table and import preview. In the detail form use the actual type selector once. Under it, show only the short correspondence from `twinCatTypeHint`, e.g. `对应 TwinCAT UINT`. An ADS declaration of `WORD` must stay distinct from `UINT`. Show conflicts inline and avoid suggesting an incorrect type. Keep form values, filters, file formats, stored definitions and binding checks on their existing types.
- Derive alarm order hints from the values already parsed by [the variable form](../../../frontend/src/tags/tagForm.ts). Compare two limits only when both are valid numbers. Test an empty high-high limit with a positive high limit, and repeat with an explicit zero.
- Use one [SectionHint](../../../frontend/src/components/SectionHint.tsx) next to a section heading when the user needs context. Pass `label` as the section name and `content` as a short string. Leave blank hints out. Keep errors, applicable permissions, conflicts, connection failures and action results visible. Use the [quickstart guide](../../../docs/twincat-quickstart-guide.md) for longer instructions. Test hover, keyboard focus, tap and Escape in an open dialog. Verify dismissing a hint keeps the form open and preserves drafts and selections. Showing a hint must never test a connection, read variables or save.
- The [variable toolbar](../../../frontend/src/tags/TagSignalTable.tsx) places “导入变量” and “导出变量” beside a single “只看已修改” checkbox on the “全部变量” tab. It matches draft additions and edits since the last accepted catalog. Check that live readings, unapplied field text and deleted rows do not enter that list. Preserve the separate actions for one data source on its details page.
- Keep source, group, access and enabled-state filters in the [sidebar](../../../frontend/src/tags/TagManager.tsx). A selected history or alarm filter requires the corresponding configuration's `enabled` flag to be true. Combine both by intersection. Counts use the full draft. Test inactive and absent configurations, search terms, reset to page one, empty results and a selection hidden by filtering. Keep type sorting, the type column and [type keyword search](../../../frontend/src/tags/tagFilters.ts) without a type dropdown.
- The selected source alone limits the import and export scope. Verify exporting all sources and one source while the table is filtered or columns are hidden. Keep a native, keyboard-accessible file input in the [import wizard](../../../frontend/src/tags/import/TagImportWizard.tsx). Verify a cancelled picker preserves the last file and selecting that file again reparses it.
- [Table preferences](../../../frontend/src/tags/tagTableLayout.ts) belong to the current browser origin. Only column keys and widths may be stored in `hmi.tagTable.columns.v1`. Keep mandatory columns visible. Clamp widths to fit the current viewport without replacing the user's preferred widths. On very small screens allow the final column to scroll into view. Exercise mouse and keyboard resizing, cancellation, reset, reload and unavailable storage. Verify hiding columns leaves sorting, search, drafts and exports intact. See [control tests](../../../frontend/src/tags/TagTableControls.test.tsx).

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
- Command widgets (`push-button`, `selector-switch`, `numeric-input`, `switch-pair`, `toggle-switch`) declare `faceplate: "command-panel"` and open it via `data-faceplate`. A `nav-button` can navigate to a screen or open a popup. Confirmation, interlock validation and the actual write stay in the faceplate and the backend gateway.

### Browser authoring checks

- Start with a blank screen. Bind `cell_r1_c1` and neighboring cells using the inspector. Moving or deleting a row or column must remap the bindings together with the labels. One undo must restore both. Bind two numerical series on a fresh trend panel, save and reopen. A previously populated example alone cannot verify these operations.
- On a 20-turbine template, verify that 19 copies give 200 different tag IDs when the template has ten readings. Preserve exact IDs, including significant whitespace. Check the preview for missing tags and unchanged control targets. Applying a batch edits the draft once and never submits a device command.
- Reserve complete tag IDs before substituting title fragments. Copying `1# WT01_START` must produce `2# WT02_START` in both the title and the confirmation. Leave unrelated IDs such as `PLC.WT01_START` and `WT01_START.ERR` intact. Require a fresh shared-popup confirmation after the rule or selection changes.
- Follow the [synchroscope inputs and external permission contract](../shared/synchroscope.md). With the other readings within limits, 0.04 kV must not pass a 5 V limit. Treat unreliable measurements and unavailable units conservatively. Check the previous `muted` LED setting with both true and false simulated values.
- Invalidate pending catalog saves as well as reads on disconnect. Delay a V save past a reconnect and return it before the new kV read. The dial must stay unknown until verification succeeds, including when the read fails.
- Check both the alarm drawer and the canvas alarm panel with an older matching event outside the default row limit. Pass filters to the server before truncation. Keep completed errors associated with the request so typing and quickly clearing a search cannot leave a permanent loading state.
- A `push-button` with `directConfirm` opens its confirmation panel on one deliberate click. Only a separate confirmation may submit a write. For both left-click and context-menu actions, check the displayed target signal and boolean value against the saved button settings. A popup or navigation link cannot issue a command.

### Equipment images and connection points

- Power source names use the switch label on the left. When the left label would be clipped, place it above the source. Check the 400V incoming supply on the low voltage screen at 100%, after fitting the drawing and after panning back. Keep the adjacent source clear of 4AH.1QS on the main screen.
- Equipment names, specifications, readings with their units, and indicators with their text each share the switch label's theme, font weight, border and radius. Keep a fault's alarm color and an unreliable signal's dashed outline. Let labels wrap inside their own area. Check the two temperatures and gas indicator on T01 and T02.
- Reserve separate space for artwork, readings and captions. Check the complete three-bay cabinet drawings, transformer bushings and turbine base in both themes. Keep fault and unknown indicators legible.
- In the inspector, edit [equipment connection points](../shared/index.md#设备连接点) as a set of stable IDs, sides and percentages. Preserve unrelated props. Protect wired points from deletion and respect locks. Test moving a wired point, adding two points on one side, undo, redo and save/reload.
- The displayed percentage may have less precision than the stored offset. Focusing a field and leaving it without changes must keep the original offset and the undo history. Changing only the side must also preserve the exact offset. Check with `0.256789` displayed as `25.68%`.
- During editing show all enabled handles. At runtime show only wired equipment contacts and match the lead to each actual anchor and its own electrical state. Keep display-only data out of screen JSON. Check both ends of the short ring tie at normal scale.

### Direct label editing

- Use the owner node ID and `data-label-key` to select a label. Use `label`, `subtitle` or `overlay:N` where N is the index in the original array, even when the layout sorts readings. A standalone `text-label` keeps its existing drag and selection behavior.
- Keep text in the original property. Store optional adjustments in `props.labelStyle`, `props.subtitleStyle` or `props.overlays[N].labelStyle`. Measure `dx` and `dy` in unscaled canvas pixels from the automatic position. Reset removes only the offsets. Preserve the owner's coordinates, ports, edges and signal bindings.
- Allow text editing only in an editable draft. In AI selection mode a label selects its owner. In run mode labels keep the existing device interaction. Preserve alarm states and signal quality. For a live reading only its caption, unit, precision and appearance may change. Never treat a sampled value as a manually editable string.
- Verify one undo step per drag or confirmed edit, cancellation, input method composition, label targeting outside a device, changes after zoom and pan, persistence, and safe cleanup on screen or permission changes.

### Widget style contract v1

- The optional manifest `style` block declares supported settings. Each node stores its choices in `props`. Keep `resolveWidgetStyle()`, `gen-widget-ref.mjs` and backend `ValidateNodeStyle` consistent.
- A legacy manifest without a `style` block inherits the four general dimensions `tone`, `variant`, `density` and `radius`. An explicit block limits those dimensions to its declared values. Native properties keep their own semantics, such as `transformer-2w.variant` selecting the device type.
- `showLabel`, `labelPosition` and `icon` require corresponding capability or property declarations. Preserve electrical and alarm indicators when rendering decorations.
- Canvas hosts use `data-style-*` attributes. Widgets can consume `data-tone`, `data-variant`, `data-density` and `data-radius` internally. A missing radius preserves the original shape. An explicit `md` uses the current theme token.

### Theme contract

- `engineering-light` and `control-dark` share all 35 `--hmi-*` token names. `applyTheme()` writes `data-hmi-theme` and the complete token set to `<html>`, then applies the supplied overrides.
- Both polarities use strict pure-neutral grayscale surfaces (`R === G === B`, zero blue/purple tint) with a single restrained engineering-blue accent (`#2563EB` light / `#3B82F6` dark): `engineering-light` uses `#FFFFFF` primary panels/canvas, `#F7F7F7` elevated surfaces, `#F5F5F5` shell, `#EFEFEF` muted tracks and neutral `rgba(17, 17, 17, 0.09)` / `0.17` hairline borders; `control-dark` uses `#0A0A0A` canvas, `#101010` shell, `#161616` panels, `#1F1F1F` elevated surfaces and neutral `rgba(255, 255, 255, 0.08)` / `0.16` hairline borders.
- Visual de-noising rules: zero CSS `backdrop-filter`, `linear-gradient` or `radial-gradient` chrome decorations, zero decorative emoji in chrome/widgets, concentric corner radii (`8px` standard buttons/inputs, `var(--hmi-radius-sm)` 6px icon/tiny controls, `var(--hmi-radius-lg)`/`xl` modals), and dark-mode accent-filled white-text controls use `color-mix(in srgb, var(--hmi-accent) 85%, var(--hmi-bg-shell))` (≥ 4.77:1 WCAG AA; stop-button hover uses `14%` red mix ≥ 4.78:1 in both themes).
- `--hmi-font-sans` leads with clean modern Latin + CJK sans families (`'Inter', 'Plus Jakarta Sans', 'MiSans', 'PingFang SC', 'HarmonyOS Sans SC', 'Microsoft YaHei UI', 'Noto Sans SC'`); `--hmi-font-mono` includes clean CJK sans-serif fallbacks after monospace families so Chinese characters never fall back to NSimSun. Numeric inputs, telemetry values, table columns, faceplates and chart axes enforce `font-variant-numeric: tabular-nums lining-nums`.
- In `TrendDialog.tsx`, `trendArea()` must guard ECharts module access with `'graphic' in engine` / `'color' in engine`, reject `NaN`/`Infinity` and unparseable colors (including ECharts 6 `rgba(0%, 50%, 100%)` parsing quirks) via `isSafeCanvasColor()` and finite channel checks, and fall back cleanly to built-in theme accents without throwing on `CanvasGradient.addColorStop`.
- The toolbar choice takes priority over `?theme=`, followed by the current screen's `themeOverride`, the project’s `defaultTheme` and finally `engineering-light`. In edit mode the screen override comes from the draft when present.
- Both themes keep `sm` 6px, `md` 10px, `lg` 14px, `xl` 18px and `pill` 999px.
- `--hmi-accent` is decorative only. All 7 industrial safety semantic tokens (`--hmi-energized`, `--hmi-deenergized`, `--hmi-unknown`, `--hmi-good`, `--hmi-alarm-high`, `--hmi-alarm-warn`, `--hmi-interlock-bg`) keep their fixed industrial semantics in both themes and must never be reused as accent values.

### TopBar, left explorer sidebar and onboarding

- `TopBar` consolidates all right-side utility icon buttons (grid/tags/devices/assets/trends/simulator/engineering-check/alarm/audio/theme/user actions) into a single `.hmi-topbar__cluster` pill group and removes "返回默认工程" from regular chrome (retained only on fatal boot error pages).
- Left sidebar houses `ProjectExplorerSidebar` for multi-level project/screen/popup trees and project resource actions (`点表管理`, `设备管理`, `素材库`, `已发布版本`). There is no standalone "工程设置" button: project renaming and project default-theme toggle live in the active editable project row `···` menu (inline rename anchored to `projectEtag`), default main screen selection lives in each main screen's `···` menu (`设为默认`) and in `ScreenInspector` (hidden for popups and deleted screen drafts), and `ScreenInspector` also edits project default theme right beside per-screen `画面主题` (using `明亮工程` / `暗色中控`). Edit mode uses a 3-tab switcher (`工程` | `控件` | `变量`), and selecting/switching a screen from the tree switches to `控件`; run mode provides a toggleable docked `工程目录`.
- When `workspaceEnabled` is true and an authenticated engineer/admin has 0 personal projects, `ProjectOnboardingModal` opens automatically with create-blank (with optional initial screen title), copy-default and import-ZIP paths.
- Keep screen-sync concurrency atomic: perform final validity checks, screen adoption and `wsClient.subscribeScreen()` in the same synchronous step; preserve `reloadingScreen` read-only protection across deferred reloads; cancel stale auto-fallback timers/requests on session version changes (both root and personal workspaces) and check active save/switch/manual-reload busy state before consuming auto-fallback attempts. Covered by `WorkspaceManagerModal.test.tsx` and `screenSync.test.ts`.

### AI settings dialog contract

- `AiSettingsModal` shows the endpoint, API key and model first. Keep sampling, tool count and timeout under the collapsed advanced settings. A saved key has separate replace and remove actions. Removal is reversible until Save.
- `apiClient.listAiModels(request, signal)` uses the [model discovery endpoint](../backend/index.md#model-discovery). Enable “获取模型列表” with a valid endpoint even when the model field is empty. Preserve manual input until selection. Searching and choosing a model only update the form.
- Invalidate pending responses and clear the list when the endpoint or credential changes, including cancellation of a replacement key. Keep manual entry available on failure or an empty result. Verify keyboard selection past the visible list and recovery after a failed request.
- `AiSettingsModal` uses a native modal `<dialog>`. Tab and Shift+Tab cycle inside it. Esc closes an open model list first. Closing the dialog returns focus to its trigger.
- While the dialog is open, block all composer sends. Closing, session expiry or a reopen aborts pending model queries, config reads, saves and connection tests.
- `apiKey` starts blank with `autoComplete="off"`. The backend returns a masked `apiKeyMasked` value. Keep the key out of `localStorage`, the URL and project JSON. Clearing a saved key requires `clearApiKey`.
- Warn users when changing `baseUrl` would drop the saved credential. Compare endpoint addresses after trimming trailing slashes.
- Require an HTTP or HTTPS endpoint, 1–12 tool steps, 10–180 seconds for the timeout and a temperature between 0 and 2. Disable Save and Test while the form is invalid.
- A connection test reports HTTP status, latency and message, and never renders a failed result as success (403 maps to the dev-mode/role message).

### AI composer

- Both sidebar variants use the same composer. A plain Enter sends once and Shift+Enter inserts a line break. Ignore repeat, composition and key code 229 for sending. Keep shortcut instructions out of the placeholder, footer and tooltips.
- Opening the model selector only loads the available models. Menu Enter chooses a model. Esc closes the menu before it exits canvas selection. Preserve user input and attachments across the editor’s AI and properties tabs.
- Clear unsent text, pending files and the temporary model on screen or session changes and on explicit conversation clear. Discard late reads. Treat file selection, drag and paste as local operations until the user sends.
- Test actual clicks on attachment, model, send and stop in both themes and variants. At 700 px or less, the editor shares the row below the canvas with the inspector or chat. The run drawer fits the viewport. Include 340, 380 and 384 px windows and a desktop viewport.
- Exercise the [chat payload](../backend/index.md#chat-model-and-attachments) through `AiSidebar.test.tsx`, `AiModelPicker.test.tsx`, `attachments.test.ts` and `App.ai.test.tsx`. Confirm a later turn carries only the earlier question and attachment names.
