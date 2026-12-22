# 报警事件与故障追溯

## 1. 范围

报警抽屉和画布内的报警表共用工程会话的报警记录。变量编号标识信号，事件编号标识该信号的一次报警。事件号只在当前工程或发布版本内解释。历史曲线来自已有采样记录。追溯和定位只读，不得触发报警确认、设备写入或编辑动作。

## 2. 接口

- `GET /api/alarms` 保留 `scope`、`priority`、`tagId`、`groupFilter`、`limit`，增加可选 `id`、`state`、`from`、`to`。响应为 `{alarms: AlarmEvent[]}`。查单次历史事件使用 `scope=history&id=…&limit=1`。
- `POST /api/alarms/ack-selected` 接收 `{"ids":[41,43]}`，返回 `{count, alarms}`。新界面的批量按钮使用该地址。原有单条确认与显式全量接口保持兼容。
- `GET /api/history?tagId=…&from=…&to=…&maxPoints=800` 返回当前时间窗的采样。画面位置来自 `apiClient.getTagRefs(tagId)`。通过现有工程作用域附加 `workspace` 和可选 `version`。

## 3. 事件与时间

按事件触发时间 `raisedAtMs` 筛选。起止均为包含边界的 Unix 毫秒。浏览器用本地时间选择分钟，截止值包含该分钟最后一毫秒。先筛选再按发生时间、事件编号倒序截取。状态可取 `active_unack`、`active_ack`、`returned_unack`、`cleared`。

确认请求须有操作员或以上权限。在会话锁和报警引擎锁内核对指定编号。仅处理仍未确认的记录，重复编号只处理一次。状态更新和 `alarm.ack` 审计共用 SQLite 事务。新到达的另一次报警不属于之前显示的集合。无需新增表或配置变量。

两处入口派发 `hmi:trace-alarm`，载荷为 `detail.alarm`。使用当前工程的服务端记录核对事件号、原始变量编号、触发时刻和规则。曲线使用该事件的阈值。前后各 30 秒、5 分钟、30 分钟三档以触发时刻居中。完整事件从触发前 30 秒到最后一次确认或恢复后 30 秒，尚在活动时延伸到当前时间之后 30 秒。不插补坏质量数据。CSV 保留原始输入和质量列，不能把质量异常的数当作有效测量。

## 4. 校验与错误

| 条件 | 结果 |
|---|---|
| 未知状态、事件编号非正、时间倒置或条数不在 1 至 1000 范围 | HTTP 400，`INVALID_ALARM_QUERY` |
| 确认 ID 数组为空、超过 1000 或有非正 ID | HTTP 400，`INVALID_ALARM_SELECTION`，不执行全量确认 |
| 匿名、权限不足、只读发布版尝试确认 | HTTP 401 或 403。只读网页禁用确认入口 |
| 事件已确认或不存在 | 返回实际处理数量，不写重复审计 |
| 事件读取失败或身份不匹配 | 显示重试，不展示旧曲线或导出旧数据 |
| 绑定已变化、控件被移除 | 核对画面、节点、控件类型、槽位及变量原文。任一不符不得高亮 |

## 5. 典型情形

报警确认后仍超限，状态为活动已确认。输入先恢复则保留已恢复未确认。两项完成才清除。一个变量多次越限时，按所选事件的时间和编号独立追溯。历史视图查询条件变化、刷新或确认成功时使旧请求失效。浮条、抽屉和画布面板使用[同一历史刷新版本](../../../frontend/src/services/alarmHistoryRevision.ts)。确认成功或实时报警变化时推进版本，旧查询的成功或失败均不能覆盖最新记录。不同入口保留各自的筛选条件。

## 6. 必测路径

后端见 [AlarmTraceTests](../../../backend/tests/Hmi.Core.Tests/AlarmTraceTests.cs) 与 [WorkspaceTests](../../../backend/tests/Hmi.Core.Tests/WorkspaceTests.cs)。前端复测 `AlarmDrawer.history`、`alarmPanel`、`alarmHistory`、`alarmState`、`alarmTraceModel`、`AlarmTrace`、`TrendDialog.lifecycle`、`screenSync`。浏览器从空白工程验证两种确认顺序、同值复发、数据失效、只读版、导出与重新导入。见[练习](../../../docs/personal-projects.md#第八项练习--报警管理与故障追溯)。

## 7. 容易混淆的情况

不要用相同的消息和触发值判断重连前后是同一条报警。应逐条比较事件身份和状态。切换画面时，目标画面的更新可能早于第一次读取结果。应保留目标版本并核验后再展示，读取失败时不安装已知过期的目标画面。
