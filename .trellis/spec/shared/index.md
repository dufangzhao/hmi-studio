# Shared Project Specifications

> 跨层共享规范索引。所有参与本 HMI 仓库开发、设计、审查与收口的 Agent 动手前必读。

## 必读入口

| 文档 | 定位 | 何时必读 |
|---|---|---|
| [多智能体协同开发规范](./multi-agent-workflow.md) | **唯一权威协同规范**（角色、模型与强度映射、Wave/WP/Gate 闭环、6 要素派单模板、安全红线与门禁总表） | 每次接手项目、规划任务、派单或执行子任务前 |
| [工程共同约定与思考清单](../guides/index.md) | 需求导向、适度工程、精炼表达 + 跨层/复用/AI 交叉审查防误报核实规则 | 每次规划、编码与核实 Gate 缺陷前 |
| [Trellis 工作流说明](../../workflow.md) | 任务生命周期、阶段切换与脚本命令 | 创建、启动、归档任务或记录会话前 |

## 分层 Spec 导航

- 前端画布、编辑器与控件库见[前端规范](../frontend/index.md)。
- 后台服务、数据库与协议采集见[后端规范](../backend/index.md)。
- 维护信号、读取表格、检查画面引用及保存版本时，遵守[点表管理与导入约定](./tag-catalog.md)。
- 个人工程的访问范围、仿真限制、发布与备份见[个人仿真工程与版本](./authoring-workspaces.md)。
- 开关仿真如何生成位置、命令与反馈如何区分，见[开关位置反馈](./switch-feedback.md)。
- 同期表的测量单位、跨零角度和独立的外部许可见[同期表只读显示](./synchroscope.md)。
- 变频器的仿真绑定、故障锁定、操作审计和灯阵位号见[变频器仿真与故障诊断](./drive-simulation.md)。
- 报警历史查询、按列表确认与设备定位见[报警事件与故障追溯](./alarm-trace.md)。
- 设备定义、跨画面关联与三种操作方式见[设备管理](./equipment.md)。
- 角色、许可、画面闭锁和点表迁移见[设备控制权限与操作联锁](./control-policy.md)。
- 多变量历史、时间游标、样本统计和原始记录导出见[历史趋势与多变量数据分析](./trend-analysis.md)。
- 交付约定（2026-12-21）。每轮开发完成后打开独立的本机空白仿真服务并保留给用户体验。使用新工程副本和单独的运行数据库，不要覆盖用户已保存的体验工程。按功能介绍、从空白组态、实际验证三个步骤提供教程。

## 为 AI 选择控件

### 1. 适用范围

开发模式下，工程师或管理员在 AI 侧栏点击“选择元素”后，可在画布上连续点选多个控件。再点同一元素会将其移除。再次点击按钮或按 Esc 结束选择并保留目标。普通画布选择不会改变 AI 的目标。每个元素的详情按实际变量绑定关系计数。打开弹窗时，Esc 优先关闭弹窗中的列表或弹窗本身。

### 2. 入口

`POST /api/ai/chat` 的编辑请求携带当前草稿和按点选顺序排列的 `selectedNodeIds`。后端优先使用数组，空数组表示未指定元素。数组缺失或为 null 时才读取旧字段 `selectedNodeId`。详见[前端请求](../../../frontend/src/ai/AiSidebar.tsx)与[服务端解析](../../../backend/Hmi.Ai/HmiAgentService.cs)。

### 3. 模型收到的数据

发送时读取最新草稿。模型按顺序收到有效的 `selectedNodeIds` 和 `selectedNodes`。仅有一个有效元素时，同时提供单选兼容字段 `selectedNodeId` 和 `selectedNode`。运行抽屉不携带编辑草稿或指定元素。下面只展示单选兼容字段。

```json
{
  "selectedNodeId": "mp-t02",
  "selectedNode": {
    "screenId": "main-power",
    "nodeId": "mp-t02",
    "widgetId": "equipment-image",
    "label": "T02 主变压器",
    "tagBindings": {
      "fault": "T02.GasAlarm",
      "temp1": "T02.Temp1",
      "temp2": "T02.Temp2",
      "led1": "T02.GasAlarm"
    }
  }
}
```

### 4. 校验与错误

| 情形 | 预期行为 |
|---|---|
| 节点已从发送时的草稿移除 | 侧栏提示重新选择，停止本次发送 |
| 请求数组中有空白、重复或无法唯一匹配的编号 | 忽略空白和无唯一匹配的编号，同一编号只取首次。保留其他有效元素。没有有效元素时省略选择字段 |
| 请求中的草稿与画面编号不匹配 | 返回 HTTP 400 和 `INVALID_AI_REQUEST` |
| 拾取时按 Delete 或 Backspace | 画布保留设备和撤销记录，输入框内允许正常删字 |

### 5. 典型场景

已改名的设备使用草稿中的名称和点位。未绑定设备使用空映射 `{}`。名称依次取 `label`、`text`、控件名、控件编号。前两项的首尾空白由浏览器 `trim()` 和后端 `HmiJson.TrimEditorText` 一致处理，去除 U+FEFF，保留 U+0085。

