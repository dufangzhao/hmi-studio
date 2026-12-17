# TwinCAT ADS 离线可复现性能基准套件（WP-8-07A）

本目录是 Phase 8 Wave 3 的独立离线基准工具，用于在**不接触任何本机 TwinCAT 服务、ADS 端口、TcXaeShell 进程或物理 PLC** 的前提下，对真实 HMI ADS 采集内核、复杂工程 `Untitled3_TC3` 的隔离 `.tmc` 符号树、100 / 500 / 1,000 / 5,000 点多协议采集以及前端 5,000+ 节点虚拟树进行可复现测量。

> **层级声明**：本目录产生的全部指标均属于「离线 / 高保真可控基准」层级。`backendAds` 部分使用真实 `AdsSymbolTreeBuilder`、`AdsPollingPlan`、`AdsPoller`、`AdsValueDecoder`、`InMemoryTagStore` 与可控内存 `IAdsReadOnlyClient`，不经过真实 ADS 路由或网络；真机 TwinCAT 联调与 `AdsState` 真机切换留待后续 `WP-8-07B`（`liveTwinCatValidation.status = "not-run"`，严禁与本基准混报）。

## 目录

| 路径 | 说明 |
|---|---|
| `Hmi.AdsBench/Hmi.AdsBench.csproj` | 独立 .NET 10 控制台工程，仅通过 `ProjectReference` 引用 `backend/Hmi.Core` 与 `backend/Hmi.Runtime`，不修改 `HmiPlatform.sln` |
| `Hmi.AdsBench/TmcParser.cs` | 只读 `.tmc` XML 解析器：恢复 `DataTypes`（46）与 `Modules/DataAreas/Symbols`（117）的真实嵌套结构体/FB、`1-based` 一维/二维数组、`{attribute 'qualified_only'}` GVL 路径与原始类型 |
| `Hmi.AdsBench/Integrity.cs` | 只读样本目录 SHA-256 完整性基线（文件数、总字节、整树哈希、`Application.tmc` 关键文件哈希） |
| `Hmi.AdsBench/InMemoryAdsClient.cs` | 严格只读 `IAdsReadOnlyClient` 的高保真内存实现（句柄、状态、`SymbolVersion`、批量字节读取、可选每批 0.5 ms 忙等 RTT 模拟） |
| `Hmi.AdsBench/StoreBridge.cs` | 通过反射调用真实后端 `InMemoryTagStore.Apply`（与 `ProjectSession.ApplyAdsAsync` 实际路径一致）；不修改后端可见性或源码 |
| `Hmi.AdsBench/Benchmarks.cs` | 复杂树校验、非破坏性重复导入、四档混合类型基准、句柄重建、多协议断线隔离 |
| `frontend-tree-bench.mjs` | 使用 Node + 前端 `typescript` 转译真实 `frontend/src/tags/import/adsTree.ts`，实测 `flattenAdsTree` 与 `computeVirtualWindow` |
| `results/bench-metrics.json` | 脱敏结构化实测结果（由后端运行写出，再由前端脚本合并 `frontendVirtualTreeMicrobench`，最后完整性复核） |

## 分层与指标口径

1. **只读样本完整性（`readOnlyIntegrity`）**
   - 在任何复制/解析前采集基准 SHA-256，全部后端基准结束后采集 `after`，前端基准结束后通过 `--verify-integrity-only` 再次复核并更新 `after`/`identical`。
   - 覆盖外部只读 `Untitled3_TC3` 工程根目录（含 `Application.tmc` 关键哈希）、仓库内本地历史样本目录 `东方电气上位机_200423/` 与 `界面截图/`。
   - 树哈希口径：按相对路径（正斜杠、序数排序）拼接 `<fileSha256>  <relativePath>\n` 后取 SHA-256。
   - 外部样本根目录内存在被 IDE 进程独占锁定的 `.vs` 索引文件：不强行打开、不修改，仅以 `LOCKED:<length>:<lastWriteTimeUtcTicks>` 绑定进确定性树哈希并记录 `metadataOnlyFileCount`。
   - 外部进程持续刷新的 TwinCAT 会话锁文件 `*.~u`（及 `*.~u~` 临时态）：永远不打开，记录在 `excludedVolatileFileCount`，不计入保护文件树哈希。
2. **复杂工程符号树（`untitled3Tc3SymbolTree`，层级 `offline-tmc-isolated-copy`）**
   - 将外部只读 `Application.tmc` 复制到 `%TEMP%\hmi-ads-bench-<guid>\Application.tmc` 后解析；程序结束时 `finally` 彻底删除临时文件与目录，并在 JSON 中记录 `tempCopyDeleted=true`、`tempDirectoryRemoved=true`。
   - 用真实 `AdsSymbolTreeBuilder.Build` / `FlattenBindableLeaves` 验证顶层加载、全展开叶子数、嵌套深度、原始类型分布、系统变量过滤开关、`PoseObserver` 搜索及 1-based 二维数组展开。
   - 全量 2,938 个可绑定叶子构造 `TagCatalog`，经真实 `AdsPollingPlan` + `AdsPoller`（`readBatchSize=250`）+ `AdsValueDecoder` + `InMemoryTagStore` 运行多轮采集，并验证 `AdsState=6 (Stop)` 立即置 `(null, "bad")`、`AdsState=5 (Run)` 恢复及连续性断点。
   - 非破坏性重复导入语义以真实 `TagDefinition`/`AdsTypeMapper` 与后端契约镜像实现验证：保留现有点的 `name`/`unit`/`alarm`/`history`，类型冲突明确阻断、不静默强转。
