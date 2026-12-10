# 工业 Web HMI 视觉与交互规范（`ui-spec.md`）

> 工作包：`WP-0B`（Phase 1 视觉与交互基线）  
> 适用范围：`WP-1B`（主题注入与 AntV X6 v3 画布样式）、`WP-2A`（9 核心控件与 `switch-control` Faceplate）、`WP-2B`（主壳层、编辑态三栏、冲突/重载提示、模拟器抽屉、`?mode=embed`）  
> 视觉溯源：传承 `界面截图/主界面.png`、`低压配电.png`、`开关控制.png`（CMIE 12MW 风电试验站一次接线图）的浅蓝工程可读性与红带电/灰失电工业语义，去除 2019 时代厚重 3D 胶囊渐变、亮黄绿 LCD 刺眼对比与无确认弹窗风险，升级为扁平克制、双主题一致、离线零外链的现代工业 HMI 体系。

---

## 1. 双主题 CSS Token 色值表

主题通过根节点属性 `data-hmi-theme="engineering-light" | "control-dark"` 切换；项目级 `themes/*.json` 允许按同名 CSS 变量覆盖。

### 1.1 核心 16 语义色 Token（严格对齐 `design.md` §4.4）

> 所有前景语义色在对应主题的 `--hmi-bg-canvas` 与 `--hmi-surface` 上均已通过 WCAG 2.1 AA（≥ 4.5:1）实测校核。

| Token 变量名 | `engineering-light`（浅蓝工程风） | `control-dark`（暗色中控风） | 语义与使用边界 | 对比度校核（Canvas / Surface） |
| :--- | :--- | :--- | :--- | :--- |
| `--hmi-bg-shell` | `#E6EEF5` | `#0B1018` | 外层壳体背景（顶部栏底、面板间隙底） | — |
| `--hmi-bg-canvas` | `#EDF4FA` | `#111824` | X6 画布主背景（传承 CMIE 浅蓝底 / 暗色防眩石板蓝） | — |
| `--hmi-grid-dot` | `#C3D3E2` | `#243247` | 编辑态 `10px` 网格点颜色（运行态不渲染网格） | 低干扰背景纹理 |
| `--hmi-surface` | `#FFFFFF` | `#172131` | 卡片、左右面板、数值框、输入框、弹窗主底色 | — |
| `--hmi-surface-elevated` | `#F6F9FC` | `#1F2C40` | 悬浮工具条、表格表头、下拉菜单、按钮悬停层 | — |
| `--hmi-border` | `#C6D4E1` | `#2D3E57` | `1px` 分割线、面板边框、未选中控件外框 | — |
| `--hmi-text-primary` | `#0F172A` | `#E6EDF6` | 主标题、位号、遥测数值、核心按钮文字 | Light `16.1 / 17.9` · Dark `15.1 / 13.7` |
| `--hmi-text-muted` | `#475569` | `#90A2B9` | 单位、副标签、点位 ID、占位符、`bad` 态 `----` | Light `6.8 / 7.6` · Dark `6.8 / 6.2` |
| `--hmi-energized` | `#CF2420` | `#F45044` | 拓扑**带电**与开关**合闸**主色（GB/IEC 电力红） | Light `4.8 / 5.4` · Dark `5.2 / 4.7` |
| `--hmi-deenergized` | `#5B6B7F` | `#7E90A8` | 拓扑**失电**与开关**分闸**主色（冷钢灰） | Light `4.9 / 5.5` · Dark `5.5 / 5.0` |
| `--hmi-unknown` | `#B45309` | `#F59E0B` | 拓扑**未知** / `bad`·`uncertain` 质量保守警示色（须配虚线） | Light `4.5 / 5.0` · Dark `8.3 / 7.5` |
| `--hmi-good` | `#15803D` | `#22C55E` | 正常状态灯、WS 已连接、指令成功反馈 | Light `4.5 / 5.0` · Dark `7.8 / 7.1` |
| `--hmi-alarm-high` | `#B91C1C` | `#F87171` | 高级告警、联锁禁止文字/边框、错误诊断、危险操作 | Light `5.8 / 6.5` · Dark `6.4 / 5.9` |
| `--hmi-alarm-warn` | `#C2410C` | `#FB923C` | 预警、409 版本冲突提示、断线/未知次级高亮 | Light `4.7 / 5.2` · Dark `7.9 / 7.2` |
| `--hmi-interlock-bg` | `#FEE2E2` | `#45141A` | 联锁禁止徽标/警示条背景（文字配 `--hmi-alarm-high`） | Light `5.3` · Dark `5.6`（配 `--hmi-alarm-high`） |
| `--hmi-accent` | `#1D6FA5` | `#38BDF8` | 主交互强调色（CMIE 工程蓝 / 中控青蓝）、选中框、锚点 | Light `4.9 / 5.4` · Dark `8.3 / 7.6` |

### 1.2 补充基础 Token（字体、反色前景、圆角、阴影）

少量辅助 Token 供壳层与控件复用，避免硬编码：

| Token 变量名 | `engineering-light` | `control-dark` | 用途 |
| :--- | :--- | :--- | :--- |
| `--hmi-text-inverse` | `#FFFFFF` | `#0B1018` | 实心语义色块（主按钮、实心母线文字、实心徽标）上的高对比前景字（均 ≥ 5.0:1） |
| `--hmi-surface-alpha` | `rgba(255, 255, 255, 0.90)` | `rgba(23, 33, 49, 0.90)` | 叠加在 `equipment-image` 上方的半透明标签/胶囊底 |
| `--hmi-backdrop` | `rgba(15, 23, 42, 0.35)` | `rgba(4, 8, 15, 0.60)` | Faceplate / 替换控件弹窗背景遮罩（半透保留一次图上下文） |
| `--hmi-radius-sm` | `3px` | `3px` | 数值框、徽标、输入框、紧凑按钮 |
| `--hmi-radius-md` | `6px` | `6px` | 卡片、面板控件项、Toast、工具条按钮组 |
| `--hmi-radius-lg` | `8px` | `8px` | Faceplate 弹窗、抽屉头部、替换控件弹窗 |
| `--hmi-shadow-sm` | `0 1px 2px rgba(15, 23, 42, 0.08)` | `0 1px 3px rgba(0, 0, 0, 0.40)` | 悬浮工具条、数值胶囊、下拉项 |
| `--hmi-shadow-md` | `0 8px 24px rgba(15, 23, 42, 0.16)` | `0 10px 28px rgba(0, 0, 0, 0.55)` | Faceplate 弹窗、模拟器抽屉、409 冲突条 |
| `--hmi-font-sans` | 见 §2.1 | 见 §2.1 | 界面、标签与中文工程文字 |
| `--hmi-font-mono` | 见 §2.1 | 见 §2.1 | 遥测数值、位号编码、Tag ID、坐标、版本号 |

