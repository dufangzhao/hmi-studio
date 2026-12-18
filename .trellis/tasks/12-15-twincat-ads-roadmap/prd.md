# TwinCAT ADS 原生通信、工程协同与受控控制路线图

## 2026 年 12 月 17 日进度

**第八阶段和本轮界面改进已通过验收。** 目前可以连接获准访问的倍福 PLC，浏览并勾选变量，预览点表变化，确认保存后在画面中绑定变量。使用 ADS 时，可直接按 PLC 变量名读取。已有 Modbus TCP 项目可以继续使用原来的地址表。

| 已经验证的工作 | 实际范围 |
| --- | --- |
| [本机 TwinCAT 只读通信](../archive/2026-12/12-15-phase8-ads-readonly/prd.md) | 本机虚拟 PLC 的 9 个变量已与正式画面对照。停机时清除失效读数，历史保留断点，恢复后继续读取。 |
| [多协议与性能试验](../../../tools/twincat-ads-bench/README.md) | 本机 ADS、本地 Modbus 模拟设备和模拟器可在同一画面运行。缩比台工程副本解析出 2,938 个末级变量。5,000 点性能测试使用离线数据。 |
| [连接与编辑体验](../archive/2026-12/12-16-hmi-connection-ux-notes/implement.md) | 用户可在同一流程添加数据源并选择变量。点表支持整表和单数据源导入导出、草稿核对及组合筛选。编辑器支持明确指定多个元素给 AI，保存失败时保留草稿。 |

现场实体 PLC、跨机网络和现场高负载运行仍待验证。平台保持设备只读。日常操作可查阅[倍福快速入门](../../../docs/twincat-quickstart-guide.md)和[点表指南](../../../docs/tag-table-guide.md)。

### 建议开发顺序

1. **第九阶段先解决 PLC 尚未上线时的工作。** 用缩比台工程副本的编译文件 `.tmc` 建立变量树。工程师应能勾选数组和结构体成员，生成点表并绑定画面。再用第二版文件和在线变量进行比对。改名、删除、改类型或改数组范围时，先列出受影响的控件，由用户确认。保留已有编号、中文名称、单位、报警和历史配置。
2. **第十阶段减少手工分配 Modbus 地址的工作。** 先支持把一个寄存器中的不同位显示为多个开关状态。再从同一张点表生成地址表、上位机配置和倍福 PLC 映射代码。用固定数值对照两端的字节顺序、比例和偏置。
3. **第十一阶段另行确认写入范围。** 前置工作包括只读长时间运行验证、现场核对、操作权限、确认和设备联锁。写入后必须核对设备实际返回的值，记录操作结果。超时或状态不确定时不能显示成功。

[第九阶段](../12-15-phase9-twincat-offline-sync/implement.md)和[画布基础编辑](../12-17-canvas-basic-editing/implement.md)已通过本机验收，尚未提交和归档。第九阶段已按[现行系统变量分类](../12-15-phase9-twincat-offline-sync/research/sample-counts.md)核对 2,926 个业务变量。工程师可以从已保存的点表直接拖入变量，生成数值框或状态徽标。画布支持组合、复制回路、对齐、等距和批量修改尺寸。具体操作见[画布指南](../../../docs/canvas-editing.md)。第十和第十一阶段仍为计划。具体分工见[实施安排](implement.md)。

## Goal

围绕实际工业上位机工程需求，在保证现有工程、`dec-12mw-demo` 样例、只读历史样本及现场只读安全边界完全兼容的前提下，将本平台从“单协议 TF6250 Modbus TCP 验证”演进为支持 **Beckhoff TwinCAT ADS 原生通信、复杂工程变量同步、Modbus 高效映射生成与受控写入控制** 的完整上位机平台。

## 阶段规划总览与依赖关系

```text
[已完成] 12-14-phase7-twincat-tf6250（本机 TF6250 Modbus TCP 验证）
                     │
                     ▼
[已完成] 12-15-phase8-ads-readonly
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
| Phase 8（已验收） | [`12-15-phase8-ads-readonly`](../archive/2026-12/12-15-phase8-ads-readonly/prd.md) | P1 | ADS 只读采集与连接许可、变量树、点表导入、多协议同屏、本机 9 变量与隔离副本测试 |
| Phase 9 | [`12-15-phase9-twincat-offline-sync`](../12-15-phase9-twincat-offline-sync/prd.md) | P2 | 以 `.tmc` 为核心、兼容 `.tpy` / `.plcproj` / `.TcGVL` / `.TcPOU` / `.TcDUT` / PLCopen XML 的离线工程解析；点表溯源信息记录；PLC 变量改名/增删/改型时的非破坏性 Diff 同步预览 |
| Phase 10 | [`12-15-phase10-modbus-codegen`](../12-15-phase10-modbus-codegen/prd.md) | P2 | `WORD` 寄存器按位解析（`bitOffset: 0..15`）；无冲突连续/分组地址自动规划器；基于单一点表一键导出倍福 `GVL` 声明 + ST `MEMCPY`/Coil 映射程序与 TwinCAT `ABCD`/`CDAB` 模板 |
| Phase 11 | [`12-15-phase11-controlled-write`](../12-15-phase11-controlled-write/prd.md) | P3 | 基于既有 `CommandGateway` 框架启用 ADS 与 Modbus（`FC05`/`FC06`/`FC16`）物理下发；反向工程量换算；双人/权限确认、前置联锁、未知超时态处置、强制回读校验与不可变操作审计 |

## Cross-Phase Acceptance Criteria

- [x] [第七阶段](../archive/2026-12/12-14-phase7-twincat-tf6250/implement.md)完成核查并归档。
- [x] 第八阶段完成 A1–A8 验收。后续界面改进完成 R1–R28 验收。
- [ ] 全路线图演进过程中，现有 `simulator` 工程、32 个标准控件协议与 `projects/dec-12mw-demo/screens/main-power.json` 保持向后兼容、零回归。
- [ ] 只读参考目录（`东方电气上位机_200423/`、`界面截图/`、以及外部样本 `缩比台\08_TC3人工迁移\20261108_原工程结构版\正式工程\`）全程零原地写入；任何 PLC 工程编译与测试均在隔离副本完成。
- [ ] Phase 8–10 保持**零物理设备写入**硬红线，直至 Phase 11 单独设计并通过 L4 安全 Gate 方可开放物理写操作。
- [ ] 每个包含后端逻辑、协议通信、跨层 Schema 或核心前端交互的阶段，均严格执行“先规划 -> 分波派单 -> 独立只读 Codex Gate (`APPROVE`) -> 实测验收”。

## Out of Scope

- Phase 8 暂不实施物理写入（仅允许读取与变量树扫描）。
- 暂不开发第三方专有驱动（如 S7 真实硬件联调、OPC UA 服务器），继续聚焦 TwinCAT ADS 与 Modbus TCP 双主协议栈。
- 暂不为单次规划预装外部非官方软件或篡改用户本机常驻 TwinCAT 配置。
