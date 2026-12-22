# 设备控制权限与操作联锁

## 1. 适用范围

修改点表、控件写入绑定、命令面板、点表导入导出、仿真或现场网关时遵守本约定。每个写变量独立配置。分闸与合闸可采用不同条件。控制授权和开发环境的工程编辑权限分别检查。

## 2. 接口

控件的写入槽位可直接打开该命令的点表属性。槽位旁的许可和联锁数量只表示命令变量上的设置。画面 `interlock` 槽位为附加的共用禁止条件。保留已有绑定、运行时的全工程合并和网关复查。编辑器预览可以依赖与编号一致、质量可信的布尔位置值。新节点还没有拓扑时只使用中性颜色。运行时拓扑未知仍需显示未知。

- `GET /api/project` 返回 `screenInterlocks: Record<string, string[]>`。键为命令编号。值为全工程已保存的画面中与它关联的禁止条件编号。包含弹窗。响应禁止缓存。
- `GET /api/tags` 和 `PUT /api/tags` 沿用[点表版本契约](./tag-catalog.md)。配置见 [tags.schema.json](../../../schemas/tags.schema.json)。
- `POST /api/commands/write` 由 [CommandGateway](../../../backend/Hmi.Runtime/CommandGateway.cs) 处理。网页提交 `tagId`、`value`、`confirmed`、`screenId`、`nodeId`、`expectedTagsEtag`、`expectedScreenRevision`。现场写入还要提供 `clientCommandId`。角色取服务端登录身份。
- `POST /api/simulator/set` 可改变独立的仿真条件及手动反馈。配置操作限制的命令禁止从此接口直接写入。

## 3. 数据与判断

```json
{
  "id": "QF4.Close", "name": "合闸指令", "dataType": "bool", "access": "wo", "deviceId": "sim-1",
  "minWriteRole": "engineer", "permissives": ["QF4.Remote", "QF4.Ready"],
  "interlocks": ["QF4.Trip", "QF4.Service"]
}
```

- `minWriteRole` 缺省为 `operator`。权限顺序为 `operator`、`engineer`、`admin`。只读角色和只读发布版无权下发。
- `permissives` 中每项必须是只读布尔变量，值均为真。将 `interlocks` 和对应的画面闭锁取并集，每项必须是可读布尔变量，值均为假。编号按原文匹配，包括空格和标点。
- [CommandConditions](../../../backend/Hmi.Core/CommandConditions.cs) 按控件写入槽位汇总旧版 `interlock` 闭锁。位置读取槽即使绑定可读写变量也不继承命令限制。开发模式缺少清单时，沿用网关对 `status` 和 `interlock` 的排除规则。仍须校验控制条件的物理地址。
- 同一变量或同一物理信号不能既作许可又作禁止条件。ADS 核对端点及符号。Modbus 寄存器按线上的位比较。对 16 位字，`BADC` 和 `DCBA` 的配置位号要与 8 异或。采集解码与别名检查使用同一个字节交换判断。
- 首次连接及重连收到首个 `tag_snapshot` 后，重新读取工程与点表。断线或收到画面更新时，立即停止信任旧条件。核验前禁用命令和上位机点表导出。旧请求不得覆盖更新后的条件。开关、分合闸组、按钮、快捷栏和弹窗统一使用 [ControlConditions](../../../frontend/src/faceplates/ControlConditions.tsx)。
- 网关按保存的配置独立复查。现场写入准备结束后，在发送前再次检查可信读数。原有现场启用开关、地址授权、数值范围与审计约束继续有效。指令成功与[新位置反馈](./switch-feedback.md)分别报告。
- CSV 和 Excel 使用“最低操作角色”“许可条件”“联锁点位”三列。后两列使用 JSON 字符串数组。上位机点表导出包含旧版画面全局禁止条件。本控件独有的条件随工程画面保存。已有变量的空白列保留原限制。新增变量按文件内容恢复限制。导入不授予现场写权限。