---

## 2. 离线字体栈与字号阶梯

**硬约束**：运行态与构建产物**零外部 CDN 请求**（严禁引用 Google Fonts、jsDelivr、外部图标 CSS）。图标统一使用本地内联 SVG（16×16 / 20×20，描边 `1.5px`）。

### 2.1 字体栈定义

```css
:root {
  --hmi-font-sans: 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei',
    'PingFang SC', 'Noto Sans CJK SC', system-ui, -apple-system, sans-serif;
  --hmi-font-mono: 'Cascadia Mono', 'Consolas', 'JetBrains Mono',
    'Courier New', ui-monospace, monospace;
}
```

### 2.2 等宽数字防抖规则（强制）

凡显示遥测数值、电压/电流/功率/温度、时间戳、画布坐标（`x/y/w/h`）、缩放百分比与 `revision` 的元素，**必须**启用：

```css
font-family: var(--hmi-font-mono);
font-variant-numeric: tabular-nums;
```

### 2.3 字号与字重阶梯

| 角色 | 字号 / 行高 | 字重 | 字体 | 典型场景 |
| :--- | :--- | :--- | :--- | :--- |
| `shell-title` | `15px / 20px` | `600` | `--hmi-font-sans` | 顶部栏工程名、Faceplate 弹窗位号标题 |
| `section-title` | `13px / 18px` | `600` | `--hmi-font-sans` | 面板标题、控件分类标题、母线名称 |
| `ui-body` | `12px / 18px` | `400/500` | `--hmi-font-sans` | Tab、按钮、属性检查器表单项、Toast |
| `telemetry-val` | `14px / 18px` | `700` | `--hmi-font-mono` | `numeric-box` 主数值（支持 `props.fontSize` 覆盖） |
| `widget-tag` | `11px / 14px` | `600` | `--hmi-font-mono` | 断路器/隔离开关/接触器位号（如 `3AH.1QF`、`3D.12KM`） |
| `micro-badge` | `10px / 14px` | `600` | `--hmi-font-sans` | `禁止并网` 徽标、质量戳标签、R/W 方向徽章 |

---

## 3. 通用状态视觉规则（跨控件统一）

### 3.1 电气拓扑三态（由服务端 `topology_state` 驱动）

| 拓扑态 | 主色 | 线型 / 填充规则 | 附加视觉 |
| :--- | :--- | :--- | :--- |
| `energized` | `var(--hmi-energized)` | 实线（`stroke-dasharray: none`） | 高辨识度红，不加炫光模糊 |
| `deenergized` | `var(--hmi-deenergized)` | 实线（`stroke-dasharray: none`） | 沉稳冷钢灰 |
| `unknown` | `var(--hmi-unknown)` | **虚线**（连线 `6 4`，开关内部 `4 3`） | 静态虚线（避免 150+ 连线集体跑马灯引发视觉疲劳）；开关右上角附 `12×12px` 琥珀 `?` 徽标 |

### 3.2 数据质量戳视觉（`TagRuntimeValue.quality`）

| `quality` | 数值类控件 (`numeric-box` / 叠加值) | 状态灯 (`status-led`) | 开关类 (`breaker-qf`/`qs`/`km`) |
| :--- | :--- | :--- | :--- |
| `good` | 正常显示数值 + 单位 | 正常按状态着色 | 正常按 `status` + `topology` 绘制 |
| `simulated` | 正常显示；可选右上角 `4px` `--hmi-accent` 仿真小圆点（仅仿真态提示） | 同 `good` | 同 `good` |
| `bad` | **强制显示 `----`**（禁止显示过期旧值），文字 `--hmi-text-muted`，边框 `1px dashed var(--hmi-unknown)`，整体 `opacity: 0.85` | 熄灭底色 + `1.5px dashed var(--hmi-unknown)` 外环 + `?` | 强制进入保守 `unknown` 态（琥珀虚线外圆 + 中立态虚线动触头 + `?` 徽标） |
| `uncertain` | **强制显示 `----`**，同 `bad` 弱化态并在 tooltip 注明「质量不确定」 | 同 `bad` | 同 `bad`（按 `design.md` §4.1 保守处理） |

### 3.3 联锁禁止徽标（`interlock` 生效态）

触发条件：`values.interlock?.value === true` **或** `values.interlock` 已绑定且质量为 `bad`/`uncertain`。
- **样式**：胶囊徽标，背景 `var(--hmi-interlock-bg)`，边框 `1px solid var(--hmi-alarm-high)`，文字 `var(--hmi-alarm-high)`，字号 `10px / 14px` `font-weight: 600`，内边距 `1px 5px`，圆角 `3px`，左侧带 `10×10px` 禁止圆斜杠 SVG 图标。
- **文案**：`props.interlockText`（默认 `禁止并网`）；若质量异常导致保守联锁，显示 `联锁异常`。
- **定位**：绝对定位于开关控件右侧上方偏移（`top: -6px; left: calc(100% + 4px)`）或底部居中（当紧凑排列如 20 路馈线时由 `props` 控制），**严禁遮挡中心触头与上下端口锚点**；`pointer-events: none` 不阻挡点击控件打开 Faceplate。

### 3.4 端口锚点视觉（运行态 vs 编辑态）

