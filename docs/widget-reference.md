# HMI 控件速查表

由控件清单生成。

共 53 个控件。

## alarm-panel — 嵌入式报警表

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 720 × 360 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-critical, --hmi-alarm-high, --hmi-alarm-medium, --hmi-alarm-low, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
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
| title | 面板标题 | string | "实时报警记录" | — |
| scope | 显示范围 | enum | "active" | active, all |
| priorityFilter | 默认优先级筛选 | enum | "all" | all, critical, high, medium, low |
| groupFilter | 分组关键字过滤 | string | "" | — |
| maxRows | 最大行数 | number | 50 | — |
| showAckActions | 显示确认按钮 | boolean | true | — |
| compact | 紧凑行高 | boolean | true | — |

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

## bar-gauge — 棒图/液位条

- 版本 1.0.0 · 分类 display · 渲染 svg
- 默认尺寸 160 × 48 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-medium, --hmi-alarm-high, --hmi-accent, --hmi-unknown, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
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
| label | 标签 | string | "液位" | — |
| unit | 单位 | string | "%" | — |
| min | 量程下限 | number | 0 | — |
| max | 量程上限 | number | 100 | — |
| decimals | 小数位 | number | 1 | — |
| orientation | 方向 | enum | "horizontal" | horizontal, vertical |
| showTicks | 显示刻度 | boolean | true | — |
| showPercent | 显示百分比 | boolean | false | — |
| warnHigh | 高预警值 | number | — | — |
| alarmHigh | 高报警值 | number | — | — |
| warnLow | 低预警值 | number | — | — |
| alarmLow | 低报警值 | number | — | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | value | 数值测点 | int16, uint16, int32, uint32, float32, float64 | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## battery-dc — 直流电源/蓄电池 (GB)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 48 × 48 · 可缩放 true · 可旋转 true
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
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "DC24V" | — |
| voltageLevel | 电压等级 | string | "DC 24V" | — |
| batteryKind | 电源符号 | enum | "stack" | cell, stack, dc-source |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "left" | top, left, right, bottom |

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

## breaker-qf — 断路器 (QF)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 48 × 60 · 可缩放 true · 可旋转 true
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
| contactType | 触点型式 | enum | "no" | no, nc |
| symbolStyle | 符号风格 | enum | "circled" | circled, iec |
| drawout | 抽屉式双箭头 | boolean | false | — |
| simulationFeedback | 仿真位置反馈 | enum | "legacy" | bound, manual, legacy |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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

## bus-junction — 节点/回路标识

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 24 × 24 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: 控件自有属性；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | 控件自有属性（junction, marker），不参与通用 variant | 动态属性 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 支持（同义 propsSchema 属性） | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| variant | 形态 | enum | "junction" | junction, marker |
| label | 回路编号 | string | "k1" | — |
| subLabel | 补充说明 | string | "" | — |
| showLabel | 显示标签 | boolean | true | — |

### 点位绑定

无

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| right | right | 0.5 | true |
| bottom | bottom | 0.5 | true |
| left | left | 0.5 | true |

### 拓扑

```json
{
  "role": "conductor",
  "conduction": {
    "mode": "always",
    "pairs": [
      [
        "top",
        "right"
      ],
      [
        "top",
        "bottom"
      ],
      [
        "top",
        "left"
      ],
      [
        "right",
        "bottom"
      ],
      [
        "right",
        "left"
      ],
      [
        "bottom",
        "left"
      ]
    ]
  }
}
```

## busbar — 母线

- 版本 1.1.0 · 分类 electrical · 渲染 svg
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
| portCount | 上下支路端口数 | number | 4 | — |
| portSide | 支路默认方向 | enum | "bottom" | bottom, top |
| portSides | 各支路方向 | array | [] | — |
| portOffsets | 各支路位置 | array | [] | — |
| orientation | 走向 | enum | "horizontal" | horizontal, vertical |

### 点位绑定

无

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| left | left | 0.5 | true |
| right | right | 0.5 | true |

### 拓扑

```json
{
  "role": "conductor"
}
```

