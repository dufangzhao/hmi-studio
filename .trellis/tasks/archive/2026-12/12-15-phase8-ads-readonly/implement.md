# Phase 8 实施与波次验收计划（Wave / WP / Gate）

## 归档说明（2026 年 12 月 17 日）

用户已确认本地提交和归档。下文记录第八阶段验收时的状态。后续的[连接与变量管理改进](../12-16-hmi-connection-ux-notes/implement.md)增加了日常操作和筛选功能，并再次验证了完整应用。

当时的本机虚拟 PLC 验收结束后已恢复测试环境。后续按用户要求另外保留了 5195 预览及其采集服务。9 个变量的本机 ADS 试验和 5,000 个变量的离线测试分别记录。尚未验证现场实体 PLC、跨机网络或现场负载下的长期运行。

> 所属规范：[`.trellis/spec/shared/multi-agent-workflow.md`](../../../../spec/shared/multi-agent-workflow.md)
> 约束声明：本文件仅在获用户批准且 **Phase 7（`12-14-phase7-twincat-tf6250`）收口通过 `G-P7-2` `APPROVE`** 后进入执行；总指挥负责拆包、派单、只读 Gate 与验收汇总，不直接手写大段业务代码。
> 模型调度授权更新（2026-12-16）：按用户最新要求，后续实现子任务优先统一拆解清晰后交由 **DSH `DeepSeek-v4.1-flash` (`reasoning_effort: max`)** 实施；独立只读 Gate 保持跨模型交叉审查（`antigravity* / gemini-4-neon` `xhigh`）。

---

## Wave 0 · 前置闸口与多协议 Schema 契约冻结

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-00**（前提） | L3 | 总指挥 + `antigravity` Gate | `12-14-phase7-twincat-tf6250/`, `docs/`, `tools/` | 完成方案二 `device.modbus.heartbeat`、双形态 7 信号真机复测与文档样本同步，获 `G-P7-2` 首行 `APPROVE` | `[x]` 已完成（`e79ca6d` 已归档，`1f7e304` 已记日志） |
| **WP-8-01** | L3 | `antigravity_4 / gemini-4-neon`（`high`） | `schemas/tags.schema.json`, `backend/Hmi.Core/`, `backend/tests/Hmi.Core.Tests/` | `[x]` 已完成：扩展 `tags.schema.json`（`beckhoff-ads`, `device.ads`, `address.ads`）、`Models.cs`（`AdsDevice`, `AdsAddress`, `IntegerConverter<uint>`）、新增 `AdsTypeMapper.cs`（含禁止 `LINT`/`ULINT`/`LWORD` 截断）与 `Diagnostics.cs`/`TagCandidateValidation.cs` 跨字段校验，新增 116 条 ADS 用例 | `dotnet build` 0 错、`Hmi.Core.Tests` **569/569**、CLI `dec-12mw-demo` 0 错、`Draft 2020-12` 4 份 Schema 全绿 |
| **WP-8-02** | L2 | `dsh`（DeepSeek，`xhigh`） | `frontend/src/contracts/tags.ts`, `frontend/src/tags/{tagType*,tagDraft*,tagValidation*,TagDeviceView.tsx,TagDeviceView.test.tsx}` | `[x]` 已完成：新增 `AdsDevice` / `AdsAddress` / `plc_stopped`、对称 `mapAdsRawTypeToHmi` + `formatAdsTypeDisplay`、草稿默认与端点格式化、ADS 设备与测点交叉校验及 21 条新增前端单测 | `tsc` 0 错、`gen-widget-ref` 32 个控件通过、`vitest` **73 文件 1,087/1,087** 全绿 |
| **Gate `G-P8-0`** | 只读 Gate | 独立只读 `antigravity / gemini-4-neon`（`xhigh`） | 只读检查以上全部改动与 `.trellis/` | `[x]` 首轮 `G-P8-0` 检出 P1-1/P1-2/P1-3/P2-1 并闭环修复；复审 **`G-P8-0-R2` 首行 `APPROVE`**（65,536 码位零偏差、`581/581` 后端、`1,095/1,095` 前端全绿） | **首行 `APPROVE`（已通过）** |

---

