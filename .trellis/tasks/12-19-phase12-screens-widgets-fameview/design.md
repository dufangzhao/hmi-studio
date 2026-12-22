# Phase 12 · 技术架构与契约设计（Design）

> 关联需求：[Phase 12 PRD](prd.md) · 实施编排：[implement.md](implement.md)

---

## 1. 架构边界与核心原则

### 设备管理与操作方式

project.json 可选 equipment: {id:string,name:string,kind:string,bindings:Record<string,string>}[]。id 为 ASCII 稳定内部编号 ^[a-z0-9][a-z0-9_-]{0,63}$，name 非空同类型不重名，kind 为 9 个写控件的 manifest.id 或 vfd-converter。设备只管理以下标准变量，未列出的槽位保持控件原值。5 个开关（breaker-qf、disconnector-qs、contactor-km、earth-switch、switch-pair）统一管理 status 必填、cmdClose/cmdOpen 可选，任意相互选用。push-button 管理 cmd 必填和 feedback 可选；toggle-switch 管理 cmd,state；selector-switch 管理 cmd,position；numeric-input 管理 cmd,value。后面三类必填按对应 manifest 的 required，再要求 cmd。vfd-converter 管理 running、fault、frequency 至少一项，sim* 是本地仿真专用配置不纳入共享，保留已有保护。其余类型只允许同类型关联。每项严格核对完整原始变量编号、类型和读写权限。禁止同一开关反馈用于不同设备，也禁止不同开关设备复用同一个分合闸命令。设备定义不改点表写权限或全局条件。ScreenNode 顶层可选 equipmentId 指向设备，tagBindings 显式保存对应标准绑定，必须严格一致，保留独立联锁和其他槽位。已被已保存画面使用的设备可改名，禁止删除或直接改绑，不静默改变已保存控制目标。GET /api/project 额外返回 equipmentUses: {screenId:string,nodeId:string,widgetId:string,equipmentId?:string,label?:string,tagBindings:Record<string,string>}[]，只含上述 10 类已绑定的控件（含手动绑定），仅标准槽位。ScreenNode 顶层可选 operationMode: 'operate'|'monitor'|'conditional'，9 类写控件适用。缺省时已有 entryPermit/Block* 按 conditional，其他按 operate。conditional 必须至少一项局部条件；operate 不能携带局部条件。monitor 不丢弃已有局部条件且后端禁止从此入口写入；与其共用命令的其他入口遵守其自身及全局条件。已有 interlock 仍全局。

### 2026-12-22 交互与保护

新画面使用内部稳定编号和用户名称。边界跟随画布变换。删除仅提交目标数据源及已明确删除的所属点，沿用版本、引用、权限和审计校验。保留旧 interlock 的全局作用。新增入口条件只按保存的画面和控件核验，叠加点表限制。新建示例与旧工程默认值分离。

用户试用修订。命令变量继续作为多项许可和联锁的唯一编辑位置，由控件直达对应命令设置。保留已有单个共用禁止绑定及其保护。点表批量操作仅修改草稿，引用检查不能因批量操作跳过。试验功能从界面、接口、采样及新库初始化中移除，保留旧数据库文件。验收用独立仿真工程。

第十项。通用趋势控件和单点趋势提供历史比较入口。GET /api/trend-analysis 一次查询 1 至 8 个可读数值信号，重复 tagId 参数保留编号原文。SQLite 在同一次读取事务中按时间取原始点，合计超过十万点则提示缩短时段。无插值，坏质量断线，按单位分图，游标按不晚于所选时间的最近样本显示并注明时间。CSV 逐行输出实测样本。统计为有效样本算术平均，非按时长加权。复用已有用户工程与版本隔离。

第九项。以已保存命令变量为权限与联锁依据。可选 minWriteRole 取 operator、engineer、admin，缺省 operator。permissives 为必须全部为真的只读布尔量编号数组。已有 interlocks 和画面 interlock 均须为假。信号缺失、停用、冲突、别名或质量异常时拒绝。服务在原命令网关内核对，客户端提供逐项提示，不新增写入入口。现场仍执行原有目标授权、数据新鲜度、版本、审计及回读检查。普通仿真用户无法使用控制命令切换远方状态。

