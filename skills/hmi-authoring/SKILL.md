---
name: hmi-authoring
description: 在本仓库的 AI 原生 Web HMI 平台中新增控件、编辑点表与画面 JSON、注册设备实物图并跑通静态校验闭环。用于外部 Coding Agent 按 Schema 与 CLI 门禁安全地批量生成或修改 projects/<name>/ 工程文件，避免越界、越权与历史样本破坏。
---

# HMI Authoring Skill

面向**工程开发态 / 仿真态**的外部 Coding Agent 操作手册。运行态（production）**严禁**绕过受控接口直连 PLC 写点。

> 唯一准绳：`schemas/*.schema.json`（`schemaVersion: "1.0"`）与 `frontend/src/widgets/*/manifest.json`。
> 本文件与 Schema 冲突时，**以 Schema 为准**，并回报冲突。
>
> 控件选型、`style` 能力、资源与受控写入的专用手册见 [`hmi-widget-authoring`](../hmi-widget-authoring/SKILL.md)；两份 Skill 互相引用，工程文件字段以本文件为准，控件契约以该文件为准。

---

## 1. 开工前必读（顺序不可跳过）

| 步骤 | 读取 | 用途 |
| :--- | :--- | :--- |
| 1 | `schemas/project.schema.json`、`tags.schema.json`、`screen.schema.json` | 工程 / 点表 / 画面的字段与枚举边界 |
| 2 | `schemas/widget-manifest.schema.json` | 控件契约：`propsSchema`、`tagSlots`、`ports`、`topology` |
| 3 | `docs/widget-reference.md` | 32 个控件的**实际**属性、槽位、端口、拓扑角色与 `style` 能力速查 |
| 4 | `frontend/src/widgets/<id>/manifest.json` | 控件真实默认值（文档可能滞后，以 manifest 为准） |
| 5 | 目标工程 `projects/<name>/` 现有 `project.json` / `tags.json` / `screens/*.json` | 复用既有 `group`、命名与坐标网格 |

**禁读勿改**：`东方电气上位机_200423/`、`界面截图/` 及对应 `.rar` 仅作只读历史参考，**严禁原地修改、删除或覆盖**。

---

## 2. 工程文件结构

```
projects/<name>/
├── project.json          # id / defaultScreen / defaultTheme / dataSourceMode / screens[]
├── tags.json             # devices[] + tags[]（点位、协议地址、报警、历史）
├── assets/               # 设备图（SVG/PNG），零外链
└── screens/<screen>.json # canvas / nodes[] / edges[] / revision
```

### 2.1 `project.json` 硬约束
- `id` 与目录名一致；`defaultScreen` 必须存在于 `screens[]`。
- `dataSourceMode`：`simulator`（一期）或 `live`。
- `screens[].file` 为相对工程根的路径，禁止 `..`、绝对路径、盘符。

### 2.2 `tags.json` 硬约束
- `devices[].id` 唯一；`tags[].deviceId` 必须指向已声明设备。
- `dataType`：`bool | int16 | uint16 | int32 | uint32 | float32 | float64 | string`。
- `access`：`ro | rw | wo`。
- `initialValue` 必须与 `dataType` 匹配（`bool`→布尔，数值型→数值，`string`→字符串）。
- 协议字段按设备类型出现：`s7` 仅 `protocol: "s7"`；`modbus` 仅 `modbus-tcp` / `modbus-rtu`；`simulator` 不得带 `modbus`。
- `address.modbus.scale` 不得为 `0`；`writeFunc` 为 `fc05 | fc06 | fc16`，且 `fc05` 只能配 `coil`，`fc06/fc16` 只能配 `holdingRegister`。
- 报警阈值必须严格递增 `ll < l < h < hh`（未配置项留 `null`，比较时跳过）；`deadband` / `delaySec` 非负。
- **同一设备下不同 Tag 不得复用相同 Modbus/S7 地址**（否则 `HMI013` 警告）。批量生成时用单调递增偏移。

### 2.3 开关点位命名（关键）
`SimulatorDriver` 依据**前缀**自动联动反馈：写入 `<prefix>.cmdClose`（值为 `true`）时，自动把 `<prefix>.status` 置为 `true`；`cmdOpen` 置为 `false`。