## 4. 拒绝与提示

| 场景 | 结果 |
|---|---|
| 角色不合法、条件找不到、类型或方向不符 | 工程检查分别报 `HMI_WRITE_POLICY`、`HMI006`、`HMI008` |
| 命令自联锁或同一信号同时要求相反状态 | `HMI_INTERLOCK_TARGET`，执行阶段另行拦截 |
| 已登录的操作员未达到规定角色 | 403 `FORBIDDEN` |
| 画面绑定已变或请求携带过期点表版本，即使新配置已删除限制 | 409 `STALE_NODE_BINDING` |
| 许可不足、闭锁生效、数据源停用、信号无效或未核验 | 409 `BLOCKED_INTERLOCK`，含条件编号、值及质量 |
| 仿真面板直接写受保护命令 | 400 `WRITE_POLICY_REQUIRED` |
| 表格显式降低角色、删除已有条件、忽略标准策略列 | 阻止应用。需要放宽时到变量属性逐项核对 |

## 5. 正常与异常示例

上例的工程师在两个许可为真、两个闭锁为假时可以确认合闸。未设置额外限制的命令仍受基础角色、确认和原有写入检查约束。任一条件变为未知或不满足要求时，操作面板撤销待确认。恢复后必须重新选择动作。平台不持续执行设备跳闸逻辑。

## 6. 必测项

后端运行 `ControlPolicyTests`、`LiveCommandWriteTests`。检查角色拒绝、审计编号、别名、空清单、可读写位置、发出前信号变化以及旧版本。前端运行 `useProjectSession.test.ts`、`ControlConditions.test.ts`、操作面板与点表导入测试。用两个标签页检查另一画面新增闭锁、旧确认撤销和未核验时禁止导出。用新建空白工程检查 CSV 和 Excel 的实际保存结果。

## 7. 易错做法及修正

只查看当前控件会漏掉其他入口配置的闭锁。由服务端汇总同一命令在各画面的禁止条件。网页订阅这些信号。服务端返回角色、绑定或联锁拒绝后，面板清除待确认并保留拒绝原因和请求编号。


## 入口条件与全局条件（2026-12-22）

1. **适用范围**。九种支持写入的控件允许在自身绑定中添加局部条件。适用于该控件的每个操作，包括快捷栏和业务弹窗。其他入口继续执行各自条件和原全局规则。
2. **接口**。`GET /api/project` 返回 `entryProtectedCommands: string[]` 及已有的 `screenInterlocks`。前者只标识受局部条件保护的命令，供仿真面板禁用直接设置。后者仅汇总旧版全局联锁。
3. **保存与执行**。`tagBindings.entryPermit1..8` 必须全真，`entryBlock1..8` 必须全假。变量编号按原文保存。各项只接受只读布尔变量。命令接口不接受客户端提供的局部条件集合。网关按保存的画面和控件重新读取。现场准备后再次核验。
4. **错误**。编号拼写错误、变量缺失、类型错误和权限不符分别报 `HMI001`、`HMI006`、`HMI007` 和 `HMI008`。物理条件矛盾报 `HMI_INTERLOCK_TARGET`。入口或版本不符报 `STALE_NODE_BINDING`。条件不满足或值不可信时拒绝并审计。
5. **例子**。A 和 B 绑定同一指令。仅 A 的 `entryBlock1` 动作时，B 仍按自己的条件判断。点表联锁或旧版 `interlock` 动作时，两处都不能执行。
6. **验证**。`EntryConditionTests`、`LiveCommandWriteTests` 和 `ControlConditions.test.ts` 验证入口、版本、质量、模拟源、地址冲突和二次检查。测试中使用模拟设备。
7. **避免误用**。不得将 `entryBlock*` 加入 `screenInterlocks` 或点表导出。整套工程迁移使用 ZIP。跨所有入口的保护应明确配置到点表。不得把旧版全局联锁自动改成局部联锁。