第八项复用现有报警引擎、时序库、变量引用查询、画布和趋势图。以事件编号区分同一变量反复报警。历史按触发时间和状态筛选后再截取。追溯使用报警记录中的限值，独立显示当前值与事发值。仅通过当前工程内精确匹配的画面、节点和变量定位。新增 POST /api/alarms/ack-selected 按显式 ID 集合在同一事务确认并记录审计。保留已有接口兼容性，不改数据库格式。

第七项只扩展通用监测卡和同页复制。分组来自点表，按原顺序显示可读数值，行和绑定一次提交。批量复制只对监测卡改进多段编号识别，不能把固定柜号当成设备序号。预览核对独立读数、数据类型与单位。使用原有点表导入、画布历史、保存和发布接口，不新增现场控制。示例变量沿用类似 3D_1KM_IA 的命名结构，使用模拟值，数据源不含现场地址。

第六项使用变频器符号的显式仿真选项创建信号关联。控制仍由同一画面的命令按钮和数值设定发出。符号的槽位只读，不提供写入入口。仿真反馈仅在模拟工程生效。按位灯阵以最低位为第 0 位，保留原有独立布尔量模式。状态码 0 停机、1 运行、2 故障锁定、3 模拟急停锁定、4 输入异常。数值输出采用可调的教学用比例模型。模拟停止和故障归零，故障清除后需复位再启动。现场控制没有使用仿真值的路径。

第五项在同期表增加可选布尔只读槽位 `permissive`。三项差值沿用原阈值，单位为 V、Hz 和度。按点表核验单位和质量。比较原始精度下最小绝对角距。外部许可独立显示，未接入、拒绝、未知、已给出及与差值冲突分开表达。外部许可不改变测量结果，测量结果不生成控制许可。预充磁和三相测量用通用显示控件配置。

第四项只使用常规画面、业务弹窗、监测卡、导航按钮、状态徽标、接触器和画布连线。模拟数据和显示控件分别在点表管理与属性检查器配置。电压与电流测量各有两条并行通路，每条通路两只接触器串联。这里只验证测量路径通断，不模拟保护装置动作过程。

### 用户修订 · 空白起点

默认启动加载 `projects/blank`。显式指定工程目录时继续使用指定路径。默认工程仅有一个仿真数据源和一张空白画面。测试所需旧点表与默认工程分离。保留旧项目原有的独立账号和审计文件，避免新工程误用之前的现场配置和记录。

应用使用统一的登录入口、主题、缩放栏和弹窗。工程编号、画面编号和设备编号不得触发专用样式或业务逻辑。功能验证使用临时副本，验证后关闭服务。原始工程作为只读资料保存。

油温和进线练习分别从个人工程的空白模板创建，由网页导出为单独备份。进线使用电源、断路器和隔离开关串联。一个分支节点将带电状态传给公共母线及左右两条支路。图上的开关仅读取合位反馈。用户通过仿真面板更改反馈。没有为这些编号编写专用逻辑。

第三项延用 `status`、`cmdClose`、`cmdOpen` 和 `interlock`。四类电气开关和分合闸组增加 `simulationFeedback`。旧配置为 `legacy`，`bound` 依据当前画面和点表版本中保存的反馈绑定，`manual` 只下发仿真命令，位置由仿真面板提供。命令请求不允许传入反馈目标。服务器校验唯一的布尔变量、方向与仿真数据源，保留联锁、授权与审计失败撤销机制。现场控制不使用此选项。确认成功后单独展示位置反馈，观察期为 5 秒，超时只提示，不自动重发。

### 12.1 工程边界与接口

交互增补。采用现有蓝紫强调色和亮暗主题，沿用中文界面字体与等宽测点编号。项目和画面在左，工具按用途居中分组，身份和报警在右。避免把次要操作平铺成一排文字。编辑器保留主操作文字，图标按钮提供键盘聚焦提示和无障碍名称。批量窗口优先显示模板、数量、列数和实时排布示意，少用的格式规则可展开。快捷键只用于编辑，不触发设备操作。输入框、输入法组合、其他对话框及运行态不截获新快捷键。