因此每台开关必须成组声明，且前缀完全一致：

```jsonc
"<prefix>.status"    // bool, ro
"<prefix>.cmdClose"  // bool, rw（或 wo）
"<prefix>.cmdOpen"   // bool, rw（或 wo）
```

前缀不匹配将导致点击合/分闸后画面状态不刷新。

### 2.4 `screens/<screen>.json` 硬约束
- `revision`：整数，服务端保存时自增。**外部编辑请保持原值或 +1**，不要回退。
- `canvas`：`width` / `height` / `gridSize` / `backgroundToken`（`--hmi-bg-canvas`）。
- `nodes[]`：`id`、`widgetId`、`x`、`y`、`width`、`height`、`props`、`tagBindings` 必填。
  - **必须**满足 `x ≥ 0`、`y ≥ 0`、`x + width ≤ canvas.width`、`y + height ≤ canvas.height`（否则 `HMI014`）。
  - 节点矩形**不得重叠**（`text-label` 作为铭牌可与设备图叠放，但不得压住开关符号）。
- `edges[]`：`id`、`source`、`target`、`kind`（`bus | cable | dashed | signal`）。
  - `source` / `target` 的 `nodeId` 必须存在，`portId` 必须在该控件的端口集中（否则 `HMI009`）。
  - **每个电气开关至少有一条非 `signal` 连线**，否则 `HMI014` 孤立开关警告。
- `tagBindings`：键必须是该控件声明的槽位；`required: true` 的槽位必须绑定（否则 `HMI005`）。
- 写槽位只能绑 `rw` / `wo` 点；读槽位只能绑 `ro` / `rw` 点（否则 `HMI008`）。

---

## 3. SOP：新增控件

1. 建目录 `frontend/src/widgets/<kebab-id>/`，写 `manifest.json` + `index.tsx`。
2. `manifest.json` 必须通过 `schemas/widget-manifest.schema.json`：
   - 必填：`schemaVersion`、`id`、`version`、`name`、`category`、`renderKind`、`defaultSize`、`resizable`、`rotatable`、`propsSchema`、`tagSlots`、`ports`、`topology`、`themeTokens`。
   - `category`：`electrical | control | display | equipment | annotation`；`renderKind`：`svg | image-overlay | composite`。
   - `propsSchema` 每项需 `type` + `title`；`type: "enum"` 必须给 `options`；`default` 类型须与 `type` 一致。
   - `tagSlots` 每项需 `label`、`dataTypes`、`direction`（`read | write`）、`required`。
   - `topology.role`：`none | source | conductor | switch | terminal`；`switch` 必须给 `conduction`。
   - `conduction.mode: "conditional"` 必须同时给 `whenSlot`、`equals`、`pairs`；`pairs` 中每个端口必须在该控件 `ports` 中**唯一**且 `electrical: true`。
   - 可选 `style` 只声明该控件支持的 `tone / variant / density / radius` 能力，不存实例值；实例值写入节点 `props`。未声明 `style` 的旧控件，这四个维度按全部能力支持；`showLabel` / `labelPosition` / `icon` 只在该控件 `propsSchema` 真有同名属性（或 `style` 显式声明）时可用，否则 CLI 报错。自有同名枚举（如 `variant: plain/badge/card`）保留旧语义，不参与通用维度。
3. `index.tsx` 为**纯受控组件**：只用传入的 `props` / `values` / `topology`，**严禁**自行发 HTTP/WS 请求、严禁读写全局单例。
4. 跑生成脚本，刷新文档与后端快照：
   ```powershell
   node frontend/scripts/gen-widget-ref.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   ```
   产出 `docs/widget-reference.md` 与 `schemas/widget-manifests.bundle.json`。二者为**生成物，禁止手改**。
5. 复跑 `--check` 确认零漂移：
   ```powershell
   node frontend/scripts/gen-widget-ref.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   ```

---

## 4. SOP：新增 `equipment-image` 实物图

> 纯静态品牌 LOGO、铭牌照与贴图优先用 `image`（零端口/零拓扑/零点位，支持 `contain/cover`、圆角、透明度与暗色浅底）；需要端口、带电着色或叠加热区的设备图才用 `equipment-image`。

