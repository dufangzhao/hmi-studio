# HMI 控件速查表

由控件清单生成。

共 9 个控件。

## breaker-qf — 断路器 (QF)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate switch-control
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
- 动态端口 无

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
- 主题 Token --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-surface, --hmi-text-inverse, --hmi-font-sans
- 动态端口 p1..pN（portCount、portOffsets、连线引用）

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

## contactor-km — 接触器 (KM)

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 56 × 72 · 可缩放 true · 可旋转 true
- Faceplate switch-control
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
- 动态端口 无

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
- 主题 Token --hmi-surface, --hmi-border, --hmi-text-primary, --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-alarm-high, --hmi-interlock-bg, --hmi-accent, --hmi-font-mono, --hmi-font-sans, --hmi-radius-sm
- 动态端口 无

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

## equipment-image — 实物图容器

- 版本 1.0.0 · 分类 equipment · 渲染 image-overlay
- 默认尺寸 160 × 120 · 可缩放 true · 可旋转 false
- Faceplate —
- 主题 Token --hmi-surface, --hmi-surface-alpha, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-good, --hmi-alarm-high, --hmi-alarm-warn, --hmi-accent, --hmi-unknown, --hmi-interlock-bg, --hmi-radius-sm, --hmi-radius-md, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| src | 设备图 | asset | "" | — |
| label | 设备名称 | string | "设备" | — |
| subtitle | 副标题 | string | "" | — |
| topologyRole | 拓扑角色 | enum | "terminal" | none, conductor, terminal |
| enabledPorts | 启用电气端口 | array | ["top","bottom"] | — |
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

## numeric-box — 数值框

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 112 × 32 · 可缩放 true · 可旋转 false
- Faceplate —
- 主题 Token --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-text-primary, --hmi-text-muted, --hmi-unknown, --hmi-radius-sm, --hmi-font-mono, --hmi-font-sans
- 动态端口 无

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

## power-source — 电源点

- 版本 1.0.0 · 分类 electrical · 渲染 svg
- 默认尺寸 64 × 48 · 可缩放 true · 可旋转 true
- Faceplate —
- 主题 Token --hmi-energized, --hmi-deenergized, --hmi-unknown, --hmi-text-primary, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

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

## status-led — 状态指示灯

- 版本 1.0.0 · 分类 display · 渲染 composite
- 默认尺寸 84 × 24 · 可缩放 true · 可旋转 false
- Faceplate —
- 主题 Token --hmi-good, --hmi-alarm-high, --hmi-alarm-warn, --hmi-accent, --hmi-deenergized, --hmi-border, --hmi-unknown, --hmi-text-primary, --hmi-font-sans, --hmi-font-mono
- 动态端口 无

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

## text-label — 文字标注

- 版本 1.0.0 · 分类 annotation · 渲染 composite
- 默认尺寸 120 × 28 · 可缩放 true · 可旋转 false
- Faceplate —
- 主题 Token --hmi-text-primary, --hmi-surface, --hmi-surface-elevated, --hmi-border, --hmi-shadow-sm, --hmi-radius-sm, --hmi-radius-md, --hmi-font-sans
- 动态端口 无

### 属性

| 键 | 名称 | 类型 | 默认值 | 枚举选项 |
| --- | --- | --- | --- | --- |
| text | 文字内容 | string | "文字标注" | — |
| fontSize | 字号 (px) | number | 14 | — |
| fontWeight | 字重 | enum | "medium" | normal, medium, bold |
| align | 对齐 | enum | "center" | left, center, right |
| variant | 样式 | enum | "plain" | plain, badge, card |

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
