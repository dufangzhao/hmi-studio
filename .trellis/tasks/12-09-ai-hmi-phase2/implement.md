# Phase 2 分波次实施与验收门禁计划

> 对应任务：`.trellis/tasks/12-09-ai-hmi-phase2/`  
> 协同遵循：[`.trellis/spec/shared/multi-agent-workflow.md`](../../spec/shared/multi-agent-workflow.md)

---

## 1. 波次总览与并发编排

```
Wave 1 (后端 2A 核心底座)
  └─ WP-2A-1 [Codex gpt-6.2-sol, xhigh]
       SQLite WAL 三合一库 + 历史采集 + 独立报警引擎 + 认证/RBAC + PUT /api/tags + 全量后端单测
         │
         ▼
  [Gate G-P2-1 · 独立只读 Codex 审查，须首行 APPROVE]
         │
         ▼
Wave 2 (双线真并行，目录 100% 互斥)
  ├─ WP-2B-1 [Codex gpt-6.2-sol, high]  ── 仅写 backend/Hmi.Ai/、backend/Hmi.Server/Ai*、backend/tests/
  │    内嵌 AI 配置存储 + OpenAI Tool Calling 代理循环 + 8 白名单工具 + Diff 引擎 + 假 LLM 单测
  └─ WP-2A-2 [DSH deepseek-v4.1-flash, high] ── 仅写 frontend/
       登录与 RBAC + 用户管理 + ECharts 趋势弹窗 + 报警横幅/离线音效/报警中心 + 审计抽屉 + 前端单测
         │
         ▼
  [Gate G-P2-2 · 独立只读 Codex 审查，须首行 APPROVE]
         │
         ▼
Wave 3 (前端 2B AI 侧栏与画布事务集成)
  └─ WP-2B-2 [DSH deepseek-v4.1-flash, high] ── 仅写 frontend/
       右侧 AI 侧栏 + 模型设置弹窗 + Diff 预览卡 + X6 单事务应用进 Undo 栈 + 点表应用 + 前端单测
         │
         ▼
  [Gate G-P2-3 · 终验独立只读 Codex E2E 门禁（真实服务 + SQLite + 无头浏览器 + 假 OpenAI 端点）]
```

---

## 2. 工作包详细清单

### Wave 1 · `WP-2A-1`（Backend Three-in-One DB, Historian, Alarm Engine & Auth/RBAC）
- **指派**：`codex / gpt-6.2-sol`（`reasoningEffort: "xhigh"`），`role: "implementation"`
- **授权写入目录**：`backend/`（严禁修改 `frontend/`、`schemas/`、`projects/`、历史只读样本）
- **核心交付**：
  1. `Hmi.Storage`：接入 `Microsoft.Data.Sqlite`；实现 `SqliteDatabase`（WAL + 5 表 + 触发器）、`SqliteHistorianStore`（含保极值降采样与按点位 TTL 清理）、`SqliteAuditStore`（append-only + 过滤查询）、`SqliteAlarmStore`（增改查）、`SqliteUserStore`（PBKDF2 + 会话表 + 防删最后活跃 admin）。
  2. `Hmi.Core`：补充 `ProjectValidator.ValidateTags`（含 `HMI003`/`HMI010`/`HMI011` 与删除点位引用检查）。
  3. `Hmi.Runtime`：实现 `HistorianCollector`、`AlarmEngine`（独立 500ms 评估、`hh/h/l/ll`/`onState`/`deadband`/`delaySec`/四态状态机/重启恢复）、`SimulatorDriver.StepDrift` 可控微波动；升级 `CommandGateway` 接受服务端认证身份 `AuthPrincipal` 并在角色不足时写 `rejected_auth` 审计。
  4. `Hmi.Server`：挂载 SQLite 存储、认证/RBAC 中间件与接口（`/api/auth/*`、`/api/users/*`）、`/api/history/{tagId}`、`/api/audit`、`/api/alarms` 与确认接口、`PUT /api/tags`（沿用 `FileShare.Read` ETag + `.bak` 安全落盘）、`POST /api/simulator/drift`、`/ws` `alarm_snapshot` + `alarm_event`；同步升级 `ApiTests.cs` 并补全 Phase 2A 全覆盖测试。
- **门禁**：`dotnet build backend/HmiPlatform.sln -c Release --nologo`（0 警告 0 错误）；`dotnet test backend/HmiPlatform.sln -c Release --nologo` 全绿（含 SQLite 触发器拦截、重启报警恢复、RBAC 全矩阵、真实 Kestrel API/WS 测试）。