## cable-head — 电缆头

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 44 × 56 · 可缩放 true · 可旋转 true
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

## cable-terminal — 电缆终端头（空心三角箭头）

- 版本 1.2.0 · 分类 electrical · 渲染 svg
- 默认尺寸 24 × 20 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-radius-sm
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
| terminalMode | 终端形式 | enum | "end" | end, through |
| terminalDirection | 符号方向 | enum | "down" | down, up |
| triangleWidth | 三角宽度（px） | number | 14 | — |
| label | 位号（可选） | string | "" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

无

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

## capacitor — 电容器 (C)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 40 × 40 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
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
| label | 位号 | string | "C1" | — |
| rating | 参数规格 | string | "" | — |
| capacitorKind | 电容类型 | enum | "standard" | standard, polarized, bank |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

无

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
- 默认尺寸 48 × 60 · 可缩放 true · 可旋转 true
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
| roleHint | 回路用途 | enum | "normal" | normal, short-circuit |
| contactType | 触点型式 | enum | "no" | no, nc |
| symbolStyle | 符号风格 | enum | "circled" | circled, iec |
| simulationFeedback | 仿真位置反馈 | enum | "legacy" | bound, manual, legacy |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 静态 | conflict | 互斥冲突 | bool | read | false |
| 静态 | conflictPeer | 互斥对端合位 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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

## diode-rectifier — 二极管/晶闸管 (VD/VT)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 42 × 48 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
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
| label | 位号 | string | "VD1" | — |
| deviceKind | 器件类型 | enum | "diode" | diode, thyristor, igbt |
| direction | 导通方向 | enum | "down" | down, up |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

无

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

## disconnector-qs — 隔离开关 (QS)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 48 × 60 · 可缩放 true · 可旋转 true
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
| contactType | 触点型式 | enum | "no" | no, nc |
| symbolStyle | 符号风格 | enum | "circled" | circled, iec |
| simulationFeedback | 仿真位置反馈 | enum | "legacy" | bound, manual, legacy |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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
- 默认尺寸 44 × 64 · 可缩放 true · 可旋转 true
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
| simulationFeedback | 仿真位置反馈 | enum | "legacy" | bound, manual, legacy |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合位反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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
| clickAction | 点击动作 | enum | "none" | none, open-popup, navigate |
| targetPopup | 目标弹窗 | string | "" | — |
| targetScreen | 目标画面 | string | "" | — |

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
- 默认尺寸 36 × 48 · 可缩放 true · 可旋转 true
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
- 默认尺寸 40 × 48 · 可缩放 true · 可旋转 true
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
| monitoringMode | 监测模式 | enum | "monitored" | monitored, passive |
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
- 默认尺寸 76 × 76 · 可缩放 true · 可旋转 true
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

## ground-pe — 接地/星点

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 40 × 40 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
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
| label | 位号 | string | "PE" | — |
| groundKind | 接地/短接型式 | enum | "pe" | pe, functional, chassis, star-short |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "bottom" | top, left, right, bottom |

### 点位绑定

无

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |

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

## instrument-transformer — 互感器 (CT/PT)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 40 × 44 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-alarm-warn, --hmi-interlock-bg, --hmi-good, --hmi-accent, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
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
| label | 位号 | string | "CT1" | — |
| kind | 互感器类型 | enum | "ct" | ct, pt, hall |
| ratio | 变比 | string | "" | — |
| showStatusBadge | 显示二次状态徽标 | boolean | false | — |
| rangeLabel | 量程标签 | string | "" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 运行状态 | bool | read | false |
| 静态 | shorted | 二次短接 | bool | read | false |
| 静态 | measuring | 二次测量 | bool | read | false |
| 静态 | rangeActive | 量程切换 | bool | read | false |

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

