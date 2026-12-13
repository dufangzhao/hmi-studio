---
name: hmi-widget-authoring
description: 在本仓库的 AI 原生 Web HMI 平台中按 Manifest / props / style 契约选用、组合与校验控件，覆盖样式能力、工程 assets 图片、IEC 电气符号、同期表/趋势/时钟等显示件与 command-panel 受控写入。用于外部 Coding Agent 在不硬编码颜色、不绕过写控制门禁的前提下生成可校验的画面。
---

# HMI Widget Authoring Skill

面向**工程开发态 / 仿真态**的控件选型、组合与画面生成手册。与 [`hmi-authoring`](../hmi-authoring/SKILL.md) 互为补充：

- 工程 / 点表 / 画面 JSON 的字段与 CLI 门禁见 `hmi-authoring`。
- 控件 Manifest、`props`、`style` 能力、资源与受控写入见本文件。

> 唯一准绳：`schemas/widget-manifest.schema.json`、各控件 `frontend/src/widgets/<id>/manifest.json` 与 `docs/widget-reference.md`。
> 本文件与 Schema 冲突时，**以 Schema 为准**，并回报冲突。

---

## 1. 开工前必读

| 步骤 | 读取 | 用途 |
| :--- | :--- | :--- |
| 1 | `schemas/widget-manifest.schema.json` | Manifest 必填字段、`style` 能力枚举、槽位与拓扑约束 |
| 2 | `docs/widget-reference.md` | 32 个控件的实际属性、槽位、端口、拓扑与 `style` 能力速查 |
| 3 | `frontend/src/widgets/<id>/manifest.json` | 真实默认值与能力声明（文档可能滞后） |
| 4 | `frontend/src/widgets/_shared/style.ts` | `readStyle` / `styleData` / `resolveWidgetStyle` / `styleFormProps` 的消费语义（能力、面板、默认值的唯一来源） |
| 5 | 目标工程 `projects/<name>/` 的 `project.json` / `tags.json` / `screens/*.json` | 复用既有分组、命名、网格与绑定 |

内置 Agent 的 `list_widgets` 工具直接返回 `project.Widgets.Json`（控件清单快照），其中包含每个控件的 `propsSchema`、`tagSlots`、`ports`、`topology` 与可选的 `style` 能力；需要选型时先读取它，再读取 `docs/widget-reference.md` 的生成速查。

---

## 2. Manifest / props / style 契约

### 2.1 Manifest

每个控件目录包含 `manifest.json` + 默认导出的 `index.tsx`。Manifest 必填：

- `schemaVersion`（`"1.0"`）、`id`、`version`、`name`、`category`、`renderKind`。
- `defaultSize`、`resizable`、`rotatable`。
- `propsSchema`、`tagSlots`、`ports`、`topology`、`themeTokens`。
- 可选：`faceplate`、`dynamicPorts`、`dynamicSlots`、`style`。

`category` 取值：`electrical | control | display | equipment | annotation`。
`renderKind` 取值：`svg | image-overlay | composite`。
`topology.role` 取值：`none | source | conductor | switch | terminal`；`switch` 必须声明条件导通。

### 2.2 style 只声明能力，值写 props

`style` 只描述该控件**实际支持**哪些样式维度，不存实例值：

```json
"style": {
  "tone": ["auto", "neutral", "accent", "warning", "alarm", "success"],
  "variant": ["solid", "soft", "outline", "ghost"],
  "density": ["compact", "normal", "large"],
  "radius": ["none", "sm", "md", "lg", "pill"]
}
```

- 实例值写入节点 `props.tone` / `props.variant` / `props.density` / `props.radius`，仍走现有 Schema、属性面板与 CLI 校验。
- **未声明 `style` 的旧控件：四个颜色/形状维度按“全部支持”处理**（`resolveWidgetStyle`），不得为了统一而回填或破坏旧 Manifest；但 `showLabel` / `labelPosition` / `icon` 只在该控件 `propsSchema` 真有同名属性（或 `style` 显式声明）时可用，CLI 会拒绝画布根本不消费的装饰键。
- 控件自有同名枚举（如 `text-label.variant` 的 `plain/badge/card`）保留旧语义，不参与通用 `variant`；若自有枚举本身是通用取值，它就是属性面板的实际可设置域，`style` 只能收窄。
- 属性面板只渲染 `propsSchema` 中声明的键；因此 `propsSchema` 的样式枚举必须与 `style` 能力一致，避免出现“设置后无效”的选项。
- 所有取值映射到 `--hmi-*` Token；**禁止硬编码颜色**。

### 2.3 通用样式属性