1. 绘制或生成**透明底** SVG/PNG，放入 `projects/<name>/assets/`，文件名用小写 kebab-case（如 `transformer-35kv.svg`）。
   - **零外链**：不得引用 `http(s)://` 远程资源、`<image>` 外链、`xlink:href`、`@import`、在线字体。
   - 只允许 `xmlns="http://www.w3.org/2000/svg"` 这一个 URI。
   - 建议 `viewBox` 与图形等比，便于 `object-fit: contain` 缩放。
2. 画面节点写 `props.src`，取值为**相对 `assets/` 的路径**：
   ```jsonc
   "props": {
     "src": "transformer-35kv.svg",
     "label": "T01 主变压器",
     "subtitle": "35kV/3.1kV · 12500kVA",
     "topologyRole": "terminal",
     "enabledPorts": ["top", "bottom"],
     "overlays": [
       { "kind": "value", "slot": "temp1", "x": 0.26, "y": 0.13, "unit": "℃", "decimals": 1 },
       { "kind": "led",   "slot": "led1",  "x": 0.82, "y": 0.12, "label": "瓦斯", "color": "alarm" }
     ]
   }
   ```
   - 路径不存在或越界 → `HMI012` 错误。
   - `overlays` 坐标 `x`/`y` 为 `0..1` 相对比例，用于排列设备说明区的读数和状态。
   - `kind`：`led | value | badge`；`slot` 必须能匹配该控件的 `tagSlots` 或 `dynamicSlots`（如 `^temp[1-6]$`、`^led[1-8]$`）。
   - `topologyRole` 可选 `none | conductor | terminal`。默认位置的 `enabledPorts` 从 `top | bottom | left | right` 中选。只允许引用已启用的端口。

### 单独调整标签

移动电源、开关或设备的名称时，修改该节点的 `props.labelStyle`。规格使用 `props.subtitleStyle`。设备读数或灯的说明使用对应 `props.overlays` 项的 `labelStyle`。按信号名和原始数组查找目标，保留其它项和已有样式。

例如把名称从自动位置向右移动 12 像素、向上移动 8 像素并加粗，可在原样式中合入以下字段。

```json
{ "dx": 12, "dy": -8, "bold": true }
```

`dx`、`dy` 使用画布坐标，不受当前缩放比例影响。恢复自动位置时只删除这两个字段。其他可选字段包括 `fontSize`（8 到 48）、`color`（#RRGGBB）、`background` 和 `border`（布尔值）。改名沿用原 `label` 或 `subtitle`。调整读数说明时，只修改对应项的 `label`、`unit` 和 `decimals`（0 到 6）。更换显示单位不会换算采样值。保留原信号绑定和报警含义。

### 调整设备的连接点

仅 `equipment-image` 和 `state-equipment` 可以自定义连接点。先读取当前画面及其连线。用户没有要求调整连接点时，保留原配置。需要自定义时，用 `props.connectionPoints` 完整列出所有点，并移除该节点的旧 `enabledPorts`。例如将原顶部接线移至左起 25%，再在顶部 75% 处加一点，同时保留底部引出线。

```json
[
  { "id": "top", "side": "top", "offset": 0.25 },
  { "id": "p1", "side": "top", "offset": 0.75 },
  { "id": "bottom", "side": "bottom", "offset": 0.5 }
]
```

移动点时保留原 `id` 和连线的 `portId`。新增点用未占用的 `p1`、`p2` 等编号。上下边从左向右计，左右边从上向下计，位置为 0 至 1 的比例。禁止重复位置和编号。不要删除已接线的点。`[]` 表示无连接点。修改后复核端点和工程诊断。

---

## 5. 编辑 `tags.json` / `screens/*.json` 的规范

1. **只增不破坏**：新增点位/节点，不改既有 `id`（`id` 被画面引用，改名即断链）。
2. **`revision` 并发**：服务端保存走 `If-Match` + `expectedRevision`。外部 Agent 直接改盘后：
   - 浏览器旧会话保存会得到 `409 Conflict`，属预期保护，**不要**为了让保存通过而回退磁盘 `revision`。
   - 需要人工合流时，让用户在冲突条选择「重新加载磁盘版本」或「强制覆盖保存」。