延用现有站点和账号。根工程继续原逻辑。仅仿真宿主可用个人工程，开发模式在隔离目录启用，生产模式默认关闭。工程师及以上按登录用户编号隔离。个人工程拒绝真实设备、AI、直接配置路径和跨账号访问。发布前校验完整工程。每个发布版本都是独立只读快照，禁止配置写、模拟器操作和控制请求。导入和恢复均生成新工程，不覆盖旧草稿。ZIP 不含数据库、凭据、备份和服务器配置。

GET /api/project 增加 workspaceEnabled 布尔值；个人草稿 mode 为 dev，发布页 mode 为 production。页面 URL、工程相关 HTTP 和 /ws、素材 URL 均增加 ?workspace=<id>，发布页再附 &version=<id>。身份、用户与 /api/workspaces 管理接口不附加上述参数。切换工程整页重载，未保存时拦截。工作区接口返回 JSON，失败含 code、message。id、版本 id 均为服务生成的 32 位小写十六进制串。版本 createdAt 为 Unix 毫秒。工程摘要 {id,name,versions:[{id,createdAt}]}。

- GET /api/workspaces → {projects:[工程摘要]}。POST /api/workspaces {name,template:"blank"|"current"} → 工程摘要。current 复制宿主的仿真样例。blank 提供空白画面和仿真数据源。
- POST /api/workspaces/{id}/publish 无请求体 → {id,createdAt}。POST /api/workspaces/{id}/copy {name,version?} → 新工程摘要。省略 version 复制草稿，提供 version 从该发布版恢复。
- GET /api/workspaces/{id}/export 可选 ?version=<id> → ZIP。POST /api/workspaces/import multipart file、可选 name → 新工程摘要。

1. **向后兼容优先**：所有 Schema 新增字段均为可选且具备向后兼容默认值（`ScreenIndex.kind = "screen"`、`ScreenEdge.arrow = "none"`、`push-button.action = "write"`、`push-button.directConfirm = false`、`nav-button.openMode = "screen"`、`equipment-image.clickAction = "none"`），既有工程 JSON 无需任何迁移。
2. **弹窗即标准画面（零安全面扩张）**：按决策 D2，业务弹窗本质上是 `project.json` 中标记 `kind: "popup"` 的实体画面文件（`screens/{id}.json`）。因此：
   - 复用同一套 `ScreenDefinition` Schema、同一套 `ProjectValidator` / `TagRefFinder` / `TopologySolver`、同一套 `HmiCanvas` 编辑器与运行引擎；
   - 弹窗内任何受控写入携带弹窗自身的 `screenId` + `revision` + `expectedTagsEtag`，100% 沿用 `CommandGateway.cs:346-375` 的节点绑定核验、联锁检查、RBAC、回读确认与只增审计，不新增任何间接寻址旁路。
3. **文件写入安全边界**：所有工程/画面/素材写操作全部走 `ProjectPaths.Resolve` / `ProjectPaths.Asset` 防路径穿越与符号链接检查，采用「临时文件写入 → 校验 → 原子替换」并登记 `_selfWrites` 防误触发文件监听循环，同时写 SQLite 只增审计日志。
4. **AI 契约前瞻兼容（服务 Phase 13）**：新增的 `PUT /api/project`、`POST /api/screens`、`GET /api/assets` 以及全部 11 个新控件的 `manifest.json`（规范化的 `propsSchema` + `dynamicSlots` 正则），均遵循声明式 JSON 规范，使 Phase 13 的 AI 工具可直接读取、校验和生成。

---

## 2. 跨层 Schema 与模型变更

### 2.1 `schemas/project.schema.json` + `backend/Hmi.Core/Models.cs` + `frontend/src/contracts/project.ts`

