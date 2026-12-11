# Phase 2 PRD：三合一 SQLite 后台数据库、RBAC 鉴权与右侧内嵌 AI 对话侧栏

> 关联任务：`.trellis/tasks/12-09-ai-hmi-phase2/`  
> 承接基线：Phase 1 已交付并归档（`235d778`–`dbf2fad`，后端 83 项测试、前端 114 项测试、Gate G1-R3 / G2-R4 `APPROVE`）。

---

## 1. 背景与目标

Phase 1 已跑通「文本即工程 + AntV X6 v3 人机共编画布 + 服务端电气拓扑着色 + 软联锁与二次确认 + 12MW 演示工程」。为支撑工业现场长期运行、可追溯审计、脱离浏览器常驻报警以及工程人员在画布旁直接通过自然语言协同建图，Phase 2 一次性交付两大核心板块：

- **Phase 2A · 三合一工业后台与安全底座**：
  1. **SQLite（WAL）三合一数据库**：在 `Hmi.Storage` 中落地历史时序（`tag_history`）、严格只增审计（`audit_logs`）、报警事件（`alarm_events`）与用户会话（`users` / `user_sessions`），保持 `Hmi.Storage` 仓储接口与 DDL 与未来 **PostgreSQL + TimescaleDB** 兼容。
  2. **历史采集与前端趋势曲线（ECharts）**：后端独立按 `tags.json` 规则（`interval` / `cov` + TTL 清理）采集历史；运行态点击 `numeric-box` 弹出离线 **ECharts** 趋势弹窗（时间范围切换、缩放、报警阈值标线、CSV 导出）。
  3. **只增操作审计与查询界面**：`SqliteAuditSink` 替换默认 JSONL 写入，数据库触发器硬阻断 `UPDATE`/`DELETE`；全链路记录写点、报警确认、登录注销、保存画面、AI 应用；提供前端只读审计查询抽屉。
  4. **后端独立常驻安全报警引擎**：不依赖浏览器打开，后台持续评估 `HH/H/L/LL`、`onState`、`deadband`、`delaySec` 与四态状态机（`active_unack` → `active_ack` → `returned_unack` → `cleared`），经 `/ws` 实时推送；前端提供顶部报警徽标、高优先级提醒条、离线 Web Audio 告警音（可静音）及活动/历史报警抽屉。
  5. **轻量级本地登录与 RBAC**：支持 `viewer` / `operator` / `engineer` / `admin` 四级角色、PBKDF2 加盐口令与安全会话；服务端强制由认证会话注入 `CommandGateway` 的 `actor`/`role`，并提供管理员极简用户管理界面。

- **Phase 2B · 右侧内嵌 AI 对话侧栏（用户自配 OpenAI-Compatible 模型）**：
  1. **用户自配模型与后端代理**：支持在侧栏配置任意 OpenAI 兼容接口的 `baseUrl`、`apiKey`、`model` 并一键测试连通性；密钥仅保存在后端 `.hmi-runtime/ai-config.json`（不入工程目录、不入 Git、不进浏览器 `localStorage`、接口返回脱敏），由 `Hmi.Server` 代发请求避免 CORS 与密钥泄露。
  2. **复用 `SKILL.md` 与受控 Tool Calling**：后端内嵌 Agent 自动注入 `skills/hmi-authoring/SKILL.md` 与 `docs/widget-reference.md` 契约，仅开放只读查询 + `Hmi.Core` 校验 + 画面/点表草案生成工具，**严禁调用写控制点位或仿真强写接口**，且在 `production` 模式下彻底禁用（`403`）。
  3. **Diff 预览 → 一键应用进 Undo 栈**：AI 生成画面或点表修改建议后，前端展示结构化 Diff 预览卡与 `HMI001`–`HMI014` 诊断结果；仅当 `0 error` 时允许用户点击「应用到画布」（进入 X6 单个事务 Undo 栈，一次 `Ctrl+Z` 完整撤销，满意后再手动保存）或「应用到点表」（带 ETag 乐观锁安全落盘）。

---

## 2. 范围边界（In Scope / Out of Scope）