## led-matrix — 状态灯阵

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 260 × 100 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-high, --hmi-alarm-medium, --hmi-accent, --hmi-deenergized, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success（未声明 style，按全部支持） | 通用样式 |
| variant | solid, soft, outline, ghost（未声明 style，按全部支持） | 通用样式 |
| density | compact, normal, large（未声明 style，按全部支持） | 通用样式 |
| radius | none, sm, md, lg, pill（未声明 style，按全部支持） | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | right, left | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| title | 灯阵标题 | string | "故障与保护信号" | — |
| columns | 列数 (1-6) | number | 2 | — |
| labelPosition | 文字位置 | enum | "right" | right, left |
| compact | 紧凑模式 | boolean | true | — |
| items | 指示灯列表 | array | [{"key":"led1","label":"过流故障","onTone":"alarm","offTone":"good","invert":false},{"key":"led2","label":"过压故障","onTone":"alarm","offTone":"good","invert":false},{"key":"led3","label":"欠压故障","onTone":"alarm","offTone":"good","invert":false},{"key":"led4","label":"过温故障","onTone":"alarm","offTone":"good","invert":false}] | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 动态 | ^led([1-9]\|[12][0-9]\|3[0-2])$ | 状态灯点位 | bool, int16, uint16, int32, uint32 | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## load-switch-ql — 负荷开关 (QL)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 48 × 60 · 可缩放 true · 可旋转 true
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
| label | 位号 | string | "1QL" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "top" | top, left, right, bottom |
| interlockText | 联锁提示 | string | "禁止并网" | — |
| contactType | 触点型式 | enum | "no" | no, nc |
| symbolStyle | 符号风格 | enum | "circled" | circled, iec |
| simulationFeedback | 仿真位置反馈 | enum | "legacy" | bound, manual, legacy |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 合闸反馈 | bool | read | true |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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

## motor — 电动机 (M)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 76 × 76 · 可缩放 true · 可旋转 true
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

## multi-state-text — 多状态文本

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 136 × 34 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-medium, --hmi-alarm-high, --hmi-accent, --hmi-unknown, --hmi-radius-sm, --hmi-font-sans, --hmi-font-mono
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
| label | 前缀标签 | string | "运行状态" | — |
| fallbackText | 未命中回退文案 | string | "未知" | — |
| align | 对齐方式 | enum | "center" | left, center, right |
| mappings | 状态映射表 | array | [{"match":"0","text":"停机","tone":"neutral"},{"match":"1","text":"运行中","tone":"good"},{"match":"2","text":"预充磁","tone":"warn"},{"match":"3","text":"故障","tone":"alarm"}] | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | state | 状态点位 | bool, int16, uint16, int32, uint32, string | read | true |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## nav-button — 画面导航

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 120 × 36 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: 控件自有属性；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 支持
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-border-strong, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-text-inverse, --hmi-radius-sm, --hmi-radius-md, --hmi-shadow-sm, --hmi-font-sans
- 动态端口 无

### 样式能力

| 维度 | 可选值 | 属性入口 |
| --- | --- | --- |
| tone | auto, neutral, accent, warning, alarm, success | 通用样式 |
| variant | 控件自有属性（tab, ghost, outline, primary），不参与通用 variant | 动态属性 |
| density | compact, normal, large | 通用样式 |
| radius | none, sm, md, lg, pill | 通用样式 |
| showLabel | 不提供 | 动态属性 |
| labelPosition | 不提供 | 动态属性 |
| icon | 内置图形名或 assets/ 相对路径（仅非安全装饰用途） | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 按钮文字 | string | "画面导航" | — |
| openMode | 打开方式 | enum | "screen" | screen, popup |
| targetScreen | 目标画面 | string | "" | — |
| targetPopup | 目标弹窗 | string | "" | — |
| variant | 样式 | enum | "tab" | tab, ghost, outline, primary |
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
| format | 显示格式 | enum | "decimal" | decimal, integer, hex |
| valueTone | 数值色调 | enum | "auto" | auto, good, accent, warn, alarm |
| warnHigh | 高预警值 | number | — | — |
| alarmHigh | 高报警值 | number | — | — |
| warnLow | 低预警值 | number | — | — |
| alarmLow | 低报警值 | number | — | — |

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
- 默认尺寸 208 × 40 · 可缩放 true · 可旋转 false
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
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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
- 默认尺寸 44 × 44 · 可缩放 true · 可旋转 true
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
- 默认尺寸 120 × 36 · 可缩放 true · 可旋转 false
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
| action | 点击动作 | enum | "write" | write, navigate, open-popup |
| targetScreen | 目标画面 | string | "" | — |
| targetPopup | 目标弹窗 | string | "" | — |
| writeValue | 写入布尔值 | boolean | true | — |
| directConfirm | 点击直弹二次确认 | boolean | false | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | cmd | 操作指令 | bool | write | false |
| 静态 | feedback | 动作反馈 | bool | read | false |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## reactor — 电抗器 (L)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 32 × 56 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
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
| label | 位号 | string | "L1" | — |
| rating | 参数规格 | string | "" | — |
| ironCore | 带铁芯线 | boolean | true | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