| 模式 | 默认态 | 悬停 / 连线吸附态 |
| :--- | :--- | :--- |
| **运行态 (`run`)** | **隐藏**（`r: 0` / `opacity: 0`），连线直接无缝抵接控件边界点 | 不交互 |
| **编辑态 (`edit`)** | 空心圆点 `r: 4px`（直径 `8px`），填充 `var(--hmi-surface)`，描边 `1.5px solid var(--hmi-accent)` | 放大至 `r: 5px`，填充 `var(--hmi-accent)`，外圈 `3px` 半透明 `color-mix(in srgb, var(--hmi-accent) 28%, transparent)` 磁吸晕环 |

### 3.5 未知/缺失控件兜底占位卡片（供 `WP-1B` 注册表兜底）

当画面引用未注册的 `widgetId` 时，渲染与节点尺寸一致的矩形卡片：底色 `var(--hmi-surface)`，边框 `1.5px dashed var(--hmi-unknown)`，居中显示警示图标 + `缺失控件: <widgetId>`（`11px` monospace `--hmi-unknown`），不抛异常崩溃。

---

## 4. Phase 1 九个核心控件视觉规格

所有 `widgetId`、`category`、`renderKind`、端口 ID 与 `tagSlots` 严格对齐 `design.md` §3.3 冻结表。

### 4.1 规格总览表

| `widgetId` | 默认尺寸 (`w×h`) | 主描边粗细 | 电气端口 | 核心视觉要点 |
| :--- | :--- | :--- | :--- | :--- |
| `power-source` | `64 × 48` | `2.5px` | `out`（bottom 0.5） | 顶部电源横条 + 下拉三角/圆符号 + 电压标签 |
| `busbar` | `320 × 24`（横）<br>`24 × 320`（纵） | `2px` 边框 / 实心导条 | 动态 `p1..pN` | 扁平工业导条（无 3D 胶囊渐变），支持 20 路等距馈线 |
| `breaker-qf` | `56 × 72` | `2.2px`（外圆/触头） | `top`, `bottom` | GB/IEC 圆框断路器：上触点 `×`，下触点枢轴动触头，上下端口独立着色 |
| `disconnector-qs` | `56 × 72` | `2.2px` | `top`, `bottom` | GB/IEC 圆框隔离开关：上触点横杠 `—`（T 头），动触头分闸左偏 30° |
| `contactor-km` | `56 × 72` | `2.2px` | `top`, `bottom` | GB/IEC 圆框接触器：上触点半圆弧钩 `⌒`，动触头分闸左偏 30° |
| `numeric-box` | `112 × 32` | `1px` | 无 | 双段/单段等宽数字卡片，含单位、标签、`----` 断线态、越限框占位 |
| `status-led` | `84 × 24`（带字）<br>`24 × 24`（纯灯） | `1.5px` | 无 | 扁平高对比环形指示灯（红/绿/灰/琥珀枚举）+ 右/左侧标签 |
| `equipment-image` | `160 × 120` | `1px`（仅选中/框选时） | 可选 `top/bottom/left/right` | 透明底设备 SVG/PNG 容器 + 相对坐标 (`0..1`) 叠加 LED/数值胶囊/热区 |
| `text-label` | `120 × 28` | `0px`（可选 `1px` 边框） | 无 | 自由文字/分区标题标注，支持字号/字重/对齐/背景/边框开关 |

---

### 4.2 逐控件精确绘制规范

#### ① `power-source`（拓扑电源根节点）
- **默认尺寸**：`64 × 48`（`viewBox="0 0 64 48"`），端口 `out` 位于 `(32, 48)`（`side: "bottom", offset: 0.5`）。
- **几何绘制**：
  - 居中圆环 `cx=32, cy=20, r=13`，描边 `2.5px`；内部绘制简化三相/交流正弦波 `M24 20 Q28 13 32 20 T40 20`（描边 `2px`）或实心上电源母排横杠。
  - 下引出线 `x=32, y=33..48`（描边 `2.5px`）直连 `out` 端口。
- **状态规则**：
  - `active` 为 `true`（且质量 `good`/`simulated`）或未绑定默认有电 → `--hmi-energized` 实线，圆内轻填充 `color-mix(in srgb, var(--hmi-energized) 12%, transparent)`。
  - `active` 为 `false` → `--hmi-deenergized` 实线，无填充。
  - `active` 质量为 `bad`/`uncertain` → `--hmi-unknown` 虚线（`4 3`）+ 右上角 `?` 徽标。
- **标签**：顶部上方居中（`11px` `--hmi-text-primary` `font-weight: 600`，如 `35kV 电源` / `400V 进线`）。

#### ② `busbar`（动态端口母线）
- **默认尺寸**：水平 `320 × 24`（垂直 `24 × 320`，由 `props.orientation: "horizontal" | "vertical"` 控制），最小厚度 `18px`，推荐 `22–24px`。
- **几何绘制**：
  - 扁平矩形导条，圆角 `rx=4px`，上下不加厚重 3D 高光渐变；主体填充由 `topology.state` 驱动：
    - `energized`：填充 `var(--hmi-energized)`，边框 `1px solid var(--hmi-energized)`。
    - `deenergized`：填充 `var(--hmi-deenergized)`，边框 `1px solid var(--hmi-deenergized)`。
    - `unknown`：填充 `color-mix(in srgb, var(--hmi-unknown) 22%, var(--hmi-surface))`，边框 `2px dashed var(--hmi-unknown)`。
  - **文字对比度保障**：
    - `energized` / `deenergized` 实心导条上，母线名（如 `1AH`、`2DB`、`3DB`）居中显示，颜色 `var(--hmi-text-inverse)`（Light 白字 / Dark 深蓝黑字，实测对比度 ≥ 5.3:1），字号 `12px` `font-weight: 700` `letter-spacing: 0.04em`。
    - `unknown` 浅底虚线导条上，文字改用 `var(--hmi-unknown)` 并附加 ` ?`。