### In Scope
- `Hmi.Storage` SQLite WAL 存储实现、DDL 初始化、防篡改触发器与过期历史清理。
- `Hmi.Runtime` 历史采集服务、独立报警状态机引擎、认证上下文绑定到 `CommandGateway`。
- `Hmi.Server` 认证/RBAC、历史查询、审计查询、报警查询与确认、`PUT /api/tags`、WebSocket 报警推送、模拟器可选微波动开关。
- `Hmi.Ai`（独立后端程序集）+ `Hmi.Server` `/api/ai/*`：配置管理、OpenAI Tool Calling 代理循环、白名单工具执行与结构化 Diff 计算。
- `frontend/` 离线 ECharts 趋势弹窗、登录与用户管理界面、报警提示/离线合成告警音/报警中心、审计查询抽屉、右侧可折叠 AI 对话侧栏与 Diff 预览/应用体验。
- 严格许可合规（新增 `Microsoft.Data.Sqlite` MIT、`echarts` Apache-2.0，零 GPL/AGPL/LGPL，零外链 CDN）。

### Out of Scope（留待 Phase 3）
- 真实 Siemens S7（`S7NetPlus`）与 Modbus RTU/TCP（`NModbus`）现场 PLC 驱动采集与联调。
- C# WinForms/WPF `WebView2` 宿主示例工程与 Windows 安装包/服务化打包。
- PostgreSQL + TimescaleDB 具体实现（Phase 2 仅锁定兼容仓储接口与 DDL 规范）。
- AI 自动在无人工确认下静默修改磁盘或下发任何现场设备指令（永久禁止）。

---

## 3. 核心需求与可测试验收标准

### 3.1 三合一 SQLite WAL 数据库（AC-DB）
- **AC-DB-1**：服务启动自动在 `.hmi-runtime/hmi.db`（或 `HMI_DB_PATH`）建库并启用 `WAL`、`synchronous=NORMAL`、`busy_timeout=5000`，幂等创建 `tag_history`、`audit_logs`、`alarm_events`、`users`、`user_sessions` 五张表及索引。
- **AC-DB-2**：对 `audit_logs` 执行 SQL `UPDATE` 或 `DELETE` 时，SQLite 触发器立即抛出异常阻断，记录条数与内容零变化。
- **AC-DB-3**：所有存储访问均经 `Hmi.Storage` 接口完成，`Hmi.Runtime` 与 `Hmi.Server` 业务代码不直接拼写 SQLite 专有 SQL。

### 3.2 历史时序采集与 ECharts 趋势弹窗（AC-HIST）
- **AC-HIST-1**：后端常驻采集器在无任何浏览器打开时仍按 `tags.json` 规则采样：`interval` 按周期写库，`cov` 在首次值、变化量 `>= deadband` 或质量变化时写库；并支持按 `retentionDays` 清理过期记录。
- **AC-HIST-2**：`GET /api/history/{tagId}?from=&to=&maxPoints=` 与查询参数等价入口 `GET /api/history?tagId=<id>&from=&to=&maxPoints=`（兼容 `.` / `..` 等特殊点位 ID）均返回时间升序序列；`maxPoints` 合法范围 `4..10000`，原始点数超过上限时执行保极值降采样，结果点数不超过上限且保留首尾及局部最高/最低值。
- **AC-HIST-3**：前端运行态短点击任意 `numeric-box`（快拖 `>5px` 不误触，编辑态点击仅选中节点）弹出 ECharts 趋势弹窗，展示真实历史曲线、时间范围切换（15m/1h/6h/24h/7d）、鼠标缩放、报警限值标线与 CSV 导出；零外链 CDN 请求。

### 3.3 审计留痕与查询（AC-AUDIT）
- **AC-AUDIT-1**：控制写点（含成功、联锁拦截、过期绑定、鉴权拒绝、校验失败）、报警确认、登录/注销、画面保存、点表保存及 AI 提案应用均追加至 `audit_logs`，带真实 `actor`、`role`、`client_ip`、`request_id`、`result`。
- **AC-AUDIT-2**：`GET /api/audit` 支持按时间段、`actor`、`tagId`、`action`、`result` 过滤分页；未登录返回 `401`，`viewer` 返回 `403`，`operator`/`engineer`/`admin` 可只读查询；前端提供审计抽屉。

### 3.4 独立常驻安全报警引擎与前端提醒（AC-ALARM）
- **AC-ALARM-1**：无浏览器连接时，通过仿真或数据变更触发 `hh`/`h`/`l`/`ll` 或 `onState` 报警并满足 `delaySec` 持续时间后，后端生成 `active_unack` 记录并落库；恢复时遵守 `deadband` 滞回，未确认则迁移为 `returned_unack`，已确认则迁移为 `cleared`。
- **AC-ALARM-2**：服务重启后，从 SQLite 恢复未 `cleared` 的活动报警，不丢失未确认告警，不重复插入同规则活动报警。
- **AC-ALARM-3**：`/ws` 连接建立时下发 `alarm_snapshot`，报警新增或状态变化实时广播 `alarm_event`；`POST /api/alarms/{id}/ack` 需 `operator+` 权限，确认后 `active_unack → active_ack`、`returned_unack → cleared`，并写入审计日志。
- **AC-ALARM-4**：前端顶部显示报警计数徽标与最新高优先级提醒条；提供本地 Web Audio 合成告警音与静音开关；「报警中心」支持切换活动/历史页签、筛选与确认。

