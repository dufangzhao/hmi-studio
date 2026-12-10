# Phase 1 实施编排计划（`implement.md`）

> 任务目录：`.trellis/tasks/12-08-ai-hmi-phase1/`  
> 遵循规范：[`.trellis/spec/shared/multi-agent-workflow.md`](../../spec/shared/multi-agent-workflow.md)  
> 启动前提：**须经用户审阅 `prd.md` / `design.md` / `implement.md` 批准后**，执行 `py -3 ./.trellis/scripts/task.py start 12-08-ai-hmi-phase1` 进入 Phase 2。  
> 派单前提：进入 Phase 2 首次派单前，总指挥**必须**调用一次 `orchestrator_capabilities` 核验 `codex`、`dsh`、`antigravity` 可用性及参数枚举；若不可用立即向用户汇报，严禁静默降级或替换。

---

## 角色与模型速查

| 缩写 | Provider | Model | `target.options` 键名 |
| :--- | :--- | :--- | :--- |
| **Codex** | `codex` | `gpt-6.2-sol` | `{"reasoningEffort": "<medium\|high\|xhigh\|max>"}` |
| **DSH** | `dsh` | `["magpie","group/deepseek-v4.1-flash"]` | `{"reasoning_effort": "<high\|xhigh\|max>"}` |
| **AGY** | `antigravity` | `gemini-4-neon` | `{"thought_level": "<medium\|high\|xhigh>"}` |

> **Shell 提示**：本机为 Windows PowerShell 5.1，**不支持 `&&` / `||`**，多命令串联统一用 `;` 并检查 `$LASTEXITCODE`。Python 统一用 `py -3`（Linux/CI 用 `python3`）。Windows ACP fallback 派单统一走 `py -3 ./.trellis/scripts/delegate_task.py <payload.json>`。

---

## Wave 0 · 跨层契约与 0→1 视觉基线（并行 × 2）

### `WP-0A`：共享 JSON Schema 与 Spec 基线回填
- **级别**：`L3`（跨层契约）
- **承担角色**：`Codex`（`reasoningEffort: "high"`，隔离：`shared`）
- **独占目录**：
  - 允许：`schemas/project.schema.json`、`schemas/tags.schema.json`、`schemas/screen.schema.json`、`schemas/widget-manifest.schema.json`、`.gitignore`、`.trellis/spec/shared/multi-agent-workflow.md`（仅第四节回填）、`.trellis/spec/shared/index.md`
  - 禁止：其余全部（含 `backend/`、`frontend/`、`projects/`、`东方电气上位机_200423/`、`界面截图/`）
- **交付清单**：
  - [ ] 按 `design.md` 第 3 节编写 4 份 JSON Schema（Draft 2020-12），包含完整字段枚举、必填约束与中文/英文 description。
  - [ ] 更新 `.gitignore` 忽略 `backend/**/bin/`、`backend/**/obj/`、`backend/Hmi.Server/wwwroot/`、`frontend/node_modules/`、`frontend/dist/`、运行期审计 JSONL 目录（保留历史样本忽略规则）。
  - [ ] 回填 `.trellis/spec/shared/multi-agent-workflow.md` 第四节真实目录与门禁命令，同步 `.trellis/spec/shared/index.md`。
- **必跑验证门禁**：
  ```powershell
  py -3 -c "import json,glob; [json.load(open(f,encoding='utf-8')) for f in glob.glob('schemas/*.json')]; print('OK')"
  ```

### `WP-0B`：0→1 工业 HMI 视觉与交互规范
- **级别**：`L2`（0→1 视觉方向与换肤 Token）
- **承担角色**：`AGY`（`thought_level: "high"`，隔离：`shared`，`role: "design"`）
- **独占目录**：
  - 允许：`.trellis/tasks/12-08-ai-hmi-phase1/ui-spec.md`
  - 禁止：其余全部代码、Schema 与历史只读样本（可只读查看 `界面截图/`）
- **交付清单**：
  - [ ] 定义 `engineering-light`（贴合 CMIE 浅蓝工程风且现代克制）与 `control-dark`（低疲劳暗色中控风）完整 CSS Token 色值表（含带电红/失电灰/未知琥珀虚线/联锁禁止红底/告警高亮的对比度校核）。
  - [ ] 规范 9 个 Phase 1 核心控件的尺寸比例、描边粗细、端口锚点与状态态视觉（开/合/未知/断线 `----`）。
  - [ ] 规范运行态 vs 编辑态 chrome 布局、开关二次确认 Faceplate、`?mode=embed` 布局、版本冲突提示条与模拟器抽屉交互。
