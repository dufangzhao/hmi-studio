# Phase 3 设计定稿：融合方案 D + 控件库第二轮 + 样式契约

> 本文记录用户在 2026-12-11 拍板的视觉融合方向、控件库补齐范围与「控件自定义样式接口 + Skill」契约。实现与验收均以此为准。

## 1. 视觉融合决策（方案 D）

| 区域 | 决策 |
|---|---|
| 左侧控件库 | **紧凑网格**：一行 2–3 个控件，24px 小图标 + 短名称；分组可折叠；搜索框保留；**明亮 / 暗色一键切换**（`data-theme`）。 |
| 右侧 AI 栏 | 采用 **A 的当前选中元素上下文条**、AI 助手图标与左侧小头像；采用 **B 的大圆角、气泡层次与底部悬浮输入框/圆形发送按钮**；采用 **B 的工具轨迹浅灰底** 与 **Diff 卡内部逐行变更详情**（增/改/删色条 + 变更码）。 |
| 中间画布 | **B 的圆角与留白 + A 的画布密度**；支持 **C 的暗色主题**；设备以**控件图标/符号为主体视觉**，文字只作补充（名称 + 至多 2 行关键读数），禁止大白框堆字。 |
| 主题 | 明亮为默认，暗色通过工具栏切换；两套 Token 同名，画布网格/连线在暗底下不产生摩尔纹。 |
| 选中反馈 | 选中元素显示圆角描边 + 8 个圆形手柄 + 上下文条同步；AI 侧栏显示「当前选中：…」。 |

### 后续功能（已记录，暂不实现）

- 工具栏新增「**拾取元素**」按钮：启用后点击画布元素，自动把 `screenId / nodeId / widgetId / label / 绑定点位` 写入 Agent 上下文，便于快速定位与精准修改；再次点击退出拾取。交互参考方案 A 的上下文条。

## 2. 控件样式契约 v1（供内置 Agent 调用）

### 2.1 通用样式属性（所有控件可选）

| 属性 | 类型 | 取值 | 说明 |
|---|---|---|---|
| `tone` | enum | `auto / neutral / accent / warning / alarm / success` | 语义色调；`auto` 由状态/质量决定 |
| `variant` | enum | `solid / soft / outline / ghost` | 表面填充风格 |
| `density` | enum | `compact / normal / large` | 内边距与字号档位 |
| `radius` | enum | `none / sm / md / lg / pill` | 圆角档位，映射主题 Token |
| `showLabel` | boolean | — | 是否显示名称 |
| `labelPosition` | enum | `top / bottom / left / right / inside` | 文字位置 |
| `icon` | string | 内置图形名或 `assets/` 相对路径 | 图标覆盖；留空用控件默认图形 |

### 2.2 Manifest 声明

新增可选 `style` 块，声明本控件支持哪些样式能力，Agent 只设置被声明的属性：

```json
"style": {
  "tone": ["auto", "neutral", "accent", "warning", "alarm", "success"],
  "variant": ["solid", "soft", "outline"],
  "density": ["compact", "normal"],
  "radius": ["sm", "md", "pill"]
}
```

- 未声明 `style` 的旧控件按「全部支持」处理。
- `style` 只描述能力，不存值；值仍写进 `props`，走现有 Schema/属性面板/CLI 校验。
- 所有取值必须映射到 `--hmi-*` Token，禁止硬编码颜色。

### 2.3 自定义视觉资源

- 位图/矢量资源：`props.icon` 或 `props.src*` 指向工程 `assets/` 相对路径，由 `/api/assets` 提供。
- 新增控件（React 组件）仍需代码与构建，不在运行态由 Agent 动态生成；Agent 的「自定义样式」限定为**选择内置控件 + 设置样式属性 + 覆盖图标/图片**。

### 2.4 Skill

- 新增 `skills/hmi-widget-authoring/SKILL.md`：说明 Manifest 契约、样式属性、标准电气符号规范、如何选型/组合控件、如何校验（CLI + Schema），以及禁止事项（不得硬编码颜色、不得绕过受控写接口）。
- 与现有 `skills/hmi-authoring/SKILL.md` 互相引用；后端 AI 工具描述中补充「可读取控件清单与 style 能力」。

## 3. 控件库第二轮（FameView 全量种类补齐，共新增 15 个）