3. **后端四档规模基准（`backendScaleBenchmarks`，层级 `offline-high-fidelity-inmemory-ads-transport`）**
   - 混合类型按缩比台同构比例生成：`LREAL 65%`、`BOOL 12%`、`UINT 8%`、`INT 6%`、`REAL 5%`、`WORD 2%`、`UDINT 1%`、`STRING(64) 1%`。
   - 每档暖身 5 轮后连续实测 100 轮真实 `AdsPoller` 周期（`SumHandleRead` 模拟批量字节 + 真实 `AdsValueDecoder` 解码 + 真实 `InMemoryTagStore` 应用）。
   - `zeroLatencyEngine`（零传输时延，纯 HMI 后端引擎开销）与 `simulatedLanRtt`（独立一轮，每个 `SumHandleRead` 批次注入 0.5 ms 忙等 RTT，state read 不计）**分列字段、绝不混报**。
   - 每个场景 5 轮探针取中位数记录 `SymbolVersion` 变更与全部句柄失效的释放/重建耗时，同时保留 5 次原始样本 `attemptToSymbolsReloadedSamplesMs`。
   - 内存指标：100 轮实测前后（`GC.GetTotalMemory(true)` 与进程 Working Set）增量；历史/报警/SignalR 推送不在本层统计范围内。
   - 多协议隔离：1,000 点 ADS + 150 点真实 `SimulatorDriver` 点 + 150 点模拟 Modbus owner 点共存同一真实 `InMemoryTagStore`；ADS 切 `Stop (AdsState=6)` 后 ADS 全部 `bad/null`、模拟 owner 点保持 `good` 零干扰，恢复 `Run` 后数值点连续性 ID 严格递增。
   - 关于设计文案中的 `InMemoryTagStore.ApplyForOwner`：当前后端实现中，owner 隔离由 `ProjectSession` 按各自 plan 作用域把 `plan.Apply(device, event)` 返回的变更交给真实 `InMemoryTagStore.Apply` 完成；本工具通过反射调用同一真实 `Apply` 方法，复现 owner 级隔离行为且不修改后端代码。
4. **前端虚拟树微基准（`frontendVirtualTreeMicrobench`，层级 `frontend-virtual-tree-microbench`）**
   - 运行时转译并加载真实 `frontend/src/tags/import/adsTree.ts`（不修改前端源码或 `package.json`），在 5,000 与 10,000 节点树上测量展平耗时与 500 次随机滚动 `computeVirtualWindow` 耗时。
   - 使用生产常量 `rowHeight=32`、`viewportHeight=360`、`overscan=8`；随机滚动位置按行边界对齐（`rowIndex * rowHeight`），最大挂载行数恒定为 `28`，不随节点数线性膨胀。

## 可复现运行（Windows PowerShell 5.1，禁止 `&&`，用 `;` 与 `$LASTEXITCODE`）

先设置外部只读工程根目录（包含 `Application.tmc`，只需读权限，工具不会写入该目录）：

```powershell
$env:HMI_ADS_BENCH_EXTERNAL_ROOT = '<外部只读工程根目录>'
$art = Join-Path $env:TEMP 'hmi-ads-bench-build'
dotnet build tools/twincat-ads-bench/Hmi.AdsBench/Hmi.AdsBench.csproj -c Release --artifacts-path $art --nologo --disable-build-servers -m:1 -nodeReuse:false
if ($LASTEXITCODE -ne 0) { throw "build failed ($LASTEXITCODE)" }
$dll = Join-Path $art 'bin\Hmi.AdsBench\release\Hmi.AdsBench.dll'
dotnet $dll --repo-root (Get-Location).Path
if ($LASTEXITCODE -ne 0) { throw "backend benchmark failed ($LASTEXITCODE)" }
node tools/twincat-ads-bench/frontend-tree-bench.mjs
if ($LASTEXITCODE -ne 0) { throw "frontend benchmark failed ($LASTEXITCODE)" }
dotnet $dll --repo-root (Get-Location).Path --verify-integrity-only
if ($LASTEXITCODE -ne 0) { throw "integrity verification failed ($LASTEXITCODE)" }
Remove-Item -LiteralPath $art -Recurse -Force
```