- **必跑验证门禁**：总指挥人工核对 Token 名与 `design.md` 第 4.4 节完全一致。

> **Gate G0（总指挥自验）**：确认 4 份 Schema 与 `ui-spec.md` 无字段/Token 命名分歧后解锁 Wave 1。

---

## Wave 1 · 后端内核与前端画布底座（并行 × 2）

### `WP-1A`：C# `.NET 10` 后端、拓扑着色、CLI 与单测
- **级别**：`L3`（核心引擎、拓扑着色、写控制安全边界、文件热监听并发）
- **承担角色**：`Codex`（`reasoningEffort: "xhigh"`，隔离：`shared`）
- **独占目录**：
  - 允许：`backend/**`
  - 禁止：`frontend/**`、`schemas/**`、`projects/**`、`docs/**`、`skills/**`、历史只读样本
- **交付清单**：
  - [ ] 建立 `backend/HmiPlatform.sln` 及 5 个工程：`Hmi.Core`、`Hmi.Runtime`、`Hmi.Storage`、`Hmi.Server`、`Hmi.Cli` + `tests/Hmi.Core.Tests`（`net10.0`）。
  - [ ] `Hmi.Core`：工程/点表/画面/控件 Bundle 模型加载器；两趟端口级 BFS `TopologySolver`（`energized | deenergized | unknown`，支持环网、双电源、母线动态端口、Bad 质量保守处理）；诊断校验器（实现 `HMI001`–`HMI014`）；`TagRefFinder`（反查引用节点与报警）。
  - [ ] `Hmi.Runtime`：`InMemoryTagStore`、`SimulatorDriver`（含 `cmdClose`/`cmdOpen` 联动 `status` 规则）、`CommandGateway`（校验 `ro`、`confirmed`、`interlockTag` 软拦截、写驱动、写 `IAuditSink`）。
  - [ ] `Hmi.Storage`：定义 P2 预留接口（`IHistorianStore`、`IAuditSink`、`IAlarmStore`）+ P1 `JsonlAuditSink`（只追加写本地日志）。
  - [ ] `Hmi.Server`：实现 `design.md` 第 5 节全部 REST API + `/ws` 原生 WebSocket（100ms delta 合并 + `subscribe_screen`）+ `ETag`/`expectedRevision` `409 Conflict` 乐观锁 + 原子写盘 + `FileSystemWatcher` 150ms 防抖与自写哈希防回声 + 坏 JSON 保留上一有效态并广播错误 + `assets/` 路径穿越防护 + `dev`/`production` 模式隔离 + `wwwroot/` 静态托管。
  - [ ] `Hmi.Cli`：`check <projectDir> [--json] [--manifests ...]`（error 返回 `1`）与 `refs <projectDir> <tagId> [--json]`。
  - [ ] `Hmi.Core.Tests`：覆盖拓扑（串并联/环网/反送电/Bad 质量 `unknown`/动态端口）、全部关键诊断码（`HMI001`–`HMI014`）、`CommandGateway`（正常写/联锁拦截/只读拒绝/未确认拒绝/审计落盘）、`PUT` `409` 冲突与路径穿越拦截。
- **必跑验证门禁**：
  ```powershell
  dotnet test backend/HmiPlatform.sln -c Release --nologo
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  ```

### `WP-1B`：前端工程骨架、契约类型、通信层与 AntV X6 v3 画布引擎
- **级别**：`L3`（画布引擎、正交路由、单点替换保留绑定、X6 v3 集成）
- **承担角色**：`Codex`（`reasoningEffort: "xhigh"`，隔离：`shared`）
- **独占目录**：
  - 允许：`frontend/package.json`、`frontend/pnpm-lock.yaml`、`frontend/tsconfig*.json`、`frontend/vite.config.ts`、`frontend/index.html`、`frontend/scripts/gen-widget-ref.mjs`、`frontend/src/main.tsx`、`frontend/src/index.css`、`frontend/src/contracts/**`、`frontend/src/core/**`、`frontend/src/services/**`、`frontend/src/canvas/**`、`frontend/src/vitest/**`
  - 禁止：`frontend/src/widgets/**`（除空占位或类型约定说明）、`frontend/src/faceplates/**`、`frontend/src/editor/**`、`frontend/src/app/**`（仅允许极简占位入口供 build 通过，Wave 2 由 `WP-2B` 接管）、`backend/**`、`schemas/*.schema.json`、`projects/**`、历史只读样本