- **动态端口 `p1..pN`**：
  - 水平母线默认沿 `bottom`（或 `props.portSide: "bottom" | "top"`）按 `offset = (i + 0.5) / portCount` 或 `props.portOffsets` 等距分布；在 `3DB` 20 路馈线场景（总宽约 `1560px`），相邻端口间距 ≥ `72px`，确保下方 `56px` 宽的 `3D.1QF..20QF` 互不重叠且留白 ≥ `16px`。

#### ③ `breaker-qf`（断路器 QF）、④ `disconnector-qs`（隔离开关 QS）、⑤ `contactor-km`（接触器 KM）

三类开关共享同一标准化几何骨架（对齐 `主界面.png` 与 `低压配电.png` 的圆框国标/IEC 一次符号），通过**上静触点符号**清晰区分：

- **默认尺寸与坐标系**：`56 × 72`（核心 SVG 区域 `viewBox="0 0 56 72"`）。
  - 端口锚点：`top` 位于 `(28, 0)`，`bottom` 位于 `(28, 72)`。
  - 外圆框：`cx=28, cy=36, r=16`，描边 `2.2px`，圆内底色 `var(--hmi-surface)`（使符号在浅蓝与暗底上都干净利落、不透出杂乱网格点）。
  - 上引线：`(28, 0) → (28, 26)`，描边 `2.2px`。
  - 下引线：`(28, 46) → (28, 72)`，描边 `2.2px`，下枢轴点实心小圆 `(28, 46), r=2.2`。
- **三类开关上静触点差异（位于 `(28, 26)`）**：
  - **`breaker-qf`（断路器）**：交叉叉号 `×` — 两条斜线 `(24, 22)→(32, 30)` 与 `(32, 22)→(24, 30)`，描边 `2px`。
  - **`disconnector-qs`（隔离开关）**：水平横杠 `—`（T 形头）— `(22, 26)→(34, 26)`，描边 `2.2px`。
  - **`contactor-km`（接触器）**：半圆弧钩 `⌒` — 上端点右侧开口弧 `M28 22 A4 4 0 0 1 28 30`（右向半圆，贴合 `低压配电.png` 中 `3D.1KM..20KM` 惯例），描边 `2px`、`fill="none"`。
- **动触头（Blade）三态形态**：
  - **合闸 (`status === true`, 质量有效)**：竖直实线 `(28, 46) → (28, 26)`，描边 `2.4px`，与上触点闭合导通。
  - **分闸 (`status === false`, 质量有效)**：向左侧张开 `30°` 实线 `(28, 46) → (18, 29)`，描边 `2.4px`，断口间隙清晰可见。
  - **未知 (`status` 缺失或质量为 `bad`/`uncertain`)**：向左侧张开 `15°` **虚线** `(28, 46) → (23, 28)`，`stroke-dasharray="3 2.5"`，描边色 `var(--hmi-unknown)`，外圆右上方叠加 `12×12px` 琥珀 `?` 圆形徽标。
- **上下端口独立着色规则（核心，供 `WP-2A` 严格实现）**：
  设 `topColor = colorOf(topology.ports.top ?? topology.state)`，`bottomColor = colorOf(topology.ports.bottom ?? topology.state)`，`isUnknownStatus = !statusVal || statusVal.quality === 'bad' || statusVal.quality === 'uncertain'`。
  - **上引线 + 上静触点（`×` / `—` / `⌒`）**：永远取 `topColor`（若 `top` 端口为 `unknown` 则同时应用 `stroke-dasharray="4 3"`）。
  - **下引线 + 下枢轴点**：永远取 `bottomColor`（若 `bottom` 端口为 `unknown` 则应用 `stroke-dasharray="4 3"`）。
  - **动触头（Blade）**：
    - `isUnknownStatus` → `var(--hmi-unknown)` 虚线；
    - 合闸时 → `colorOf(topology.state)`（此时上下已导通，色彩一致）；
    - 分闸时 → `bottomColor`（物理上动触头机械挂接在下枢轴端）。
  - **外圆框（Ring）**：
    - `isUnknownStatus` → `var(--hmi-unknown)` + `stroke-dasharray="4 3"`；
    - 合闸时 → `colorOf(topology.state)` 实线；
    - 分闸时 → `var(--hmi-deenergized)` 实线（若任一端口为 `energized`，外圆仍保持冷灰，避免操作员误以为开关已合闸！上引线红 + 下引线灰 + 张开刀闸即可一眼识别「上端带电、开关分闸」）。
- **位号标签排版**：
  - 支持 `props.labelPosition: "top" | "left" | "right" | "bottom"`（默认 `top`，位于控件上方 `2px` 处或紧凑胶囊内）。
  - 样式：`11px` `--hmi-font-mono` `font-weight: 600`，`color: var(--hmi-text-primary)`，极轻圆角描边胶囊（`background: var(--hmi-surface); border: 1px solid var(--hmi-border); border-radius: 3px; padding: 0 4px`），确保跨过密集导线时依然清晰可读（对应旧截图里的圆角位号框，但去除了过厚边框）。
- **交互态（运行态）**：悬停时外圆外侧出现 `2px` `color-mix(in srgb, var(--hmi-accent) 45%, transparent)` 提示环，`cursor: pointer`；点击触发 `onOpenFaceplate('switch-control', nodeId)`。

#### ⑥ `numeric-box`（遥测数值框）
- **默认尺寸**：`112 × 32`（支持 `props.showLabel` 开启左右双栏时扩展至 `168 × 32`）。
- **结构与排版**：
  - 容器：底色 `var(--hmi-surface)`，边框 `1px solid var(--hmi-border)`，圆角 `var(--hmi-radius-sm)`（`3px`），内边距 `0 8px`，Flex 居中对齐。
  - 若 `props.showLabel === true`（如 `绕组温度1`）：左侧标签区背景 `var(--hmi-surface-elevated)`，右边框 `1px solid var(--hmi-border)`，文字 `11px` `--hmi-text-muted`，不换行省略。
  - 右侧数值区：右对齐，主数值 `14px` `font-weight: 700` `--hmi-font-mono` `tabular-nums`，颜色 `var(--hmi-text-primary)`；单位（如 `kV` / `A` / `℃` / `kW`）间距 `4px`，字号 `11px` `font-weight: 500` `--hmi-text-muted`。