| 属性 | 取值 | 语义 |
| :--- | :--- | :--- |
| `tone` | `auto / neutral / accent / warning / alarm / success` | 装饰层语义色；`auto` 由状态/质量决定 |
| `variant` | `solid / soft / outline / ghost` | 表面填充风格 |
| `density` | `compact / normal / large` | 内边距与字号档位 |
| `radius` | `none / sm / md / lg / pill` | 圆角档位，映射主题 Token |
| `showLabel` | boolean | 是否显示名称；仅控件已有同义属性时可用 |
| `labelPosition` | `top / bottom / left / right / inside` | 文字位置；取值以控件同名枚举为准 |
| `icon` | 内置图形名或 `assets/` 相对路径 | 仅非安全装饰用途；安全符号不开放 |

**安全优先级**：带电/失电/未知、熔断/故障、联锁、坏质量等安全状态色永远优先于 `tone`。不得用样式把未知态或告警态“染回正常”。`icon` 只接受 `style.ts` 内置图形白名单或工程 `assets/` 内的本地图片，非法值不渲染；**不得用图标覆盖带电、开关、熔断、故障等关键状态**。

可用性以 `docs/widget-reference.md` 的「样式能力」表或内置 `list_widgets` 的 `style` / `propsSchema` 为准：先确认控件支持，再写 `props`。拿不准时先跑 `hmi check`——它按同一份规则拒绝未声明维度与非法枚举。

---

## 3. 资源与图片

### 3.1 `image` 与 `equipment-image` 的分工

| 控件 | 用途 | 端口/拓扑/点位 |
| :--- | :--- | :--- |
| `image` | 品牌 LOGO、铭牌照、静态配图、装饰贴图 | 零端口 / 零拓扑 / 零点位 |
| `equipment-image` | 设备实物图、状态灯、数值与徽标 | 有端口与拓扑角色 |
| `state-equipment` | 多状态设备图（停机静图 ↔ 运行 GIF） | 有端口与状态/转速槽位 |