| 类别 | 控件 | 标准画法与功能要点 |
|---|---|---|
| electrical | `fuse` 熔断器 | IEC 矩形熔断体 + 贯穿线，动作态红色 |
| electrical | `earth-switch` 接地开关 | 刀闸 + 接地符号（三横线递减），合位导通 |
| electrical | `surge-arrester` 避雷器 | 矩形 + 向下箭头/间隙符号，动作计数可选 |
| electrical | `cable-head` 电缆头 | 终端头轮廓 + 三芯示意，带电着色 |
| electrical | `motor` 电动机 | 圆 + `M`，运行/停止/故障三态，可旋转 |
| electrical | `generator` 发电机 | 圆 + `G`，并网/脱网状态，可旋转 |
| electrical | `flow-arrow` 潮流/流向箭头 | 可旋转四向，按功率正负或带电状态切换方向与颜色（对齐 `箭头下(0/1)`） |
| control | `numeric-input` 数值设定 | 数值 + 单位 + 步进/确认，写 float/int，二次确认 |
| control | `switch-pair` 分合闸组 | 合闸/分闸双按钮，互斥状态，确认后写点 |
| control | `toggle-switch` 拨动开关 | 二态切换（模式使能/辅助回路），走 `command-panel` 二次确认（对齐 `switch(0/1)`） |
| display | `trend-sparkline` 迷你趋势 | 内嵌折线（ECharts 懒加载或轻量 SVG），时间窗可选 |
| display | `clock-display` 时钟 | 日期 + 时间 + 可选时区，等宽数字 |
| display | `synchroscope` 同期表 | 电网/机组双圈对比 + 旋转同步绿点 + 压差/频差/相差读数（对齐 `同期表/`） |
| annotation | `group-frame` 分组框 | 标题条 + 圆角边框 + 可选色调，不含拓扑 |
| annotation | `image` 图片 | 零端口/零拓扑/零点位；支持选取工程 `assets/` 图片（预置 `assets/fameview/logos/` 等品牌 LOGO 与静态配图）、`fit`（contain/cover）、圆角与透明度、可选标题/副标题、暗色主题浅底衬托或反色适配，统一承接品牌 LOGO、铭牌照与静态贴图 |

### 补导入 `MyFile` 遗漏资产（仅复制副本，严禁改源）

- `assets/fameview/logos/`：`CMIE.png`、`CMIE透明.png`、`上海电气标志.jpg`、`长航LOGO.jpg`、`中机国际图标.jpg`、`logo.jpg`、`登录界面/logo.png`（重命名为 `login-logo.png`）
- `assets/fameview/animated/`：`稀油站.gif`、`滤波柜.gif`、`BCU.gif`、`INV.gif`、`bianyaqi.gif`、`pingtai.gif`、`xyz.gif`（供 `state-equipment` 停机静图 ↔ 运行 GIF 切换）
- `assets/fameview/devices/` 补充：`电机(头).png`、`电机(整机).png`、`东电电机.png`、`联轴器.png`、`横杆(短).png`、`XYZ front top.png`
- `assets/fameview/synchroscope/`：`表盘.png`、`表1.png`、`表2.png`、`表3.png`、`绿点.png`、`选择底图.png`
- `assets/fameview/decor/`：`允许并网.png`、`禁止并网.png`、`提示底框(红/绿).png`、`分组背景.png`、`分组标题(灰).png`、`白色框带阴影.png`、`浅蓝框带阴影.png`

> 电气符号优先保持 IEC/GB 标准特征（圆框、触点、刀闸、接地、互感器绕组），不为了「好看」牺牲可辨识度。

## 4. 波次

| Wave | 内容 | 承担 |
|---|---|---|
| W3-D1 | 融合方案 D 预览（明亮 + 暗色两页，已定稿） | DSH |
| W3-D2a | 电气/设备符号 7 个 + 通用样式属性 + 补导入 `MyFile` 资产（含 `logos/`、`animated/` 等） | DSH |
| W3-D2b | 控制/显示/标注 8 个（含 `synchroscope`、`toggle-switch`、`image`）+ `skills/hmi-widget-authoring/SKILL.md` | DSH |
| W3-D3 | 主题 Token 落地（明亮/暗色）+ 紧凑控件库 + AI 侧栏融合 | DSH |
| W3-D4 | 「拾取元素 → Agent 上下文」功能 | 后续 |
| Gate | 每个实施波次后独立只读复核 | Codex |

## 5. 验收

- 预览 D 在 1440×900 下明亮/暗色两页完整、无溢出、零外链。
- 控件库 32 个控件（17 + 15）图标清晰、紧凑网格可切换明暗；Manifest 全部过 Schema，生成物零漂移。
- 样式属性在属性面板可编辑，AI Skill 能被内置 Agent 读取并正确选型。
- 写控制仍只走 `command-panel`，身份/质量/联锁门控与热重载撤回不回退。