- **交付清单**：
  - [ ] 初始化 Vite + React + TypeScript 工程，安装 `@antv/x6@^3` 与 `@antv/x6-react-shape@^3`（核验 React `peerDependencies`，不使用已废弃的 `@antv/x6-plugin-*`），零外部 CDN 字体/图标；配置 `vite.config.ts` 开发代理 `/api` 与 `/ws` 到 `Hmi.Server`，构建禁用 sourcemap。
  - [ ] `scripts/gen-widget-ref.mjs`：扫描 `src/widgets/*/manifest.json` 校验基本结构并生成 `docs/widget-reference.md` 与 `schemas/widget-manifests.bundle.json`（含 `--check` 模式供 CI 核对是否过期）。
  - [ ] `src/contracts/`：与 `schemas/*.schema.json` 严格对应的 TS 类型。
  - [ ] `src/core/`：`engineering-light` 与 `control-dark` 主题 CSS Token 注入器（对齐 `ui-spec.md`）；`import.meta.glob` 控件与 Faceplate 自动注册表（缺控件时渲染清晰占位卡片不崩溃）；质量戳格式化（`bad`/`uncertain` 显示 `----`）；单点替换控件纯函数（保留兼容 `tagBindings` / `props` / `edges` 并返回告警清单）。
  - [ ] `src/services/`：REST 客户端（带 `If-Match` / `409 Conflict` 结构化返回）+ WebSocket 客户端（断线自动退避重连、屏幕订阅、实时 Store）。
  - [ ] `src/canvas/`：`HmiCanvas`（AntV X6 v3 封装）：
    - 运行态：禁用拖拽/改线，按 `topology_state` 实时着色边与端口（`energized` 实色、`deenergized` 灰色、`unknown` 琥珀虚线），点击控件触发 `onOpenFaceplate`，支持缩放/平移/自适应 `zoomToFit`。
    - 编辑态：网格吸附、`Snapline` 对齐线、`Selection` 框选、`Transform` 缩放/旋转、`History` 撤销/重做、正交折线路由与拐点编辑（`vertices`）、从 `Graph` 无损导出为 `ScreenJson`、单点替换控件事务化入 Undo 栈。
  - [ ] Vitest 单测：覆盖单点替换控件（绑定/端口兼容与丢弃）、`ScreenJson ↔ X6` 双向序列化往返、`quality` 格式化。
- **必跑验证门禁**：
  ```powershell
  pnpm --dir frontend exec tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm --dir frontend test -- --run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm --dir frontend build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  ```

> **Gate G1（强制 · 独立只读 Codex 审查，L3 `reasoningEffort: "xhigh"`，`role: "review"`）**  
> 新起全新上下文，严禁改码。核查：JSON Schema ↔ C# Model ↔ TS Contract 一致性；`TopologySolver` 环网与 `bad` 质量保守性；`CommandGateway` 联锁拦截与审计边界；`FileSystemWatcher` 防回声与 `409` 乐观锁；`assets/` 路径穿越防护；AntV X6 v3 双向序列化与 Undo 事务完整性。**必须获得首行 `APPROVE` 后方可解锁 Wave 2。**

---

## Wave 2 · 控件库、编辑壳层与示例工程（并行 × 3）

### `WP-2A`：9 个核心控件、开关确认弹窗与文档自动生成
- **级别**：`L2`（既有契约与 `ui-spec.md` 下的标准控件落地）
- **承担角色**：`DSH`（`reasoning_effort: "xhigh"`，隔离：`shared`）
- **独占目录**：
  - 允许：`frontend/src/widgets/**`、`frontend/src/faceplates/**`、`docs/widget-reference.md`、`schemas/widget-manifests.bundle.json`
  - 禁止：`frontend/src/canvas/**`、`frontend/src/editor/**`、`frontend/src/app/**`、`backend/**`、`projects/**`、历史只读样本
- **交付清单**：
  - [ ] 实现 9 个核心控件（各自独立目录 `manifest.json` + `index.tsx`）：
    1. `power-source`（拓扑电源根节点，支持 `sourceWhen`）
    2. `busbar`（动态端口母线，支持横向/纵向与多路馈线等距端口）
    3. `breaker-qf`（断路器 SVG 符号、上下端口分别着色、位号标签、`禁止并网` 联锁徽标）
    4. `disconnector-qs`（隔离开关 SVG 符号）
    5. `contactor-km`（接触器 SVG 符号）
    6. `numeric-box`（遥测数值框：标签/单位/小数位/`----` 断线态/越限样式占位）
    7. `status-led`（遥信状态指示灯：红/绿/灰/琥珀枚举配色）
    8. `equipment-image`（通用实物图容器：加载 `/api/assets/...`，支持相对坐标叠加 LED/数值胶囊/点击热区）
    9. `text-label`（自由文字标注控件，支持字号/对齐/边框/背景）
  - [ ] 实现 `switch-control` Faceplate 弹窗（显示位号、当前状态、联锁禁止状态与原因、合闸/分闸二次确认、调用 `POST /api/commands/write`、展示成功或被联锁拦截反馈）。
  - [ ] 运行 `node frontend/scripts/gen-widget-ref.mjs` 生成 `docs/widget-reference.md` 与 `schemas/widget-manifests.bundle.json`。