说明：
- 也可用 `--external-root <目录>` 替代环境变量；`--output <路径>` 可重定向结果 JSON。
- 构建输出定向到 `%TEMP%\hmi-ads-bench-build`，不会在 `tools/twincat-ads-bench/Hmi.AdsBench/` 下产生 `bin/` 或 `obj/`。
- 若某些沙箱环境限制 MSBuild 命名管道/构建服务器，`--disable-build-servers -m:1 -nodeReuse:false` 可避免额外进程通信；对普通 PowerShell 5.1 环境无副作用。
- 基准运行结束务必删除 `$art`；工具自身已在结束时删除临时 `.tmc` 副本目录。

## 本次实测摘要（2026-12-16，离线可控基准）

| 指标 | 实测结果 |
|---|---|
| TMC 解析 | 46 个 `DataTypes`、117 个 DataArea 符号、6 个顶层根、`3,019` 原始叶子（系统 `81` + 用户 `2,938`） |
| `AdsSymbolTreeBuilder` 全展开 | 系统过滤开启 `2,938` 可绑定叶子 / 最大嵌套深度 `6`；关闭过滤 `3,012`（系统隐藏可绑定 `74`） |
| 用户叶子类型分布 | `LREAL 2218`、`BOOL 288`、`UINT 149`、`REAL 138`、`INT 126`、`WORD 12`、`UDINT 4`、`BIT 2`、`STRING(64) 1` |
| 1-based 数组 | `PLC_PRG.AL` `[1..6]`、`global_variable.A_fix` `[1..3]`、`PLC_PRG.ob1.relative` `[1..3,1..6]`（18 元素，`[1,1]`..`[3,6]`） |
| 搜索 `PoseObserver` | 3 条结果（`PLC_PRG.ob1/ob2/ob3`），中位耗时约 `3.56 ms`（5 次） |
| TMC 2938 点真实 Poller 管线 | 12 批、3 个正常周期；Stop(6) → 2938 点 `(null,"bad")`、2647 数值点连续性清空、停机周期 `SumHandleRead` 0 次；Run(5) → 2938 点全部恢复 good，2647/2647 连续性 ID 递增 |
| 非破坏性重复导入 | 干净重导 2938 保留 / 0 冲突；混合重导 2886 保留、40 新增、12 类型冲突且 12/12 原测点未变；120 个手工点 `name/unit/alarm/history` 480/480 保留，校验错误数 0（干净）/12（冲突显式暴露） |
| 100 点（1 批） | 零时延均值/P95/P99 = `0.3975 / 0.5148 / 1.1769 ms`；模拟 RTT 均值/P95 = `0.6791 / 0.7995 ms`；≤50 ms 达标 100/100；建树+句柄 `0.2308 ms` |
| 500 点（2 批） | 零时延均值/P95/P99 = `0.3880 / 0.5742 / 0.9793 ms`；模拟 RTT 均值/P95 = `1.4192 / 1.6129 ms`；≤50 ms 达标 100/100；建树+句柄 `0.8174 ms` |
| 1,000 点（4 批） | 零时延均值/P95/P99 = `0.7080 / 1.1742 / 1.7769 ms`；模拟 RTT 均值/P95 = `2.7961 / 3.5554 ms`；≤50 ms 达标 100/100；建树+句柄 `2.3512 ms` |
| 5,000 点（20 批） | 零时延均值/P95/P99 = `3.6468 / 5.3966 / 5.8786 ms`；模拟 RTT 均值/P95 = `13.9706 / 16.4077 ms`；≤50 ms 达标 100/100；建树+句柄 `2.2127 ms` |
| 句柄重建中位耗时 | 100/500/1000/5000 点 `SymbolVersion` 变更 `0.2306 / 0.3108 / 0.5613 / 1.1712 ms`；全部句柄失效 `0.4994 / 0.3970 / 0.4473 / 1.4067 ms` |
| 内存增量（100 轮） | GC 堆增量 `+0.0001 ~ +0.0152 MB`；Working Set 增量 `-2.0547 ~ +1.5391 MB`（真实波动含 GC） |
| 多协议隔离 | ADS 1000 点 Stop → 1000 `bad/null`、870 数值连续性清空；Simulator 150 + 模拟 Modbus 150 保持 300/300 `good`、0 变动；Run 恢复 1000 good、870/870 连续性递增 |
| 前端 5,000 节点 | 展平中位 `1.8268 ms`；500 次滚动均值/P95 `0.00098 / 0.0013 ms`；挂载行数 `28`（顶/底 `20`） |
| 前端 10,000 节点 | 展平中位 `3.2615 ms`；500 次滚动均值/P95 `0.000798 / 0.0008 ms`；挂载行数恒定 `28` |
| 只读完整性 | 三处样本前后 SHA-256 100% 一致（`readOnlyIntegrity.identical=true`），临时副本目录已删除 |

完整数字、分位数、样本与字段定义以 [`results/bench-metrics.json`](results/bench-metrics.json) 为准。

## 脱敏说明

- `results/bench-metrics.json` 与工具源码/文档不包含本机绝对路径、个人用户名、主机名、内网 IP 或二进制样本内容。
- 工具内建输出自检：拒绝包含本地用户目录、盘符路径或 IPv4 字面量的结果 JSON；外部只读样本只输出去标识化文件计数与 SHA-256 摘要。
