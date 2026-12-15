# Phase 8 实施与波次验收计划（Wave / WP / Gate）

> 所属规范：[`.trellis/spec/shared/multi-agent-workflow.md`](../../spec/shared/multi-agent-workflow.md)  
> 约束声明：本文件仅在获用户批准且 **Phase 7（`12-14-phase7-twincat-tf6250`）收口通过 `G-P7-2` `APPROVE`** 后进入执行；总指挥负责拆包、派单、只读 Gate 与验收汇总，不直接手写大段业务代码。
> 模型调度授权更新（2026-12-15）：用户已确认在 Codex 额度耗尽期间，复杂核心编码与独立只读 Gate 改由 **`antigravity* / gemini-4-neon`（`thought_level`: `high`–`xhigh`）** 承担，并将清晰拆解的执行子包交由 **`dsh`** 实施。

---

## Wave 0 · 前置闸口与多协议 Schema 契约冻结

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-00**（前提） | L3 | 总指挥 + `codex` Gate | `12-14-phase7-twincat-tf6250/`, `docs/`, `tools/` | 完成 `G-P7-2` 指出的 4 项整改（监听边界、观察后默认环境复原、完整写入拒绝与停机实测、文档同步）并过 Gate | `G-P7-2` 首行 `APPROVE` + Phase 7 提交归档 |
| **WP-8-01** | L3 | `codex / gpt-6.3-astra` | `schemas/`, `backend/Hmi.Core/`, `backend/tests/Hmi.Core.Tests/` | 扩展 `tags.schema.json`（`beckhoff-ads`, `device.ads`, `address.ads`）、`Models.cs`、类型无损映射表与跨字段校验（含禁止 `LINT`/`ULINT`/`LWORD` 截断）；补充单元测试 | `dotnet test` 全绿；存量 `dec-12mw-demo` 校验 0 错误 |
| **WP-8-02** | L2 | `dsh`（DeepSeek） | `frontend/src/contracts/`, `frontend/src/core/`, `frontend/src/tags/tagType.ts` | 对齐前端 TS 类型契约、双层类型展示工具与质量码诊断文案，与 `WP-8-01` 仅在契约对齐、文件严格互不交叉 | 前端类型检查与契约单元测试通过 |
| **Gate `G-P8-0`** | 只读 Gate | 独立只读 `codex` | 只读检查以上全部改动与 `.trellis/` | 校验 Schema、C# 与 TS 三端契约零偏差，老工程 100% 向后兼容 | **首行 `APPROVE`** |

---

## Wave 1 · 后端 ADS 采集内核与多协议 `ProjectSession` 解耦

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-03** | L4 | `codex / gpt-6.3-astra` | `backend/Hmi.Runtime/Ads/`, `backend/Hmi.Runtime/Hmi.Runtime.csproj`, `backend/tests/` | 引入 `Beckhoff.TwinCAT.Ads`（7.0.x）；实现 `AdsTargets`（`HMI_ADS_TARGETS` 白名单）、`AdsSymbolTreeBuilder`（嵌套结构体/`1-based` 数组/系统变量过滤）、`AdsPoller`（`SumHandleRead` 分批、`ReadState` 停机检测、`SymbolVersion` 句柄重建）与无 Write 方法物理隔离 | Mock/离线符号测试 + 停机/断线/符号版本变更/越界白名单全绿 |
| **WP-8-04** | L4 | `codex / gpt-6.3-astra` | `backend/Hmi.Server/`, `backend/Hmi.Runtime/InMemoryTagStore.cs`, `backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs`, `backend/Hmi.Runtime/SimulatorDriver.cs` | 改造 `ProjectSession.ReconfigureSourcesAsync` 与 `InMemoryTagStore` 支持 `live` 模式下 `ADS + Modbus + Simulator` 共存且隔离状态；新增 `AdsHostedService`、`AdsEndpoints`（`/api/ads/test`, `/api/ads/symbols`, `/api/tags/import/ads-preview`, `/api/devices/status`） | 后端集成测试覆盖多协议混跑、单协议断线互不影响、及 `CommandGateway` `READ_ONLY`/`DRIVER_UNAVAILABLE` 全拒绝分支 |
| **Gate `G-P8-1`** | 只读 Gate | 独立只读 `codex` | 只读检查后端全部改动 | 审查安全白名单无绕过、只读接口无写通道、多协议状态隔离、停机判 `bad` 与锁竞争风险 | **首行 `APPROVE`** |

