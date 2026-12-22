# 变频器仿真与故障诊断

## 1. 范围

`vfd-converter` 的 `simulateDrive` 默认关闭。开启后只有 `dataSourceMode=simulator` 的工程能保存该配置。每组信号归一个变频器符号管理。其他画面可以读取相同反馈。符号自身没有写入槽位。急停只影响软件练习。

## 2. 入口

- [控件清单](../../../frontend/src/widgets/vfd-converter/manifest.json)和[变量筛选](../../../frontend/src/editor/tagFilter.ts)供属性面板及拖放使用。[SimulatedDrives](../../../backend/Hmi.Core/SimulatedDrives.cs) 检查工程、画面和点表。保存工程时校验拟采用的画面集合，点表预检同时检查已保存画面和草稿。
- `POST /api/commands/write` 沿用 `WriteCommand`。必须有操作权限、明确确认、同一画面的 `screenId`、`nodeId`、`expectedScreenRevision` 和 `expectedTagsEtag`。沿用联锁、限幅和 `command.write` 审计。成功结果只表示动作已被接受。运行反馈另读。
- `POST /api/simulator/set` 接受 `{tagId, value?, quality?}`。只允许开发模式工程师及以上操作。对受管信号只开放故障字。成功响应为 `{value: TagRuntimeValue}`。在会话锁内先准备整批值，成功写入 `simulator.fault` 审计记录后再发布。记录操作人、角色、故障字编号、前后值、质量变化、画面和控件。沿用现有审计表。个人工程发布版禁止这两类写入。

## 3. 绑定与状态

所有信号均来自同一个已启用且编号唯一的模拟数据源。不同角色不得共用变量。输出和故障字不得兼任指令或联锁。模拟指令不能兼作开关指令或联锁。

| 符号上的读取槽位 | 点表要求 | 来源或用途 |
|---|---|---|
| `simStart`、`simStop`、`simReset`、`simEmergency` | 可读写 bool，允许写入，初始不能为真 | 同画面命令按钮的 `cmd`。仅接受真，处理后指令恢复为假 |
| `simReference` | 可读写浮点数，允许写入，Hz | 同画面数值设定的 `cmd`，范围 0 至 `simMaxHz` |
| `simFaultWord`、`simState` | 只读 uint16 | 工程师模拟输入故障字。状态码初始为空或 0，由仿真计算 |
| `running`、`fault`、`frequency` | 前两项只读 bool，频率为只读浮点数，Hz | 运行、故障及输出频率 |
| `simVoltage`、`simCurrent`、`simPower` | 可选只读浮点数，V、A、kW | 运行时按输出频率与满频的比值计算 |

浮点数用 float32 或 float64。满频、电压、电流、功率默认分别是 50 Hz、380 V、90 A、9 kW。四项均须为有限正数且不超过 float32 上限。温度、额定值由其他读数控件独立绑定。

[状态计算](../../../backend/Hmi.Runtime/DriveSimulation.cs)使用 0 停机、1 运行、2 故障锁定、3 模拟急停锁定、4 输入异常。停机保留给定。故障字非零使运行停止。故障消失仍需复位。复位后仍为停机。模拟急停优先于故障。输入失效时保留状态码，关联测量和反馈变为未知。恢复有效输入后需复位。更换数据源重新取初始值。增减可选测量不解除锁定。失去仿真来源的旧输出失效。

## 4. 校验和错误

| 条件 | 结果 |
|---|---|
| 仿真配置缺项、重复、跨源或类型单位错误 | `HMI_VFD_SIM`，运行时拒绝无效配置 `INVALID_DRIVE_SIMULATION` |
| 绕过画面修改受管信号 | HTTP 400，`VFD_MANAGED` |
| 画面或点表过期，或同版本重新解释指令 | HTTP 409，`STALE_NODE_BINDING`。同会话移除再加入画面时仍核对绑定 |
| 联锁有效或未知 | HTTP 409，`BLOCKED_INTERLOCK` |
| 启动时给定为零、仍有锁定、带故障复位、运行中复位 | HTTP 400，`VFD_REJECTED` |
| 写入审计失败 | HTTP 500，`AUDIT_WRITE_FAILED`。命令恢复整组值，故障输入不发布 |
| 灯阵 `items[].bit` 不是位宽内的非负整数 | `HMI_LED_BIT`。缺失控件清单时仍检查 |

## 5. 典型输入

`led-matrix` 缺省位号、null、空串和空白串保留整值模式。数字 0、0.0、0e0 都选择最低位。整数信号支持 int16、uint16、int32、uint32，位号从 0 开始。有符号值按声明位宽读取。无效质量或未核验点表时按位灯显示未知。已知故障字中未被任何灯选中的置位信号会触发提示。

用 [06 练习包](../../../outputs/web-authoring/06-变频器控制与故障诊断.zip) 验证。正常输入 42.5 Hz 时读回 323 V 和 76.5 A。故障字 65 点亮第 0 和 6 位。故障字 32768 使设备停机并提示未映射。灯名和位号仅由示例定义。

## 6. 必测场景

- 后端 `DriveSimulationTests` 检查命令、输入质量、重配、旧确认、故障审计失败、联锁、草稿预检及切换现场模式。断言同一批次更新关联输出，拒绝时原值保持不变。
- 前端 `variableBinding.test.ts`、`InspectorStructuredProps.test.tsx`、`widgets/led-matrix/bit.test.tsx`、`panels.test.tsx` 检查可选变量、位号编辑、未知显示和中文审计。
- 浏览器从空白工程组态后导出、重新导入并操作。检查启动取消、禁止启动、故障清除和复位，以及只读版不会发出写请求。清单变动后执行 `node frontend/scripts/gen-widget-ref.mjs --check`。

## 7. 常见错误与正确处理

错误做法是把设置频率当作输出反馈，或者让故障灯熄灭直接触发启动。正确做法是独立绑定给定与输出频率，分别查看故障字和锁定状态。复位仅解除锁定，之后由操作员另行确认启动。