```json
{
  "id": "popup-vfd-inu1",
  "title": "预充磁变频器控制 (INU1)",
  "file": "screens/popup-vfd-inu1.json",
  "kind": "popup",
  "popup": {
    "width": 560,
    "height": 540,
    "closeOnBackdrop": true
  }
}
```

- `ScreenIndex` 新增可选字段：
  - `Kind`: `"screen" | "popup"`（C# `string? Kind = null`，有效值缺省按 `"screen"`；`ScreenIndexEntry.kind?: 'screen' | 'popup'`）。
  - `Popup`: `PopupConfig?`（`Width?: number`, `Height?: number`, `CloseOnBackdrop?: boolean`；仅 `kind == "popup"` 时有意义，缺省宽高取对应画面 `canvas.width/height` 并限制在视口最大 `92vw × 88vh` 滚动/适配范围内）。
- 校验规则（`Diagnostics.cs`）：
  - `defaultScreen` 所指条目若 `Kind == "popup"`，报错误 `HMI002`（默认画面必须为主画面，不能设为弹窗）。
  - 工程至少包含 1 个有效主画面（`Kind is null or "screen"`），否则报 `HMI002`。

### 2.2 `schemas/screen.schema.json` + `Models.cs` + `contracts/screen.ts`

- `ScreenEdge` 新增可选字段：
  - `arrow`: `"none" | "end" | "start" | "both"`（默认 `"none"`）。
  - X6 边渲染映射：`end` 在 `targetMarker` 绘制工业实心小箭头，`start` 在 `sourceMarker` 绘制，`both` 双端绘制；箭头颜色跟随带电拓扑状态（`--hmi-energized` / `--hmi-deenergized` / `--hmi-unknown`），零硬编码颜色。

### 2.3 `schemas/widget-manifest.schema.json`

- **无需修改 Schema 结构**：已内置 `dynamicSlots`（正则键 + `required: false`）、`propsSchema`（含 `array`/`object`/`asset`/`enum`/`color`/`number`/`boolean`/`string`）、`ports`、`topology`、`style`。
- 控件扩展到 43 个后，由 `node frontend/scripts/gen-widget-ref.mjs` 同步生成 `schemas/widget-manifests.bundle.json` 与 `docs/widget-reference.md`。

---

## 3. 后端 API 契约设计（`backend/Hmi.Server`）

所有写接口均强制 `.RequireRole(HmiRoles.Engineer, devOnly: true)`，读接口遵循既有 `reads` 分组策略。

### 3.1 工程与画面管理（新增 `ScreenManagementEndpoints.cs` + `ProjectSession` 方法）

| 方法与路径 | 请求 / 并发控制 | 行为与校验 | 返回与审计 |
| --- | --- | --- | --- |
| `GET /api/project`（增强） | 无 | 响应头附加 `ETag: "<projectEtag>"`，JSON 体附加 `projectEtag` | `200 OK` |
| `PUT /api/project` | `If-Match`（必需）；Body 为完整 `ProjectJson` | 校验 Schema、`defaultScreen` 非弹窗、至少 1 主画面、无重名 `id`、所有 `file` 经 `ProjectPaths.Resolve` 位于 `screens/` 且磁盘文件存在；原子落盘，递增重载并广播 `project_reloaded` | `200` / `400` / `409 ETAG_MISMATCH`；审计 `project.update` |
| `POST /api/screens` | `If-Match`（`projectEtag`）；Body `{ id, title, kind, width, height, gridSize?, backgroundToken?, popup? }` | 校验 `id` 正则 `^[a-z0-9][a-z0-9_-]{0,63}$` 且不重复；生成规范 `screens/{id}.json`（`revision: 1`, `nodes: []`, `edges: []`）；先写画面文件再原子更新 `project.json`（失败时回滚新文件） | `201 Created`（返回新 `screen`、`project`、`projectEtag`）；审计 `screen.create` |
| `POST /api/screens/{id}/duplicate` | `If-Match`（`projectEtag`）；Body `{ newId, newTitle, kind?, prefixReplace?: { from, to, includeLabels?: boolean, dryRun?: boolean } }` | 复制源画面（允许主画面/弹窗互转）；若提供 `prefixReplace` 且 `from` 非空，遍历节点 `tagBindings` 将以 `from` 开头的点位 ID 替换为 `to`（可选同步替换 `props.label`/`title` 中的前缀），统计 `remappedCount`、`matchedTagCount`、`missingTagIds[]`；`dryRun: true` 只返回预览不落盘；落盘时写文件并原子更新 `project.json` | `200/201`（含重映射报告与新 `projectEtag`）；审计 `screen.duplicate` |
| `DELETE /api/screens/{id}?force=false` | `If-Match`（`projectEtag`） | 禁止删 `defaultScreen` 或最后 1 张主画面（`400 CANNOT_DELETE_SCREEN`）；反查其他画面节点中 `targetScreen === id` 或 `targetPopup === id` 的引用，存在且 `!force` 返回 `409 SCREEN_IN_USE` + `references[]`；先更新 `project.json` 再删磁盘文件并广播 `project_reloaded` | `200` / `400` / `409`；审计 `screen.delete` |

