# 画布交互打磨、控件修复与 Phase 11 受控写入需求说明书

## 背景

基于用户 2026-12-18 在 `5197` 工作台的实际使用反馈与澄清确认，集中解决组态编辑效率、控件呈现缺陷、编辑态与运行监控态交互分离，并同步落地 Phase 11 TwinCAT ADS / Modbus TCP 受控物理写入链路。

## 目标清单

1. **编辑态画布右键菜单**：在空白画布、单控件、组合、连线和多选上提供完整中文右键菜单（含光标处粘贴、创建副本、对齐分布、组合/取消组合、图层升降、锁定、删除、插入文字、适应视口与网格切换）。
2. **智能对齐与间距辅助线**：拖动单控件/组合/多选及调整尺寸时，基于包围盒对齐中心与边界、显示明晰对齐参考线及相邻等间距/像素距提示，明暗主题均清晰可见。
3. **文字变量绑定 (`text-label`)**：支持绑定 `string` / 数值 / 布尔读测点（含从变量库拖放创建 `HmiTrial.StatusText`），质量不可信保守显示占位而不显示虚假实时文字。
4. **修复 `trend-sparkline` 趋势显示**：
   - 运行态加载 `/api/history` 近期样本并与 WebSocket 实时刻度平滑衔接；单点时显示参照基准点及明确提示；支持点击/双击与右键入口打开完整 `TrendDialog`。
   - 编辑态渲染去声明化的示意波形预览（不带 `data-sparkline="true"`），避免空白错觉并保持离线/未采样状态诚实。
5. **属性面板清理与表单左对齐**：
   - 全局数字输入框（`.hmi-input--num`）统一左对齐，消除与文本/枚举框割裂感；
   - 从右侧 `Inspector` 移除 `通用样式` 分区及通用 `tone/variant/density/radius` 冗余装饰字段（保留 `text-label`/`push-button`/`nav-button`/`transformer-2w` 原生功能 `variant`），保留既有已保存画面兼容渲染。
6. **修复指针仪表 `analog-gauge` 量程与分区联动**：
   - 表盘增加清晰可辨的量程刻度数字；
   - `Inspector` 修改 `min`/`max` 时按需同步缩放默认分区并提供可视化分区编辑器与“按量程重置色段”按钮；渲染端当检测到未定制的默认 `[0..10..13..15]` 与自定义量程不匹配时按量程比例自适应映射，兼容已有存档节点。
7. **重塑「组合」功能体验**：
   - `BatchInspector` 明确说明组合价值、置顶显示 `取消组合`，提供「组内成员清单」；
   - 支持双击组内成员或在成员清单点击单构件进入「组合内单控件聚焦编辑」（保留组合归属，支持一键返回整组或取消组合）。
8. **区分「编辑态」与「运行监控态」的控制交互**：
   - 运行态去除蓝框编辑句柄，**单击**仅聚焦高亮、**双击/回车**打开完整操作面板（或趋势弹窗）、**右键**在光标就近弹出**运行态快捷操作栏**（含内置防误二次确认条）；为 `earth-switch` 补齐 `cmdClose`/`cmdOpen`/`interlock` 与 `switch-control` 面板。
9. **Phase 11 受控真机写入（默认全锁死，显式开关解锁）**：
   - 复用 `12-15-phase11-controlled-write` 安全设计：默认 `HMI_ALLOW_LIVE_CONTROL=false` 全拦截；开启后须同时满足 RBAC 权限、目标白名单（`HMI_ADS_TARGETS`/`HMI_MODBUS_TCP_TARGETS`）、点位显式写授权（`allowWrite: true` + 合法 `writeFunc`/Modbus、`writeLimits`/数值限幅）、合法数值与反向缩放精度校验、全部联锁（含联锁源设备在线新鲜度）未触发且非自引用/物理别名冲突、写请求携带有效 `clientCommandId` + `expectedTagsEtag` + `expectedScreenRevision`，并执行 **TwinCAT ADS 符号写** 与 **Modbus TCP FC05/FC06/FC16 写**，下发后强制立即回读校验；网络超时不重试并落 `state_unknown`（HTTP 504），全过程不可篡改记录入 SQLite 审计日志。

## 验收标准

- [ ] 编辑态与运行态操作严格隔离：编辑态永不下发控制；运行态单击不误弹模态框、不发控制；右键快捷栏与双击弹窗均严格要求二次确认与联锁校验。
- [ ] 默认无 `HMI_ALLOW_LIVE_CONTROL` 时，所有 `live` 工程写入保持 100% `503 DRIVER_UNAVAILABLE` 且零写入报文。
- [ ] 启用显式开关后，隔离 TwinCAT ADS 模拟与 Modbus Loopback 写入、回读一致、超时 `state_unknown`、越权/联锁/PLC Stop 拦截与 SQLite 审计全通过。
- [ ] 通过前端 `gen-widget-ref.mjs --check`、`tsc --noEmit`、完整 Vitest、隔离 Vite 构建、隔离 Release `.NET` 构建 + 完整后端 xUnit 测试 + `hmi.dll check`，及真实浏览器明暗主题验证与独立只读 Codex Gate 审查。
