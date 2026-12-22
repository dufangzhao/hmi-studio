# 同期表只读显示

## 适用范围

控件 `synchroscope` 只比较三个两侧差值，并单独显示外部许可。相间角度、分相电参量、三相总功率及预充磁状态使用独立读数。该控件没有写入槽位，不生成合闸许可，不发送控制请求。

## 入口

配置见[清单](../../../frontend/src/widgets/synchroscope/manifest.json)，判定见[测量函数](../../../frontend/src/widgets/synchroscope/measurements.ts)。既有 HTTP、实时连接、项目文件格式和后端命令入口无变化。

## 输入与输出

| 绑定 | 数据类型 | 输入单位 | 限值 |
|---|---|---|---|
| `voltageDiff` | 必填浮点数 | V 或 kV | `voltageTolerance`，V |
| `frequencyDiff` | 必填浮点数 | Hz 或 mHz | `frequencyTolerance`，Hz |
| `phaseDiff` | 必填浮点数 | °、deg 或度 | `phaseTolerance`，度 |
| `permissive` | 可选布尔量 | 无 | 独立的外部合闸许可 |

三路测量仅接受可读的 `float32` 或 `float64`。真实画布传入点表。未传点表的独立渲染兼容 V、Hz 和度。阈值按绝对值比较，等于限值时达标。相角用最短有符号角距表示。主状态 `data-sync` 为 `in-sync`、`out-of-sync` 或 `unknown`。外部许可 `data-permission` 为 `unbound`、`denied`、`granted` 或 `unknown`。

## 异常处理

| 条件 | 可见结果 |
|---|---|
| 点表变更、重连后单位待核验 | 读数和已绑定的外部许可均为未知，隐藏角标 |
| 缺测、错误单位、坏质量、非有限数、负限值或相差限值超过 180° | 测量未知，显示原因。其他已知的超限项仍可见 |
| 许可已给出且有差值超限 | 保留原许可读数并提示“与测量冲突”，没有绿点 |
| 有效测量达标，许可为假或未知 | 保留差值结果，同时显示许可未给出或未知，没有绿点 |
| 旧画面没有许可绑定 | 显示“未接入”。仪表绿点只表示测量达标 |

## 样例

- 0.0041 kV 对应 4.1 V。359.9° 对应 −0.1°。边界判定均包含等号。
- 0.04 kV 对应 40 V，超过 5 V 演示限值。频差读数同时无效时，表盘仍显示压差超限。
- mHz 表示毫赫兹。MHz 是不同单位，不能按毫赫兹处理。

## 检查

运行 [测量测试](../../../frontend/src/widgets/synchroscope/measurements.test.tsx)、[换算测试](../../../frontend/src/widgets/synchroscope/synchroscope.unit.test.tsx) 和变量绑定测试。按[网页操作指南](../../../docs/personal-projects.md)复查两个仪表的同步变化、未接入、许可冲突和重连时序。修改清单后重新生成并核验控件参考。

## 易错点

先对显示数字取整会把 10.004° 与 10° 当成相等。应先按原精度判定，再格式化读数。如果取舍小数会掩盖越限，应显示额外有效位。外部许可必须来自已绑定的可读布尔信号，不能由三项差值推导。
