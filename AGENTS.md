<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->

## 项目共同约定

开发与沟通遵循[需求导向、适度工程、精炼表达](.trellis/spec/guides/index.md#共同约定需求导向适度工程精炼表达)：以需求和实际交付为中心，减少无收益的防御代码与冗长表述，保留必要的安全、历史样本与工业控制保护。

## 多智能体协同开发规范

- **唯一权威规范（动手前必读）**：所有新加入的 Agent 动手前必须先阅读 [`.trellis/spec/shared/multi-agent-workflow.md`](.trellis/spec/shared/multi-agent-workflow.md)，并按改动范围同步阅读 `.trellis/spec/<shared|frontend|backend>/index.md`。
- **主会话负责统筹**。当前主会话是唯一用户接口，负责需求、Trellis 计划、文件分工、验收和汇报。直接处理小修、文案、视觉微调和规范同步。新一轮优先让 Gemini 做规划和界面设计，不强制切换已在工作的主会话。
- **项目派单默认档位**（2026-12-22 用户最新指定：由 Codex 全面接替 DeepSeek 承担编码实现，减少反复核验与返工）。适用于新派任务，按[协作规范第一、二节](.trellis/spec/shared/multi-agent-workflow.md)分工。以项目默认值显式传入参数，不沿用工具、旧模板或历史派单的默认值。
  - **Gemini 4 Neon**（`antigravity* / gemini-4-neon`）默认 **Extra High**（`thought_level: xhigh`），负责规划、文案、资料调研、视觉设计、前端样式/布局方案与实机视觉验收。
  - **GPT-6.3 Astra**（`codex / gpt-6.3-astra`）默认且最高使用 **XHigh**（`reasoningEffort: xhigh`），全面接替原 DeepSeek 角色，统一承担常规及复杂功能编码实现、表单/样本/自动化测试编写、验证收口与必要的独立只读复核。未经用户明确要求不用 `max`、`ultra` 或 `persistent`。
  - **DeepSeek（`dsh`）已退出默认分工**：默认不再向 DeepSeek 派发编码、测试或文档整理任务；仅在用户明确点名要求时启用。
- **协同红线**：
  - 每线程首次派单前必调 `orchestrator_capabilities` 核验 Provider、模型与强度枚举。`antigravity` 存在多个代表不同账号的提供商实例（如 `antigravity`、`antigravity_2`、`antigravity_3`、`antigravity_4` 等，以实时返回为准），需要时均可使用；若某实例出现额度不足、限流或账号暂时不可用等报错，直接切换至另一可用的 Antigravity 实例重试同一模型与强度档位（属同模型切号，不视为换模型）。仅当全部可用实例均失败或指定模型/强度不可用时，立即告知用户等待确认，严禁静默降级或跨 Provider 顶替。
  - 子任务严禁递归派生子 Agent、严禁越界修改授权目录外文件、严禁原地修改只读历史样本（`东方电气上位机_200423/`、`界面截图/` 及对应 `.rar`）、未获派单明确授权严禁 `git commit` / `git push`、严禁伪造或混报门禁结果。
  - 涉及后台逻辑与数据库（历史时序/只增审计/常驻报警）、协议采集与写控制网关、底层控件契约与跨层 Schema、电气拓扑着色/核心状态机、权限与安全联锁边界，或由 Gemini 完成的中大型逻辑改动，必须经独立只读 Codex Gate 审查并获得首行 `APPROVE` 后方可进入下一波次；若审查发现复杂逻辑或并发缺陷，直接交由 Codex 一次性修改收口，避免跨模型多轮拉扯。
  - Windows / ACP fallback 派单统一经 `py -3 ./.trellis/scripts/delegate_task.py <payload.json>`（Linux/macOS 用 `python3`）转发，避免终端编码破坏中文。

## HMI 工作区现状与基线

- **只读历史参考**：`东方电气上位机_200423/`（12MW 海上风电机组型式试验站 FameView 工程）与 `界面截图/` 仅作只读需求参考，如需抽取点表或复用素材须在副本/独立输出目录进行。
- **项目现状**：默认分支为 main。已完成前十一阶段、连接与画布全面交互升级，以及本机真实 TwinCAT 3 / TF6250 受控写入与双侧同步实机验收（生产现场实体 PLC 写入留待现场授权窗口验收）。后续状态请查 Trellis 活跃任务与[开发路线图](.trellis/tasks/12-15-twincat-ads-roadmap/prd.md)。只读历史样本保留在原处，不纳入提交。
