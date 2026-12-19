# TwinCAT ADS 原生通信、工程协同与受控控制路线图

## 2026 年 12 月 19 日进度

**前十一阶段、连接与画布全面交互升级已全部完成并归档。** 平台默认保持 `HMI_ALLOW_LIVE_CONTROL=false` 只读闭锁态，支持在显式授权后经 TwinCAT ADS 与 Modbus TCP 执行受控读写、联锁拦截、回读核验与只增审计；日常操作可查阅[倍福快速入门](../../../docs/twincat-quickstart-guide.md)、[离线同步说明](../../../docs/twincat-offline-sync.md)、[Modbus 规划与倍福代码生成指南](../../../docs/modbus-codegen-guide.md)、[画布指南](../../../docs/canvas-editing.md)和[点表指南](../../../docs/tag-table-guide.md)。

| 已经验证的工作 | 实际范围 |
| --- | --- |
| [本机 TwinCAT 只读通信](../archive/2026-12/12-15-phase8-ads-readonly/prd.md) | 本机虚拟 PLC 的 9 个变量已与正式画面对照。停机时清除失效读数，历史保留断点，恢复后继续读取。 |
| [多协议与性能试验](../../../tools/twincat-ads-bench/README.md) | 本机 ADS、本地 Modbus 模拟设备和模拟器可在同一画面运行。缩比台工程副本解析出 2,938 个末级变量。5,000 点性能测试使用离线数据。 |
| [连接与编辑体验](../archive/2026-12/12-16-hmi-connection-ux-notes/implement.md) | 用户可在同一流程添加数据源并选择变量。点表支持整表和单数据源导入导出、草稿核对及组合筛选。编辑器支持明确指定多个元素给 AI，保存失败时保留草稿。 |
| [第九阶段 · 离线工程变量同步](../archive/2026-12/12-15-phase9-twincat-offline-sync/implement.md) | 支持 `.tmc`/`.tpy`/`.plcproj`/`.TcGVL`/`.TcPOU`/`.TcDUT`/PLCopen XML 离线解析、2,926 业务变量核对、点表溯源与在线变更非破坏性 Diff 同步。 |
| [画布基础编辑与变量拖放](../archive/2026-12/12-17-canvas-basic-editing/implement.md) | 支持多选、复制粘贴、单层组合、对齐等距、批量编辑、同层顺序保持，以及变量库直接拖放新建/绑定已有控件。 |
| [画布体验升级与 Phase 11 受控写入](../archive/2026-12/12-18-canvas-ux-and-live-write/implement.md) | 补齐右键菜单、智能辅助线、组内单成员聚焦、文字绑定、指针表色区/量程、迷你趋势修复、运行态单击聚焦+双击弹窗+右键快捷控制条；交付 ADS/Modbus TCP 受控实时写入闭环（独立审查 `APPROVE`，隔离全栈浏览器 26/26 + Modbus 环回与 SQLite 审计 13/13 全通过；真实 TwinCAT 851 / TF6250 实写正在推进联调验收）。 |
| [第十阶段 · Modbus 按位解析、自动地址规划与倍福代码生成](../archive/2026-12/12-15-phase10-modbus-codegen/implement.md) | 完成 16 位寄存器按位解析（`bitOffset: 0..15`）、扫描线重叠校验、无冲突自动地址规划与 TwinCAT `.TcGVL`/`.TcPOU` 代码生成；完成本机真实 TwinCAT 3.1.4026.27 + TF6250 2.0.28 无改直编与 9/9 实机联调，并完成全站统一弹窗确认及点表属性精简。 |
| [第十一阶段 · ADS 与 Modbus 受控写入、联锁与回读审计](../archive/2026-12/12-15-phase11-controlled-write/implement.md) | 完成本机真实 TwinCAT 3.1.4026.27 (`UmRT_Default` ADS 851) + TF6250 2.0.28 (TCP 502) + 浏览器实机受控写入全链路验收（25/25）、审计面板全中文化、单点位分合闸、统一读写权限门控、点表左侧列表联锁选择与规则说明、布尔值文案精简（`G-P11-Opt-R2 APPROVE`）及用户双侧实时同步核验。 |

### 后续开发顺序

1. **长期只读与现场高负载验证（下一阶段）**：跨机网络（AMS 路由/防火墙）、长时稳定性、现场实体 PLC 只读及授权窗口下的受控写入压测。
2. **现场部署与运维打包**：结合实际现场发布形态整理部署与运维流程。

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
| Phase 8（已归档） | [`12-15-phase8-ads-readonly`](../archive/2026-12/12-15-phase8-ads-readonly/prd.md) | P1 | ADS 只读采集与连接许可、变量树、点表导入、多协议同屏、本机 9 变量与隔离副本测试 |
| Phase 9（已归档） | [`12-15-phase9-twincat-offline-sync`](../archive/2026-12/12-15-phase9-twincat-offline-sync/prd.md) | P2 | 以 `.tmc` 为核心、兼容 `.tpy` / `.plcproj` / `.TcGVL` / `.TcPOU` / `.TcDUT` / PLCopen XML 的离线工程解析；点表溯源信息记录；PLC 变量改名/增删/改型时的非破坏性 Diff 同步预览 |
| Phase 10（已归档） | [`12-15-phase10-modbus-codegen`](../archive/2026-12/12-15-phase10-modbus-codegen/prd.md) | P2 | `WORD` 寄存器按位解析（`bitOffset: 0..15`）；无冲突连续/分组地址自动规划器；单一点表一键导出倍福 `.TcGVL`/`.TcPOU` 映射与心跳看门狗；真实 TwinCAT 3 + TF6250 实机闭环验收与点表/弹窗体验统一 |
| Phase 11（已归档） | [`12-15-phase11-controlled-write`](../archive/2026-12/12-15-phase11-controlled-write/prd.md) | P3 | ADS/Modbus 受控写入闭环、统一读写权限门控、单点位分合闸、左侧联锁选点、审计全中文化、本机真实 TwinCAT 851 / TF6250 25/25 实机联调及双侧同步验收（`Gate-2-R4` / `G-P11-Opt-R2 APPROVE`） |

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