- **必跑验证门禁**：
  ```powershell
  node frontend/scripts/gen-widget-ref.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm --dir frontend exec tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  ```

### `WP-2B`：主壳层、编辑态 UI、模拟器抽屉与 Embed 模式
- **级别**：`L2`（既有契约与 `ui-spec.md` 下的前端壳层）
- **承担角色**：`DSH`（`reasoning_effort: "xhigh"`，隔离：`shared`）
- **独占目录**：
  - 允许：`frontend/src/editor/**`、`frontend/src/app/**`
  - 禁止：`frontend/src/widgets/**`、`frontend/src/faceplates/**`、`frontend/src/canvas/**`、`backend/**`、`projects/**`、`docs/**`、`schemas/**`、历史只读样本
- **交付清单**：
  - [ ] 顶部栏：工程标题、画面切换导航、WS 连接状态指示、主题一键切换（`engineering-light` / `control-dark`）、运行态/编辑态切换（`production` 或 `readonly=1` 隐藏编辑入口）。
  - [ ] 编辑态面板：左侧控件库面板（按 `category` 分组，点击/拖拽添加）、顶部工具栏（保存、撤销、重做、网格、适配缩放、删除、添加文字、校验状态徽标）、右侧动态属性检查器（完全由 `manifest.propsSchema` 生成）+ Tag 绑定下拉选择器 + 「替换控件」弹窗。
  - [ ] 冲突与重载提示：外部热重载 Toast；坏 JSON 诊断提示条；`409 Conflict` 顶部条（重新加载 / 强制覆盖）。
  - [ ] 模拟器抽屉（仅 `simulator` 模式显示）：按分组搜索/拨动 bool 开关与联锁点、调整数值、切换 `good`/`bad` 质量戳（测试 `----` 与保守 `unknown` 着色）。
  - [ ] `?mode=embed&screen=<id>&readonly=1&theme=<themeId>` 精简模式 + `window.chrome?.webview?.postMessage` 可选事件通知。
- **必跑验证门禁**：
  ```powershell
  pnpm --dir frontend exec tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  pnpm --dir frontend build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  ```

### `WP-2C`：12MW 风电双示例工程与 AI Authoring Skill
- **级别**：`L2`（声明式工程数据与 Skill 文档）
- **承担角色**：`DSH`（`reasoning_effort: "xhigh"`，隔离：`shared`）
- **独占目录**：
  - 允许：`projects/dec-12mw-demo/**`、`skills/hmi-authoring/SKILL.md`
  - 禁止：`backend/**`、`frontend/**`、`schemas/**`、`docs/**`、**严禁修改** `东方电气上位机_200423/` 与 `界面截图/`
- **交付清单**：
  - [ ] `projects/dec-12mw-demo/assets/`：放入干净的矢量 SVG 设备图（变压器 T01/T02、环网柜 AH02/AH01、变频柜、风电机组）作为 `equipment-image` 演示素材（可参考截图构图重绘轻量 SVG，不原地改动历史目录）。
  - [ ] `projects/dec-12mw-demo/tags.json`：定义主接线与低压 20 路风机全部点位（含 `status`/`cmdClose`/`cmdOpen`/`interlock` 联锁示例、1 个默认 `bad` 质量断线演示点、若干预设 `alarm`/`history` 配置以展示 P2/P3 契约；杜绝旧截图中的 `绕组1温度` 重复与 `50.0 V` 单位笔误）。
  - [ ] `projects/dec-12mw-demo/screens/main-power.json`：复刻一次主接线核心拓扑（1AH–4AH 母线、进线 G5.1QF + 2AH/3AH/4AH 断路器与隔离开关、环网柜 AH02/AH01、T01/T02 实物图叠加温度与瓦斯灯、变频器与绕组温度1–6、`3AH`/`4AH` 联锁 `禁止并网`）。
  - [ ] `projects/dec-12mw-demo/screens/lv-switchgear.json`：复刻 1DB/2DB/3DB 母线及 **20 路同构风机馈线**（`3D.1QF..20QF` + `3D.1KM..20KM`）。
  - [ ] `skills/hmi-authoring/SKILL.md`：外部 Coding Agent 操作手册（新增控件 SOP、修改 `tags.json` / `screens/*.json` 规则、引用 `docs/widget-reference.md`、必跑 `gen-widget-ref.mjs` 与 `hmi check` 闭环、禁止运行态直写 PLC 红线）。