## Wave 1 · 后端 ADS 采集内核与多协议 `ProjectSession` 解耦

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-03** | L4 | `antigravity_4 / gemini-4-neon`（`xhigh`） | `backend/Hmi.Runtime/Ads/`, `backend/Hmi.Runtime/Hmi.Runtime.csproj`, `backend/tests/Hmi.Core.Tests/` | `[x]` 已完成：引入 `Beckhoff.TwinCAT.Ads`（`7.0.453`）；审校并修复 4 项并发/别名/批次边界问题；实现物理无写 `IAdsReadOnlyClient`、`AdsTargets`、`AdsSymbolTreeBuilder`、`AdsValueDecoder`、`AdsPollingPlan` 与状态先行 `AdsPoller`；新增 85 条 ADS 用例 | `dotnet build` 0 错、`hmi.dll check` 0 错、`Hmi.Core.Tests` **666/666** 全绿（0 跳过） |
| **WP-8-04A** | L3 | `dsh`（DeepSeek `max`） | `backend/Hmi.Runtime/InMemoryTagStore.cs`, `backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs`, `backend/Hmi.Runtime/SimulatorDriver.cs`, `backend/Hmi.Server/{AdsHostedService.cs,ProjectSession.cs,Program.cs}`, `backend/tests/Hmi.Core.Tests/` | `[x]` 已完成：多协议 `ProjectSession` 解耦、`SimulatorDriver` 分区隔离、新建 `AdsHostedService`、统一 `/api/devices/status` 与 `HMI_ADS_TARGETS` 接线；新增 7 项混跑/断线隔离/全写拒审计集成测试 | `dotnet build` 0 错、`hmi.dll check` 0 错、`Hmi.Core.Tests` **673/673** 全绿 |
| **WP-8-04B** | L3 | `dsh`（DeepSeek `max`） | `backend/Hmi.Server/{AdsEndpoints.cs,Program.cs}`, `backend/tests/Hmi.Core.Tests/` | `[x]` 已完成：实现只读 `POST /api/ads/test`、`POST /api/ads/symbols`、`POST /api/tags/import/ads-preview`，强制 `Engineer/Admin + devOnly` 与 `HMI_ADS_TARGETS` 前置拦截及非破坏性保留字段预览；新增 6 项集成测试 | `dotnet build` 0 错、`hmi.dll check` 0 错、`Hmi.Core.Tests` **679/679** 全绿 |
| **Gate `G-P8-1`** | 只读 Gate | 独立只读 `antigravity_3 / gemini-4-neon`（`xhigh`） | 只读检查后端全部改动 | `[x]` 经 `G-P8-1` -> `WP-8-04-Fix` -> `G-P8-1-R2/R3` 闭环复审，最终 **`G-P8-1-R4` 首行 `APPROVE`**（0 P0/P1/P2、`732/732` 后端、`108/108` 探针、`1,095/1,095` 前端全绿） | **首行 `APPROVE`（已通过）** |

---

## Wave 2 · 前端设备配置、在线变量树与混跑界面落地

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-05** | L2 | `dsh`（DeepSeek `max`） | `frontend/src/contracts/tags.ts`, `frontend/src/services/apiClient.ts`, `frontend/src/tags/{tagAddress*,tagDraft*,tagForm*,TagDeviceView*,TagSignalTable*,TagSignalDetail*,tagManager.css}` | `[x]` 已完成：扩展 ADS DTO 与 `apiClient`（`/api/ads/test`, `/api/ads/symbols`, `/api/tags/import/ads-preview`，含 7 字段严格投影）；在 `TagDeviceView` 增加 `beckhoff-ads` 表单、「测试连接」与 `plc_stopped`/ADS 遥测展示；`TagSignalTable`/`TagSignalDetail` 支持双显 `HMI · RawType` 与完整 `symbolPath` | `gen-widget-ref` 32 控件、`tsc --noEmit` 0 错、`vitest` **73 文件 1,125/1,125**、`vite build` 通过 |
| **WP-8-06** | L3 | `dsh`（DeepSeek `max`） | `frontend/src/tags/import/`, `frontend/src/tags/TagDeviceView.tsx`, `frontend/src/tags/TagManager.tsx`, `frontend/src/app/TagManagementDialog.tsx` | `[x]` 已完成：实现 ADS 在线变量树浏览器（`adsTree.ts` + `AdsImportPanel.tsx`，虚拟滚动支持 5,000+ 节点、按 `parentPath` 懒加载、系统变量过滤、数组上下界保留、搜索筛选、非破坏性预览与草稿合并），并在 `TagDeviceView`/`TagManager`/`TagManagementDialog` 完整接线（含 `403 ADS_TARGET_NOT_ALLOWED` 守卫） | `gen-widget-ref` 32 控件、`tsc --noEmit` 0 错、`vitest` **76 文件 1,169/1,169**、`vite build` 1,769 模块通过 |
| **Gate `G-P8-2`** | 只读 Gate | 独立只读 `antigravity_4 / antigravity_3`（`gemini-4-neon` `xhigh`） | 只读核对前后端联调一致性 | `[x]` 首轮 `G-P8-2` 检出 3 P1 + 4 P2 并由 `WP-8-06-Fix`（DeepSeek `max`）闭环修复；复审 **`G-P8-2-R2` 首行 `APPROVE`**（0 P0/P1、后端 `732/732`、前端 `76 文件 1,179/1,179`、双主题零硬编码与只读锁全绿） | **首行 `APPROVE`（已通过）** |