- **异常与占位态**：
  - `bad` / `uncertain` 质量：主数值渲染为 `----`（`--hmi-text-muted`），容器边框切为 `1px dashed var(--hmi-unknown)`，tooltip 显示 `通讯中断 / 质量异常`。
  - 越限告警态（预留 P2 样式类 `data-alarm="high" | "warn"`）：`high` 时边框 `1.5px solid var(--hmi-alarm-high)` + 背景 `var(--hmi-interlock-bg)`；`warn` 时边框 `1.5px solid var(--hmi-alarm-warn)`。

#### ⑦ `status-led`（遥信状态指示灯）
- **默认尺寸**：`84 × 24`（带标签）或 `24 × 24`（纯灯，`props.showLabel: false`）。
- **灯珠绘制**：
  - 直径 `12px` 正圆，外侧 `1.5px` 金属感细环（`border: 1.5px solid var(--hmi-border)`，**不用** 2019 塑料高光球）；内芯按 `props.onColor` / `props.offColor` 映射语义 Token：
    - 正常/运行/通讯正常：`var(--hmi-good)`
    - 告警/故障/跳闸：`var(--hmi-alarm-high)`
    - 预警/注意：`var(--hmi-alarm-warn)`
    - 断开/停止/默认未触发：`var(--hmi-deenergized)`（浅色主题内芯可降为 `#CBD5E1` 以明显区分灭灯与亮灯，深色主题 `#334155`）
  - 亮灯态增加克制外晕 `box-shadow: 0 0 0 2px color-mix(in srgb, <ledColor> 24%, transparent)`。
  - `bad` / `uncertain` 质量：内芯透明 + `1.5px dashed var(--hmi-unknown)` 边框 + 中央 `8px` `?`。
- **标签**：间距 `6px`，`12px` `--hmi-font-sans` `--hmi-text-primary`（如 `重瓦斯`、`轻瓦斯`、`远程控制`、`通讯`）。

#### ⑧ `equipment-image`（通用实物图容器）
- **默认尺寸**：`160 × 120`（允许自由缩放，图片保持 `object-fit: contain` 不拉伸变形）。
- **底图加载**：通过 `/api/assets/<props.assetPath>` 加载透明底 SVG/PNG；图片加载失败或未配置时显示虚线占位框（边框 `1.5px dashed var(--hmi-border)`，图标 + 提示 `未绑定设备图`）。
- **叠加层（`props.overlays` 相对坐标 `x: 0..1, y: 0..1`）**：
  - 支持在实物图表面按相对百分比叠加紧凑子元素（如变压器 `T01`/`T02` 上方的温度胶囊与瓦斯灯，或变频器状态灯）：
    - `led` 叠加：直径 `10px` 指示灯 + 可选 `10px` 紧邻胶囊标签（底色 `var(--hmi-surface-alpha)`，边框 `1px solid var(--hmi-border)`）。
    - `value` 叠加：紧凑数值胶囊（高 `20px`，内边距 `0 6px`，圆角 `3px`，底色 `var(--hmi-surface-alpha)`，字体 `11px` `--hmi-font-mono` `tabular-nums`，`bad` 质量同样显示 `----` + 琥珀虚线框）。
    - `label` 叠加：设备铭牌文本（如 `T01 · 35kV/3.1kV · 12500kVA`）。
- **故障/状态反馈**：当 `fault` 槽位为 `true` 时，容器外框显示 `2px solid var(--hmi-alarm-high)` 与右上角 `故障` 徽标；未选中且无故障时容器本身无边框（`border: none`），融入一次图画布。
- **可选端口**：按 `props.enabledPorts` 开放 `top`/`bottom`/`left`/`right` 电气锚点，遵循 §3.4 锚点规范。

#### ⑨ `text-label`（自由文字标注）
- **默认尺寸**：`120 × 28`。
- **可配视觉属性（经 `propsSchema` 驱动）**：
  - `text`（支持多行 `\n`）、`fontSize`（`11`–`24px`，默认 `12px`）、`fontWeight`（`normal` / `semibold` / `bold`）、`align`（`left` / `center` / `right`）、`tone`（`primary` / `muted` / `accent` / `alarm`）、`bordered`（`boolean`，默认 `false`）、`filled`（`boolean`，默认 `false`，开启时背景 `var(--hmi-surface-elevated)`）。
- **编辑态提示**：当 `bordered: false` 且 `filled: false` 时，编辑态悬停显示 `1px dashed var(--hmi-border)` 辅助框，避免空透明区域难以选中；运行态完全无辅助框。

---

## 5. 连线（Edge）样式规则

所有电气与信号连线采用 AntV X6 v3 正交路由（`router: 'orth'` 或自定义基于 `vertices` 的正交折线）+ 圆角拐点（`connector: { name: 'rounded', args: { radius: 4 } }`）。

### 5.1 四种 `kind` 线型规格

| `edge.kind` | 线宽 (`strokeWidth`) | 基础虚线 (`strokeDasharray`) | 圆角半径 | 端点箭头 | 典型用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `bus` | `4px` | 无（实线） | `4px` | 无 | 母线联络线、大电流主排连接 |
| `cable` | `2.2px` | 无（实线） | `4px` | 无 | 标准一次主回路、开关上下进出线、20 路风机馈线 |
| `dashed` | `2px` | `6 4` | `4px` | 无 | 环网联络电缆、备用/预充磁支路、二次跨区示意线（对应 `主界面.png` 红虚线） |
| `signal` | `1.5px` | `3 3` | `3px` | 末端 `6×6px` 实心小三角 | 测控信号、联锁逻辑示意、同期信号线 |

### 5.2 连线三态配色与特殊态