无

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

## relay-contact — 继电器触点 (KA/KT)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 48 × 52 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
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
| label | 位号 | string | "KA1" | — |
| contactType | 触点型式 | enum | "no" | no, nc |
| delayMode | 延时特性 | enum | "none" | none, on-delay, off-delay |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 触点闭合反馈 | bool | read | true |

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

## resistor — 电阻器/负载 (R)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 40 × 56 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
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
| label | 位号 | string | "R1" | — |
| rating | 参数规格 | string | "" | — |
| resistorKind | 电阻类型 | enum | "fixed" | fixed, variable, braking |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |

### 点位绑定

无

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

## selector-switch — 档位选择

- 版本 1.0.0 · 分类 control · 渲染 composite
- 默认尺寸 196 × 36 · 可缩放 true · 可旋转 false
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
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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
| src0 | 状态 0 图片 | asset | — | — |
| src1 | 状态 1 图片 | asset | — | — |
| src2 | 状态 2 图片 | asset | — | — |
| src3 | 状态 3 图片 | asset | — | — |
| label | 设备名称 | string | "设备" | — |
| subtitle | 副标题 | string | "" | — |
| connectionPoints | 连接点（id、side、offset） | array | — | — |
| spin | 运行旋转 | boolean | false | — |
| spinSpeed | 旋转基准系数 | number | 1.2 | — |
| fallbackText | 缺图占位 | string | "设备图缺失" | — |
| motorPlaceholder | 未配置图片时显示电机符号 | boolean | false | — |
| clickAction | 点击动作 | enum | "none" | none, open-popup, navigate |
| targetPopup | 目标弹窗 | string | "" | — |
| targetScreen | 目标画面 | string | "" | — |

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
| unknownText | 未知态文案 | string | "状态未知" | — |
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
- 默认尺寸 44 × 68 · 可缩放 true · 可旋转 true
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
- 默认尺寸 184 × 40 · 可缩放 true · 可旋转 false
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
| simulationFeedback | 仿真位置反馈 | enum | "legacy" | bound, manual, legacy |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | cmdClose | 合闸指令 | bool | write | false |
| 静态 | cmdOpen | 分闸指令 | bool | write | false |
| 静态 | status | 分合位反馈 | bool | read | true |
| 静态 | interlock | 联锁禁止 | bool | read | false |
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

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
| voltageTolerance | 压差允许值（V） | number | 5 | — |
| frequencyTolerance | 频差允许值（Hz） | number | 0.2 | — |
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
| 静态 | permissive | 外部合闸许可 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## telemetry-card — 多参量监测卡

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 220 × 110 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-high, --hmi-alarm-medium, --hmi-interlock-bg, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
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
| title | 卡片标题 | string | "1# 风机" | — |
| subtitle | 副标题 | string | "" | — |
| columns | 列数 | enum | "1" | 1, 2 |
| compact | 紧凑行高 | boolean | true | — |
| inactiveText | 未切入提示 | string | "未切入" | — |
| conflictText | 通道冲突提示 | string | "通道冲突" | — |
| rows | 监测行列表 | array | [{"key":"row1","label":"电流","unit":"A","decimals":1,"format":"decimal","valueTone":"good"},{"key":"row2","label":"电压","unit":"V","decimals":1,"format":"decimal","valueTone":"alarm"},{"key":"row3","label":"有功功率","unit":"kW","decimals":1,"format":"decimal","valueTone":"accent"}] | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | activeGate | 通道切入使能 | bool | read | false |
| 静态 | conflict | 通道状态冲突 | bool | read | false |
| 静态 | exclusivePeer | 互斥另一侧切入 | bool | read | false |
| 动态 | ^row([1-9]\|[12][0-9]\|3[0-2])$ | 行测点 | bool, int16, uint16, int32, uint32, float32, float64, string | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## telemetry-table — 多行列监测表

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 300 × 124 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-unknown, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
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
| title | 表格标题 | string | "三相电参量监测" | — |
| showHeader | 显示表头 | boolean | true | — |
| rowHeaderTitle | 行首标题 | string | "相别" | — |
| striped | 斑马纹 | boolean | true | — |
| compact | 紧凑行高 | boolean | true | — |
| rows | 行定义 | array | [{"label":"A 相"},{"label":"B 相"},{"label":"C 相"}] | — |
| columns | 列定义 | array | [{"title":"电压","unit":"kV","decimals":2,"align":"right","format":"decimal"},{"title":"电流","unit":"A","decimals":1,"align":"right","format":"decimal"},{"title":"频率","unit":"Hz","decimals":2,"align":"right","format":"decimal"}] | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 动态 | ^cell_r([1-9]\|1[0-9]\|20)_c([1-9]\|1[0-2])$ | 单元格测点 | bool, int16, uint16, int32, uint32, float32, float64, string | read | false |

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
- 默认尺寸 40 × 52 · 可缩放 true · 可旋转 true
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
| labelPosition | top, left, right, bottom | 动态属性 |
| icon | 不提供 | 通用样式 |

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| label | 位号 | string | "FR1" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "bottom" | top, left, right, bottom |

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
- 默认尺寸 168 × 36 · 可缩放 true · 可旋转 false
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
| 动态 | ^entryPermit[1-8]$ | 本控件许可 | bool | read | false |
| 动态 | ^entryBlock[1-8]$ | 本控件联锁 | bool | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
}
```

## torque-sensor — 扭矩转速传感器

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 64 × 36 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-border-strong, --hmi-text-primary, --hmi-text-muted, --hmi-unknown, --hmi-accent, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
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
| label | 位号 | string | "T40B" | — |
| rating | 额定参数 | string | "" | — |
| showLabel | 显示位号 | boolean | true | — |
| showMetrics | 显示测量值 | boolean | true | — |
| showPower | 显示机械功率 | boolean | true | — |
| torqueUnit | 扭矩单位 | string | "N·m" | — |
| speedUnit | 转速单位 | string | "r/min" | — |
| powerUnit | 功率单位 | string | "kW" | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | torque | 扭矩 | float32, float64, int16, int32 | read | false |
| 静态 | speed | 转速 | float32, float64, int16, int32 | read | false |
| 静态 | mechPower | 机械功率 | float32, float64, int16, int32 | read | false |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| left | left | 0.5 | false |
| right | right | 0.5 | false |

### 拓扑

```json
{
  "role": "none"
}
```

## transformer-2w — 双绕组变压器

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 60 × 80 · 可缩放 true · 可旋转 true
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

## transformer-3w — 三绕组变压器

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 88 × 92 · 可缩放 true · 可旋转 true
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-font-mono, --hmi-font-sans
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
| label | 位号 | string | "T01" | — |
| ratio | 变比 | string | "35kV/3.1kV/0.4kV" | — |
| rating | 容量 | string | "" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "left" | top, left, right, bottom |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | status | 带电状态 | bool | read | true |

### 静态端口

| ID | 所在边 | 偏移比例 | 电气端口 |
| --- | --- | --- | --- |
| top | top | 0.5 | true |
| bottomLeft | bottom | 0.28 | true |
| bottomRight | bottom | 0.72 | true |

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
        "bottomLeft"
      ],
      [
        "top",
        "bottomRight"
      ],
      [
        "bottomLeft",
        "bottomRight"
      ]
    ]
  }
}
```