实物图和多状态设备图使用[设备连接点规则](../hmi-authoring/SKILL.md#调整设备的连接点)。控件图、说明和实时读数各自留出空间。连接点使用画布给出的实际位置和各自状态。禁止将端口数量用作柜内单元数量。

### 3.2 路径规则

- `props.src` 必须是**工程 `assets/` 目录下的相对路径**，例如 `fameview/logos/CMIE.png`、`fameview/synchroscope/表盘.png`。
- 读取统一走 `getAssetUrl`：拒绝绝对 URL、`http(s)://`、`//host/...`、`..`、反斜杠与空段；由 `/api/assets` 提供，后端再做包含性校验。
- 禁止外链 CDN、在线字体、远程 SVG/图片。
- 可引用已导入的素材族：`fameview/logos/`、`fameview/animated/`、`fameview/devices/`、`fameview/synchroscope/`、`fameview/decor/`、`fameview/buttons/`、`fameview/lights/`、`fameview/displays/`、`fameview/switch/`、`fameview/symbols/`。
- 不修改素材原件；新增素材只复制/新增到目标工程 `assets/`。

### 3.3 暗色主题

`image` 的 `darkBacking` 默认开启：暗色主题下给透明底品牌图一个由主题 Token 派生的浅底衬托。照片/深底图可关闭。禁止用固定白色/黑色字面量实现。

---

## 4. IEC / GB 电气符号规范

- 电气符号优先保持标准特征：圆框、触点、刀闸、接地三横线、互感器绕组、熔断体矩形。
- 不为了“好看”牺牲可辨识度；符号本体几何不随 `tone` / `density` 变形。
- 三态着色统一：`energized` / `deenergized` / `unknown`；未知态必须用 `--hmi-unknown` + 虚线，**不得**画成确定失电。
- 开关类：`status` 可靠为真才条件导通；`cmdClose` / `cmdOpen` 只写 `true`。
- 互感器/变压器、熔断器、避雷器、电缆头、电机、发电机、潮流箭头的端口与拓扑角色以各自 Manifest 为准；不得自行新增或猜测端口。

---

## 5. 控件选型与组合

### 5.1 选型速查

| 场景 | 首选控件 | 关键约束 |
| :--- | :--- | :--- |
| 一次接线/电气间隔 | `breaker-qf`、`disconnector-qs`、`contactor-km`、`busbar`、`power-source` | 端口、条件导通与联锁 |
| 命令按钮/档位/导航 | `push-button`、`selector-switch`、`nav-button` | 写点只经 `command-panel` |
| 数值设定 | `numeric-input` | 写 float/int；范围/步进/整数边界 |
| 分合闸组 | `switch-pair` | 双写点互斥；反馈未知时两键禁用 |
| 二态使能/辅助回路 | `toggle-switch` | 显式写 `true/false`；状态必填 |
| 数值/状态显示 | `numeric-box`、`status-led`、`status-badge`、`analog-gauge` | 坏质量显示 `----` / 未知 |
| 趋势/时钟 | `trend-sparkline`、`clock-display` | 趋势只用运行态滚动采样；时钟等宽数字 |
| 同期 | `synchroscope` | 三路读数全可靠且阈值有效才可同期 |
| 设备实物 | `equipment-image`、`state-equipment` | 透明底、零外链 |
| 分区/文字/图片 | `group-frame`、`text-label`、`image` | 零端口零拓扑，不遮挡交互控件 |

### 5.2 组合原则

1. **一个设备一个主符号**：设备以控件图标/符号为主体，文字只作位号 + 至多两行关键读数。
2. **分组框只做背景**：`group-frame` 在运行态 `pointer-events: none`，放在底层，不遮挡开关/按钮。
3. **图片不替代符号**：静态 `image` 不参与拓扑；需要带电着色/端口连线的设备用电气符号或 `equipment-image`。
4. **同期表三路必填**：`voltageDiff` / `frequencyDiff` / `phaseDiff` 必须绑定可靠遥测；缺一路即未知态。
5. **趋势不伪造历史**：`trend-sparkline` 只绘制运行态收到的滚动采样；需要完整历史用既有趋势弹窗。
6. **标注层不与操作层抢点击**：`text-label` / `image` / `group-frame` 不应压住写控件的点击区域。

---

## 6. 受控写入

所有新增写控件（`numeric-input`、`switch-pair`、`toggle-switch`，以及既有 `push-button` / `selector-switch` / 开关类）统一走 `command-panel`：

1. 画布运行态通过 `.hmi-widget-host[data-faceplate]` 打开面板；控件内**不得**自行挂写请求或绕过面板。
2. 面板只调用唯一受控接口 `POST /api/commands/write`（前端 `writeCommand`），必须携带 `confirmed: true`、`screenId`、`nodeId`、冻结的 `interlockTag`（如已绑定）与操作原因。
3. 以下任一条件必须禁用下发并说明原因：
   - 身份未就绪、未登录或角色低于 `operator`；
   - 只读会话、画面热重载中、实时通讯断开；
   - 联锁点生效、缺失或质量不可信；
   - 已绑定的反馈/档位/状态/当前值缺失、质量不可信或类型不符；
   - 数值超出范围、非有限数、整数写点收到小数、范围/步进配置无效。
4. 待确认快照必须冻结 `actionSlot`、写点、目标值、档位表、数值边界、联锁绑定；绑定变化或热重载立即撤回确认。
5. 重复确认必须只下发一次（提交中守卫）；后端仍会校验权限、联锁、写点绑定与值兼容。
6. **禁止**接真实 PLC、绕过联锁、直写设备、在运行态修改工程文件或弱化既有门禁。

---

## 7. 检验方式

```powershell
# 1) 控件清单 → 文档/快照零漂移
node frontend/scripts/gen-widget-ref.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 2) 前端类型、单测与构建
pnpm --dir frontend exec tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend test -- --run; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 3) 工程静态校验（唯一权威画面门禁）
dotnet build backend/HmiPlatform.sln -c Release --nologo; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
backend/Hmi.Cli/bin/Release/net10.0/hmi.dll check projects/<name> --manifests schemas/widget-manifests.bundle.json
```

- 32 个 Manifest 必须逐份通过 Draft 2020-12 Schema 校验。
- `hmi check` 要求 **0 error / 0 warn**；`--check` 生成物零漂移。
- 控件单测至少覆盖：正常/未知/坏质量、空值、无效数值边界、联锁/只读/断线、绑定变化与热重载撤回、重复确认。
- 区分源码单测 / 仿真数据 / 真实设备；未执行的层级标注“待验收”。

---

## 8. 红线

1. 不硬编码颜色；只使用 `--hmi-*` Token 或由 Token 派生的 `color-mix`。
2. 不引入外部 CDN、在线字体、远程图片或脚本。
3. 不修改历史只读样本 `东方电气上位机_200423/`、`界面截图/` 及对应 `.rar`。
4. 不手改生成物 `docs/widget-reference.md`、`schemas/widget-manifests.bundle.json`。
5. 不绕过 `command-panel` / `POST /api/commands/write` 直写设备，不弱化联锁、质量与身份门控。
6. 不用样式把未知/告警/联锁状态伪装成正常。
7. 不越界修改未授权目录；不递归派生 Sub-Agent；未经明确授权不 `git commit` / `git push`。