---

## Wave 3 · 复杂工程压测基准、真机联调与文档收口

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-07A** | L3 | `dsh`（DeepSeek `max`） | `tools/twincat-ads-bench/`（新建独立基准工具与结果目录；不修改 `backend/`、`frontend/`、`schemas/`、`projects/`） | `[x]` 已完成：构建独立 `Hmi.AdsBench` 与 `frontend-tree-bench.mjs`；实测 `Untitled3_TC3` 隔离 `.tmc` 副本（2,938 用户叶子、深度 6、1-based 二维数组、`global_variable`、非破坏性合并 480/480 手工属性保留）；100/500/1,000/5,000 四档后端采集 P95 分别为 `0.51/0.57/1.17/5.40 ms`（模拟 0.5ms/批 RTT 为 `0.80/1.61/3.56/16.41 ms`，均 100/100 <= 50ms）；前端 5,000/10,000 节点虚拟树最大挂载行数恒定 `28`；多协议 1,000+300 断线隔离 0 串扰；产出脱敏 [bench-metrics.json](../../../../../tools/twincat-ads-bench/results/bench-metrics.json) | 已通过：只读样本前后 SHA-256 100% 一致、无 `bin/`/`obj/` 与 `%TEMP%` 残留、脱敏扫描通过 |
| **WP-8-07B** | L4 | `antigravity / gemini-4-neon`（`xhigh`） | `tools/twincat-ads-bench/live/`（隔离真机实测结果与脱敏证据；不碰外部原工程） | `[x]` 已完成：在真实 TwinCAT 4026.27 `UmRT_Default`（`local:851`）部署隔离 9 变量 `TrialPLC`（含 `LREAL`/`STRING(64)`），四阶段 9/9 与直连 ADS、`/api/tags` 及 Chromium 1440×900 画面逐项一致；走查测试连接、403 白名单不踢窗、变量树导入与 9/9 非破坏性重导；实测仅停 PLC 851（`AdsState=6`）`983 ms` 检出 `plc_stopped`/`bad`（`12.182 s` 零陈旧误采样、高温报警保留、CSV 57 行保留缺口、`827 ms` 恢复）、`Config (15)` 与本地 Modbus 桩断线互不干扰、四角色拒写 6/6 命中 SQLite 审计与物理零写反射核验、30 轮真机 `SumHandleRead` 均值 `3.35 ms` / P95 `7.90 ms`；产出脱敏 [live-verification.json](../../../../../tools/twincat-ads-bench/live/live-verification.json) | 已通过：`UmRT_Default` 100% 还原 `Config (15)` 与基线哈希、`502` 及临时端口关闭、全部只读样本 SHA-256 一致、脱敏扫描 0 命中 |
| **WP-8-08** | L2 | `dsh`（DeepSeek `max`） | `docs/twincat-ads-readonly.md`, `.trellis/spec/shared/tag-catalog.md` | `[x]` 已完成：新建 [docs/twincat-ads-readonly.md](../../../../../docs/twincat-ads-readonly.md)（252 行，五层证据边界清晰分层、全套协议/安全/多协议与 `WP-8-07A`/`WP-8-07B` 实测汇总）并同步更新 [.trellis/spec/shared/tag-catalog.md](../../../../spec/shared/tag-catalog.md)（+17 行补齐 3 个 ADS 只读接口与多协议契约） | 已通过：61 条相对链接 0 断链、脱敏扫描 0 命中、169 项实测数值逐项核对 0 缺失 |
| **Gate `G-P8-Final`** | 终审 Gate | 独立只读 `antigravity_4 / gemini-4-neon`（`xhigh`） | 全仓库 + 只读外部样本 + Git 状态 | `[x]` 独立复跑全栈隔离门禁（4 Schema、32 控件、前端 `76 文件 1,179/1,179`、后端 `732/732`、CLI 0 错、`Hmi.AdsBench` 0 错、66 条链接 0 断链、17 文件脱敏 0 命中、物理写路径 = 0、`UmRT_Default` `Config (15)` 与全部只读样本哈希一致），0 P0 / 0 P1 | **首行 `APPROVE`（已通过）**，待用户确认后进入分批本地提交与 Trellis 归档 |

---

## 派单与分支纪律

- 每个 WP 派单必须使用 `multi-agent-workflow.md` 六要素模板，明确禁止子 Agent 自行 `git commit` / `git push` 或修改越界目录。
- 本任务涉及的第三方库版本（`Beckhoff.TwinCAT.Ads`）、测试用 TwinCAT 运行时或端口操作若涉及修改本机系统配置，须先向用户说明边界后执行，并在测试结束时恢复。