### 3.2 图片素材库（新增 `AssetEndpoints.cs`）

| 方法与路径 | 安全与校验规则 | 返回与审计 |
| --- | --- | --- |
| `GET /api/assets` | 递归扫描 `assets/`，跳过符号链接/重解析点与非白名单文件，按相对路径排序返回 `{ items: [{ path, url, sizeBytes, contentType, modifiedMs }] }` | `200 OK` |
| `POST /api/assets/upload` | `multipart/form-data`（`file` + 可选 `folder`，经 `ProjectPaths.Asset` 校验）；扩展名白名单 `.png/.jpg/.jpeg/.webp/.gif/.svg`；文件头魔数核验（防止伪造扩展名）；单文件 ≤ 5 MB；**SVG 强安全清洗/拒绝规则**：若含 `<script`、`foreignObject`、`on[a-z]+\s*=`、`javascript:`、`data:text/html` 或外部 `<image href="http...">` 一律拒绝返回 `400 UNSAFE_SVG`；重名按 `overwrite=true` 显式控制（默认防误覆盖返回 `409 ASSET_EXISTS`） | `201 Created`；审计 `asset.upload` |
| `DELETE /api/assets/{**path}?force=false` | 经 `ProjectPaths.Asset` 校验；扫描全工程画面节点 `props` 中的 `src`、`src0..src3`、`icon` 引用（含归一化路径比对），存在引用且 `!force` 返回 `409 ASSET_IN_USE` + `references[]`；安全删除文件 | `200` / `404` / `409`；审计 `asset.delete` |

### 3.3 诊断校验增强（`backend/Hmi.Core/Diagnostics.cs`）

- 校验 `nav-button`（`openMode == "popup"` 时查 `targetScreen`/`targetPopup` 为弹窗，`openMode == "screen"` 查为主画面）、`push-button`（`action == "navigate"` / `"open-popup"`）、`equipment-image` / `state-equipment` / `vfd-converter`（`clickAction == "navigate"` / `"open-popup"`）：
  - 目标画面 ID 不存在 → `warning`（`HMI_BROKEN_SCREEN_REF`，避免阻断草稿保存，但明确提醒工程师并在工程检查中可见）；
  - `open-popup` 指向主画面或 `navigate` 指向弹窗 → `warning`（`HMI_SCREEN_KIND_MISMATCH`）。
- 审计中文化同步：在 `frontend/src/panels/format.ts` 补齐 `project.update`、`screen.create`、`screen.duplicate`、`screen.delete`、`asset.upload`、`asset.delete` 6 项中文审计动作标签。

---

## 4. 新增 11 个控件与 5 项既有控件增强设计

### 4.1 11 个新增控件规格表