3. **批量生成**：用脚本按等差/等比生成同构点位与节点，避免手抄导致编号重复或单位笔误（例如 `50.0 V` 应为 `50.0 Hz`、`绕组1温度` 不得重复）。
4. **坐标**：以 `canvas.gridSize` 为步长对齐；同一母线下的开关横向中心必须与母线端口 `x` 对齐（端口 `offset = (tapX - busX) / busWidth`）。
5. **母线动态端口**：`busbar` 的 `props.portCount` 只是**下限提示**，实际有效端口数 `N = min(max(portCount, portOffsets.length, 连线引用的最大 pN), 10000)`。
   - 需要自定义落点时同时写 `portOffsets`（`0..1` 比例数组，按 `p1..pN` 顺序）与 `portCount`。
   - 对未提供有效 `portOffsets[i-1]` 的端口 `p_i`，画布按 `min(1, (i - 0.5) / N)` 等距分布（分母是综合后的有效端口数 `N`，而非单独的 `portCount`）。
   - 多一路下引（如总进线）时，`portCount` 可保持业务口径（如 20 路馈线），`portOffsets` 多写 1 项给进线（此时 `N = 21`），二者不会冲突。
6. **母线端口方位 `portSides`（推荐显式声明）**：`portSide` 只能给**所有**动态端口一个统一方位，而真实一次图常是「上方进线 + 下方多路出线」。此时用 `props.portSides` 按 `p1..pN` 逐端口声明，与 `portOffsets` **一一对应、长度必须相等**：
   ```jsonc
   "props": {
     "portCount": 20,                       // 业务口径：20 路风机馈线
     "portOffsets": [0.0158, 0.0565, ...],  // 21 项：p1 总进线 + p2..p21 馈线
     "portSides": ["top", "bottom", ...]    // 21 项，与 portOffsets 严格同序
   }
   ```
   - **上方进线设 `'top'`，下方出线设 `'bottom'`**。若沿用默认 `portSide: "bottom"`，进线边会从母线下沿再绕回上方，X6 正交路由多出两个拐点（绕弯），既费阅读又容易压到相邻位号。
   - 端口方位必须与连线方向**自洽**：源端 `bottom` → 目标端 `top`（自上而下），或源端 `top` → 目标端 `bottom`（自下而上）。两侧同向（如 `bottom` → `bottom`）同样会触发绕弯，属典型错误。
   - `portSides` 缺省时回退到 `portSide`（再回退 `'bottom'`），因此**旧画面不受影响**，可按需逐个补齐。
7. **精确对齐 `|dx| == 0`**：端口绝对横坐标是 `busX + busWidth * portOffsets[i]`（浮点乘加）。要让端口与开关中心**严格**相等，不能靠手写 6 位小数，应按目标反解偏移：
   ```python
   offset = (targetX - busX) / busWidth          # 反解
   assert busX + busWidth * offset == targetX    # 必须精确成立
   ```
   若断言不成立（目标值在 IEEE double 下不可达），微调母线 `width` 几十像素即可找到可精确表示的宽度，比逐个凑小数稳定得多。
8. **垂直串联开关的位号**：`labelPosition: "top"` 的胶囊底边会落在控件上沿内 2px，正好压住 `top` 端口到静触点的垂直引线。**垂直串联（母线 → QF → QS/KM → 负载）优先用 `labelPosition: "left"`**，把位号让到导线左侧，右侧完整留给 `禁止并网` 联锁徽标（徽标固定 `left: calc(100% + 4px)`）。
   - 例外：开关贴近画布左边界（如 `x < 60`）时左置会越界，改用 `"right"`——此时需确认右侧没有联锁徽标，或把徽标一并让位。
   - 密集并排馈线（列距 ~88px、控件宽 56px）用 `"top"` 是安全的：位号胶囊宽约 56px，相邻仍有 ≥8px 缝隙；但要保证位号与上方母线 ≥28px、与下方开关 ≥8px。
9. **JSON 格式**：UTF-8 无 BOM，2 空格缩进，结尾换行；不得出现重复键。

---

## 6. 必跑校验闭环（每次改动后）

