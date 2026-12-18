# HMI 控件速查表

由控件清单生成。

共 32 个控件。

## analog-gauge — 指针仪表

- 版本 1.0.0 · 分类 display · 渲染 svg
- 默认尺寸 168 × 168 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: 不提供；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-high, --hmi-alarm-warn, --hmi-accent, --hmi-unknown, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | 不支持（显式 style 未声明） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "转速" | — |
| unit | 单位 | string | "rpm" | — |
| min | 量程下限 | number | 0 | — |
| max | 量程上限 | number | 15 | — |
| decimals | 小数位 | number | 1 | — |
| zones | 彩色分区 | array | [{"from":0,"to":10,"color":"good"},{"from":10,"to":13,"color":"warn"},{"from":13,"to":15,"color":"alarm"}] | — |
| majorTicks | 主刻度数 | number | 6 | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | value | 遥测值 | float32, float64 | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## breaker-qf — 断路器 (QF)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate switch-control
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1QF" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| interlockText | 联锁提示 | string | "禁止并网" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "switch",
  "conduction": {
    "mode": "conditional",
    "whenSlot": "status",
    "equals": true,
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## busbar — 母线

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 320 × 24 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-surface, --hmi-text-inverse, --hmi-font-sans
- 动态端口 p1..pN（portCount、portOffsets、连线引用）

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 母线名 | string | "1AH" | — |
| voltageLevel | 电压等级 | string | "" | — |
| portCount | 端口数量 | number | 4 | — |
| portSide | 端口所在边 | enum | "bottom" | bottom, top |
| portSides | 逐端口方位 | array | [] | — |
| portOffsets | 自定义端口偏移 | array | [] | — |
| orientation | 走向 | enum | "horizontal" | horizontal, vertical |

### 点位绑定

无

### 静态端口

无

### 拓扑

```json
{
  "role": "conductor"
}
```

## cable-head — 电缆头

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 64 × 72 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1W" | — |
| spec | 电缆规格 | string | "3×95mm²" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 带电状态 | bool | read | true |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "conductor",
  "conduction": {
    "mode": "always",
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## clock-display — 时钟

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 180 × 64 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "本地时间" | — |
| timeZone | 时区（IANA，如 Asia/Shanghai） | string | "" | — |
| showDate | 显示日期 | boolean | true | — |
| showSeconds | 显示秒 | boolean | true | — |
| hour12 | 12 小时制 | boolean | false | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

无

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## contactor-km — 接触器 (KM)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate switch-control
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1KM" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| interlockText | 联锁提示 | string | "禁止并网" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "switch",
  "conduction": {
    "mode": "conditional",
    "whenSlot": "status",
    "equals": true,
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## disconnector-qs — 隔离开关 (QS)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate switch-control
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1QS" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| interlockText | 联锁提示 | string | "禁止并网" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "switch",
  "conduction": {
    "mode": "conditional",
    "whenSlot": "status",
    "equals": true,
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## earth-switch — 接地开关 (QE)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate switch-control
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-interlock-bg, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1QE" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合位反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "switch",
  "conduction": {
    "mode": "conditional",
    "whenSlot": "status",
    "equals": true,
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## equipment-image — 实物图容器

- 版本 1.0.0 · 分类 equipment · 渲染 image-overlay
- 默认尺寸 160 × 120 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-alpha, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-high, --hmi-alarm-warn, --hmi-accent, --hmi-unknown, --hmi-interlock-bg, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| src | 设备图 | asset | "" | — |
| label | 设备名称 | string | "设备" | — |
| subtitle | 副标题 | string | "" | — |
| topologyRole | 拓扑角色 | enum | "terminal" | none, conductor, terminal |
| enabledPorts | 启用电气端口 | array | ["top","bottom"] | — |
| connectionPoints | 连接点（id、side、offset） | array | — | — |
| overlays | 叠加层 | array | [] | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 运行状态 | bool | read | false |
| 静态 | fault | 故障 | bool | read | false |
| 动态 | ^temp[1-6]$ | 温度测点 | int16, uint16, int32, uint32, float32, float64 | read | false |
| 动态 | ^led[1-8]$ | 状态灯 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |
| left | left | 0.5 | true |
| right | right | 0.5 | true |

### 拓扑

```json
{
  "role": "terminal"
}
```

## flow-arrow — 潮流箭头

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 40 × 64 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "" | — |
| direction | 基准方向 | enum | "auto" | auto, down, up, left, right |
| showValue | 显示功率读数 | boolean | false | — |
| unit | 功率单位 | string | "MW" | — |
| decimals | 小数位 | number | 1 | — |
| showLabel | 显示位号 | boolean | false | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | power | 有功功率 | float32, float64 | read | false |
| 静态 | status | 带电状态 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## fuse — 熔断器 (FU)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1FU" | — |
| rating | 额定电流 | string | "63A" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | blown | 熔断动作 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "switch",
  "conduction": {
    "mode": "conditional",
    "whenSlot": "blown",
    "equals": false,
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## generator — 发电机 (G)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 88 × 88 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-good, --hmi-accent, --hmi-alarm-high, --hmi-alarm-warn, --hmi-interlock-bg, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "G1" | — |
| rating | 额定功率 | string | "12MW" | — |
| spin | 并网旋转 | boolean | true | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 并网状态 | bool | read | true |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "terminal"
}
```

## group-frame — 分组框

- 版本 1.0.0 · 分类 annotation · 渲染 composite
- 默认尺寸 320 × 200 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 支持
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 内置图形名或 assets/ 相对路径（仅非安全装饰用途） | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| title | 标题 | string | "分组标题" | — |
| subtitle | 副标题 | string | "" | — |
| showTitle | 显示标题条 | boolean | true | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

无

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## image — 图片

- 版本 1.0.0 · 分类 annotation · 渲染 image-overlay
- 默认尺寸 200 × 140 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-surface-alpha, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| src | 图片（工程 assets 相对路径） | asset | "" | — |
| title | 标题 | string | "" | — |
| subtitle | 副标题 | string | "" | — |
| alt | 替代文本 | string | "" | — |
| fit | 填充方式 | enum | "contain" | contain, cover |
| opacity | 不透明度 | number | 1 | — |
| darkBacking | 暗色主题浅底衬托 | boolean | true | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

无

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## motor — 电动机 (M)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 88 × 88 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-good, --hmi-accent, --hmi-alarm-high, --hmi-alarm-warn, --hmi-interlock-bg, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "M1" | — |
| rating | 额定功率 | string | "250kW" | — |
| spin | 运行旋转 | boolean | true | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | running | 运行反馈 | bool | read | true |
| 静态 | fault | 故障反馈 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "terminal"
}
```

## nav-button — 画面导航

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 120 × 36 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: 控件自有属性；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 支持
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-text-inverse, --hmi-radius-sm, --hmi-radius-md, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | 控件自有属性（tab, ghost, primary），不参与通用 variant | 动态属性 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 内置图形名或 assets/ 相对路径（仅非安全装饰用途） | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 按钮文字 | string | "画面导航" | — |
| targetScreen | 目标画面 ID | string | "" | — |
| variant | 样式 | enum | "tab" | tab, ghost, primary |
| active | 当前选中 | boolean | false | — |

### 点位绑定

无

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## numeric-box — 数值框

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 112 × 32 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-unknown, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "" | — |
| unit | 单位 | string | "" | — |
| decimals | 小数位 | number | 1 | — |
| align | 数值对齐 | enum | "center" | left, center, right |
| compact | 紧凑模式 | boolean | false | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | value | 遥测值 | int16, uint16, int32, uint32, float32, float64 | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## numeric-input — 数值设定

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 132 × 40 · 可缩放 true · 可旋转 false
- Faceplate command-panel
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 设定名称 | string | "功率设定" | — |
| unit | 单位 | string | "MW" | — |
| min | 最小值 | number | 0 | — |
| max | 最大值 | number | 100 | — |
| step | 步进 | number | 1 | — |
| decimals | 小数位 | number | 1 | — |
| confirmText | 确认文案 | string | "确认下发该设定值？" | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | cmd | 设定值写入 | int16, uint16, int32, uint32, float32, float64 | write | true |
| 静态 | value | 当前值 | int16, uint16, int32, uint32, float32, float64 | read | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## power-source — 电源点

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 64 × 48 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-radius-sm, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-text-primary, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "35kV 电源" | — |
| voltageLevel | 电压等级 | string | "35kV" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | active | 电源带电 | bool | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| out | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "source",
  "sourceWhen": {
    "whenSlot": "active",
    "equals": true
  }
}
```

## push-button — 命令按钮

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 96 × 36 · 可缩放 true · 可旋转 false
- Faceplate command-panel
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: 控件自有属性；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 支持
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-text-inverse, --hmi-alarm-high, --hmi-deenergized, --hmi-good, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-shadow-sm, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | 控件自有属性（primary, danger, neutral），不参与通用 variant | 动态属性 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 内置图形名或 assets/ 相对路径（仅非安全装饰用途） | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 按钮文字 | string | "启动" | — |
| variant | 样式 | enum | "primary" | primary, danger, neutral |
| confirm | 上报前二次确认 | boolean | true | — |
| confirmText | 确认文案 | string | "确认执行该操作？" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | cmd | 操作指令 | bool | write | true |
| 静态 | feedback | 动作反馈 | bool | read | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## selector-switch — 档位选择

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 132 × 36 · 可缩放 true · 可旋转 false
- Faceplate command-panel
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-text-inverse, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "档位选择" | — |
| options | 档位 | array | ["远程","就地"] | — |
| orientation | 排列方向 | enum | "horizontal" | horizontal, vertical |
| confirm | 上报前二次确认 | boolean | true | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | position | 当前档位 | int16, uint16, int32 | read | true |
| 静态 | cmd | 档位指令 | int32 | write | true |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## state-equipment — 多状态设备图

- 版本 1.0.0 · 分类 equipment · 渲染 image-overlay
- 默认尺寸 180 × 150 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-alpha, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| src0 | 状态 0 图片 | asset | "fameview/devices/变频(0).png" | — |
| src1 | 状态 1 图片 | asset | "fameview/devices/变频(1).png" | — |
| src2 | 状态 2 图片 | asset | "fameview/devices/变频(2).png" | — |
| src3 | 状态 3 图片 | asset | "" | — |
| label | 设备名称 | string | "变频器" | — |
| subtitle | 副标题 | string | "" | — |
| connectionPoints | 连接点（id、side、offset） | array | — | — |
| spin | 运行旋转 | boolean | false | — |
| spinSpeed | 旋转基准系数 | number | 1.2 | — |
| fallbackText | 缺图占位 | string | "设备图缺失" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | state | 状态档位 | int16, uint16, int32 | read | true |
| 静态 | speed | 转速 | float32 | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |
| left | left | 0.5 | true |
| right | right | 0.5 | true |

### 拓扑

```json
{
  "role": "terminal"
}
```

## status-badge — 状态徽标

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 96 × 24 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: 不提供；variant: 不提供；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-high, --hmi-alarm-warn, --hmi-accent, --hmi-unknown, --hmi-radius-sm, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | 不支持（显式 style 未声明） | 通用样式 |
| variant | 不支持（显式 style 未声明） | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| onText | 成立文案 | string | "允许并网" | — |
| offText | 不成立文案 | string | "禁止并网" | — |
| onTone | 成立色调 | enum | "good" | good, warn, alarm, accent |
| offTone | 不成立色调 | enum | "alarm" | good, warn, alarm, accent |
| blink | 闪烁 | boolean | false | — |
| showIcon | 显示图标 | boolean | true | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | state | 状态 | bool | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## status-led — 状态指示灯

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 84 × 24 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: 不提供；icon: 不提供
- 主题 Token --hmi-good, --hmi-alarm-high, --hmi-alarm-warn, --hmi-accent, --hmi-deenergized, --hmi-border, --hmi-unknown, --hmi-text-primary, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | 不支持（显式 style 未声明） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | left, right, top, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "状态" | — |
| labelPosition | 标签位置 | enum | "right" | left, right, top, bottom |
| onColor | 点亮颜色 | enum | "good" | good, alarm, warn, accent |
| offColor | 熄灭颜色 | enum | "muted" | muted, good, alarm, warn |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | state | 状态 | bool, int16, uint16, int32, uint32 | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## surge-arrester — 避雷器 (F)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1F" | — |
| model | 型号 | string | "" | — |
| showCount | 显示动作计数 | boolean | true | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 带电状态 | bool | read | true |
| 静态 | count | 动作计数 | uint16, uint32, int32, float32 | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "terminal"
}
```

## switch-pair — 分合闸组

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 132 × 40 · 可缩放 true · 可旋转 false
- Faceplate command-panel
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-deenergized, --hmi-unknown, --hmi-alarm-warn, --hmi-alarm-high, --hmi-accent, --hmi-text-inverse, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "1QF" | — |
| closeText | 合闸文案 | string | "合闸" | — |
| openText | 分闸文案 | string | "分闸" | — |
| confirmText | 确认文案 | string | "确认执行该分合闸指令？" | — |
| showStatus | 显示状态 | boolean | true | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | status | 分合位反馈 | bool | read | true |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## synchroscope — 同期表

- 版本 1.0.0 · 分类 display · 渲染 svg
- 默认尺寸 220 × 220 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-unknown, --hmi-accent, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "同期" | — |
| voltageTolerance | 压差允许值 | number | 5 | — |
| frequencyTolerance | 频差允许值 | number | 0.2 | — |
| phaseTolerance | 相差允许值（°） | number | 10 | — |
| showReadings | 显示压差/频差/相差 | boolean | true | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | voltageDiff | 电压差 | float32, float64 | read | true |
| 静态 | frequencyDiff | 频率差 | float32, float64 | read | true |
| 静态 | phaseDiff | 相位差 | float32, float64 | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## text-label — 文字标注

- 版本 1.0.0 · 分类 annotation · 渲染 composite
- 默认尺寸 120 × 28 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: 控件自有属性；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 支持
- 主题 Token --hmi-text-primary, --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-shadow-sm, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | 控件自有属性（plain, badge, card），不参与通用 variant | 动态属性 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 内置图形名或 assets/ 相对路径（仅非安全装饰用途） | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| text | 文字内容 | string | "文字标注" | — |
| fontSize | 字号 (px) | number | 14 | — |
| fontWeight | 字重 | enum | "medium" | normal, medium, bold |
| align | 对齐 | enum | "center" | left, center, right |
| variant | 样式 | enum | "plain" | plain, badge, card |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | value | 显示值/文本 | string, bool, int16, uint16, int32, uint32, float32, float64 | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## thermal-relay — 热继电器

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 64 × 64 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-alarm-high, --hmi-deenergized, --hmi-unknown, --hmi-interlock-bg, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "FR1" | — |
| showLabel | 显示位号 | boolean | true | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | tripped | 动作 | bool | read | true |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "conductor",
  "conduction": {
    "mode": "always",
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## toggle-switch — 拨动开关

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 120 × 36 · 可缩放 true · 可旋转 false
- Faceplate command-panel
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-deenergized, --hmi-unknown, --hmi-alarm-warn, --hmi-alarm-high, --hmi-accent, --hmi-text-inverse, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 名称 | string | "模式使能" | — |
| onText | 开启文案 | string | "开启" | — |
| offText | 关闭文案 | string | "关闭" | — |
| confirmText | 确认文案 | string | "确认切换该开关？" | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | cmd | 切换指令 | bool | write | true |
| 静态 | state | 当前状态 | bool | read | true |
| 静态 | interlock | 联锁禁止 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## transformer-2w — 双绕组变压器

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 96 × 96 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: 控件自有属性；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | 控件自有属性（transformer, pt），不参与通用 variant | 动态属性 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "T01" | — |
| ratio | 变比 | string | "35kV/3.1kV" | — |
| rating | 容量 | string | "" | — |
| variant | 类型 | enum | "transformer" | transformer, pt |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 带电状态 | bool | read | true |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottom | bottom | 0.5 | true |

### 拓扑

```json
{
  "role": "switch",
  "conduction": {
    "mode": "conditional",
    "whenSlot": "status",
    "equals": true,
    "pairs": [
      [
        "top",
        "bottom"
      ]
    ]
  }
}
```

## trend-sparkline — 迷你趋势

- 版本 1.0.0 · 分类 display · 渲染 svg
- 默认尺寸 200 × 72 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-warn, --hmi-alarm-high, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-radius-lg, --hmi-shadow-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | solid, soft, outline, ghost | 通用样式 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 标签 | string | "有功功率" | — |
| unit | 单位 | string | "MW" | — |
| windowMinutes | 时间窗（分钟） | number | 10 | — |
| decimals | 小数位 | number | 1 | — |
| showValue | 显示最新读数 | boolean | true | — |
| tone | 语义色调 | enum | "auto" | auto, neutral, accent, warning, alarm, success |
| variant | 填充风格 | enum | "solid" | solid, soft, outline, ghost |
| density | 密度 | enum | "normal" | compact, normal, large |
| radius | 圆角 | enum | "md" | none, sm, md, lg, pill |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | value | 趋势遥测 | int16, uint16, int32, uint32, float32, float64 | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```
