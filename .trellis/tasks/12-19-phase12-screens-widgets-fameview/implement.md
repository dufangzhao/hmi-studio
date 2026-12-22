# Phase 12 · 分波实施与门禁计划（Implement）

> 关联文档：[PRD](prd.md) · [Design](design.md) · [多智能体协同规范](../../spec/shared/multi-agent-workflow.md)
> 注意：本文件为执行蓝图，须待用户明确审阅批准规划后方可运行 `task.py start` 与派单开发。

---

## 1. 模型分工与额度说明

2026-12-22 设备管理与操作方式。后端及保存检查、前端表单与样式分开实现。主会话实现设备关联、画布及操作入口、反馈与条件显示。前后端全量、隔离仿真和独立只读复核后交付。

2026-12-22 第二次试用修订。主会话负责管理窗、数据源、画布、主题、仿真和命令条件。独立分工处理示例、格式、灯阵与报警文案。用空白仿真副本验证，核对旧工程及权限，再进行独立只读复核。

- 用户试用修订。DeepSeek max 按明确规则实现点表多选删除和数据源重建。主会话负责跨层移除第十一项、绑定交互、权限引导与预览、工程导航、仿真与主题检查。独立 Astra xhigh 复核。使用隔离仿真、前后端全量和网页操作验收，保留原用户工程数据。

- 第十项。主会话负责历史读取、接口和时间同步、交互图表、隔离网页组态及验收。DeepSeek max 按明确约定编写纯统计与导出函数和测试。独立 Astra xhigh 只读核查历史数据准确性、范围及隔离。运行前后端全量测试、构建、清单和工程检查。仅用本地模拟值。

遵循 [multi-agent-workflow.md](../../spec/shared/multi-agent-workflow.md) 项目默认档位：
- **Gemini 4 Neon**（`antigravity* / gemini-4-neon`, `{"thought_level":"xhigh"}`）：界面交互、控件视觉、布局、结构化表单与前端常规组件；遇单账号额度受限时按同模型多账号实例池轮换。
- **DeepSeek V4.1 Flash**（`dsh / ["magpie","group/deepseek-v4.1-flash"]`, `{"reasoning_effort":"max"}`）：契约明确后的前后端实现、单元测试、清单/样例工程与校验脚本。
- **GPT-6.3 Astra**（`codex / gpt-6.3-astra`, `{"reasoningEffort":"xhigh"}` / `max`）：高风险后端持久化/安全接口、跨层契约与独立只读 Gate 审查。
  - *注：若启动实施时 `codex` 仍处于账号周期限额（2026-12-19 曾提示恢复时间为 Dec 23），严格按协同红线先向用户汇报并按用户最新指定安排分工与独立只读审查，绝不静默替换。*

---

## 2. 分波执行编排（Wave 0 → Wave 3）

### 用户修订 · 清理和第一项验证

- 第九项 L4。主会话负责跨层字段、服务端命令与联锁检查、面板与快捷操作、导入保护和网页验收。DeepSeek max 限定 tags 下点表编辑表单、草稿与测试。独立 Astra xhigh 只读复核。验证多条件、角色、条件失效、确认期间切换、位置反馈、备用入口、导出导入和只读，运行前后端全量、CLI 及清单检查。使用隔离仿真服务，不操作真实设备。

- 第八项 L3。主会话实现历史查询、按编号确认和审计、趋势时间窗与关联画面定位，负责从空白工程组态及浏览器验证。DeepSeek max 只处理确定的铃铛与嵌入报警表入口、筛选表单和定向测试。独立 Astra xhigh 复核新路径。检查全量前后端、CLI、启动延时、恢复/确认顺序、历史筛选、单项失效、多事件和只读导入。使用隔离仿真服务。

- 第七项 L3。主会话负责只读核对风机原图、点表样本、批量编号和校验逻辑、浏览器组态及交付。DeepSeek max 在 InspectorStructuredProps.tsx 和配套测试内负责确定的按分组填充操作。独立 Astra xhigh 核对编号和独立绑定、质量、撤销及样例。运行前端类型检查、单测和生产构建，核对清单和 CLI，重开与重新导入网页导出包验证。保留默认空白工程。

