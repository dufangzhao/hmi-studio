# 技术设计与安全边界说明

## 1. 编辑态 vs 运行监控态交互分层

| 动作 | 编辑态（Edit Mode） | 运行监控态（Run Mode） |
|---|---|---|
| **左键单击** | 选中单控件或整组（X6 选框与缩放手柄）；拖拽触发智能对齐与间距提示 | **仅聚焦高亮**（`data-run-focused="true"` 细描边，无拖拽手柄，不弹窗、不下发命令） |
| **左键双击** | 标签区域行内改字；组内成员主体进入**单成员聚焦编辑**（不拆散组合） | 打开完整控制台模态框（`SwitchControl` / `CommandPanel`）或历史趋势窗（`TrendDialog`） |
| **右键单击** | 弹出**画布编辑菜单**（复制/光标粘贴/副本/对齐分布/组合拆组/图层/锁定/删除） | 聚焦并就近弹出**快捷操作栏**（含内联二次确认条与联锁提示，不挡主工艺画面） |
| **键盘** | `Ctrl+C/V/X/D/Z/Y/G/A`、`Esc` 退出聚焦/菜单 | 聚焦可操作控件时 `Enter`/`Space` 打开面板，`Esc` 关闭快捷栏/取消焦点 |

## 2. 组合内单成员聚焦设计

- 在 `selectionGroups.ts` 与 `HmiCanvas.tsx` 引入可控的单成员孤立选项（`selectIsolatedGroupMember(graph, nodeId)`），仅将单一成员设为 X6 当前选中节点以切换右侧 `Inspector` 至该成员视图，同时在画布上保留所属组合的柔和虚线参考外框（`data-group-context`），并提供 `focusGroupMembers(graph, groupId)` 返回整组选中；点击空白处或未聚焦的其他组节点则按常规整体选中整组。

## 3. 智能对齐与间距提示

- 启用 X6 `Snapline({ enabled: true, resizing: true, tolerance: 6, sharp: true })` 处理单节点拉伸。
- 自研 `smartGuides.ts` + `SmartGuidesOverlay.tsx`：对拖动中的整组或多选包围盒统一做六轴对齐（左/水平中/右/顶/垂直中/底）并吸附平移，补充计算沿同轴投影的等间距与邻接距离像素标尺，拖动结束 / `Esc` 立即清空。

## 4. `analog-gauge` 与 `trend-sparkline`、`text-label` 关键修复

- **`analog-gauge`**：`zones.ts` 统一判定工厂默认区段 `[0..10, 10..13, 13..15]` 与线性重缩放 `rescaleZonesForRange`；`Inspector` 改 `min`/`max` 时联动更新并展示结构化分区编辑器；渲染层对未手工修改过默认色段的旧画面节点按当前 `[min, max]` 比例自适应绘制，并补充清晰刻度文字。
- **`trend-sparkline`**：运行态挂载/切换 `tagId` 或 `windowMinutes` 时经 `apiClient.getHistory` 拉取窗口期样本再按连续性与时间戳合并实时点；单点绘制基线加实心提示点；编辑态绘制非实测标识的示意曲线 SVG（无 `data-sparkline="true"`）。
- **`text-label`**：扩展可选读槽位 `value`（`string | bool | 数值类型`）并支持 `variableWidget` 拖入文本变量生成；未绑定或无可靠实时值时不显示虚假运行文本。

## 5. Phase 11 后端受控写入与锁策略

- **启动安全开关与显式点位授权**：`HMI_ALLOW_LIVE_CONTROL` 仅从服务端命令行/环境变量读取（默认 `false`），经 `/api/project` 下发 `liveControlEnabled`；即使开启总开关，真机点位也必须显式声明 `allowWrite: true`（Modbus 还须显式 `writeFunc`，数值写须声明 `writeLimits` 且通过无损精度校验），历史未显式授权的旧 `rw` 点位维持读取兼容并拒绝真机写入。
- **物理别名、联锁源与自锁防护**：按归一化物理端点+符号/站号+寄存器覆盖区间检测物理地址冲突与只读/联锁绕过；禁止点位引用自身或同物理地址为联锁；逐一校验联锁源设备当前有效采样与重连后新鲜度（连接中/未获当次连接成功读数不得解除联锁）。
- **防过期确认与幂等防重放**：`WriteCommand` 携带 `clientCommandId`、`expectedTagsEtag` 与（当传 `screenId` 时）`expectedScreenRevision`；真机写入强制要求上述版本凭据一致且同一 `clientCommandId` 严禁重复下发（`state_unknown` 后必须明确重新核对并生成新操作凭证）。
- **时序一致性与连接代次隔离**：`ProjectSession.WriteAsync` 在短 `_gate` 内读取快照并释放全局锁执行异步 I/O，网关内部按标准化物理设备键加互斥锁（可安全回收空闲锁）；普通轮询在记录周期启动时间与连接代次（Modbus 连接序号 / ADS 连接代次 + `SymbolVersion`），过时周期的迟到样本绝不覆盖更新的回读值或 `state_unknown` 不可靠标志。
- **写入、状态未知与回读**：
  - 独立 `IAdsWriteClient` 先验 `AdsState == Run`、创建变量句柄、编码写入后同句柄立即回读，超时期取消竞态下的延迟句柄亦安全清理释放。
  - `ModbusWriteDriver` 禁止站号 0 广播，严格校验 FC05 回显与 FC16 地址/数量及无损精度换算后立即回读。
  - 请求发出后超时或连接异常直接返回 `504` + `result: "state_unknown"`（严禁自动重试），回读不一致返回 `driver_error` (`READBACK_MISMATCH`)；全部裁决与终态均写入 SQLite `audit_log`。