### Gate `G-P2-1`（Independent Read-Only Codex Review）
- **指派**：新开只读 `codex / gpt-6.2-sol`（`reasoningEffort: "xhigh"`），`role: "review"`，严禁改文件。
- **必查项**：SQLite WAL 与 `audit_logs` `UPDATE`/`DELETE` 硬阻断；报警状态机滞回/延时/重启不重插；`production` 模式禁止硬编码弱口令与匿名写点；`CommandGateway` 拒绝客户端伪造 `actor`；`PUT /api/tags` 锁文件与引用保护；`Microsoft.Data.Sqlite` 传递许可审计（0 Copyleft）；Phase 1 83 项基线零退化。

---

### Wave 2 · 并行包 A：`WP-2B-1`（Backend Embedded AI Runtime & Proxy）
- **指派**：`codex / gpt-6.2-sol`（`reasoningEffort: "high"`），`role: "implementation"`
- **授权写入目录**：`backend/HmiPlatform.sln`、`backend/Hmi.Ai/`（新建）、`backend/Hmi.Server/`、`backend/tests/`（严禁修改 `frontend/`）
- **核心交付**：
  1. `Hmi.Ai`：`AiConfigStore`（`.hmi-runtime/ai-config.json` 读写、URL 协议白名单、脱敏视图）、`OpenAiChatClient`（原生 `HttpClient` 兼容 `/chat/completions` 与 `tool_calls`，支持可注入 `HttpMessageHandler` 单测）、`HmiAgentService`（读取 `skills/hmi-authoring/SKILL.md` + `docs/widget-reference.md`、8 个白名单工具、步数上限、结构化 `ScreenDiff` & `TagsDiff`）。
  2. `Hmi.Server`：挂载 `GET/PUT /api/ai/config`、`POST /api/ai/test`、`POST /api/ai/chat`，强制 `dev` 模式 + `engineer/admin` 角色（`production` 一律 `403`）；`PUT /api/screens/{id}` 与 `PUT /api/tags` 支持 `X-Hmi-Action: ai.apply` 在审计中标注来源。
  3. `Hmi.Core.Tests/AiTests.cs`：使用本地模拟 OpenAI 响应验证多轮 Tool Calling、`validate_screen_draft` 校验纠错、`propose_screen_patch` / `propose_tags_patch` Diff 生成、API Key 脱敏、保留旧密钥、`production` 403、`viewer`/`operator` 403、以及确认工具集零写控制点通道。
- **门禁**：`dotnet test backend/HmiPlatform.sln -c Release --nologo` 全绿，0 警告。

### Wave 2 · 并行包 B：`WP-2A-2`（Frontend Phase 2A UI：Auth, ECharts Trend, Alarm & Audit）
- **指派**：`dsh / ["magpie","group/deepseek-v4.1-flash"]`（`reasoning_effort: "high"`），`role: "implementation"`
- **授权写入目录**：`frontend/`（严禁修改 `backend/`、`schemas/`、`projects/`）
- **核心交付**：
  1. 安装并按需引入 `echarts`（Apache-2.0，零外链 CDN），同步确认 `pnpm-lock.yaml` 仅含宽松许可。
  2. 扩展 `contracts/transport.ts`、`services/apiClient.ts`、`services/wsClient.ts`、`services/realtimeStore.ts`（接入 `alarm_snapshot` / `alarm_event`）及 `services/alarmAudio.ts`（离线 Web Audio 告警音 + 静音开关）。
  3. 实现 `LoginModal`（dev 模式展示 4 角色快捷提示，登录态 Cookie 鉴权）、`UserManagementModal`（`admin` 用户增改启停）、`TrendDialog`（点击 `numeric-box` 打开 ECharts 趋势图，含 15m/1h/6h/24h/7d、缩放、限值标线、CSV 导出）、`AlarmBanner` + `AlarmDrawer`（活动/历史页签、筛选、单条/批量确认）、`AuditDrawer`（筛选分页只读查看），并在 `SimulatorDrawer` 增加「演示微波动」开关。
  4. 更新 `TopBar`、`App.tsx`、`Faceplate`（未登录或 `viewer` 提示登录/无权，点击登录入口直接弹出 `LoginModal`；保持 `?mode=embed&readonly=1` 精简无边框不受干扰）。
  5. 补齐 Vitest 单元与组件测试。