- 第六项由主会话负责变频器仿真、读写校验和网页验收。DeepSeek max 仅实施已确定的清单、灯阵位选择表单及回归测试。独立 Astra xhigh 只读复核。需验证运行、停机、给定、同时故障、复位、模拟急停、未知质量、只读发布与重新导入。仅操作隔离仿真工程。

- 第五项由主会话核对原图和同期判据、实现状态与质量边界、完成网页组态和整体验证。DeepSeek max 负责明确的只读槽位与清单测试。独立 Astra xhigh 只读核查。按三项边界、跨零、错误单位、数据异常、许可不一致、重新导入检查。只在本机临时仿真副本操作，不启动现场设备。
- 第五项已完成网页仿真验收和第二轮只读复核。小数临界值、超限与未知同时出现的显示已修正。详见[网页验证记录](research/blank-project-verification.md)。

- 第三项修复旧编号误写受保护变量、停用模拟源的指令检查及迟到反馈提示后，独立只读复核通过。第四项只在独立仿真工程中从网页创建，逐台切换验证，单独导出并重新导入。

- 主会话核对并关闭本轮本机预览进程，移除练习工程和生成的预览文件。保留原始资料、与本任务无关的本地修改和已有审计记录。
- 取消工程专属界面分支，切换到空白启动工程。已有导入测试改用独立测试点表。检查默认启动和指定目录两种入口。
- 第一项从变压器温度读数开始。通过网页新建只读仿真变量、放置数值框、绑定并保存，重新打开后依次检查正常值、无效读数和恢复。用例结束不保留运行服务或填好内容的默认画面。不接入现场设备。
- 第二项根据旧主系统变色脚本中 2AH 进线与 3AH、4AH 支路的依赖，用独立空白工程演示最小供电路径。仅使用网页连线和只读模拟反馈。验证两条支路的相互独立、共同失电和未知状态。未采用旧脚本的强制带电假设。
- 本轮完成上述两项，见[空白工程验证记录](research/blank-project-verification.md)。后续逐项调研时，先核对输入信号和原始依据，再决定是否需要扩展平台通用功能。
- 第三项由主会话负责模拟反馈、回执与实时位置的异步判断、仿真验证。DeepSeek max 只调整五个控件清单、属性中文选项及对应测试。独立 Astra xhigh 只读复核新路径。先验证非约定编号无法带动反馈，后验证按绑定、手动反馈、取消和联锁。测试仅操作隔离的空白仿真副本。
- 以本节和最新需求为准。下文原有的复刻目标和预览记录仅供历史查阅。

### Wave 12.1 · 普通用户自主组态

2026-12-20，用户确认由 DeepSeek V4.1 Flash max 接续明确的小修。首批包括历史报警筛选传参、批量复制预览与共用弹窗确认的两个失败测试及相应回归。主会话复测并安排新一轮独立只读审查。

第二轮只读审查要求修正含下划线的完整命令编号，以及跨重连的旧点表保存响应。后续小修按文件分开。DeepSeek 在 `editor/batchClone.ts` 和 `app/useProjectSession.ts` 及各自测试中处理这两个反例。顶部铃铛沿用相同的历史报警查询，限改 `panels/AlarmDrawer.tsx` 及其测试。主会话修正快速撤销搜索时的失败提示，使用 Chrome 重放先后顺序，再由独立 Astra xhigh 复核。详见[网页组态验收记录](research/phase121-user-acceptance.md)。

用户追加的交互改进由同轮 WP-D Neon xhigh 接续前端文件。只调整工具显示、快捷键、面板布局和提示。沿用已验收的配置和控制路径。验证键盘避让、响应式尺寸、暗色与误操作保护。

首次独立审查给出 REQUEST_CHANGES。主会话核实六处问题后，补充命令网关对按键动作和值的校验，并修正历史报警在截取前过滤。WP-FixE Neon xhigh 负责快捷操作一致性、弹窗及测点刷新作废、原始变量编号、设备弹窗共享和历史筛选。WP-D 在预览中列出共享弹窗并要求确认。修复后复跑测试并发起新的只读复核。

