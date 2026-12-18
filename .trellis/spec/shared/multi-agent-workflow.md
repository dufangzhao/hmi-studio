# 多智能体协同开发规范（T3 Code 多 Provider 编排 + Trellis 治理）

> 本文档是本 HMI 仓库多智能体协同开发的**唯一权威规范**（一处维护、多处引用），复刻自 `internal-knowledge-platform` 协同协议并按 HMI 项目特点适配。所有参与开发、设计、审查与收口的 Agent 动手前均须阅读本文档及改动所属层的 `.trellis/spec/<layer>/index.md`。
> 协作风格与工程尺度同时遵循本项目共同约定：[需求导向、适度工程、精炼表达](../guides/index.md#共同约定需求导向适度工程精炼表达)。
>
> **项目基线（2026-12-10）**：Phase 1 画布底座与 Phase 2 SQLite、鉴权和 AI 共编均已通过对应独立门禁。业务路径、分层规范和验收命令见[第四节](#四本项目目录边界规范索引与实测门禁)。

---

## 一、角色与模型分工

> 2026-12-17 用户最新指定。Neon 默认 Extra High，DeepSeek 默认 Max，Astra 默认 XHigh 或 Max。保留按专长分工与节省 GPT 额度的原则。历史记录如实保留，后续新任务遵循本节。用户对单项任务的明确要求优先。

| 角色 | 优先选择 | 主要职责 | 交接条件 |
|---|---|---|---|
| 主会话 | 当前主会话。新规划优先 Gemini | 唯一用户接口。明确需求、撰写计划、拆分任务、协调接口、核实验收和记录进度。可直接做 1–3 处小修、文案和规范同步。 | 较大实现按文件分开。统筹角色不要求重开会话或重复派单。 |
| 文案、知识调研与前端 | `antigravity* / gemini-4-neon` | 中文指引、交互流程、布局、主题、常规前端组件和视觉检查。调研时给出厂商原文或可靠资料链接，说明适用版本与未验证部分。 | 使用已约定的接口。复杂合并、异步竞争、存储和权限判断交给 GPT。 |
| 确定性执行 | `dsh / ["magpie","group/deepseek-v4.1-flash"]` | 按现成方案改字段、表单或样式，补已定义的测试、夹具和指南，执行校验脚本和清单核对。经明确授权可执行限定文件的提交与归档。 | 要给输入、期望输出、允许修改的文件和测试命令。发现需求冲突或需要更改契约时先回报。 |
| 核心编码与关键验收 | `codex / gpt-6.3-astra` | 协议、数据解析、跨层契约、拓扑、复杂画布操作与撤销、并发、存储、联锁与读写权限。负责必要的独立代码审查。 | 聚焦高难度部分。只读审查禁止改码，执行者不能审查自己的实现。 |

### 模型可用性红线

1. **线程首派必验**：每个新线程首次派单前必须调用一次 `orchestrator_capabilities`，核验目标 Provider 实例的 `canRunChildTask` / `canRunCrossProviderChildTask`、模型 ID 及 `options` 枚举是否真实可用（仅在报错或用户指定更换 Provider 时复查）。
2. **Antigravity 多账号实例池按需使用与切号容错**：本机 T3 Code 中存在多个 `driverKind: "antigravity"` 的提供商实例，分别对应不同账号（以 `orchestrator_capabilities` 实时返回为准，当前包含 `antigravity`、`antigravity_2`、`antigravity_3`、`antigravity_4` 及支持 `gemini-4-neon` 的 `antigravity-gemini-web`）。需要时均可使用（含并发分摊）；若某实例返回**额度不足、配额耗尽、限流或账号暂时不可用**等报错，**应直接切换到另一个可用的 Antigravity 实例，沿用同一模型与强度档位重试**（同模型切号，不视为违规换模型；优先在标准 `antigravity` / `antigravity_2` / `antigravity_3` / `antigravity_4` 间轮换，按需也可使用支持目标模型的其他 Antigravity 实例）。仅当所有可用 Antigravity 实例均不可用或全部配额耗尽时，才立即停工告知用户等待确认。
3. **禁止静默替换模型或跨 Provider 顶替**：除上述 Antigravity 同模型多账号实例轮换外，若指定 Provider、模型（如 `codex / gpt-6.3-astra`）或强度枚举不可用，**立即告知用户等待确认**，绝不静默降级、替换模型、跨 Provider 顶替或退回原生工具/CLI 凑数。
4. **显式传入项目档位**。每次派单填写 `target.options`。先确认当前实例确实支持下表的参数，不能省略后交由工具选择。Neon 的 Extra High 在 T3 中写作 `xhigh`。

| 模型与提供商 | 默认派单参数 | 工作范围 |
|---|---|---|
| Neon · `antigravity*` | `{"thought_level":"xhigh"}` | 规划、调研、文案、界面和视觉复核 |
| DeepSeek · `dsh` | `{"reasoning_effort":"max"}` | 可按清单验证的工作 |
| Astra · `codex` | `{"reasoningEffort":"xhigh"}` 或 `{"reasoningEffort":"max"}` | 复杂逻辑、疑难故障与独立复核 |

---

## 二、按任务内容和风险选择负责人

| 级别 | 典型任务 | 建议分工 |
|---|---|---|
| L1 轻量 | 短文案、断链、固定样本 | 主会话直接做小修。需要独立派发时用 Neon xhigh 或 DeepSeek max |
| L2 标准 | 布局、表单、现有模块的明确改动和用例 | Neon xhigh 负责用户体验，DeepSeek max 负责确定性执行 |
| L3 复杂 | 源码解析、跨层数据约定、批量编辑与撤销 | Astra xhigh 负责核心代码，Neon xhigh 负责界面，DeepSeek max 负责已定义的实现与验证 |
| L4 高风险 | 写控制、权限联锁、复杂并发、数据完整性 | 核心攻坚使用 Astra max。独立复核按风险用 Astra xhigh 或 max。其他模型仅承担已拆出的非核心部分 |

### 节约额度与验收

1. 分派前写明这项工作需要的判断、允许的文件和可核验结果。优先一人完成一个明确目标。能直接执行的命令由主会话或 DeepSeek 运行。不要让多个模型重复读取整个工程、重复跑全套测试或同时改同一文件。
2. Astra 用 xhigh 处理常规核心编码与独立复核。复杂度特别高、关键数据一致性、现场写入保护或疑难攻坚时可直接选择 max。按实际风险分派，不要求先耗费一次低档重试。未经用户明确指定，不用 ultra 或 persistent。
3. 减少 GPT 的非必要派单。相关关键范围可合并独立核验，已有结果注明来源，问题修正后只查相关功能。保持第三节要求的独立验收，不因档位变化取消验证。
4. **典型拆分**。TwinCAT 导入由 Gemini 负责变量树和差异展示，GPT 实现解析、重绑与草稿保护，DeepSeek 按约定补样例、重复导入测试和使用说明。画布编辑由 Gemini 设计按钮及说明，GPT 负责多选、连线和撤销，DeepSeek 验证快捷键与已有控件。纯前端审美问题由 Gemini 主导。
5. 失败先区分环境和实现问题。限流或工具故障按第一节处理。不得把提供商不可用作为增加 GPT 开销的理由。历史任务中曾指定的特殊分工或高强度不自动套用到新任务。

---

## 三、标准四阶段协同闭环（Wave / WP / Gate）

### Phase 1 · 需求对齐与 Trellis 规划（总指挥）

1. **先确认再建任务**：先与用户对齐需求并获得创建许可，再运行 Trellis 任务创建命令：
   - Windows：`py -3 ./.trellis/scripts/task.py create "<title>" --slug <name>`
   - Linux/macOS：`python3 ./.trellis/scripts/task.py create "<title>" --slug <name>`
2. **完备任务文档**：
   - 轻量任务至少产出可验收的 `prd.md`。
   - 中大型或跨层任务必须补齐 `design.md`（边界、契约、数据流、取舍与回滚形态）和 `implement.md`（执行编排）。
   - `implement.md` 按 **Wave（波次）→ WP（目录严格互斥工作包）→ Gate（独立只读 Codex 审查门禁）** 组织，逐包写明：
     - 复杂度级别（L1–L4）
     - 承担角色 / Provider / Model / 强度档位
     - 独占目录（允许列表与禁止越界范围）
     - 核心交付项（可勾选）
     - 必跑验证门禁命令
3. **决策落盘与启动**：所有用户拍板的决策必须写入 `prd.md` / `design.md` / `implement.md`，不依赖聊天记忆。评审确认后运行 `task.py start <task-dir>` 进入执行期。

### Phase 2 · 波次派单与并行隔离（总指挥）

1. **隔离策略**：
   - **目录严格互斥的 WP**：使用 `isolation: "shared"` 并行派发，**单批并发不超过 3 个**。
   - **可能触碰重叠文件或高风险探索**：使用 `isolation: "worktree"` 隔离执行（**前提：工作区已初始化 Git 并有基线提交**）。注意未提交的 `.trellis/tasks/` 规划文档不会随 `HEAD` 进入 worktree，派发前应先提交规划文档，或在派单文本中完整写入必要需求与契约；验收通过后再合入主分支。
2. **异步不轮询**：
   - 使用 `delegate_task`（`mode: "async"`）派发。
   - 派发后**不轮询**（不反复调 `task_status`、不 `sleep`、不设定时查状态），由完成通知自动唤醒。
   - 不再需要或待替换的子任务，使用 `task_cancel` 清理，**严禁对 `childThreadId` 调用 `t3_thread_interrupt`**。
3. **跨平台 / Windows 派单薄封装**：
   - 当 `delegate_task` 未直接暴露为 MCP 工具、但存在 `T3_ACP_MCP_CALL`（Windows）或 `T3_ACP_MCP_NODE`（Linux/macOS）环境变量时，统一通过仓库内脚本转发，**禁止在 PowerShell 中裸拼含中文的 JSON 字符串**：
     ```powershell
     # Windows（读取 UTF-8 文件或从 stdin 传 "-"）
     py -3 ./.trellis/scripts/delegate_task.py <payload.json>
     ```
     ```bash
     # Linux / macOS
     python3 ./.trellis/scripts/delegate_task.py <payload.json>
     ```
   - `payload.json` 最小结构示例（`role` 允许枚举：`implementation` | `research` | `review` | `design` | `test` | `general`）：
     ```json
     {
       "task": "Active task: .trellis/tasks/<task-dir>/\n...",
       "target": {
         "providerInstanceId": "codex",
         "model": "gpt-6.3-astra",
         "options": { "reasoningEffort": "xhigh" }
       },
       "mode": "async",
       "isolation": "shared",
       "role": "implementation",
       "clientRequestId": "wp-1a-20261208-01"
     }
     ```
     （只读审查任务将 `role` 设为 `"review"`；`dsh` 的 `model` 填字符串 `"[\"magpie\",\"group/deepseek-v4.1-flash\"]"`，`options` 填 `{"reasoning_effort": "max"}`；`antigravity` 的 `providerInstanceId` 可选任一可用实例如 `"antigravity"` / `"antigravity_2"` / `"antigravity_3"` / `"antigravity_4"`，`options` 填 `{"thought_level": "xhigh"}`，遇额度报错则换其他可用实例。）

### Phase 3 · 分级独立验收（Gate）与修复闭环

1. **强制触发独立审查**：
   - 凡涉及**后台核心逻辑与数据库**（历史时序存储、只增不改操作审计、常驻安全报警引擎、Schema 迁移）、**工业协议采集与写控制网关**、**跨层契约**（底层控件契约 Schema、画布 JSON 协议、前后端 API/WebSocket 协议）、**电气拓扑着色与核心状态机**、**权限/安全与联锁边界**，或由 **Gemini 或 DeepSeek 完成的中大型功能改动**，**必须**新起一个全新上下文的**只读 Codex 审查任务**（`role: "review"`，严禁改码）。
   - 即使实现者本身是 Codex，也必须另起新的只读审查任务，**线程内自审不算**。
   - 纯文档、1–3 处极小单点修改由总指挥自验。
2. **只读审查输出契约**：
   - **首行**必须单独写 **`APPROVE`** 或 **`REQUEST_CHANGES`**。
   - 紧随其后给出：验收核对表、P0 / P1 / P2 缺陷清单（必须附精确 `文件:行号`）、实测门禁表，并确认审查全程未修改工作区文件（Git 初始化后附 `git status` 未改码确认）。
3. **修复与复核闭环**：
   - 收到 `REQUEST_CHANGES` 后，总指挥先按 [AI 交叉审查验证规则](../guides/index.md#when-verifying-ai-cross-review-results) 逐项核实缺陷真实性。
   - 极小单点微调（1–3 处且不涉跨层）可由总指挥直接修复；其余缺陷按目录互斥拆为 `WP-R*-FixA/B/...`，**新起 `delegate_task`** 修复（不复用旧线程追问、不在旧上下文叠补丁）。
   - 修复完成后另起新的只读复核 Gate（如 `Gate R1-R2`），拿到 **`APPROVE`** 后才解锁下一 Wave。
4. **真实入口验收**：
   - 涉及用户可见行为的改动（如画布渲染、AI 生成 JSON 热重载预览、编辑态手动微调写回、报警弹窗与声音、历史趋势曲线、审计查询），交付前必须从用户实际入口走查确认；涉及容器/服务部署的，须验证实际运行服务与新产物生效。构建通过或进程存活不等于验收通过。
   - 严格区分「源码单测 / 仿真数据源验证 / 真实工业设备或网关联调」，未执行层级一律标注「待验收」，严禁混报。

### Phase 4 · 分批提交、Trellis 归档与收口

> **仓库基线说明**：默认分支 `main` 已建立治理基线提交，可正常使用 `isolation: "worktree"` 与 Trellis `session_auto_commit`；仓库 `.gitignore` 已默认忽略 `/东方电气上位机_200423.rar`、`/界面截图.rar`、`/东方电气上位机_200423/` 与 `/界面截图/`（仅留本地磁盘作只读参考）。

1. **一次性确认提交计划**：汇总本轮已验证改动与未识别的脏文件（不得静默纳入无关文件），按模块列出分批提交清单，一次性交用户确认（或遵循已记录的任务预授权）。
2. **提交规范**：
   - 遵循 Conventional Commits 风格（如 `feat(scope): ...`、`fix(scope): ...`、`test(scope): ...`、`docs(scope): ...`、`chore(scope): ...`）。
   - 按模块清晰分批，**禁止 `git commit --amend`**，不夹带无关文件，**不自动 `git push`**（须用户单独确认）。
3. **三段式落盘顺序**：
   1. 工作代码与 Spec 更新分批提交
   2. 归档任务：`py -3 ./.trellis/scripts/task.py archive <task-name>`（Linux/macOS 用 `python3`）
   3. 记录会话：`py -3 ./.trellis/scripts/add_session.py --title "<title>" --commit "<hash>" --summary "<summary>"`
4. **`session_auto_commit` 显式授权提醒**：
   - 本项目 `.trellis/config.yaml` 未覆盖 `session_auto_commit`，默认值为 **`true`**（Git 仓库下 `task.py archive` 与 `add_session.py` 会自动执行本地 commit）。
   - 若授权 **DSH** 执行 Phase 4，必须在派单的「交付清单」和「约束红线」中**明确授权工作代码提交以及这两笔 Trellis 自动提交**（仍禁止 `git push`）。

---

## 四、本项目目录边界、规范索引与实测门禁

### 1. 当前已存在目录与资产

| 目录 / 文件 | 定位 | 必读规范入口 | 关键不可协商约束 |
|---|---|---|---|
| `东方电气上位机_200423/`<br>`东方电气上位机_200423.rar` | 历史 FameView 参考工程（12MW 海上风电机组型式试验站控制系统） | —（只读历史样本） | **严禁原地修改、删除或覆盖**；解析脚本/点表提取/素材复用必须在副本或独立输出目录操作 |
| `界面截图/`<br>`界面截图.rar` | 历史上位机参考截图（8 张） | —（只读历史样本） | **严禁原地修改或覆盖** |
| `.trellis/`、`AGENTS.md` | Trellis 工作流、协同规范、分层 Spec、任务与派单脚本 | `.trellis/workflow.md`<br>`.trellis/spec/shared/index.md` | 勿编辑 `AGENTS.md` 中 `TRELLIS:START..END` 托管块 |
| `.codex/`、`.agents/` | Trellis 生成的 Codex 配置/Hook 与通用 Skills | `.trellis/workflow.md` | 保留 `[agents] max_depth = 1` 防止原生递归派生；勿在此硬编码过时 `model` 覆盖 T3 派单 |

### 2. Phase 1–2 业务目录与职责

| 仓库路径 | 职责范围 | Spec 入口 | 落地波次 |
|---|---|---|---|
| `schemas/` | 工程、点表、画面与控件清单 JSON Schema，供前后端及 CLI 对齐 | [共享规范](./index.md) | Wave 0 已建四份 Schema，控件 bundle 由 Wave 2 生成 |
| `backend/` | C# / ASP.NET Core `.NET 10` 服务、CLI、拓扑、仿真、受控写入、SQLite WAL 历史与只增审计、常驻报警、RBAC | [后端规范](../backend/index.md) | Phase 1 提供服务底座，Phase 2 落地数据库、报警与鉴权 |
| `backend/Hmi.Ai/` | OpenAI 兼容代理和配置，依赖 `Hmi.Core`，提供查询、校验和提案工具 | [后端规范](../backend/index.md#phase-2-storage-authorization-and-authoring) | Phase 2 Wave 2 |
| `frontend/` | React / TypeScript / Vite 与 AntV X6 v3，提供画布编辑、控件与 Faceplate、趋势、报警、审计和 AI 共编 | [前端规范](../frontend/index.md) | Phase 1 落地画布与控件，Phase 2 Wave 2–3 接入运行面板和 AI |
| `projects/` | `dec-12mw-demo` 的工程、点表、画面与独立设备图资产。AI 与浏览器共编同一份工程文件 | [共享规范](./index.md) | Wave 2 建立 |
| `docs/` | 由控件清单生成的 `widget-reference.md` | [共享规范](./index.md) | Wave 2 建立 |
| `skills/` | 外部 Agent 的 `hmi-authoring` Skill，按 Schema 和 CLI 校验工程 | [共享规范](./index.md) | Wave 2 建立 |

后端是控制指令和联锁检查的统一入口。运行态禁止 AI 绕过受控接口直写设备。历史样本的点表抽取和素材复用应在独立副本中完成。

### 3. 验证门禁命令（区分 Windows PowerShell / Linux）

- Python 命令前缀：Windows 使用 `py -3`，Linux / macOS / CI 使用 `python3`。
- Windows PowerShell 5.1 **不支持 `&&` / `||` 命令链**，多命令串联统一用 `;` 并检查 `$LASTEXITCODE` 或 `$?`。

#### 当前阶段可用检查命令

```powershell
# 1. 校验派单脚本语法与 CLI 入口（Windows）
py -3 -m py_compile ./.trellis/scripts/delegate_task.py
py -3 ./.trellis/scripts/delegate_task.py --help

# 2. 查看 Trellis 任务列表与当前上下文（Windows）
py -3 ./.trellis/scripts/task.py list
```

```bash
# Linux / macOS
python3 -m py_compile ./.trellis/scripts/delegate_task.py
python3 ./.trellis/scripts/delegate_task.py --help
python3 ./.trellis/scripts/task.py list
```

#### Wave 0 · Schema

在仓库根目录运行。若本机已装 `jsonschema`，再执行 Draft 2020-12 meta-schema 校验。

```powershell
py -3 -c "import json,glob; files=sorted(glob.glob('schemas/*.schema.json')); assert len(files)==4, files; [json.load(open(f,encoding='utf-8')) for f in files]; print('SCHEMAS_OK', files)"
py -3 -c "import json,glob; from jsonschema import Draft202012Validator; [Draft202012Validator.check_schema(json.load(open(f,encoding='utf-8'))) for f in sorted(glob.glob('schemas/*.schema.json'))]"
```

```bash
python3 -c "import json,glob; files=sorted(glob.glob('schemas/*.schema.json')); assert len(files)==4, files; [json.load(open(f,encoding='utf-8')) for f in files]; print('SCHEMAS_OK', files)"
python3 -c "import json,glob; from jsonschema import Draft202012Validator; [Draft202012Validator.check_schema(json.load(open(f,encoding='utf-8'))) for f in sorted(glob.glob('schemas/*.schema.json'))]"
```

#### Phase 1–2 业务门禁

Microsoft PowerShell 5.1 与 Linux 均从仓库根目录逐条执行构建、测试及示例工程校验。需要核对点位引用时使用最后一条。

```text
dotnet build backend/HmiPlatform.sln -c Release --nologo
dotnet test backend/HmiPlatform.sln -c Release --nologo
pnpm --dir frontend exec tsc --noEmit
pnpm --dir frontend test -- --run
pnpm --dir frontend build
node frontend/scripts/gen-widget-ref.mjs --check
dotnet run --project backend/Hmi.Cli -- check projects/dec-12mw-demo --manifests schemas/widget-manifests.bundle.json
dotnet run --project backend/Hmi.Cli -- refs projects/dec-12mw-demo 3AH.1QF.status
```

Phase 1 的实际入口验收使用示例工程和模拟数据，经浏览器验证热重载、编辑写回与冲突、拓扑着色及受控操作。业务命令与仿真联调在对应波次验收，现场设备门禁随真实协议驱动交付。

Phase 2 独立终验使用隔离工程、真实 `Hmi.Server`、SQLite WAL、无头 Chromium 和本地 OpenAI 兼容桩。走查 RBAC、只增审计、报警确认与重启恢复、离线趋势、AI 提案版本、单次撤销、保存审计、账号切换和生产模式限制。保留工作区与历史样本哈希，并在报告中标明模拟器、模型桩和现场联调的覆盖范围。

### 4. Phase 3 执行记录（2026-12-12）

用户在本阶段授权 GPT 接替 Gemini 分发任务。主要实现由 `dsh / ["magpie","group/deepseek-v4.1-flash"]` 执行，强度为 `xhigh`。主线程负责小修、本地分批提交、归档和预览。

`codex / gpt-6.2-sol`（历史执行时所用模型；当前规范已统一升级为 `codex / gpt-6.3-astra`）独立复审通过了控件库（`G-P3-3-R4`）和方案 D（`G-P3-D3-R2`）。主线程实测 41 个文件、582 项前端测试通过。最后一次复审独立运行了 87 项定向测试，核对了 32 个控件的清单。隔离浏览器连接本地模拟器和模型桩，在模型设置窗口打开期间误发聊天 0 次。真实 PLC 与外部模型联调留待后续。

---

## 五、标准化派单契约（6 要素，缺一不派）

T3 子任务没有原生 hook 上下文注入，**派单本身就是其全部上下文**。每次通过 `delegate_task` 派单必须完整包含以下 6 要素：

```text
Active task: .trellis/tasks/<任务目录>/

① 任务锚点
   Trellis: .trellis/tasks/<任务目录>/prd.md、design.md、implement.md（及关键设计稿/研究文档路径）
   Spec: .trellis/spec/shared/multi-agent-workflow.md，以及改动所在层的 .trellis/spec/<frontend|backend|shared>/index.md 与对应专题规范
② 严格目录所有权
   允许: <精确目录或文件列表>
   禁止: <其余全部；含他人 WP 目录、未授权的锁文件或配置、以及只读历史样本 东方电气上位机_200423/ 与 界面截图/ 及对应 .rar>
③ 可勾选交付清单
   - [ ] <具体、可验证的产物、行为与边界条件>
④ 约束红线
   不递归派生子 Agent；不修改授权目录外文件；严禁原地修改历史 FameView 工程与截图样本；严禁在运行态绕过受控接口与联锁校验直连 PLC/设备写控制；未经本派单明确授权不得 git commit / git push（若为 Phase 4 收口派单须显式说明是否涵盖 task.py archive 与 add_session.py 的自动提交）；不伪造门禁结果（未实测标「待验收」并说明原因，区分单测/仿真/实机层级）；遇需求矛盾或必须越界时立即停工回报。
⑤ 必跑验证门禁
   - <精确到本项目对应模块的 lint / typecheck / schema check / test / build 命令及 Windows PowerShell 5.1 / Linux 注意事项>
⑥ 统一回报格式
   改动摘要（文件与原因） + 实测门禁表（命令 | 层级 | 结果 | 说明） + 下游交接点（契约变化/待验收项）
   （只读审查任务首行固定写 APPROVE 或 REQUEST_CHANGES，并附验收核对表、P0/P1/P2 缺陷清单[文件:行号]、实测门禁表及工作区未改码确认）
```
