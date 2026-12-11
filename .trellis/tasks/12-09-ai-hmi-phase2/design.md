# Phase 2 架构与详细设计

> 对应 PRD：[prd.md](./prd.md)  
> 设计原则：延续 Phase 1「文本即工程 + 后端权威校验 + 仓储接口解耦 + 前端受控渲染」，新增能力均不破坏既有画面/点表/控件 Schema 与外部 AI 文件直编工作流。

---

## 1. 模块与依赖增量规划

### 1.1 后端工程（`backend/HmiPlatform.sln`，`.NET 10`）

| 项目 | Phase 2 职责增量 | 新增 NuGet 依赖（许可） |
| :--- | :--- | :--- |
| `Hmi.Core` | 新增 `ProjectValidator.ValidateTags(ProjectSnapshot, ProjectFile<TagsCatalog>)`、点位删除引用预检复用 `TagRefFinder`、画面/点表结构化 Diff 辅助模型 | 无 |
| `Hmi.Storage` | 扩展仓储接口（`IHistorianStore` 补降采样与清理、`IAuditReader`、`IAlarmStore` 补查询与确认、`IUserStore`）；新增 `Sqlite/` 目录实现 WAL 建库、防篡改触发器与四大仓储 | `Microsoft.Data.Sqlite`（MIT，底层 `SQLitePCLRaw` Apache-2.0 / SQLite Public Domain） |
| `Hmi.Runtime` | `HistorianCollector`（`interval` / `cov` + TTL 清理）；`AlarmEngine`（独立评估循环 + 4 态状态机 + 启动恢复）；`CommandGateway` 接受服务端认证身份 `AuthPrincipal` 并拒绝未授权角色写入 | 无 |
| `Hmi.Ai`（新建） | 独立 AI 代理与工具执行层：`AiConfigStore`（`.hmi-runtime/ai-config.json`）、`OpenAiChatClient`（原生 `HttpClient` 兼容 `/chat/completions` + tool_calls）、`HmiAgentService`（加载 `SKILL.md` + `widget-reference.md` + 8 个只读/草案白名单工具 + 画面/点表 Diff 计算） | 无（纯 `System.Net.Http` + `System.Text.Json`） |
| `Hmi.Server` | 注入 `SqliteDatabase`、`AuthService`（PBKDF2 + 会话表 + Cookie/Bearer 中间件）、`HistorianHostedService`、`AlarmHostedService`、`AiEndpoints`；新增 REST 路由与 `/ws` 报警帧；新增 `PUT /api/tags`（同句柄 ETag + `.bak` 安全落盘）；新增模拟器可选微波动 `POST /api/simulator/drift` | 引用 `Hmi.Ai` |

### 1.2 前端工程（`frontend/`）

| 模块 | Phase 2 职责增量 | 新增依赖（许可） |
| :--- | :--- | :--- |
| `src/contracts/transport.ts` | 新增 `AuthUser`、`UserSummary`、`HistoryResponse`、`AuditQueryResponse`、`AlarmEvent`、`AlarmSnapshotPayload`、`AiConfigView`、`AiChatResponse`、`ScreenProposal`、`TagsProposal` 与 `/ws` 帧类型 | 无 |
| `src/services/` | `apiClient.ts` 补齐认证/历史/审计/报警/用户/点表/AI API（携带 `credentials: 'same-origin'`，401/403 结构化错误）；`wsClient.ts` & `realtimeStore.ts` 接入 `alarm_snapshot` / `alarm_event`；新增 `alarmAudio.ts`（离线 Web Audio 合成告警音） | 无 |
| `src/panels/`（新建） | `LoginModal.tsx`、`UserManagementModal.tsx`、`TrendDialog.tsx`（按需引入 `echarts/core`）、`AlarmBanner.tsx`、`AlarmDrawer.tsx`、`AuditDrawer.tsx` | `echarts`（Apache-2.0，按需引入 `LineChart` + `CanvasRenderer` + `Grid/Tooltip/DataZoom/MarkLine`） |
| `src/ai/`（新建） | `AiSidebar.tsx`（右侧 `380px` 折叠侧栏）、`AiSettingsModal.tsx`、`ProposalDiffCard.tsx`（画面/点表 Diff 预览 + 诊断徽标 + 应用按钮） | 无 |
| `src/canvas/` & `src/widgets/numeric-box/` | `HmiCanvas.tsx` 暴露 `applyScreenSnapshot(next: ScreenJson)`（单次 X6 `batchUpdate` 事务写入，支持 `Ctrl+Z` 完整回退到应用前状态）；`numeric-box` 运行态点击走 `faceplateActivation` 统一快拖防误触通道打开 `TrendDialog` | 无 |