---

## Wave 2 · 前端设备配置、在线变量树与混跑界面落地

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-05** | L2 | `dsh`（DeepSeek） | `frontend/src/tags/`（不含 `import/`）、`frontend/src/services/apiClient.ts` | 在 `TagDeviceView` 增加 `beckhoff-ads` 设备表单与「测试连接」按钮；`TagSignalTable`/`TagSignalDetail` 支持双显 `HMI 类型 · PLC RawType` 与完整 `symbolPath`；`useDeviceStatus` 适配运行/停机/断线/白名单未授权徽章 | 前端测试 + 控件映射与质量显示单测通过 |
| **WP-8-06** | L3 | `dsh`（DeepSeek） | `frontend/src/tags/import/`, `frontend/src/app/TagManagementDialog.tsx` | 实现 ADS 在线变量树浏览器（懒加载/虚拟滚动支撑 5,000+ 节点、系统变量隐藏开关、数组上下界保留、搜索筛选）与非破坏性导入合并（保护已有中文名、单位、报警、画面绑定） | 3,000+ 节点渲染无卡顿测试 + 二次导入无损保留单测 |
| **Gate `G-P8-2`** | 只读 Gate | 独立只读 `codex` | 只读核对前后端联调一致性 | 检查接口 DTO 一致性、前端现场 `live` 只读锁定未松动、暗/亮双主题与无静默类型转换 | **首行 `APPROVE`** |

---

## Wave 3 · 真机联调、复杂工程验证与 100–5,000 点基准压测

| WP | 分级 | 主力模型/角色 | 目录所有权 | 交付物 | 门禁 / 验收 |
|---|---|---|---|---|---|
| **WP-8-07** | L3 | `codex / gpt-6.3-astra` + 独立测试脚本 | `tools/twincat-ads-bench/`（新建隔离工具目录）或临时基准测试目录 | 1. 使用隔离 TwinCAT 运行时对 `TrialPLC` 扩展（含 `BOOL`/`INT`/`UINT`/`DINT`/`UDINT`/`REAL`/`LREAL`/`STRING`）执行真机 ADS 只读实测，并实测 **PLC Stop / Config Mode** 质量码变 `bad`、报警保留、趋势断点与恢复；<br>2. 同工程同时挂载 ADS + Modbus TCP + Simulator，并在浏览器截图/接口核验单协议断线隔离；<br>3. 对 `Untitled3_TC3` 只读工程（复制到隔离目录后生成/挂载）及可控模拟器完成 **100 / 500 / 1,000 / 5,000 点** 吞吐、耗时与内存实测报告；<br>4. 清理临时测试部署并确认默认 TwinCAT 启动目录净空 | 实测日志、CSV 对照、基准数据报告与浏览器端截图闭环 |
| **Gate `G-P8-Final`** | 终审 Gate | 独立只读 `codex` | 全仓库 + 只读外部样本 + Git 状态 | 核查：`Untitled3_TC3` / `东方电气上位机_200423` / `dec-12mw-demo` 逐字节无改动；`dotnet test`、前端门禁与真实联调全数通过；物理写入路径 = 0；工作区无残留污染 | **首行 `APPROVE`** 后进入文档同步、Git 提交与任务归档 |

---

## 派单与分支纪律

- 每个 WP 派单必须使用 `multi-agent-workflow.md` 六要素模板，明确禁止子 Agent 自行 `git commit` / `git push` 或修改越界目录。
- 本任务涉及的第三方库版本（`Beckhoff.TwinCAT.Ads`）、测试用 TwinCAT 运行时或端口操作若涉及修改本机系统配置，须先向用户说明边界后执行，并在测试结束时恢复。