## trend-panel — 嵌入式趋势图

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 520 × 280 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-accent, --hmi-good, --hmi-alarm-medium, --hmi-alarm-high, --hmi-energized, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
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
| title | 曲线标题 | string | "实时趋势监测" | — |
| windowMinutes | 时间窗（分钟） | number | 15 | — |
| showLegend | 显示图例 | boolean | true | — |
| showToolbar | 显示时间窗工具条 | boolean | true | — |
| yMin | Y轴下限 | number | — | — |
| yMax | Y轴上限 | number | — | — |
| series | 曲线系列定义 | array | [{"key":"series1","label":"曲线 1","unit":"","tone":"accent"},{"key":"series2","label":"曲线 2","unit":"","tone":"good"}] | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 动态 | ^series[1-8]$ | 曲线遥测点 | int16, uint16, int32, uint32, float32, float64 | read | false |

### 静态端口

无

### 拓扑

```json
{
  "role": "none"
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

## vfd-converter — 变频器符号

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 64 × 64 · 可缩放 true · 可旋转 false
- Faceplate —
- 样式能力 tone: auto, neutral, accent, warning, alarm, success；variant: solid, soft, outline, ghost；density: compact, normal, large；radius: none, sm, md, lg, pill；icon: 不提供
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-high, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-accent, --hmi-font-mono, --hmi-font-sans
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
| label | 位号 | string | "INU1" | — |
| rating | 额定参数 | string | "" | — |
| converterMode | 变流模式 | enum | "vfd" | vfd, ac-dc, dc-ac, dc-dc |
| bidirectional | 双向变流 | boolean | false | — |
| isolationMode | 拓扑隔离模式 | enum | "legacy" | legacy, conditional, terminal |
| showMetrics | 显示实时参数 | boolean | false | — |
| showFrequency | 显示输出频率 | boolean | true | — |
| clickAction | 点击动作 | enum | "none" | none, open-popup, navigate |
| targetPopup | 目标弹窗 | string | "" | — |
| targetScreen | 目标画面 | string | "" | — |
| showLabel | 显示位号 | boolean | true | — |
| labelPosition | 位号位置 | enum | "right" | top, left, right, bottom |
| simulateDrive | 启用变频器仿真 | boolean | false | — |
| simMaxHz | 模拟满频（Hz） | number | 50 | — |
| simMaxVoltage | 满频电压（V） | number | 380 | — |
| simMaxCurrent | 满频电流（A） | number | 90 | — |
| simMaxPower | 满频功率（kW） | number | 9 | — |

### 点位绑定

| 槽位 | 键或表达式 | 名称 | 数据类型 | 方向 | 必填 |
| --- | --- | --- | --- | --- | --- |
| 静态 | running | 运行状态 | bool | read | false |
| 静态 | fault | 故障信号 | bool | read | false |
| 静态 | frequency | 输出频率 | float32, float64, int16, uint16 | read | false |
| 静态 | voltage | 电压 | float32, float64, int16, uint16, int32, uint32 | read | false |
| 静态 | current | 电流 | float32, float64, int16, uint16, int32, uint32 | read | false |
| 静态 | power | 功率 | float32, float64, int16, uint16, int32, uint32 | read | false |
| 静态 | simStart | 启动信号 | bool | read | false |
| 静态 | simStop | 停止信号 | bool | read | false |
| 静态 | simReset | 复位信号 | bool | read | false |
| 静态 | simEmergency | 模拟急停信号 | bool | read | false |
| 静态 | simReference | 频率给定 | float32, float64 | read | false |
| 静态 | simFaultWord | 故障字 | uint16 | read | false |
| 静态 | simState | 状态码 | uint16 | read | false |
| 静态 | simVoltage | 输出电压 | float32, float64 | read | false |
| 静态 | simCurrent | 输出电流 | float32, float64 | read | false |
| 静态 | simPower | 输出功率 | float32, float64 | read | false |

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