- **必跑验证门禁**：（注：Wave 2 完成后由总指挥立即执行跨包 `hmi check` 与 `WP-2A` 生成的 `bundle.json` 联合校验）
  ```powershell
  py -3 -c "import json,glob; [json.load(open(f,encoding='utf-8')) for f in glob.glob('projects/dec-12mw-demo/**/*.json',recursive=True)]; print('OK')"
  ```

> **Gate G2（强制 · 独立只读 Codex 审查，L3 `reasoningEffort: "xhigh"`，`role: "review"`）**  
> 新起全新上下文，严禁改码。先核验 `hmi check projects/dec-12mw-demo` 零 error、`hmi refs` 正常、`gen-widget-ref.mjs --check` 零漂移、`pnpm build` 与 `dotnet test` 全绿；审查 DSH 产出的 9 个控件、`switch-control` 二次确认与联锁展示、编辑态 UI/冲突处理、`SKILL.md` 准确性、无外部 CDN、以及历史样本未修改。**必须获得首行 `APPROVE` 后方可进入 Wave 3。**

---

## Wave 3 · 真实入口联调验收与收口

### 实测联调清单（区分「单测 / 仿真服务 / 真实 PLC（Phase 3 待验收）」）
- [ ] 启动 `Hmi.Server`（指向 `projects/dec-12mw-demo`）与前端（覆盖开发热更新与静态 `wwwroot/` 托管两种模式）。
- [ ] **拓扑与控制**：`main-power` 与 `lv-switchgear` 正确渲染；点击 `3AH.1QF` 弹出二次确认，分/合闸后下游母线与连线实时变色；拨动联锁点为 `true` 时操作被拦截且 `IAuditSink` JSONL 追加 `blocked_interlock` 记录；切换点位质量为 `bad` 时数值显示 `----`、拓扑呈 `unknown` 态。
- [ ] **人机共编**：外部改磁盘 `main-power.json` 坐标 → 浏览器 < 1s 自动刷新；编辑态拖节点、调大小、改折线拐点、替换单个控件（确认绑定保留）、插文字、撤销/重做、保存写回同一 JSON → `hmi check` 仍返回 `0`。
- [ ] **并发冲突**：编辑态滞后 revision 保存触发 `409` 冲突条，不静默覆盖。
- [ ] **换肤与嵌入**：一键切换 `engineering-light` ↔ `control-dark`；访问 `?mode=embed&screen=main-power&readonly=1` 验证精简只读视图。
- [ ] **负向校验**：临时复制副本验证 `hmi check` 可检出 4 类典型错误并返回退出码 `1`（测试后清理临时副本）。
- [ ] 若发现集成缺陷：1–3 处单点小修由总指挥直改，否则拆 `WP-R*-Fix` 新起 `delegate_task` 修复并走复核 Gate。

### Phase 4 收口（须用户一次性确认提交计划）
1. 回填 `.trellis/spec/frontend/index.md` 与 `.trellis/spec/backend/index.md` 实测约定与门禁。
2. 按模块分批 Conventional Commits（禁止 `git commit --amend`，禁止自动 `git push`）：
   - `chore(schema): add shared HMI JSON schemas and spec baseline`
   - `feat(backend): add .NET 10 HMI core, topology solver, runtime API and CLI`
   - `feat(frontend): add React + AntV X6 v3 co-editing canvas and core engine`
   - `feat(widgets): add Phase 1 widget library, faceplate and generated reference`
   - `feat(demo): add 12MW wind test station sample project and authoring skill`
3. 归档任务并记录会话：`task.py archive 12-08-ai-hmi-phase1` → `add_session.py`。

---

## 回滚点

- **Wave 0 失败/契约调整**：未生成业务代码，直接修订 `schemas/` 与 `design.md`。
- **Wave 1 失败**：按 `backend/` 与 `frontend/` 独立目录回退，互不污染。
- **Wave 2 任一 WP 缺陷**：仅重跑对应互斥目录的 Fix WP，不影响已通过 Gate G1 的底座。
- **Phase 1 交付后若需降级至 `.NET 8`**：修改 `backend/**/*.csproj` `<TargetFramework>` 为 `net8.0` 并重跑 `dotnet test`。
