# Phase 3 执行编排（Wave → WP → Gate）

> 用户授权 GPT 接替 Gemini 分发任务。DSH DeepSeek 负责主要实现，主线程处理小修和本地提交。独立复审由 Codex 执行。
> 截至 2026-12-12，控件库和方案 D 均已通过独立验收。

## Wave 1 · 审计中文化 + 控件库图标

| WP | 级别 | 承担 | 目录 | 状态 |
|---|---|---|---|---|
| WP-3A 审计全中文 + 9 控件专属图标 | L2 | DSH | `frontend/src/panels/`、`frontend/src/editor/WidgetLibrary*` | ✅ 已交付（35 文件 / 296 项） |
| Gate G-P3-1 审计与图标复核 | — | Codex | 只读 | 首轮要求修改。修复后并入 G-P3-2 复验。 |

## Wave 2 · 设计预览与控件库扩充（并行）

| WP | 级别 | 承担 | 目录 | 状态 |
|---|---|---|---|---|
| WP-3B 3 套圆角/柔化 + AI 侧栏高保真预览 | L2 | DSH | `.trellis/workspace/kingBZ/design-previews/` | ✅ 已交付（A/B/C 三套，方案 D 明暗两页定稿） |
| WP-3C FameView 控件库扩充（8 控件 + 资产导入 + control 分类） | L3 | DSH | `frontend/src/widgets/**`、`frontend/src/faceplates/command-panel/`、`frontend/src/contracts/widget.ts`、`frontend/src/editor/WidgetLibrary.tsx`、`frontend/src/editor/SwapWidgetDialog.tsx`、`schemas/widget-manifest.schema.json`、`projects/dec-12mw-demo/assets/fameview/`、`docs/` | ✅ 已交付（新增 8 个，控件总数 9 → 17） |
| Gate G-P3-2 控件库及审计修复复验 | — | Codex | 只读 | G-P3-2-R5 已通过 |

WP-3B 与 WP-3C 目录互斥（前者只写 design-previews），可并行。

## Wave 3 · 主题落定与 AI 侧栏重写（用户选定方案后）

| WP | 级别 | 承担 | 目录 | 状态 |
|---|---|---|---|---|
| WP-3D2a 电气/设备符号 7 个 + 通用样式能力 + `MyFile` 资产补导入 | L3 | DSH | `frontend/src/widgets/**`、`frontend/src/contracts/widget.ts`、`schemas/widget-manifest.schema.json`、`projects/dec-12mw-demo/assets/fameview/`、`docs/` | ✅ 已交付（新增 7 个） |
| WP-3D2b 控制/显示/标注 8 个 + `hmi-widget-authoring` Skill | L3 | DSH | `frontend/src/widgets/**`、`frontend/src/contracts/widget.ts`、`docs/`、`skills/hmi-widget-authoring/` | ✅ 已交付（新增 8 个，控件总数 17 → 32） |
| WP-3D 主题 Token + 全局柔化 + 控件库/检查器/面板适配 | L3 | DSH | `frontend/src/core/themes.ts`、`frontend/src/index.css`、`frontend/src/app/app.css`、`frontend/src/canvas/canvas.css`、`frontend/src/panels/panels.css`、`frontend/src/widgets/_shared/widgets.css` | ✅ 已交付（`engineering-light` / `control-dark` 双主题同 Token 名） |
| WP-3E AI 侧栏重写（消息流 / 快捷提示 / Diff 卡 / 设置弹窗） | L3 | DSH | `frontend/src/ai/**` | ✅ 已交付（含焦点还原与发送锁定） |
| Gate G-P3-3-R4 前端只读复核 + 浏览器实机走查 | — | Codex | 只读 | ✅ APPROVE |
| Gate G-P3-D3-R2 主题与 AI 侧栏定向复核 | — | Codex | 只读 | ✅ APPROVE |

WP-3D 与 WP-3E 存在 `app.css` 共用风险，按 WP-3D → WP-3E 顺序执行；若必须并行，`ai.css` 完全归 WP-3E、其余归 WP-3D。

## Wave 4 · 收口

| 项 | 状态 |
|---|---|
| 1. Codex 终验 `APPROVE`（`G-P3-3-R4`、`G-P3-D3-R2`） | ✅ 已取得 |
| 2. 本地分批提交 | 后端和指南、图片素材、中文审计、前端与控件清单、设计稿、项目规范。提交记录见本次工作日志。 |
| 3. Trellis 归档与日志 | 主线程用 `task.py archive` 归档本任务，用 `add_session.py` 记录工作提交。 |
| 4. 更新 `frontend/index.md` 与 `shared/multi-agent-workflow.md` | ✅ 本次完成 |

## 验收结果（2026-12-12）

| 验收项 | 结果 | 证据 |
|---|---|---|
| 独立前端终验 | `APPROVE` | `G-P3-3-R4` 只读 Codex 复核 + 浏览器走查 |
| 独立主题/AI 复核 | `APPROVE` | `G-P3-D3-R2` 定向复核 |
| 前端全量测试 | 41 个测试文件 / 582 项通过 | 主线程 `pnpm --dir frontend exec vitest run --configLoader runner --no-cache --maxWorkers=2` |
| 独立复审范围 | 87 项定向检查 + 32 个控件清单校验 | Codex 复审报告 |
| 隔离浏览器走查 | 误发聊天 0 次 | 设置弹窗焦点还原 + 打开期间发送锁定 |
| 32 控件一致性 | `docs/widget-reference.md`、`schemas/widget-manifests.bundle.json` 与 32 份 Manifest 一致 | `gen-widget-ref.mjs --check` 零漂移 |
| 环境层级 | 本地模拟器 + 模型桩 | 未接入真实 PLC / 外部模型服务 |
| D4「拾取元素 → Agent 上下文」 | 后续 | 本阶段未实现（见 `design.md` §1） |

## 必跑门禁

```powershell
pnpm --dir frontend exec tsc --noEmit
pnpm --dir frontend test -- --run
pnpm --dir frontend build
node frontend/scripts/gen-widget-ref.mjs --check
dotnet build backend/HmiPlatform.sln -c Release --nologo
dotnet run --project backend/Hmi.Cli -- check projects/dec-12mw-demo --manifests schemas/widget-manifests.bundle.json
```