### 6. 回归验证

前端 `App.ai.test.tsx` 与 `AiSidebar.test.tsx` 验证多选、移除、未发文字和会话隔离。后端 `AiTests.cs` 检查发往模型的 JSON。浏览器验收时先指定两个元素，再结束选择并普通点选其他控件。核对请求中仍只有原来指定的两个元素。主动发送前没有聊天请求或业务写入。

### 7. 未发送文字的生命周期

仅在侧栏组件内保存文字会导致切到属性页时丢失输入。由 `App` 按当前编辑会话和画面保管文字。切换画面、退出编辑或切换用户时清除，避免把提问带给下一位用户。

## JSON Schema 契约

工程、点表、控件清单与画面使用 Draft 2020-12，文件中的 `schemaVersion` 为 `"1.0"`。

| 契约入口 | 校验对象 |
|---|---|
| [工程 Schema](../../../schemas/project.schema.json) | `projects/<name>/project.json`，默认画面、主题、采集模式与画面索引 |
| [点表 Schema](../../../schemas/tags.schema.json) | `projects/<name>/tags.json`，设备、点位、质量、地址、报警与历史 |
| [画面 Schema](../../../schemas/screen.schema.json) | `projects/<name>/screens/*.json`，画布、节点、连线与修订号 |
| [控件清单 Schema](../../../schemas/widget-manifest.schema.json) | `frontend/src/widgets/<id>/manifest.json`，属性、槽位、端口与拓扑规则 |

各控件的 `manifest.json` 是元数据源，生成脚本汇总为 `schemas/widget-manifests.bundle.json`。跨文件引用、同名 ID、报警阈值顺序和资源路径由 `hmi check` 校验。

- 条件导通用 `topology.conduction` 的 `whenSlot`、`equals` 与 `pairs`。电源条件 `topology.sourceWhen` 用同一组 `whenSlot`、`equals`。已配置条件但绑定不可用时，按未知态处理。
- `tagSlots` 以槽位名为键。可选的 `dynamicSlots` 以正则表达式为键，复用槽位描述，且 `required` 为 `false`。消费端编译并匹配正则，优先使用静态槽位。
- `themeOverride` 与 `faceplateOverride` 可省略或为 `null`，分别继承工程主题和控件清单的 Faceplate。Schema 中的 `default` 是注解，读取端负责应用默认值。

### 画面组合与变量显示

`ScreenNode.groupId` 是当前画面内用于编辑的可选字符串。JSON 中缺省表示未组合。存在时至少包含一个非空白字符。参见[画面格式](../../../schemas/screen.schema.json)、[服务端模型](../../../backend/Hmi.Core/Models.cs)、[前端类型](../../../frontend/src/contracts/screen.ts)和[读写用例](../../../backend/tests/Hmi.Core.Tests/ScreenGroupTests.cs)。

- 同组控件共用一个组编号。例如两个节点各自带有 `"groupId": "circuit-a"`。组合只改变选择和排版。真实节点编号、端口、变量和电气连接继续由节点与连线本身定义。
- 只支持单层组合。取消组合后去掉字段。复制时给每个原组分别分配新的组编号，保留原有的变量绑定。保存后重开，点击任一副本只能选中新组。
- 加载和保存老画面时不得给未组合的控件补写空值。提交空白组编号应返回 `INVALID_SCREEN`，保留上次已保存的文件。按原有版本冲突检查处理旧草稿。带分组的新画面应使用支持该字段的前后端配套打开。
- 拖入变量时只使用已保存点表中的可读变量。空白处新建数值框或状态徽标。拖到现有控件上只允许修改该成员的兼容读取绑定，保留控制指令、联锁与连接。已占用的位置需要确认替换，存在多个候选时由用户选择用途。无匹配、已锁定或已失效时不创建控件、不写历史。运行值与质量不存入画面。该操作不产生 PLC 命令。

### 设备连接点

`equipment-image` 和 `state-equipment` 可以在每个节点的 `props.connectionPoints` 中配置完整的连接点列表。例子中设备保留了原上方接线，并在同一边加了一个点。

```json
[
  { "id": "top", "side": "top", "offset": 0.25 },
  { "id": "p1", "side": "top", "offset": 0.75 },
  { "id": "bottom", "side": "bottom", "offset": 0.5 }
]
```

- 省略该属性时按清单和原有 `enabledPorts` 解析。显式数组取代原列表。`[]` 表示没有连接点。清单不要为此属性设置空数组默认值。
- 旧点保留原编号。新点使用 `p` 加不带前导零的正整数。移动点只改 `side` 或 `offset`，连线的 `portId` 保持不变。禁止按数组顺序重新编号。
- `side` 取 `top`、`right`、`bottom` 或 `left`。`offset` 在 0 到 1 之间，包含两端。上下边从左往右计，左右边从上往下计。
- 同一节点内的编号和物理位置都要唯一。例如上边 100% 和右边 0% 是同一个角。拒绝非法列表和引用不存在连接点的连线。前端属性编辑、画布、服务端保存与 CLI 须使用相同规则。