同轮并行，禁止覆盖现有未提交修改。WP-A Neon xhigh 负责前端控件、属性面板、运行事件和确认面板。WP-B Neon xhigh 负责前端 App、导航与服务地址、个人工程入口、批量模板复制与撤销。WP-C DeepSeek max 仅新增后端个人工程集成测试。主会话实现其余后端服务和隔离、组织实测与复核。沿用下方构建命令。发布验证在隔离仿真服务进行，验证只读和跨账号失败。独立 Astra xhigh 只读审查本轮差异，任何实机联调与提交都不在本轮范围内。

第三轮审查通过点表重连修复。主会话修正了带完整编号的标题、相似的点号编号和历史报警跨字段误匹配。第四轮独立只读审查对三个反例给出 APPROVE。12.1 仿真验收通过。代码保留在本地，未提交或归档。

### Wave 0 · 跨层 Schema 与后端工程/画面/素材管理底座

| 工作包 | 复杂度 | 推荐角色与档位 | 严格独占目录（允许修改） | 核心交付清单 |
| --- | --- | --- | --- | --- |
| **WP-12-0A** | L3 | Astra `xhigh`（或用户授权替代） | `schemas/{project,screen}.schema.json`、`backend/Hmi.Core/`、`backend/Hmi.Server/`、`backend/tests/Hmi.Core.Tests/` | - `ScreenIndex.Kind/Popup` 与 `ScreenEdge.Arrow` Schema & 模型<br>- `Diagnostics` 校验弹窗默认画面禁止、画面/弹窗引用检查<br>- `PUT /api/project`（含 `GET /api/project` ETag）<br>- `POST /api/screens`、`POST /api/screens/{id}/duplicate`（含前缀替换与 `dryRun` 预览）、`DELETE /api/screens/{id}`（含 `409 SCREEN_IN_USE`）<br>- `AssetEndpoints`（列表/上传含魔数与 SVG 安全拦截/删除含 `409 ASSET_IN_USE`）<br>- 写操作全部记入 SQLite 审计与原子落盘 + 全量后端单测 |
| **WP-12-0B** | L2 | DeepSeek `max` | `frontend/src/contracts/`、`frontend/src/services/apiClient.ts`、`frontend/src/panels/format.ts`、`frontend/src/panels/panels.test.tsx` | - 前端 TS 契约同步（`ScreenIndexEntry.kind/popup`、`ScreenEdge.arrow`、Asset/Duplicate DTO）<br>- `apiClient` 封装工程/画面/复制/删除/素材上传删除接口<br>- `panels/format.ts` 补齐 6 项新增审计动作中文化 + 单测 |

- **Gate-12-W0（独立只读审查）**：核查 Schema Draft 2020-12 合法性、路径穿越/SVG XSS 防护、并发 ETag 原子落盘、只增审计与向后兼容 → 拿到 `APPROVE` 后进入 Wave 1。

---

### Wave 1 · 11 个新增控件 + 5 项既有控件与连线增强

