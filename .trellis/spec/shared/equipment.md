# 设备管理、自动关联与操作方式

## 1. 适用范围

工程里的逻辑设备用来共用变量。点表的 `devices` 仍表示通信数据源。两者分别保存。真实状态只由独立的反馈变量决定。

## 2. 接口

- `GET /api/project` 的 `project.equipment?` 是设备定义数组。每项包含稳定的 `id`、用户输入的 `name`、控件类型 `kind` 和精确变量映射 `bindings`。
- 同一响应中的 `equipmentUses` 是根据已保存画面计算的入口列表，包括 `screenId`、`nodeId`、`widgetId`、可选 `label` 和 `equipmentId`、标准变量 `tagBindings`。不写入工程文件。
- 保存设备使用 `PUT /api/project` 与原有 If-Match。保存画面继续使用画面版本检查。若保存工程时安装了其他画面新版本，除工程通知外还逐个发送画面通知。

## 3. 约定

画面节点增加可选的 `equipmentId` 与 `operationMode`。显式绑定保留在 `tagBindings`。五种开关共享 status、cmdClose、cmdOpen。另有命令按钮、拨动开关、档位选择、数值设定、变频器。变频器仅共享 running、fault、frequency。清单检查见 [equipment.ts](../../../frontend/src/core/equipment.ts) 和 [EquipmentCatalog.cs](../../../backend/Hmi.Core/EquipmentCatalog.cs)。

设备关联一次写入完整的标准绑定。保留独立许可、联锁与非标准绑定。解除关联保留变量。批量复制改变设备变量时解除失配的关联。同类型设备不重名。开关位置与控制点不能分配给不同的开关设备。

## 4. 校验和拒绝

| 情况 | 行为 |
|---|---|
| 设备在用 | 可改名，拒绝删除和直接改绑 |
| 设备不存在或标准变量不一致 | 拒绝配置并给出设备诊断 |
| `operate` | 仍检查操作角色及全局条件。不能同时保存生效的局部条件 |
| `conditional` | 至少有一项局部许可或联锁。每次操作继续检查所有适用条件 |
| `monitor` | 只显示状态。快捷栏和完整面板均不提供执行入口，网关拒绝命令 |
| 缺省模式 | 有局部条件时沿用局部条件，原 interlock 仍为全局保护 |
| 缺失或过期的受保护入口 | 拒绝并记录审计，不允许直接写模拟命令 |

## 5. 例子

A、B、C 共用 QF1。A 的禁止信号为真，B 正常，C 只显示。B 合闸时三者同时更新。若全局合闸许可为假，两个操作入口都无法合闸。分闸另按其指令规则判断。

## 6. 验证

核对 EquipmentTests、EquipmentManagerModal.test.tsx、equipment.test.ts、Inspector.test.tsx、switch-control/index.test.tsx。浏览器验证空白建档、跨画面引用、撤销重做、弹窗右键、同名入口、导出再导入和发布只读。

## 7. 易错做法

不能用禁止操作时的旧值替代实时反馈。应单独显示锁和实际位置。控件只在原始预填的新设备保存后自动关联。切换设备再新建要撤销之前的关联意图。画面身份按编号识别，同名时显示主画面或弹窗类型，必要时补充编号。