| 拓扑状态 | 描边颜色 | 虚线覆写规则 |
| :--- | :--- | :--- |
| `energized` | `var(--hmi-energized)` | 保持上表 `kind` 基础线型 |
| `deenergized` | `var(--hmi-deenergized)` | 保持上表 `kind` 基础线型 |
| `unknown` | `var(--hmi-unknown)` | **强制覆写为 `6 4` 虚线**（即使是 `bus`/`cable`），保证一眼区分「未知」与「确定带电/失电」 |

- **命中热区与编辑拐点**：
  - 不可见交互热区 `strokeWidth: 12px`（`stroke: transparent`），防止 `1.5–2.2px` 细线难以点中。
  - 选中态：底层叠加 `6px` 宽半透明 `color-mix(in srgb, var(--hmi-accent) 28%, transparent)` 选中光带；编辑态拐点（`vertices`）手柄为 `8×8px` 方形白底 `--hmi-accent` 边框节点，支持拖动、双击删点与边上单击加点。
  - 可选标签（`edge.label` / `voltageLevel`）：置于线中段，胶囊底色 `var(--hmi-surface)`，描边 `1px solid var(--hmi-border)`，`10px` `--hmi-font-mono` `--hmi-text-muted`。

---

## 6. 壳层与交互范式

### 6.1 运行态顶部栏（Run Mode Top Bar）

- **高度**：固定 `48px`，背景 `var(--hmi-surface)`，下边框 `1px solid var(--hmi-border)`，左右内边距 `16px`。
- **左区（身份与导航）**：
  - 工程标徽（`20×20px` 本地几何 SVG 图标）+ 工程标题（`15px` `font-weight: 600`，超宽截断）。
  - 纵向分割线（`1px × 20px`，`--hmi-border`）。
  - 画面 Tab 列表（如 `电力系统`、`低压开关柜`）：高度 `32px`，水平内边距 `12px`，圆角 `6px`。激活态文字 `var(--hmi-accent)` + 底色 `color-mix(in srgb, var(--hmi-accent) 12%, transparent)` + 底部 `2px` 指示条；未激活态 `var(--hmi-text-muted)`，悬停 `var(--hmi-surface-elevated)`。
- **右区（运行状态与全局动作，间距 `8px`）**：
  1. **WS 状态指示胶囊**：`8px` 实心圆点 + 文字（`已连接` `--hmi-good` / `重连中…` `--hmi-unknown` / `已断开` `--hmi-alarm-high`），点击可查看最近同步时间。
  2. **模拟器按钮**（仅 `dataSourceMode === 'simulator'` 且非 `production` 显示）：图标 + `仿真面板`，抽屉打开时呈激活态边框 `--hmi-accent`。
  3. **主题切换按钮**：一键切换 `engineering-light` ↔ `control-dark`（太阳/月亮本地 SVG 图标 + 文案 `浅蓝` / `暗色`）。
  4. **进入编辑按钮**（仅 `dev` 模式且非 `readonly=1` 显示）：次级强调按钮（边框 `--hmi-accent`，文字 `--hmi-accent`），文案 `编辑画面`。

### 6.2 编辑态三栏布局（Edit Mode Layout）

切入编辑态后，顶部栏右侧「编辑画面」变为「退出编辑」（有未保存修改时提示确认），主区域切换为三栏结构（占满 `calc(100vh - 48px)`）：

| 区域 | 宽度 / 高度 | 视觉与核心内容 |
| :--- | :--- | :--- |
| **左栏：控件库面板** | 固定 `232px`（`220–240px`），背景 `var(--hmi-surface)`，右边框 `1px solid var(--hmi-border)` | 顶部 `32px` 搜索框；下方按 `manifest.category` 分组折叠列表：`电气一次 (electrical)`、`监测显示 (display)`、`实物设备 (equipment)`、`标注文字 (annotation)`。每项高 `44px`，左侧 `28×28px` 迷你图标预览 + 控件名称，支持**拖拽到画布**或**点击插入画布中心**。 |
| **中栏：编辑工具栏 + X6 画布** | 弹性 `1fr`；顶部工具栏高 `40px`（背景 `var(--hmi-surface-elevated)`，下边框 `1px solid var(--hmi-border)`） | **工具栏从左到右**：① `保存`（主按钮，有脏改动时带圆点与 `Ctrl+S` 提示）+ `rev N` 等宽徽标；② `撤销 / 重做`（`Ctrl+Z` / `Ctrl+Y`）；③ `网格`开关 + `吸附`开关；④ 缩放组（`-` / `100%` / `+` / `适配画面`）；⑤ `插入文字`快捷按钮 + `删除选中`；⑥ 右侧贴边：`校验状态徽标`（`0 错误` `--hmi-good` / `N 错误` `--hmi-alarm-high`，点击拉起诊断列表）。<br>**画布区**：背景 `var(--hmi-bg-canvas)`，叠 `10px` `--hmi-grid-dot` 点阵，选中框 `1.5px solid var(--hmi-accent)` + `8×8px` 缩放手柄，对齐辅助线 `1px dashed var(--hmi-accent)`。 |
| **右栏：属性与绑定检查器** | 固定 `292px`（`280–300px`），背景 `var(--hmi-surface)`，左边框 `1px solid var(--hmi-border)`，纵向滚动 | **选中节点时**分 4 块：<br>1. **节点头**：控件名 + `nodeId`（mono）+ 显眼按钮 **「替换控件」**（点击打开替换弹窗：按类别选目标控件，实时预览将保留/丢弃的 `tagBindings` 与 `ports`，确认后单事务入 Undo 栈并弹 Toast 汇报丢弃项）。<br>2. **几何与层**：`X / Y / W / H`（2×2 紧凑等宽输入）、`旋转角度`、`Z 轴层级`、`锁定`开关。<br>3. **动态属性（由 `manifest.propsSchema` 生成）**：`string`→单行/多行输入、`number`→数字输入、`boolean`→拨动开关、`enum`→下拉框。<br>4. **Tag 变量绑定（由 `manifest.tagSlots` 生成）**：每槽显示槽位中文名 + 必填红星 `*` + 方向徽章（`R` 蓝 / `W` 橙）+ 允许类型提示；下方为可搜索 Tag 下拉选择器（按 `dataTypes` 与 `direction` 过滤合法点位）+ 实时值与质量预览。<br>**选中连线时**：`kind` 下拉（`bus`/`cable`/`dashed`/`signal`）、`voltageLevel`、`label`、拐点数显示与「重置为自动正交」按钮。<br>**未选中时**：画面级设置（标题、画布宽高、`gridSize`、`themeOverride`）。 |