| 工作包 | 复杂度 | 推荐角色与档位 | 严格独占目录（允许修改） | 核心交付清单 |
| --- | --- | --- | --- | --- |
| **WP-12-1A** | L3 | Gemini 4 Neon `xhigh`（视觉/组件）+ DeepSeek `max`（补测） | `frontend/src/widgets/{telemetry-card,telemetry-table,led-matrix,bar-gauge,multi-state-text,alarm-panel,trend-panel}/`、`frontend/src/widgets/_shared/widgets.css`（新增控件样式区）、对应测试 | - 完成 7 个新显示/面板类控件的 `manifest.json` + `index.tsx` + CSS（零硬编码颜色）<br>- 质量 `bad`/`uncertain` 严格退化<br>- `telemetry-card`/`telemetry-table`/`bar-gauge` 运行态点击看趋势；`alarm-panel` 复用实时报警接口；`trend-panel` 懒加载 ECharts 且编辑态轻骨架<br>- 完整单元测试（含双主题与质量异常） |
| **WP-12-1B** | L3 | DeepSeek `max`（或 Astra `xhigh` 核验按钮写控与拓扑） | `frontend/src/widgets/{transformer-3w,instrument-transformer,vfd-converter,bus-junction}/`、`frontend/src/widgets/{numeric-box,push-button,nav-button,equipment-image,state-equipment}/`、`frontend/src/canvas/`（X6 `edge.arrow` + 直触按钮安全写控透传）、`frontend/src/core/widgetRegistry.ts`、`schemas/widget-manifests.bundle.json`、`docs/widget-reference.md` | - 完成 4 个新电气符号控件与拓扑导通规则（含 `transformer-3w` 3 端条件导通）<br>- 增强 `numeric-box`（hex/integer + 阈值着色）、`push-button`（action + `directConfirm` 走统一二次确认与 `CommandGateway`）、`nav-button`（`openMode`）、`equipment-image`/`state-equipment`（`clickAction`）、`ScreenEdge.arrow`<br>- 运行 `node frontend/scripts/gen-widget-ref.mjs` 同步 43 控件 bundle 与文档 + 单元测试 |

*注：Wave 1 内 `WP-12-1A` 与 `WP-12-1B` 共享 `widgets.css` 与 `gen-widget-ref` 生成物时，按子波次顺序执行或将新增样式放入各控件独立 CSS 文件（由控件 `index.tsx` 引入）以保证目录 100% 互斥！实施派单时优先采用**各新控件独立 CSS 文件**策略确保严格互斥。*

- **Gate-12-W1（独立只读审查）**：重点审计 `push-button` 直触写控 L4 安全门控（RBAC/联锁/确认/版本凭据/审计）、`transformer-3w` 与 `bus-junction` 拓扑求解、43 控件清单一致性、零硬编码 CSS 色值与质量退化 → 拿到 `APPROVE` 后进入 Wave 2。

---

### Wave 2 · 前端弹窗宿主、画面/素材管理 UI 与结构化属性检查器

| 工作包 | 复杂度 | 推荐角色与档位 | 严格独占目录（允许修改） | 核心交付清单 |
| --- | --- | --- | --- | --- |
| **WP-12-2A** | L3 | Gemini 4 Neon `xhigh` | `frontend/src/app/{App.tsx,TopBar.tsx,PopupScreenHost.tsx,ScreenManagerModal.tsx,AssetManagerModal.tsx,app.css}` 及对应测试 | - 实现 `PopupScreenHost`（支持弹窗实时渲染、热重载刷新、嵌套 Trend/Faceplate/ConfirmDialog 与 `Esc` 层级、弹窗自身 `screenId/revision` 写控透传）<br>- 实现 `ScreenManagerModal`（主画面/弹窗/工程设置管理 + 复制替换前缀 `dryRun` 预览与执行 + 删除引用告警）<br>- 实现 `AssetManagerModal`（上传/浏览/选图/删除引用告警）<br>- `TopBar` 过滤弹窗标签并接入管理入口 + 全量交互单测 |
| **WP-12-2B** | L2 | Gemini 4 Neon `xhigh`（或 DeepSeek `max`） | `frontend/src/editor/{Inspector.tsx,InspectorStructuredProps.tsx,WidgetLibrary.tsx,EditorToolbar.tsx,editor.css}` 及对应测试 | - 为 `telemetry-card`、`telemetry-table`、`led-matrix`、`multi-state-text` 实现可视化结构化编辑器与内联点位绑定<br>- `asset` 字段接入 `AssetManagerModal` 可视化选图<br>- 连线属性区支持 `arrow` 编辑<br>- `WidgetLibrary` 适配 43 个控件的分组/搜索体验 + 单测 |

- **Gate-12-W2（独立只读审查）**：重点审计弹窗内写入版本防过期与热重载撤回、角色降级/登出清理、`Esc` 弹窗栈优先级、结构化检查器脏状态与撤销兼容 → 拿到 `APPROVE` 后进入 Wave 3。