```powershell
# 1) JSON 语法
py -3 -c "import json,glob; [json.load(open(f,encoding='utf-8')) for f in glob.glob('projects/<name>/**/*.json',recursive=True)]; print('OK')"

# 2) 静态校验（唯一权威门禁，必须 0 error / 0 warn）
dotnet run --project backend/Hmi.Cli -- check projects/<name> --manifests schemas/widget-manifests.bundle.json; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 3) 点位反查（确认绑定落在预期节点）
dotnet run --project backend/Hmi.Cli -- refs projects/<name> <tagId>; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 4) 控件文档零漂移（仅当改过控件 manifest）
node frontend/scripts/gen-widget-ref.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

> Windows PowerShell 5.1 **不支持** `&&` / `||`，多命令用 `;` 并检查 `$LASTEXITCODE`。
> `hmi check` 退出码：有 `error` → `1`；仅 `warn` 或无问题 → `0`。**零 error 不等于零 warn**，本仓库门禁要求**两者皆为 0**。

### 诊断码速查

| 码 | 级别 | 含义 |
| :--- | :--- | :--- |
| `HMI001` | error | JSON 语法/结构或必需根字段缺失 |
| `HMI002` | error | `schemaVersion` 缺失或非 `"1.0"` |
| `HMI003` | error | 重复 ID（tag/device/screen/node/edge） |
| `HMI004` | error | 引用未知 `widgetId` |
| `HMI005` | error | 缺少必填 `tagSlot` 绑定 |
| `HMI006` | error | `tagBindings` 引用未定义 `tagId` |
| `HMI007` | error | Tag `dataType` 与槽位允许类型不符 |
| `HMI008` | error | 写槽位绑 `ro` 点，或读槽位绑 `wo` 点 |
| `HMI009` | error | 连线引用不存在的 `nodeId` / `portId` |
| `HMI010` | error | 报警阈值倒挂或负数 `deadband` / `delaySec` |
| `HMI011` | error | Modbus `scale == 0` 或非法字节序/功能码 |
| `HMI012` | error | 引用了不存在或越界的 `assets/` 图片 |
| `HMI013` | warn | 同设备下不同 Tag 映射到相同硬件地址 |
| `HMI014` | warn | 节点越出画布，或电气开关无连线 |

---

## 7. 红线（违反即回滚）

1. **严禁运行态直写 PLC / 设备**。所有写控制必须经后端 `POST /api/commands/write`（校验权限、`confirmed`、联锁后下发并写审计）。AI 只在开发/仿真态改工程文件。
2. **严禁原地修改历史样本** `东方电气上位机_200423/`、`界面截图/` 及对应 `.rar`。需要素材请在 `projects/<name>/assets/` 内新建。
3. **严禁手改生成物**：`docs/widget-reference.md`、`schemas/widget-manifests.bundle.json`。
4. **严禁复制 GPL / AGPL / LGPL 代码**，严禁复制 `FluentHMI-Studio` 源码（洁净室）。
5. **严禁引入外部 CDN**（在线字体、图标库、脚本、CSS），运行态须完全离线可用。
6. **严禁越界**：只改本任务授权的目录；不递归派生 Sub-Agent；未经明确授权不 `git commit` / `git push`。
7. **不伪造门禁**：未实测的层级标注「待验收」，严格区分源码单测 / 仿真 / 真实设备。

---

## 8. 参考实现

`projects/dec-12mw-demo/` 是完整范例，可直接对照：

| 文件 | 规模 | 演示要点 |
| :--- | :--- | :--- |
| `project.json` | 2 画面 | `main-power`（默认）、`lv-switchgear` |
| `tags.json` | 3 设备 / 210 点位 | `sim-1` 启用；`plc-s7-1`、`meter-mb-1` 预留禁用；`T02.I1` 为 `bad` 质量断线演示；`4AH.1QF.interlock` 默认 `true` |
| `screens/main-power.json` | 47 节点 / 22 连线 | 1AH–4AH 主母线、QF+QS、环网柜、T01/T02 实物图叠加、绕组温度 1–6、联锁徽标 |
| `screens/lv-switchgear.json` | 88 节点 / 52 连线 | 1DB/2DB/3DB、20 路风机馈线 `3D.1QF..20QF` + `3D.1KM..20KM` |
| `assets/*.svg` | 4 张 | 变压器、环网柜、变频柜、风电机组（零外链矢量） |