### 3.5 登录认证与 RBAC（AC-AUTH）
- **AC-AUTH-1**：密码使用随机盐 + PBKDF2-SHA256（≥100,000 次迭代）存储；登录签发高熵随机 Token（数据库仅存 SHA-256 哈希），支持 `HttpOnly; SameSite=Lax` Cookie 与 `Authorization: Bearer`；注销即吊销。
- **AC-AUTH-2**：角色权限矩阵严格执行：
  - 匿名只读：`dev` 模式与 `?mode=embed&readonly=1` 可读画面/点表/历史/报警/WS（`production` 可通过 `HMI_REQUIRE_AUTH_FOR_READ=true` 改为全站登录）；**任何写点、报警确认、画面/点表保存、审计查询、AI 与用户管理均拒绝并返回 `401`**。
  - `viewer`：只读全部展示数据；写点/确认报警/保存/查审计/AI/用户管理均返回 `403`（写点拒绝同步记录 `rejected_auth` 审计）。
  - `operator`：允许 `POST /api/commands/write`、`POST /api/alarms/*/ack`、`GET /api/audit`；禁止编辑保存、仿真强写、AI 与用户管理。
  - `engineer`：含 `operator` + `dev` 模式下的 `PUT /api/screens/{id}`、`PUT /api/tags`、`POST /api/simulator/*`、`/api/ai/*`；禁止用户管理。
  - `admin`：含 `engineer` + `/api/users/*` 用户增改启停（禁止停用或降权最后一个活跃 `admin`）。
- **AC-AUTH-3**：`CommandGateway` 忽略客户端伪造的 `actor` 字段，仅采信服务端会话身份；`production` 模式首次启动禁止使用硬编码弱口令（必须配置 `HMI_ADMIN_PASSWORD` 或启动时打印一次性高熵随机口令）。

### 3.6 右侧内嵌 AI 对话侧栏与受控共编（AC-AI）
- **AC-AI-1**：`GET /api/ai/config` 对 `apiKey` 严格脱敏，明文密钥仅存于 `.hmi-runtime/ai-config.json`；`PUT /api/ai/config` 校验 `baseUrl` 仅允许 `http://`/`https://`，留空 `apiKey` 时保留原密钥；`POST /api/ai/test` 可校验模型连通性。
- **AC-AI-2**：`HMI_MODE == "production"` 时所有 `/api/ai/*` 返回 `403`；`dev` 模式仅 `engineer`/`admin` 可用；Agent 工具白名单中**不存在任何控制写点、仿真写点或自动写盘工具**；工具循环存在步数上限（默认 8 步）与超时保护。
- **AC-AI-3**：用户通过右侧 AI 侧栏提出建图/调整请求后，后端代理调用 OpenAI 兼容 `/chat/completions`（含 tool calling），执行白名单工具并经 `Hmi.Core.ProjectValidator` 校验，返回消息、工具调用轨迹与结构化 Diff 提案（节点增删改、连线增删改或点表增删改 + 诊断列表）。
- **AC-AI-4**：前端 Diff 预览卡在存在校验 `error` 时禁用应用；`0 error` 时点击「应用到画布」以单个 X6 事务写入编辑器草稿，按一次 `Ctrl+Z` 可完整撤销，不直接绕过保存流程覆写磁盘；点表提案点击「应用到点表」走 `PUT /api/tags` 乐观锁保存并热重载。

---

## 4. 非功能与红线约束

- **离线运行**：前端零外链 CDN、零在线字体、零在线音频；ECharts 随 Vite 打包离线可用。
- **闭源与合规**：新增依赖仅限宽松非传染许可（MIT / Apache-2.0 / BSD / ISC），严禁 GPL/AGPL/LGPL。
- **只读历史样本保护**：严禁修改、删除或原地复用 `东方电气上位机_200423/`、`界面截图/` 及对应 `.rar` 归档。
- **向后兼容**：Phase 1 既有画面 JSON、点表 JSON、控件清单、`?mode=embed&readonly=1` 及全部 `hmi check` / `hmi refs` 能力保持 100% 兼容。
