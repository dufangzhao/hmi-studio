# 协同拆分与实施计划

## 波次 1 · 前端画布、控件修复与交互升级（4 个文件严格互斥包并行）

- **WP-W1-A（Codex `gpt-6.3-astra` / `xhigh`）**：`HmiCanvas.tsx`、`selectionGroups.ts`、`smartGuides.ts`、`SmartGuidesOverlay.tsx`、`faceplateActivation.ts`、`trendActivation.ts`、`canvas.css` 及对应单测。实现编辑态右键调度、组内单成员聚焦、多选/组合包围盒对齐与等距辅助线、运行态单击聚焦 / 双击弹窗 / 右键快捷条分离。
- **WP-W1-B（Antigravity `gemini-4-neon` / `xhigh`）**：`CanvasContextMenu.tsx`、`contextMenu.css`、`RunQuickActionBar.tsx`、`quickActionBar.css`、`BatchInspector.tsx`、`BatchInspector.test.tsx`、`EditorToolbar.tsx`。实现右键菜单 UI、组合说明与成员清单直达编辑、运行态悬浮快捷控制栏与内联二次确认条。
- **WP-W1-C（DeepSeek V4.1 Flash / `max`）**：`trend-sparkline/`、`analog-gauge/`（含 `zones.ts`）、`text-label/`、`earth-switch/`、`widgets.css`（仅本次控件类）、`variableWidget.ts`、`variableWidget.test.ts`、运行 `gen-widget-ref.mjs` 同步 `docs/widget-reference.md` 与 `schemas/widget-manifests.bundle.json` 及对应控件测试。
- **WP-W1-D（DeepSeek V4.1 Flash / `max`）**：`app.css`（仅 `.hmi-input--num` 左对齐）、`Inspector.tsx`、`PropsForm.tsx`、`InspectorGaugeZones.tsx`、`EditorShell.tsx`、`EditorShell.test.tsx`、`ConnectionPointsSection.test.tsx`、`LabelInspector.test.tsx`、`FaceplateHost.tsx`（如需）、`App.tsx`。清理 `通用样式`、补齐组合单成员横幅/仪表色段可视化编辑及全应用接线。

## 波次 2 · Phase 11 后端受控写入与端到端闭环

- **WP-W2-Backend（Codex `gpt-6.3-astra` / `max`）**：`backend/Hmi.Core/`、`backend/Hmi.Runtime/`、`backend/Hmi.Server/`、`schemas/tags.schema.json` 及后端安全/写驱动/回读单测。实现 `HMI_ALLOW_LIVE_CONTROL`、独立 ADS 写客户端、Modbus `FC05/FC06/FC16` 写驱动、强制回读、超时 `state_unknown`、无阻塞锁策略与完整 `audit_log` 验证。

## 独立审查 Gate 与主会话验证

- **Gate-1（只读 Codex `xhigh`）**：审查波次 1 全部前端画布核心、Manifest 变更、交互安全防误触与单测。
- **Gate-2（只读 Codex `xhigh`）**：按 Phase 11 L4 级标准审查波次 2 写驱动、字节序/缩放边界、联锁与审计原子性、并发锁与默认只读兜底。
- **主会话全量验证**：运行文档生成校验、TypeScript、全部 Vitest、隔离 Vite 构建、隔离 Release `.NET` 构建与全部 xUnit + `hmi.dll check`，以及真实明暗主题浏览器验证与可控读写环回试验，保留现有 `5197` 服务直至确认安全可控。

## 最终执行与验收记录（2026-12-18）

- **前端门禁与审查**：完成全部 9 项画布/控件/运行态交互优化与标签写策略 UI；`gen-widget-ref --check`（32 控件一致）、`tsc --noEmit` 0 错、Vitest **97 文件 / 1,669 测试全通过**、Vite 隔离生产构建 1,810 模块 0 错；独立只读审查 `Gate-1-R3`（Gemini 4 Neon `xhigh`）通过（`APPROVE`）。
- **后端门禁与审查**：完成 Phase 11 受控实时写入闭环及 `AdsPoller` 跨版本建句柄收敛修复（`WP-W2-Fix-AdsBracket`）；隔离 Release 构建 0 warning / 0 error，`Gate=Gate-2` **38/38 通过**，全量 `Hmi.Core.Tests` **980/980 通过**，`hmi.dll check projects/dec-12mw-demo` 0 error / 0 warning；独立只读终审 `Gate-2-R4`（Gemini 4 Neon `xhigh`）通过（`APPROVE`，0 P0 / 0 P1）。
- **隔离全栈端到端验收**：真实 Chromium 明/暗双主题 **26/26 通过**（0 浏览器未捕获异常）；真实 `Hmi.Server.exe` + Modbus TCP 环回服务 + SQLite WAL 实写验证 **13/13 通过**（默认闭锁 `503` 零帧、显式解锁、策略/限幅/幂等/联锁校验、FC05/FC06 回读、超时 `504 state_unknown`、盲重试隔离栅栏 `409 PREVIOUS_WRITE_UNKNOWN`、新有效轮询解除栅栏与 SQLite `audit_logs` 全量落库）。
- **现场验收边界**：真实 TwinCAT 851 / 物理现场 PLC 实写标记为「待现场窗口验收」。
- **5197 预览更新**：经用户确认后刷新部署至 `http://127.0.0.1:5197`（默认 `HMI_ALLOW_LIVE_CONTROL=false` 闭锁态），保留用户练习工程与 `demo.db`，11 项实时读数（本机虚拟 PLC + Modbus 模拟设备）与新清单校验均正常。