### 6.3 `switch-control` 二次确认 Faceplate 弹窗

点击运行态下带 `faceplate: "switch-control"` 的开关（`breaker-qf` / `disconnector-qs` / `contactor-km`）打开居中模态弹窗（固定宽 `360px`，圆角 `var(--hmi-radius-lg)`，底色 `var(--hmi-surface)`，边框 `1px solid var(--hmi-border)`，阴影 `var(--hmi-shadow-md)`，遮罩 `var(--hmi-backdrop)`）：

1. **顶部标题栏（高 `48px`）**：
   - 左：主位号（如 `4AH.1QF`，`16px` `--hmi-font-mono` `font-weight: 700`）+ 副标签（`断路器 (QF)`，`11px` `--hmi-text-muted`）。
   - 右：`×` 关闭按钮（`Esc` 键关闭或退出确认步）。
2. **当前实时状态区（内边距 `12px 16px`，底色 `var(--hmi-surface-elevated)`）**：
   - 状态胶囊：
     - 已合闸：底色 `color-mix(in srgb, var(--hmi-energized) 14%, transparent)`，边框 `var(--hmi-energized)`，文字 `var(--hmi-energized)`，`● 已合闸`
     - 已分闸：底色 `color-mix(in srgb, var(--hmi-deenergized) 14%, transparent)`，边框 `var(--hmi-deenergized)`，文字 `var(--hmi-deenergized)`，`○ 已分闸`
     - 未知/断线：底色 `color-mix(in srgb, var(--hmi-unknown) 14%, transparent)`，虚线边框 `var(--hmi-unknown)`，文字 `var(--hmi-unknown)`，`? 状态未知`
   - 右侧附 `quality` 徽章（`good`/`simulated`/`bad`/`uncertain`）与下行小字反馈点位 ID（如 `status: 4AH.1QF.status`）。
3. **联锁禁止警示条（条件渲染，不可折叠）**：
   - 当 `interlock` 值为 `true` **或** `interlock` 点质量为 `bad`/`uncertain` 时置顶显示：
   - 整行填充 `var(--hmi-interlock-bg)`，边框 `1px solid var(--hmi-alarm-high)`，圆角 `6px`，内边距 `10px 12px`；左侧 `18px` 禁止图标 + 粗体主文案（如 `联锁生效：禁止并网` 或 `联锁点通讯异常，禁止远程操作`）+ 副行联锁点位 ID。
   - **硬规则**：此状态下「合闸」与「分闸」按钮**全部 `disabled`**（`opacity: 0.45; cursor: not-allowed`），若用户正处于 Step 2 确认态且实时推送联锁置位，**立即撤销 Step 2 回退至禁用态**。
4. **两步确认防误触交互（不弹嵌套二级弹窗）**：
   - **Step 1（待选操作）**：并排两个等宽大按钮（高 `40px`，圆角 `6px`）：
     - `合闸`（描边 `var(--hmi-energized)`，文字 `var(--hmi-energized)`；未绑定 `cmdClose` 或只读时禁用并 tooltip 注明）
     - `分闸`（描边 `var(--hmi-deenergized)`，文字 `var(--hmi-text-primary)`；未绑定 `cmdOpen` 或只读时禁用）
     - 若 `?readonly=1` 或当前为只读模式，隐藏/禁用操作区并显示「当前为只读模式，仅可查看状态」。
   - **Step 2（二次确认展开区）**：点击任一动作后，按钮区原地切换为高醒目确认面板（边框 `1.5px solid var(--hmi-alarm-warn)`，浅暖色底）：
     - 确认文案：`请二次确认：对 [4AH.1QF] 下发【分闸】控制指令？`
     - 下方两钮：主确认按钮（`确认执行分闸`，实心 `--hmi-energized` / `--hmi-accent` + `--hmi-text-inverse` 文字，点击发送 `POST /api/commands/write` 且携带 `confirmed: true`）+ 次按钮 `取消`（返回 Step 1）。
5. **操作反馈区（Step 3 内联结果条，位于弹窗底部）**：
   - 下发中：确认按钮禁用并显示本地 SVG 旋转指示器 + `指令下发中…`。
   - 成功（`200`）：绿框结果条（`--hmi-good`）显示 `分闸指令已下发` + 时间（`HH:mm:ss`），弹窗不强行秒关，方便操作员目视确认上方状态胶囊由红变灰。
   - 联锁拦截（`409 BLOCKED_INTERLOCK`）：红框结果条（`--hmi-interlock-bg` + `--hmi-alarm-high`）显示 `操作被后端联锁拦截：<reason>`。
   - 鉴权/超时/驱动错：红框结果条显示后端错误码与原因，允许重试或关闭。

### 6.4 冲突、热重载与坏 JSON 诊断反馈

