# TwinCAT ADS 原生通信、工程协同与受控控制路线图

## Goal

围绕实际工业上位机工程需求，在保证现有工程、`dec-12mw-demo` 样例、只读历史样本及现场只读安全边界完全兼容的前提下，将本平台从“单协议 TF6250 Modbus TCP 验证”演进为支持 **Beckhoff TwinCAT ADS 原生通信、复杂工程变量同步、Modbus 高效映射生成与受控写入控制** 的完整上位机平台。

## 阶段规划总览与依赖关系

```text
[前置闭环] 12-14-phase7-twincat-tf6250（TF6250 Modbus TCP 实机收口 + G-P7-2 Gate）
                     │
                     ▼
[P1 · 优先级 1] 12-15-phase8-ads-readonly
  Phase 8 · ADS 只读通信、设备管理与在线变量树导入
  （多协议同屏混跑基座 + 100~5,000 测点高吞吐采集压测）
                     │
        ┌────────────┴────────────┐
        ▼                         ▼
[P2 · 优先级 2]                 [P2 · 优先级 2]
12-15-phase9-twincat-           12-15-phase10-modbus-codegen
offline-sync                    Phase 10 · Modbus 按位解析、
Phase 9 · 离线工程(.tmc等)        自动地址规划与倍福 ST/GVL
变量导入与增量变更同步              单源双端映射代码生成
        └────────────┬────────────┘
                     │（叠加 Phase 8 长期只读稳定性验证）
                     ▼
[P3 · 优先级 3] 12-15-phase11-controlled-write
  Phase 11 · ADS 与 Modbus 受控写入、联锁、回读确认与审计
```

## 子任务清单

| 阶段 | 任务目录 | 优先级 | 核心交付范围 |
|---|---|---|---|
| Phase 8（首选启动） | [`12-15-phase8-ads-readonly`](../12-15-phase8-ads-readonly/prd.md) | P1 | `beckhoff-ads` 只读驱动、设备配置与白名单 `HMI_ADS_TARGETS`、在线变量树浏览（嵌套 FB/Struct/`1-based` 数组/系统变量过滤）、1-click 生成与更新点表、ADS + Modbus + Simulator 同项目混跑、`TrialPLC` 6 变量与 `缩比台 Untitled3_TC3` 隔离副本压测 |
| Phase 9 | [`12-15-phase9-twincat-offline-sync`](../12-15-phase9-twincat-offline-sync/prd.md) | P2 | 以 `.tmc` 为核心、兼容 `.tpy` / `.plcproj` / `.TcGVL` / `.TcPOU` / `.TcDUT` / PLCopen XML 的离线工程解析；点表溯源信息记录；PLC 变量改名/增删/改型时的非破坏性 Diff 同步预览 |
| Phase 10 | [`12-15-phase10-modbus-codegen`](../12-15-phase10-modbus-codegen/prd.md) | P2 | `WORD` 寄存器按位解析（`bitOffset: 0..15`）；无冲突连续/分组地址自动规划器；基于单一点表一键导出倍福 `GVL` 声明 + ST `MEMCPY`/Coil 映射程序与 TwinCAT `ABCD`/`CDAB` 模板 |
| Phase 11 | [`12-15-phase11-controlled-write`](../12-15-phase11-controlled-write/prd.md) | P3 | 基于既有 `CommandGateway` 框架启用 ADS 与 Modbus（`FC05`/`FC06`/`FC16`）物理下发；反向工程量换算；双人/权限确认、前置联锁、未知超时态处置、强制回读校验与不可变操作审计 |

## Cross-Phase Acceptance Criteria

- [ ] Phase 7（`12-14-phase7-twincat-tf6250`）完成剩余核查并通过独立只读 Codex Gate `G-P7-2` 放行后，再启动 Phase 8 编码实施。
- [ ] 全路线图演进过程中，现有 `simulator` 工程、32 个标准控件协议与 `projects/dec-12mw-demo/screens/main-power.json` 保持向后兼容、零回归。
- [ ] 只读参考目录（`东方电气上位机_200423/`、`界面截图/`、以及外部样本 `缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\`）全程零原地写入；任何 PLC 工程编译与测试均在隔离副本完成。
- [ ] Phase 8–10 保持**零物理设备写入**硬红线，直至 Phase 11 单独设计并通过 L4 安全 Gate 方可开放物理写操作。
- [ ] 每个包含后端逻辑、协议通信、跨层 Schema 或核心前端交互的阶段，均严格执行“先规划 -> 分波派单 -> 独立只读 Codex Gate (`APPROVE`) -> 实测验收”。

## Out of Scope

- Phase 8 暂不实施物理写入（仅允许读取与变量树扫描）。
- 暂不开发第三方专有驱动（如 S7 真实硬件联调、OPC UA 服务器），继续聚焦 TwinCAT ADS 与 Modbus TCP 双主协议栈。
- 暂不为单次规划预装外部非官方软件或篡改用户本机常驻 TwinCAT 配置。