| # | `widgetId` | 中文名 | `category` | `renderKind` | 动态/静态槽位 | 核心属性（`propsSchema`） | 拓扑与交互 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `telemetry-card` | 多参量监测卡 | `display` | `composite` | 动态 `^row([1-9]\|[12][0-9]\|3[0-2])$`（read，数值/bool/string） | `title`, `subtitle`, `rows[]`（`{ key, label, unit, decimals, format, valueTone, warnHigh, alarmHigh, warnLow, alarmLow }`）, `compact`, `columns`(1\|2) | `role: "none"`；运行态点击数值行按该行 `tagId` 打开 `trend-chart` |
| 2 | `telemetry-table` | 多行列监测表 | `display` | `composite` | 动态 `^cell_r([1-9]\|1[0-9]\|20)_c([1-9]\|1[0-2])$`（read，数值/bool/string） | `title`, `showHeader`, `rowHeaderTitle`, `rows[]`（`{ label }`）, `columns[]`（`{ title, unit, decimals, align, format }`）, `striped`, `compact` | `role: "none"`；运行态点击数值单元格打开 `trend-chart` |
| 3 | `led-matrix` | 状态灯阵 | `display` | `composite` | 动态 `^led([1-9]\|[12][0-9]\|3[0-2])$`（read，bool/整型） | `title`, `columns`(1..6), `items[]`（`{ key, label, onTone, offTone, invert }`）, `labelPosition`(`left`\|`right`), `compact` | `role: "none"`；`bad`/`uncertain` 显示虚线环 + `?` |
| 4 | `bar-gauge` | 棒图/液位条 | `display` | `svg` | 静态 `value`（read，数值，required） | `label`, `unit`, `min`, `max`, `decimals`, `orientation`(`horizontal`\|`vertical`), `showTicks`, `showPercent`, `zones[]` | `role: "none"`；运行态点击看趋势 |
| 5 | `multi-state-text` | 多状态文本 | `display` | `composite` | 静态 `state`（read，bool/整型/string，required） | `label`, `mappings[]`（`{ match, text, tone }`）, `fallbackText`(`"未知"`), `align` | `role: "none"`；质量异常统一显示 `----` + 未知色 |
| 6 | `alarm-panel` | 嵌入式报警表 | `display` | `composite` | 无（订阅全局常驻报警源） | `title`, `scope`(`active`\|`all`), `priorityFilter`(`all`\|`critical`\|`high`\|`medium`\|`low`), `groupFilter`, `maxRows`, `showAckActions`, `compact` | `role: "none"`；编辑态渲染结构化预览占位，运行态复用报警 API + WS 实时更新与确认 |
| 7 | `trend-panel` | 嵌入式趋势图 | `display` | `composite` | 动态 `^series[1-8]$`（read，数值） | `title`, `windowMinutes`, `series[]`（`{ key, label, unit, tone }`）, `showLegend`, `showToolbar`, `yMin`, `yMax` | `role: "none"`；懒加载 ECharts，编辑态渲染静态网格骨架，运行态实时拉取 `/api/history` + WS 追加 |
| 8 | `transformer-3w` | 三绕组变压器 | `electrical` | `svg` | 静态 `status`（read，bool，required） | `label`, `ratio`, `rating`, `showLabel`, `labelPosition` | 3 电气端口 `top`、`bottomLeft`、`bottomRight`；`role: "switch"`，`pairs: [["top","bottomLeft"],["top","bottomRight"],["bottomLeft","bottomRight"]]`（`whenSlot: "status", equals: true`） |
| 9 | `instrument-transformer` | 互感器 (CT/PT) | `electrical` | `svg` | 静态 `status`（read，bool，false） | `label`, `kind`(`ct`\|`pt`), `ratio`, `showLabel`, `labelPosition` | 2 电气端口 `top`/`bottom`；`role: "conductor"`，`conduction: { mode: "always", pairs: [["top","bottom"]] }` |
| 10 | `vfd-converter` | 变频器符号 | `electrical` | `svg` | 静态 `running`(bool, false)、`fault`(bool, false)、`frequency`(float32/64, false) | `label`, `rating`, `showFrequency`, `clickAction`(`none`\|`open-popup`\|`navigate`), `targetPopup`, `targetScreen`, `showLabel`, `labelPosition` | 2 电气端口 `top`/`bottom`；`role: "conductor"`（always）；运行态故障高亮、支持点击弹变频器控制弹窗 |
| 11 | `bus-junction` | 节点/回路标识 | `electrical` | `svg` | 无 | `variant`(`junction`\|`marker`), `label`(`"k1"`), `subLabel`, `showLabel` | `junction` 变体 4 电气端口 `top/right/bottom/left`（`role: "conductor"`, always）；`marker` 变体 1 电气端口 `top`（`role: "terminal"`） |