| 场景 | 载体与位置 | 视觉与交互规定 |
| :--- | :--- | :--- |
| **保存版本冲突 (`409 Conflict`)** | 顶部粘性横幅（紧贴顶部栏下方，宽 `100%`，高 ≥ `44px`，压在画布上方不推挤坐标） | 底色 `color-mix(in srgb, var(--hmi-alarm-warn) 14%, var(--hmi-surface))`，下边框 `2px solid var(--hmi-alarm-warn)`，阴影 `var(--hmi-shadow-md)`。文案：`文件已被外部修改（本地 rev X，磁盘最新 rev Y），为防丢失改动已暂停保存`。右侧两个显式动作按钮：**`重新加载磁盘版本`**（主按钮，`--hmi-accent`）与 **`强制覆盖保存`**（危险次按钮，描边 `--hmi-alarm-high`，点击需再次简短确认）。 |
| **外部热重载 (`project_reloaded`)** | 右下角 Toast（距右边/底边 `16px`，最大宽 `340px`） | 底色 `var(--hmi-surface-elevated)`，左侧 `3px` 竖条 `var(--hmi-accent)`，边框 `1px solid var(--hmi-border)`，阴影 `var(--hmi-shadow-md)`。文案：`检测到外部文件更新，画面已热重载 (rev N)`，`3s` 后自动淡出；若用户当前编辑态存在未保存脏改动，改为持久提示条提供「加载外部变更 / 保留本地编辑」。 |
| **坏 JSON 诊断条 (`project_reload_error`)** | 顶部粘性诊断条（紧贴顶部栏下方） | 底色 `var(--hmi-interlock-bg)`，边框 `1px solid var(--hmi-alarm-high)`。摘要行：`外部文件校验失败（保留上一有效画面运行）· <file>` + 「展开详情 (N)」按钮；展开后以等宽字体列出每条诊断 `[HMI001] 行:列 · 原因`，文件恢复合法并重载成功后自动消失。 |

### 6.5 模拟器抽屉（Simulator Drawer）

仅在 `dataSourceMode === 'simulator'` 且非 `production` / `readonly=1` 时可用；由顶部栏「仿真面板」开关控制。

- **形态与尺寸**：右侧停靠浮层抽屉，宽度 `340px`，高度 `calc(100vh - 48px)`（顶部紧贴顶部栏），左边框 `1px solid var(--hmi-border)`，阴影 `var(--hmi-shadow-md)`，默认**不遮挡 20 路横向开关柜的纵向高度**，支持一键收起。
- **顶部筛选区**：
  - 搜索框（按 `tag.id` 或中文 `name` 实时过滤）。
  - 分组筛选下拉或横向紧凑胶囊（`全部` + `tags.json` 内所有 `group`，如 `HV/3AH`、`LV/3DB`、`Interlock`）。
- **点位列表行（高约 `62px`，底边框 `1px solid var(--hmi-border)`）**：
  - 上行：点位中文名（`12px` `--hmi-text-primary`）+ 右侧方向/类型微标（`bool`/`float32`）；副行等宽小字 `tag.id`（`11px` `--hmi-text-muted`）。
  - 下行左侧（值控制）：
    - `bool` 点：拨动开关（`36×20px`）+ 状态字（`TRUE` `--hmi-energized` / `FALSE` `--hmi-deenergized`），点击立即调 `POST /api/simulator/set`。
    - 数值点：紧凑等宽输入框（宽 `84px`，`tabular-nums`）+ `应用` 按钮（回车即提交）+ 单位。
  - 下行右侧（质量戳快速切换）：3 段紧凑按钮组 `好(good)` / `仿(sim)` / `断(bad)`（含 `uncertain` 选项于下拉或第 4 格）；选中 `bad` 时高亮 `var(--hmi-unknown)`，方便 1 秒触发画面 `----` 与拓扑保守 `unknown` 态验证。

### 6.6 `?mode=embed&screen=<id>&readonly=1` 精简嵌入态

专为部门 C# WinForms/WPF `WebView2` 测控一体集成设计（对齐 `design.md` §8）：

- **Chrome 隐藏规则**：
  - 完全隐藏顶部栏（`48px` → `0px`）、画面 Tab、编辑入口、主题切换栏与模拟器按钮。
  - 根容器无外边距、无圆角边框，X6 画布占满 `100vw × 100vh`。
- **自适应缩放**：
  - 首次加载完成与容器 `ResizeObserver` 触发时，自动执行 `zoomToFit({ padding: 12 })` 居中完整展示目标画面。
  - 右下角仅在鼠标悬停画布时淡入极简缩放浮条（`-` / `适配` / `+`，高 `28px`，`opacity: 0.75`，不抢画面视觉）。
- **参数联动**：
  - `theme=<engineering-light|control-dark>`：强制应用指定主题，方便与宿主 C# 软件皮肤同步。
  - `readonly=1`：屏蔽编辑模式切换；点击开关打开 Faceplate 时锁定只读态（不显示控制执行按钮，仅展示实时状态与联锁信息），或按配置仅抛出 `window.chrome?.webview?.postMessage({ source: 'hmi', event: 'tagSelected', ... })`。
  - `project_reload_error` / 断线状态在嵌入态下收敛为右上角极简 `8px` 状态指示点（悬停显示 tooltip），不弹出大块顶部条破坏宿主排版。

---

## 7. 给 Wave 1 / Wave 2 实现者的关键约束清单

1. **零硬编码颜色**：控件内部 SVG、X6 Edge 样式与壳层组件**严禁写死 `#ff0000` / `#ffffff` / `#333` 等字面量**，一律引用第 1 节定义的 `var(--hmi-*)` Token（确保换肤与 `themes/*.json` 覆盖即时生效，且不丢失 Tag 绑定）。
2. **端口级独立着色**：`breaker-qf`、`disconnector-qs`、`contactor-km` 必须分别读取 `topology.ports.top` 与 `topology.ports.bottom` 给上下引线与触头着色；分闸时外圆框固定用 `--hmi-deenergized`（非 `unknown` 态下），防止上端带电误导为已合闸。
3. **保守未知优先**：只要 `status` 质量为 `bad`/`uncertain`，开关必须呈现琥珀虚线 + `?`；只要数值点质量为 `bad`/`uncertain`，必须显示 `----` 弱化态，绝不展示过期缓存值。
4. **等宽数字防抖**：所有遥测数值与坐标输入强制使用 `var(--hmi-font-mono)` + `font-variant-numeric: tabular-nums`。
5. **联锁双保险**：`switch-control` Faceplate 在 `interlock === true` 或 `interlock` 质量异常时必须前端禁用按钮并展示 `--hmi-interlock-bg` 警示条；若操作员停留在 Step 2 确认态期间收到联锁置位推送，须立即回退 Step 2。
6. **严禁外链资源**：不使用任何在线字体、在线图标库或 CDN CSS，确保 Windows 离线工控机零网络请求完整呈现。
