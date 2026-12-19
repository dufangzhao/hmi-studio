# Phase 11 技术设计：受控写入网关、联锁校验与回读审计架构

## 1. 安全开关与契约边界

- **双保险环境开关**：默认即使设置 `dataSourceMode == "live"` 仍处于只读监控；只有在后端同时配置写允许白名单（如 `HMI_ALLOW_LIVE_CONTROL` + 设备级/点位级显式可写声明）时，`CommandGateway` 才把写请求路由至物理驱动，否则继续返回 `503 DRIVER_UNAVAILABLE` 并保留审计记录。
- **契约扩展**：在 `schemas/tags.schema.json` 中为写属性增加约束字段（最小值/最大值、步长、操作员确认级别 `none | confirm | dual-confirm`、关联前置条件信号清单 `interlocks`）。

## 2. 写入执行管线（`CommandGateway` -> `IProtocolWriteDriver`）

```text
UI 控制弹窗(防连击冻结)
   │ POST /api/commands (附带预期绑定版本 / clientCommandId 防重放)
   ▼
CommandGateway
  1. 格式 / 限幅 / 权限(RBAC) / 画面绑定校验
  2. InMemoryTagStore 实时质量与前置联锁检查（设备离线/PLC Stop 立刻拒绝）
  3. 审计记录写入 PHASE=DISPATCHING (SQLite 只增表)
   │
   ▼ 按 deviceId.protocol 分发（严格每测点互斥串行锁）
  ├─ beckhoff-ads: AdsWriteDriver（SymbolHandle 写入，支持严格类型边界校验）
  └─ modbus-tcp:   ModbusWriteDriver（FC05 / FC06 / FC16，按字节序编码）
   │
   ├─ 超时 / 连接中断 ──► 返回 504/202 `STATE_UNKNOWN` + 审计标注未知态，禁止重试防重复动作
   └─ 下发成功 ──────────► 触发即时单点/关联组只读回读核验 ──► 审计落库终态(CONFIRMED / MISMATCH)
```

## 3. 设计禁忌（明确不做的危险行为）

- 禁止对写超时或结果未知的动作自动盲目重试（如点动/脉冲控制一旦重复发送可能酿成设备事故）。
- 禁止在没有 PLC 原子掩码支持的情况下，对与他人共享同一个 `WORD` 寄存器的普通 `FC06` 执行非原子“读-改-写”，以免并发覆盖相邻位。
- 本阶段具体实施拆分将在 Phase 8/9 稳定验收后再起草 `implement.md` 并提交用户逐项审批。
