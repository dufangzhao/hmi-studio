# Phase 13 · AI 辅助开发能力升级（PRD 草案）

> 任务目录：`.trellis/tasks/12-19-phase13-ai-authoring-upgrade/`
> 当前状态：规划立档（承接在 [Phase 12](../12-19-phase12-screens-widgets-fameview/prd.md) 画面/弹窗/素材与 43 控件体系落地之后细化设计并实施）
> 代码基线：`backend/Hmi.Ai/HmiAgentService.cs`、`backend/Hmi.Ai/HmiAuthoringTools.cs`、`frontend/src/ai/AiSidebar.tsx`

---

## 1. 目标与用户价值

让内嵌 AI 助手从目前的「单画面局部全量覆写草稿器」，进化为能够**高效辅助工程师从零搭建多画面与业务弹窗、批量生成同构回路/监测卡片、自动诊断并修复工程错误、结合图片/点表起草整张监控画面**的工业组态开发副驾驶，同时严守「AI 永不静默改文件、永不直写设备控制」的安全红线。

---

## 2. 现有 AI 共编瓶颈（源码实证）

| 瓶颈 | 源码依据 | 实际影响 |
| --- | --- | --- |
| 只能改单张既有画面 | `backend/Hmi.Ai/HmiAuthoringTools.cs:118-121` | 无法新建主画面或业务弹窗，也无法在同一轮里让新建画面引用刚提议的新增点位 |
| 整张画面全量覆写 | `backend/Hmi.Ai/HmiAuthoringTools.cs:29-30` | 大画面（80–150 节点）局部修改也须输出整份 JSON，慢、易截断、易误改未选中节点坐标 |
| 缺乏工程全局感知工具 | `backend/Hmi.Ai/HmiAuthoringTools.cs:17-33` | 缺少工程诊断读取、未绑定点位扫描、素材库列表与多画面摘要，无法一键修复工程检查错误 |
| System Prompt 体积膨胀 | `backend/Hmi.Ai/HmiAgentService.cs:171` | 每轮固定拼接整份 `docs/widget-reference.md`（32 控件已 1,787 行，Phase 12 增至 43 控件后将超 2,400 行），严重拖慢响应并增加幻觉 |
| 缺乏面向典型工程任务的引导与可视化 Diff | `frontend/src/ai/AiSidebar.tsx` | 缺少「修复工程错误」「按点表批量生成卡片/馈线」「按参考图起草画面」的快捷入口与节点级增量审阅体验 |

---

## 3. 核心需求蓝图（待 Phase 12 完成后细化收敛）

### A1 · 增量画布操作与同构批量生成工具（替代全量 JSON 覆写）
- 新增 `patch_screen_ops` 工具，在后端基于当前画面草稿原子应用结构化操作序列并立即运行 `ProjectValidator`：
  - `add_nodes` / `update_nodes`（局部 patch `x/y/width/height/props/tagBindings/style`）/ `remove_nodes`
  - `add_edges` / `update_edges` / `remove_edges`
  - `layout_align`（对齐、等距分布、按网格排列）
  - `batch_clone_pattern`：以 1 个样板节点或节点组为模板，按给定列表（如 `1#..20# 风机` 或 `3D.1QF..20QF`）自动行列排布并按规则替换标签与点位前缀——一条工具调用即可无错生成 20 张 `telemetry-card` 或 20 路低压馈线！
- 保留 `propose_screen_patch` 兼容小画面整屏重建，但默认引导模型对既有画面优先走增量 `patch_screen_ops`，确保未点选节点 100% 不被意外篡改。

### A2 · 跨画面、新建画面/弹窗与点表联合提案
- 新增 `propose_create_screen`（支持创建 `kind: "screen"` 或 `kind: "popup"` 画面草案）及联合校验机制：当同轮同时提议新增点位（`TagsProposal`）与新建/修改画面时，校验器在合并草稿点表后执行静态检查，消除「新画面引用新点位报 `HMI006`」的死锁。
- 前端审阅卡片支持「依次应用点表 + 创建/更新画面」，每一步保留清晰 Diff、版本冲突保护与一键撤销。

### A3 · 工程感知只读工具与「一键修错」闭环
- 补齐 4 个只读工具：
  - `get_diagnostics`：读取当前工程全部诊断错误与警告（含行号、文件、节点/点位 ID）；
  - `list_unbound_tags`：按设备/分组列出尚未绑定到任何画面的已保存点位，辅助快速组态；
  - `list_assets`：读取 Phase 12 `assets/` 素材库可用图片列表，防止 AI 编造图片路径；
  - `get_screen_summary`：返回指定画面的紧凑摘要（节点数、控件分布、区域包围盒），避免无谓拉取整张大 JSON。
- 前端在工程检查发现错误时提供「请 AI 协助修复」快捷入口，自动带入当前诊断摘要生成可审阅修复提案。

### A4 · Prompt 瘦身与按需控件规格加载
- 将 System Prompt 中全量注入 `docs/widget-reference.md` 改为注入**精简控件索引表**（每控件 1 行：`id | 名称 | 分类 | 核心槽位摘要`），显著压缩首轮输入 Token。
- 新增 `get_widget_spec(widgetIds: string[])` 工具，由模型按需精确读取本次要用的 2–5 个控件完整 `manifest.json` 规格（含 `propsSchema`、`dynamicSlots`、`ports`、`topology`），既支持 43+ 控件扩展，又提升字段准确率。

### A5 · 工程场景化辅助工作流与审阅体验
- 在 `AiSidebar` 空白态与输入区提供高频工程快捷模板：
  1. 「按当前点表生成监测卡片/表格」（结合未绑定点位自动拼装 `telemetry-card` / `telemetry-table`）；
  2. 「照上传的接线图/截图起草画面结构」（结合已有图片附件能力 + 43 控件目录）；
  3. 「按样板批量克隆多路回路/设备弹窗」；
  4. 「诊断并修复当前画面错误」。
- 增强 `ProposalDiffCard`：展示字段级/节点级直观变更摘要、支持在画布上高亮预览新增/修改节点后再点击应用。

---

## 4. 不可协商安全约束

1. AI 仅在 `dev` 模式且当前用户为 `engineer`/`admin` 时可用；运行态永远无法绕过 `CommandGateway` 下发任何 PLC/设备写指令。
2. 所有新建画面、修改画面、点表变更必须经后端静态校验（0 错误）并生成显式提案，由工程师点击确认应用，支持一键撤销与乐观锁冲突保护。
3. 严禁泄露 AI Provider API 密钥到工具参数、日志、提案或审计表。

---

## 5. 待 Phase 12 完成后收敛的规划细项

- 增量 `patch_screen_ops` 与前端编辑态草稿栈（Undo/Redo）的合并语义与多步撤销粒度；
- 联合提案（`TagsProposal` + 新建画面/弹窗）落盘失败时的分步提示与回滚体验；
- 是否引入流式输出（SSE）降低复杂多步工具调用的等待体感。