---

### Wave 3 · FameView 12MW 完整标杆工程重构与全链路验收

本轮调整属于 Wave 3 布局修订。用户要求减少子任务，仅保留低压配电 L2 布局由 Neon xhigh 负责。主会话处理其他画面、运行画面适配与浏览器实测。保留 1920 设计宽度，主内容高 930，标题和导航由公共外框提供。使用工程检查、前端类型和测试、实际页面逐张对照。Phase 12 整体验收仍需独立审查。

| 工作包 | 复杂度 | 推荐角色与档位 | 严格独占目录（允许修改） | 核心交付清单 |
| --- | --- | --- | --- | --- |
| **WP-12-3A** | L2 | DeepSeek `max`（联同主会话走查视觉） | `projects/dec-12mw-demo/` | - 重构 `projects/dec-12mw-demo` 为完整 4 主画面（`main-power`、`lv-switchgear`、`turbine-telemetry`、`alarm-center`）+ 2 业务弹窗（`popup-vfd-inu1`、`popup-synchroscope`）与配套 `tags.json`<br>- `hmi.dll check projects/dec-12mw-demo` 达到 `0 error(s), 0 warning(s)` |

- **Gate-12-Final（独立只读终审 + 真浏览器实测验收）**：
  - 全量前后端构建与测试归零；
  - 隔离启动最新 `Hmi.Server`，无头/真实浏览器（`1440×900`）双主题逐屏走查 4 主画面 + 2 弹窗 + 画面管理新建/复制替换前缀/素材上传/弹窗内直触写控与审计记录，0 控制台错误、0 断图；
  - 拿到最终 `APPROVE` 后由主会话汇报用户，确认后再进入提交与归档。

---

## 3. 必跑验证门禁命令（Windows PowerShell 5.1）

```powershell
# 1. Schema 合法性与 Draft 2020-12 校验
py -3 -c "import json,glob; from jsonschema import Draft202012Validator; files=sorted(glob.glob('schemas/*.schema.json')); [Draft202012Validator.check_schema(json.load(open(f,encoding='utf-8'))) for f in files]; print('SCHEMAS_OK', len(files))"

# 2. 后端隔离 Release 构建与全量测试（不污染仓库 bin/obj）
$tmpOut = Join-Path $env:TEMP 'hmi-p12-check-out'
dotnet build backend/HmiPlatform.sln -c Release --artifacts-path $tmpOut -nologo
dotnet test "$tmpOut\bin\Hmi.Core.Tests\release\Hmi.Core.Tests.dll" --nologo

# 3. 43 控件清单同步校验 + 前端类型/单测/隔离构建
node frontend/scripts/gen-widget-ref.mjs --check
Push-Location frontend; npx tsc --noEmit; npx vitest run; npx vite build --outDir (Join-Path $env:TEMP 'hmi-p12-dist') --emptyOutDir; Pop-Location

# 4. 标杆工程 CLI 静态校验
dotnet "$tmpOut\bin\Hmi.Cli\release\hmi.dll" check projects/dec-12mw-demo --manifests schemas/widget-manifests.bundle.json

# 5. Diff 卫生与只读样本零修改核查
git diff --check
```

---

## 4. 高风险文件清单与启动前检查

- **高风险文件**：`backend/Hmi.Core/Diagnostics.cs`、`backend/Hmi.Core/ProjectPaths.cs`、`backend/Hmi.Server/ProjectSession.cs`、`backend/Hmi.Runtime/CommandGateway.cs`（严禁削弱既有 L4 校验）、`frontend/src/app/App.tsx`、`frontend/src/widgets/push-button/index.tsx`。
- **启动前检查**：
  - [x] `prd.md` 通过收敛核验，无未决阻塞问题
  - [x] `design.md` 与 `implement.md` 已落盘
  - [x] `implement.jsonl` 与 `check.jsonl` 已填入真实规范清单
  - [ ] 待用户在下一轮回复明确批准本规划后，再执行 `py -3 ./.trellis/scripts/task.py start 12-19-phase12-screens-widgets-fameview`