### 4.2 既有 5 个控件与连线增强细节

1. **`numeric-box`**：新增 `format: "decimal" | "integer" | "hex"`、`valueTone: "auto" | "good" | "accent" | "warn" | "alarm"`、`warnHigh`/`alarmHigh`/`warnLow`/`alarmLow`（阈值告警色优先级高于静态 `valueTone`，质量异常永远覆盖为 `bad`/`uncertain` 灰虚态）。
2. **`push-button`**：
   - 新增 `action: "write" | "navigate" | "open-popup"`（默认 `"write"`）、`targetScreen`、`targetPopup`、`writeValue: boolean`（默认 `true`）、`directConfirm: boolean`（默认 `false`）。
   - `action === "write"` 且 `directConfirm === true`：运行态点击按钮先检查 RBAC、非只读、联锁状态与热重载状态，通过后直接弹出全局统一 `ConfirmDialog`（展示目标点位、即将写入值 `true`/`false` 与自定义 `confirmText`），确认后携带当前画布（含弹窗自身）的 `screenId`、`revision`、`expectedTagsEtag` 调用 `apiClient.writeCommand`，结果通过 Toast 提示并写入只增审计；`action === "open-popup"` 派发 `hmi:open-popup`；`action === "navigate"` 派发 `hmi:navigate`。
   - **向后兼容**：`directConfirm` 缺省/`false` 时保持原行为（打开 `command-panel`）。
3. **`nav-button`**：新增 `openMode: "screen" | "popup"`（默认 `"screen"`），`popup` 模式下派发 `hmi:open-popup`。
4. **`equipment-image` / `state-equipment`**：新增 `clickAction: "none" | "open-popup" | "navigate"`、`targetPopup`、`targetScreen`；运行态配置了点击动作时鼠标悬浮呈现手型与微高亮边框，单击触发对应弹窗/跳转，不影响编辑态拖拽选中与连接点编辑。
5. **X6 连线（`ScreenEdge.arrow`）**：在 `frontend/src/canvas/HmiCanvas.tsx` 边构建与更新逻辑中按 `edge.arrow` 设置 `sourceMarker`/`targetMarker`，属性检查器连线区提供「箭头样式（无 / 终点箭头 / 起点箭头 / 双向箭头）」下拉框。

---

## 5. 前端弹窗宿主、画面管理器与结构化检查器设计

### 5.1 `PopupScreenHost` 与事件流

```text
运行态主画布控件点击 (nav-button / push-button / equipment-image / state-equipment / vfd-converter)
   │ dispatchEvent('hmi:open-popup', { screenId })
   ▼
App.tsx 校验 screenId 存在于 project.screens 且 kind === 'popup'
   │ 拉取 GET /api/screens/{popupId}（含 ETag / revision）
   ▼
PopupScreenHost 渲染模态窗（宽/高取 popup 配置或 canvas 尺寸，视口溢出自适应缩放）
   ├── 内部挂载独立运行态 <HmiCanvas mode="run" screen={popupScreen} />
   ├── 共享 realtimeStore（自动订阅弹窗内点位值与质量）与拓扑着色
   ├── 弹窗内点击数值行/单元格 → 打开 TrendDialog（z-index 高于弹窗）
   ├── 弹窗内点击可控控件 → 打开 FaceplateHost / 统一 ConfirmDialog（携带 popupScreen.id & revision！）
   └── Esc 层级：最顶层 ConfirmDialog / FaceplateHost / TrendDialog → 其次 PopupScreenHost
```

- **热重载与权限联动**：收到 `project_reloaded` 时若当前弹窗仍存在则静默刷新其 `ScreenJson` 与 `revision`（同时令待确认弹窗撤回防过期），若已被删除则自动关闭弹窗并 Toast 提示；登出/角色变化时自动关闭正在等待写确认的对话框；进入编辑态时自动关闭运行态业务弹窗。