---

## 2. 数据库设计与仓储契约（SQLite WAL → PostgreSQL/TimescaleDB 兼容）

### 2.1 SQLite 连接与初始化（`SqliteDatabase`）
- 默认路径：`<projectDir>/.hmi-runtime/hmi.db`（或环境变量 `HMI_DB_PATH`，测试可指向独立临时文件）。
- 每次建立连接统一执行：
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  ```
- 写入串行化：通过轻量异步写入锁或短事务保证高频采样、报警迁移、审计追加与登录写入并发零 `SQLITE_BUSY` 抖动。

### 2.2 表结构与触发器（对齐 Phase 1 `design.md §6` 并补齐会话表）
1. `tag_history`：`(ts_utc_ms INTEGER NOT NULL, tag_id TEXT NOT NULL, val_num REAL, val_text TEXT, quality TEXT NOT NULL, PRIMARY KEY (tag_id, ts_utc_ms))`
2. `audit_logs`：保留全部 Phase 1 定义列，并补充 `code TEXT` 字段（与 `AuditEntry.Code` 一一对应）；创建 `idx_audit_ts (ts_utc_ms DESC)`、`idx_audit_tag_ts (tag_id, ts_utc_ms DESC)` 以及两条只增触发器：
   ```sql
   CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_logs
   BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
   CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_logs
   BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
   ```
3. `alarm_events`：`(id INTEGER PRIMARY KEY AUTOINCREMENT, tag_id TEXT NOT NULL, rule_type TEXT NOT NULL, priority TEXT NOT NULL, state TEXT NOT NULL, trigger_value TEXT, threshold REAL, raised_at_ms INTEGER NOT NULL, acked_at_ms INTEGER, acked_by TEXT, returned_at_ms INTEGER, message TEXT NOT NULL)` + `idx_alarm_state_ts (state, raised_at_ms DESC)` + `idx_alarm_tag_state (tag_id, rule_type, state)`。
4. `users`：`(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at_ms INTEGER NOT NULL)`。
5. `user_sessions`：`(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at_ms INTEGER NOT NULL, created_at_ms INTEGER NOT NULL)` + `idx_sessions_expires (expires_at_ms)`。

### 2.3 `Hmi.Storage` 扩展接口
- `IHistorianStore`：
  - `AppendBatchAsync(IReadOnlyList<TagRuntimeValue> samples, CancellationToken ct)`
  - `QueryAsync(string tagId, long fromMs, long toMs, int maxPoints, CancellationToken ct)` → 返回保极值降采样后的 `IReadOnlyList<HistoryPoint>`（`maxPoints` 允许范围 `4..10000`，确保首尾与峰谷极值均有槽位；原始点数 `<= maxPoints` 原样返回；超过时按等宽时间桶保留每桶 `min`/`max` + 首尾点，确保过压/过温尖峰绝不被平均抹平）。
  - `PruneOlderThanAsync(string tagId, long cutoffUtcMs, CancellationToken ct)`
- `IAuditSink` / `IAuditReader`：
  - `AppendAsync(AuditEntry entry, CancellationToken ct)`（失败时仍按 Phase 1 语义向上抛出触发 `CommandGateway` 回滚）
  - `QueryAsync(AuditQuery filter, CancellationToken ct)` → `AuditQueryPage(Items, Total)`
- `IAlarmStore`：
  - `InsertAsync(AlarmRecord alarm, CancellationToken ct)` → 返回自增 `long id`
  - `UpdateStateAsync(AlarmRecord alarm, CancellationToken ct)`
  - `ListActiveAsync(CancellationToken ct)`（`state != 'cleared'`）
  - `QueryAsync(AlarmQuery filter, CancellationToken ct)`
- `IUserStore`：
  - 用户 CRUD、按用户名查用户、会话写入/查询/删除/过期清理、活跃管理员计数校验。

---

## 3. 历史采集与报警引擎状态机（`Hmi.Runtime`）

### 3.1 `HistorianCollector`
- 运行周期：每 `1000 ms` 扫描一次当前项目快照中 `history.enabled == true` 的点位，结合实时 `InMemoryTagStore` 快照批量入库（单事务 `AppendBatchAsync`）：
  - `mode == "interval"`：首次见到或 `nowMs - lastSavedMs >= intervalSec * 1000` 时采样。
  - `mode == "cov"`：首次见到、质量变化、非数值变化，或数值满足 `Math.Abs(curr - last) >= (deadband ?? 0)` 时采样。
- TTL 清理：每 10 分钟（测试可显式调用 `PruneNowAsync`）对每个启用历史的点位按 `retentionDays`（默认 90 天）删除过期记录。
- 可选仿真微波动：在 `SimulatorDriver` 中增加受控方法 `StepDrift(TagsCatalog)`（默认**关闭**，可通过 `POST /api/simulator/drift { enabled: true }` 开启，每秒对遥测模拟量在初值 ±1.5% 范围内做平滑正弦微调，绝不自动改变开关/联锁状态，确保单测确定性与演示曲线立即可看兼得）。

### 3.2 `AlarmEngine`（独立于前端连接）
- **启动恢复**：构造/启动时从 `IAlarmStore.ListActiveAsync()` 加载全部非 `cleared` 活动报警，按 `(tagId, ruleType)` 索引内存表。
- **评估周期**：每 `500 ms`（及 `SimulatorDriver`/`CommandGateway` 写点触发时）评估 `tags.json` 中 `alarm.enabled == true` 的全部点位，与是否有 WS 客户端无关。
- **规则语义**：
  - 模拟量：分别评估 `hh`、`h`、`l`、`ll`（若配置非 null）：
    - 触发条件：`hh`/`h` 为 `val >= limit`；`l`/`ll` 为 `val <= limit`。
    - 滞回恢复条件（`deadband = rule.Deadband ?? 0`）：正死区时 `hh`/`h` 为 `val <= limit - deadband`、`l`/`ll` 为 `val >= limit + deadband`；零死区（`deadband == 0`）遵循 ISA-18.2 触发优先防抖动原则，`hh`/`h` 需 `val < limit` 恢复、`l`/`ll` 需 `val > limit` 恢复。
    - 优先级映射：`hh`/`ll` 若规则 `priority` 低于 `high` 则至少提升为 `high`（或直接采用规则配置 `priority`，默认 `high`）；消息自动包含点位名、当前值、限值与单位（例如 `2AH 母线电压 触发高高限(HH): 41.2 kV >= 40 kV`）。
  - 开关量：`onState` 非 null 时，触发 `val == onState`，恢复 `val != onState`。
  - 质量保护：当点位 `quality` 为 `bad`/`uncertain` 时，不按过期数值自动恢复已有报警，也不误触发基于过期数值的新越限。
  - 延时防抖（`delaySec`）：首次满足触发条件记录 `pendingSinceMs`；持续满足 `nowMs - pendingSinceMs >= delaySec * 1000` 才真正建告警入库并推事件；期间恢复则清除 `pendingSinceMs`。
- **四态迁移表**：

| 当前状态 | 触发事件 | 目标状态 | 持久化字段变化 |
| :--- | :--- | :--- | :--- |
| 无活动报警 | 条件持续满足 `>= delaySec` | `active_unack` | 插入 `alarm_events`，`raised_at_ms = now` |
| `active_unack` | 操作员确认 `AckAsync` | `active_ack` | `acked_at_ms = now`, `acked_by = actor` |
| `active_unack` | 过程值满足滞回恢复 | `returned_unack` | `returned_at_ms = now` |
| `active_ack` | 过程值满足滞回恢复 | `cleared` | `returned_at_ms = now` |
| `returned_unack` | 操作员确认 `AckAsync` | `cleared` | `acked_at_ms = now`, `acked_by = actor` |
| `returned_unack` | 再次持续越限 `>= delaySec` | 保持原记录或先归档再开新条 → **开新条 `active_unack`**（保留历史恢复未确认记录不被静默覆盖） | 插入新 `active_unack` 记录 |

---

## 4. 登录认证与 RBAC 安全设计

### 4.1 密码与会话
- 密码格式：`pbkdf2-sha256$<iterations>$<base64-salt>$<base64-hash>`（默认 `100000` 次迭代，16 字节随机盐，32 字节派生密钥，恒定时间比对）。
- 会话令牌：32 字节 `RandomNumberGenerator.GetBytes`，Base64Url 编码后通过 `Set-Cookie: hmi_session=<token>; HttpOnly; SameSite=Lax; Path=/` 下发（同时在登录响应中可选返回给 Bearer 客户端或在 header 中使用；浏览器端仅依赖 `HttpOnly` Cookie，不把 Token 写入 `localStorage`！）。数据库只存 `SHA-256(token)`，默认有效期 12 小时。
- 首次启动初始化：
  - `users` 表为空时：
    - `dev` 模式：若未设 `HMI_ADMIN_PASSWORD`，创建演示账号 `admin/admin123`、`engineer/eng123`、`operator/op123`、`viewer/view123` 并输出醒目日志提示；若设置了 `HMI_ADMIN_PASSWORD` 则仅用该密码创建 `admin`。
    - `production` 模式：**严禁使用硬编码演示密码**。若配置了 `HMI_ADMIN_PASSWORD`（≥8 位）则以此初始化 `admin`；否则自动生成 20 位高熵随机初始密码创建 `admin` 并仅在启动控制台打印一次提示修改。

### 4.2 接口权限矩阵

| 路由 | 匿名 | `viewer` | `operator` | `engineer` | `admin` | 备注 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `GET /api/project`, `/widgets`, `/tags`, `/tags/{id}/refs`, `/screens/{id}`, `/diagnostics`, `/assets/*`, `/history/{tagId}`, `/alarms`, `WS /ws` | 允许* | 允许 | 允许 | 允许 | 允许 | `*`：`production` 若设 `HMI_REQUIRE_AUTH_FOR_READ=true` 则匿名返回 `401` |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | 允许 | 允许 | 允许 | 允许 | 允许 | `GET /api/auth/me` 未登录返回 `{ authenticated: false, user: null }` |
| `POST /api/commands/write` | `401` | `403` + 审计 | 允许 | 允许 | 允许 | 服务端强制覆盖 `actor` 与 `role` |
| `POST /api/alarms/{id}/ack`, `/api/alarms/ack-all` | `401` | `403` | 允许 | 允许 | 允许 | 写 `alarm.ack` 审计 |
| `GET /api/audit` | `401` | `403` | 允许 | 允许 | 允许 | 只读分页查询 |
| `PUT /api/screens/{id}`, `PUT /api/tags`, `POST /api/simulator/*` | `401` | `403` | `403` | `dev` 允许 | `dev` 允许 | `production` 一律 `403` |
| `GET/PUT /api/ai/config`, `POST /api/ai/test`, `POST /api/ai/chat` | `401` | `403` | `403` | `dev` 允许 | `dev` 允许 | `production` 一律 `403` |
| `GET/POST/PATCH /api/users/*` | `401` | `403` | `403` | `403` | 允许 | 禁止停用/降权最后一个活跃 `admin` |

---

## 5. 右侧内嵌 AI 代理与工具协议（`Hmi.Ai` + `frontend/src/ai/`）

### 5.1 配置与脱敏存储
- 文件路径：默认位于仓库/工作区根目录 `.hmi-runtime/ai-config.json`（严格置于 `projects/` 工程目录之外，避免打包/拷贝工程目录带出密钥；支持 `HMI_AI_CONFIG_PATH` 覆盖）。
- 字段：`{ "baseUrl": "https://api.openai.com/v1", "apiKey": "...", "model": "gpt-4.1-mini", "temperature": 0.2, "maxToolSteps": 8, "timeoutSec": 60 }`。
- 校验规则：`baseUrl` 必须是合法 `http://` 或 `https://` URI；`maxToolSteps` 限制 `1..12`；`timeoutSec` 限制 `10..180`。修改 `baseUrl` 指向不同端点时，若未提供新 `apiKey` **严禁**沿用旧端点已保存的 `apiKey`（防止测试或改配时把旧密钥发往第三方主机）。
- `GET /api/ai/config` 仅返回 `{ configured, baseUrl, model, temperature, maxToolSteps, timeoutSec, hasApiKey, apiKeyMasked }`，绝不回传明文 `apiKey`。

### 5.2 OpenAI-Compatible Tool Calling 循环（`HmiAgentService`）
- **端点拼接**：`<baseUrl.TrimEnd('/')>/chat/completions`，携带 `Authorization: Bearer <apiKey>`（当 `apiKey` 非空时，兼容本地无鉴权 Ollama / vLLM）。
- **System Prompt 组装**：动态读取仓库内 `skills/hmi-authoring/SKILL.md` + `docs/widget-reference.md` 关键段落 + 当前画面上下文（`screenId`、画布尺寸、当前选中节点 ID、节点/连线数）+ 明确指令「修改画面必须先调用 `validate_screen_draft` 并确保 `0 error`，再调用 `propose_screen_patch` 产出草案，严禁编造不存在的 `widgetId` 或 `tagId`」。
- **白名单工具表（仅此 8 个，物理隔离写点网关）**：
  1. `get_project_overview`
  2. `get_screen(screenId)`
  3. `list_widgets`
  4. `list_tags(group?, query?, limit?)`（默认最多返回 60 条并附带总数，避免上下文溢出）
  5. `find_tag_refs(tagId)`
  6. `validate_screen_draft(screen)` → 返回 `Hmi.Core.ProjectValidator.ValidateScreen` 完整诊断
  7. `propose_screen_patch(summary, screen)` → 强制跑 `ValidateScreen`，计算与当前画面（前端随请求附带的 `currentDraftScreen` 或磁盘快照）的精确 `ScreenDiff`（`addedNodes`/`modifiedNodes`/`removedNodes`/`addedEdges`/`modifiedEdges`/`removedEdges`）并附带 `diagnostics` 与 `valid` 标记
  8. `propose_tags_patch(summary, upsertTags?, removeTagIds?)` → 合并校验 `ValidateTags`（含删除点位前 `TagRefFinder` 引用拦截）并计算 `TagsDiff`（`addedTags`/`modifiedTags`/`removedTags`）
- **响应契约**（`POST /api/ai/chat`）：
  ```json
  {
    "reply": "已在 3AH 母线下新增 1 组电压监测框并校核 0 错误。",
    "toolCalls": [
      { "name": "get_screen", "ok": true, "summary": "main-power (47 nodes, 22 edges)" },
      { "name": "propose_screen_patch", "ok": true, "summary": "+1 节点, 0 错误" }
    ],
    "screenProposal": {
      "summary": "新增 3AH 备用电压数值框",
      "screenId": "main-power",
      "valid": true,
      "diagnostics": [],
      "diff": { "addedNodes": ["mp-3ah-u2"], "modifiedNodes": [], "removedNodes": [], "addedEdges": [], "modifiedEdges": [], "removedEdges": [] },
      "screen": { "...": "..." }
    },
    "tagsProposal": null
  }
  ```

### 5.3 前端应用进 X6 Undo 栈（核心人机共编闭环）
- 用户点击 `ProposalDiffCard` 的「应用到画布」：
  1. 若 `proposal.valid !== true` 或 `proposal.screenId !== activeScreenId`（跨屏提案提示先切换或禁用），禁止直接覆写。
  2. 若当前为运行态，自动切入编辑态（不丢草稿）。
  3. 调用 `HmiCanvasHandle.applyScreenSnapshot(proposal.screen)`：在 X6 `graph.batchUpdate('ai-apply', () => { ... })` 单个事务内执行增量 diff 更新（移除删掉的边/节点、更新改动的节点/边、添加新增节点/边，确保 X6 `History` 记录为**单个原子命令**），画布标为 `dirty`！
  4. 用户立即可在画布上拖拽微调，按一次 **`Ctrl+Z` 完整撤销 AI 整批变更**，满意后点击「保存」按 ETag 乐观锁落盘（请求头/审计标记 `ai.apply` 可追溯）。
- 点表提案点击「应用到点表」：调用 `PUT /api/tags`（带 `If-Match` 乐观锁），后端校验通过后沿用同句柄 `.bak` 安全落盘、写 `ai.apply` 审计并广播 `project_reloaded(scope="tags")`！

---

## 6. REST / WebSocket 新增契约总表

| 接口 / 帧 | 方法 | 说明 |
| :--- | :--- | :--- |
| `/api/auth/login` | `POST` | `{ username, password }` → 下发 `HttpOnly` Cookie + 返回 `{ user }` |
| `/api/auth/logout` | `POST` | 吊销当前会话并清除 Cookie |
| `/api/auth/me` | `GET` | 返回 `{ authenticated, user, devQuickAccounts? }`（`devQuickAccounts` 仅 `dev` 模式展示角色名清单，不含生产敏感信息） |
| `/api/users` | `GET` / `POST` | 管理员查看用户列表 / 新建用户 |
| `/api/users/{id}` | `PATCH` | 管理员修改角色、启停或重置密码 |
| `/api/history/{tagId}` / `/api/history?tagId=` | `GET` | `?from=<ms>&to=<ms>&maxPoints=500`（`4..10000`）→ 历史序列与限值元数据；前端统一推荐走查询参数 `/api/history?tagId=...` 以兼容 `.` / `..` 等任意合法点位 ID |
| `/api/audit` | `GET` | `?from=&to=&actor=&tagId=&action=&result=&limit=100&offset=0` → 审计分页 |
| `/api/alarms` | `GET` | `?scope=active\|history&priority=&tagId=&limit=100` |
| `/api/alarms/{id}/ack` | `POST` | 单条报警确认 |
| `/api/alarms/ack-all` | `POST` | 批量确认当前全部未确认报警 |
| `/api/tags` | `PUT` | `dev` + `engineer/admin`，带 `If-Match` 乐观锁 + `ValidateTags` + `.bak` 安全落盘 |
| `/api/simulator/drift` | `POST` | `dev` + `engineer/admin`，`{ enabled: boolean }` 开关演示微波动 |
| `/api/ai/config` | `GET` / `PUT` | 脱敏读取 / 保存 OpenAI 兼容模型配置 |
| `/api/ai/test` | `POST` | 测试当前或传入配置连通性（返回延迟与状态，不落明文 Key） |
| `/api/ai/chat` | `POST` | `{ messages, screenId, selectedNodeId?, currentDraftScreen? }` → 执行受控 Tool Calling 并返回回复与提案 |
| `WS alarm_snapshot` | 服务端推送 | 连接建立时下发 `{ alarms: AlarmEvent[] }` |
| `WS alarm_event` | 服务端推送 | `{ event: "raised"\|"updated"\|"cleared", alarm: AlarmEvent }` |

---

## 7. 前端视觉与交互补充规范（供 DSH 零歧义落地）

- **统一沿用 Phase 1 双主题 Token**（`engineering-light` / `control-dark`），严禁硬编码脱离主题的颜色。
- **顶部栏（`48px`）增量入口**（保持紧凑不换行，非 `?mode=embed` 显示）：
  - 报警状态按钮（铃铛图标 + 未确认数字徽标；有 `critical`/`high` 未确认时使用 `--hmi-alarm-high` 背景 + `--hmi-text-inverse` 文字，点击打开 `AlarmDrawer`）+ 静音开关按钮。
  - 「审计」按钮（`operator+` 可见，打开 `AuditDrawer`）。
  - 「AI 助手」按钮（`dev` 且 `engineer+` 可见，切换右侧 `380px` 停靠 `AiSidebar`；编辑态下 AI 侧栏与右侧属性检查器通过顶部分段 Tab「属性 | AI 助手」共享右侧栏位，避免双侧栏挤占画布！）。
  - 右端账号胶囊（未登录显示「登录」按钮；已登录显示 `username · role` 菜单，含「用户管理(admin)」与「退出登录」）。
- **高优先级报警浮条**：放在 `.hmi-overlay-stack` 顶部（位于工具栏下方，不遮挡顶部栏与保存按钮），展示最新一条未确认 `critical`/`high` 报警，提供「立即确认」与「查看全部」。
- **趋势弹窗（`TrendDialog`）**：居中模态（`760×480` 响应式），顶栏展示点位名称、实时值、质量徽标、时间窗分段按钮（`15m / 1h / 6h / 24h / 7d`）与「导出 CSV」；主体为 ECharts 折线图（使用主题 CSS Token 读取主轴/网格/线条/警示线颜色）。
- **AI 对话侧栏（`AiSidebar`）**：
  - 顶栏：模型名称胶囊 + 「设置」按钮 + 清空对话按钮 + 关闭按钮。
  - 中部：消息流（用户气泡 + 助手回复 + 可折叠工具调用徽标列表 + `ProposalDiffCard` 卡片，卡片内高亮 `+增 / ~改 / -删` 统计与 `0 error` 校验结果，底部「应用到画布 / 应用到点表」主按钮）。
  - 底部：多行输入框（`Ctrl+Enter` 发送）+ 快捷提示胶囊（如「给 3AH 母线加一个电流数值框」「检查当前画面诊断错误」）。
