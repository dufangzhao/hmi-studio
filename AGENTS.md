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
- **主入口总指挥边界**：总指挥（`antigravity*` 多账号实例池 / `gemini-4-neon`）是唯一用户接口，负责需求对齐、Trellis 规划（`prd.md` / `design.md` / `implement.md`）、拆包定级、波次派单、验收把关与汇总；原则上不直接编写大段业务代码、样式或构建脚本，仅允许不拆包直办 1–3 处单点文案、断链、明显小修或极小审查微调（不涉跨层与架构改动）。
- **默认分工映射**：
  - **核心编码与独立验收官**：`codex / gpt-6.3-astra`（`reasoningEffort`: `medium`–`max`，非明确要求不用 `ultra` 或 `persistent`）——负责底层控件契约与 Schema 引擎、拓扑着色、协议采集与写控制网关、历史/审计/报警引擎、安全边界及独立只读 Gate 审查。
  - **执行主力与常规前端/UI**：`dsh / ["magpie","group/deepseek-v4.1-flash"]`（`reasoning_effort`: `high`–`max`，默认 `xhigh`）——负责清晰拆解后的执行型任务、既有设计体系下的常规画面/控件/表单/Faceplate 落地、单测补齐、文档同步与经授权的收口提交。
  - **复杂设计子智能体**：`antigravity*`（多账号实例池）`/ gemini-4-neon`（`thought_level`: `high`–`xhigh`）——负责 0→1 视觉方向、主题换肤体系、画布交互范式与大型架构调研。
- **协同红线**：
  - 每线程首次派单前必调 `orchestrator_capabilities` 核验 Provider、模型与强度枚举。`antigravity` 存在多个代表不同账号的提供商实例（如 `antigravity`、`antigravity_2`、`antigravity_3`、`antigravity_4` 等，以实时返回为准），需要时均可使用；若某实例出现额度不足、限流或账号暂时不可用等报错，直接切换至另一可用的 Antigravity 实例重试同一模型与强度档位（属同模型切号，不视为换模型）。仅当全部可用实例均失败或指定模型/强度不可用时，立即告知用户等待确认，严禁静默降级或跨 Provider 顶替。
  - 子任务严禁递归派生子 Agent、严禁越界修改授权目录外文件、严禁原地修改只读历史样本（`东方电气上位机_200423/`、`界面截图/` 及对应 `.rar`）、未获派单明确授权严禁 `git commit` / `git push`、严禁伪造或混报门禁结果。
  - 涉及后台逻辑与数据库（历史时序/只增审计/常驻报警）、协议采集与写控制网关、底层控件契约与跨层 Schema、电气拓扑着色/核心状态机、权限与安全联锁边界，或由 DSH 完成的中大型功能改动，必须经独立只读 Codex Gate 审查并获得首行 `APPROVE` 后方可进入下一波次。
  - Windows / ACP fallback 派单统一经 `py -3 ./.trellis/scripts/delegate_task.py <payload.json>`（Linux/macOS 用 `python3`）转发，避免终端编码破坏中文。

## HMI 工作区现状与基线

- **只读历史参考**：`东方电气上位机_200423/`（12MW 海上风电机组型式试验站 FameView 工程）与 `界面截图/` 仅作只读需求参考，如需抽取点表或复用素材须在副本/独立输出目录进行。
- **架构与 Git 状态**：项目当前处于架构调研与方案讨论阶段；已初始化 Git 仓库（默认分支 `main`）并建立治理基线提交，历史样本目录与 `.rar` 归档已加入 `.gitignore`（保留在本地只读参考）。技术栈与目录结构拍板后，需同步回填 `.trellis/spec/shared/multi-agent-workflow.md` 第四节及各层 Spec 索引。