### 5.2 `ScreenManagerModal` 与 `AssetManagerModal`

- **`ScreenManagerModal`**：
  - 入口：编辑态顶栏/工具栏「画面管理」按钮（仅 `dev` + `engineer/admin` 可见）。
  - 主画面区：列表展示（默认画面徽章、节点数、排序上移/下移、打开编辑、复制、重命名、设为默认、删除）。
  - 业务弹窗区：列表展示（尺寸、节点数、打开编辑、**复制并替换前缀**、重命名、删除）。
  - 「复制并替换前缀」子流程：填写新 ID、新标题、原前缀（如 `VFD1.`）、目标前缀（如 `VFD2.`）、勾选是否同步改标签，点击「预览映射」调用 `duplicate(dryRun: true)` 展示将替换的绑定数与缺失点位提示，确认后正式生成并可选立即跳转编辑。
  - 工程设置区：修改工程名、默认主题（`engineering-light` / `control-dark`），点保存走 `PUT /api/project` + `If-Match`。
- **`AssetManagerModal`**：
  - 既可从编辑态工具栏独立打开管理素材，也可在 `Inspector` 的 `type: "asset"` 字段旁点击「选择素材」以选图模式打开（单击即回填相对路径，支持即时上传新图并选中）。

### 5.3 结构化检查器（`InspectorStructuredProps.tsx`）

针对复杂数组属性提供独立子表单，避免工程师手写 JSON：
- `telemetry-card.rows`：可添加/删除/上下移动行，每行直接配标签 + 对应动态槽位 `row{i}` 的点位下拉选择器 + 单位 + 小数 + 格式 + 色调/阈值；
- `telemetry-table.rows` / `columns`：行列增删改 + 紧凑单元格绑定矩阵面板（按 `cell_r{r}_c{c}` 直接绑定点位）；
- `led-matrix.items`：每项标签 + 槽位 `led{i}` 点位绑定 + 点亮/熄灭色 + 故障反转勾选；
- `multi-state-text.mappings`：逐行添加匹配值、显示文本与语义色调；
- 同时保留底部折叠「高级 JSON 预览（只读）」或原有校验提示，确保数据一致性。

---

## 6. 兼容性、风险与回滚点

| 风险点 | 防护措施 | 回滚策略 |
| --- | --- | --- |
| 弹窗内直触写按钮绕过或错传 `screenId`/`revision` | 统一由 `App.tsx` / `PopupScreenHost` 传入当前所在画面的 `screenId`、`revision` 与 `expectedTagsEtag`；后端 `CommandGateway` 单测覆盖弹窗写点、过期 `revision` 拒写、联锁拦截 | `directConfirm` 与弹窗写链路完全走既有 `/api/commands/write`，单点开关可降级 |
| SVG 上传引入 XSS 风险 | 后端严格拦截 `<script>`、`foreignObject`、`on*`、`javascript:`、外部 `href`；前端渲染图片统一走 `<img>` 标签而非 `dangerouslySetInnerHTML`，杜绝脚本执行 | 可收紧白名单仅允许位图（PNG/JPG/WebP/GIF） |
| `telemetry-card`（20 张 = 200 点）与 `alarm-panel` / `trend-panel` 性能抖动 | `telemetry-card` 仅 20 个 X6 节点（较散节点降 91%）；`realtimeStore` 按节点实际绑定槽位精确订阅（`useTagValues`）；`trend-panel` 懒加载 ECharts 且编辑态仅渲染轻量 SVG 骨架 | `alarm-panel`/`trend-panel` 独立模块，按需挂载 |
| `dec-12mw-demo` 重构影响现有测试 | 保持目录路径 `projects/dec-12mw-demo`、工程 ID、默认画面 `main-power` 及有效 `tags.json` 协议结构，所有 `hmi.dll check` 与既有前后端测试必跑归零 | 独立 Wave 3 提交，可单独回退 |