- **门禁**：`node frontend/scripts/gen-widget-ref.mjs --check`、`pnpm --dir frontend exec tsc --noEmit`、`pnpm --dir frontend test -- --run`、`pnpm --dir frontend build` 全绿。

### Gate `G-P2-2`（Independent Read-Only Codex Review）
- **指派**：新开只读 `codex / gpt-6.2-sol`（`reasoningEffort: "xhigh"`），`role: "review"`，严禁改文件。
- **必查项**：`Hmi.Ai` 密钥不泄漏/零控制写点/生产 403/防无限工具循环/SSRF 协议检查；前端 `echarts` 与全依赖许可审计（0 Copyleft）、零 CDN 请求、RBAC 交互与 Faceplate 安全回归、双主题视觉与测试全绿。

---

### Wave 3 · `WP-2B-2`（Frontend Right-Docked AI Sidebar, Diff Preview & Undo Apply）
- **指派**：`dsh / ["magpie","group/deepseek-v4.1-flash"]`（`reasoning_effort: "high"`），`role: "implementation"`
- **授权写入目录**：`frontend/`
- **核心交付**：
  1. `HmiCanvas.tsx` 扩展 `applyScreenSnapshot(next: ScreenJson)`：在单个 X6 `batchUpdate` 事务中将提案画面增量同步到画布，确保 `Ctrl+Z` 一次撤销整批 AI 变更且不丢选区/端口连线。
  2. `frontend/src/ai/`：`AiSidebar.tsx`（右侧 `380px` 停靠，编辑态与检查器以 Tab 切换不挤压画布）、`AiSettingsModal.tsx`（配置 `baseUrl`/`apiKey`/`model` + 脱敏显示 + 测试连通性）、`ProposalDiffCard.tsx`（节点/连线/点表 Diff 统计 + 诊断列表 + `0 error` 才解锁的「应用到画布」/「应用到点表」按钮）。
  3. 接入 `App.tsx` / `TopBar.tsx`（仅 `dev` + `engineer/admin` + 非 embed 显示入口），补齐 Vitest 单测（覆盖 Diff 卡片、存在 `error` 禁用应用、应用到画布后 `Ctrl+Z` 单步撤销）。
- **门禁**：`tsc --noEmit`、`vitest --run`、`vite build` 全绿。

### Gate `G-P2-3`（Final Independent Read-Only Codex E2E Gate）
- **指派**：新开只读 `codex / gpt-6.2-sol`（`reasoningEffort: "xhigh"`），`role: "review"`，严禁改文件。
- **必查项**：
  1. 启动真实 `Hmi.Server`（SQLite WAL）+ 真实无头 Chromium 端到端走通：
     - `viewer` 拒绝写点并写 `rejected_auth` 审计 → 切 `operator` 二次确认写点成功并落审计；
     - 触发 `2AH.U` 越限报警 → 顶部徽标/浮条/报警中心可见 → 确认报警落审计 → 重启服务验证未清除报警不丢失；
     - 历史采样产生数据 → 点击 `numeric-box` 打开 ECharts 趋势弹窗（检查 canvas 渲染与零外部网络请求）；
     - 本地启动假 OpenAI HTTP 桩 → 在 AI 侧栏配置 `baseUrl`/`model` → 发送画图指令 → 看到工具调用轨迹与 Diff 预览卡 → 点击「应用到画布」→ 按 `Ctrl+Z` 验证一次撤销 → 重新应用并保存落盘；
     - 验证 `production` 模式彻底封禁 `/api/ai/*`、`/api/simulator/*`、`PUT /api/screens/*` 与匿名写点。
  2. 全量依赖许可证复核（前端 + NuGet 零 GPL/AGPL/LGPL）+ 307 个历史参考文件 SHA-256 零变动核验。

---

## 3. 验收完成标准与收尾流程

- 三个独立只读 Gate（`G-P2-1`、`G-P2-2`、`G-P2-3`）全部获得首行 `APPROVE`。
- 更新 `.trellis/spec/shared/multi-agent-workflow.md`（若新增 `Hmi.Ai` 或新门禁命令）及 `backend`/`frontend` Spec 索引。
- 汇总实测结果给用户审阅，获得用户确认后再按批次做本地 Git 提交、归档 `12-09-ai-hmi-phase2` 并记录会话日志。
