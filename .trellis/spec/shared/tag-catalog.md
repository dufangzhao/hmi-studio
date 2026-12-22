# 点表管理与导入约定

## 1. 适用范围

开发模式下，工程师或管理员可以解析表格、校验候选点表、保存配置。解析和校验均只读。应用导入只改变浏览器里的点表草稿。点表管理不调用设备控制接口。现场通信需要另行验证。

运行画面和编辑画面共用顶栏入口。嵌入和只读模式不显示该入口。打开[管理窗口](../../../frontend/src/app/TagManagementDialog.tsx)后，弹窗拦住画布快捷键。会话改变、权限失效或关闭窗口时中止在途请求。当前画面未保存时，校验要读取最新画布和画面属性。应用点表变更不能清空画面草稿、撤销记录或待发送提问。

## 2. 服务入口

变量表勾选按原始编号匹配。切换页码可保留勾选，改变筛选时立即剔除不可见的编号。批量删除只应用于草稿。检查本地画面草稿、保留变量的许可与联锁、心跳和磁盘画面。读取引用失败时阻止删除。在确认时复核画面、点表草稿和引用。保存时仍需要完整点表校验和版本检查。

确认删除数据源立即调用点表校验和带版本的保存。候选内容基于已保存点表，只移除目标源及用户已在草稿删除、已在确认框列出的所属变量。仍有草稿变量使用该源、所属变量刚改绑未保存、引用或心跳依赖未解除、读取失败时禁止删除。校验失败和版本冲突保留草稿及数据源。成功后更新版本，保留其他草稿变更，再次使用原编号按普通新建处理。

仿真模式中所有暂停的模拟来源都不参与漂移。查询和切换 `/api/simulator/drift` 返回 `enabled` 和 `eligibleCount`。开关表示请求开启，数量表示实际可波动的变量数。未获用户操作不得自动启用数据源。

| 请求 | 输入与返回 |
|---|---|
| `GET /api/tags` | 返回 `schemaVersion`、`devices`、`tags`、`values` 和响应头 `ETag`。编辑时读取完整点表，不能用分组查询结果保存。 |
| `GET /api/tags/{id}/refs` 或 `GET /api/tags/refs?tagId=…` | 按原始编号查询磁盘画面引用。浏览器对 `.` 和 `..` 使用查询参数。服务端只解码一次。前端合并当前画面草稿中的引用，按画面、控件和绑定字段去重。 |
| `POST /api/tags/import/parse` | `multipart/form-data`，必填一个 `file`。可传从 0 开始的 `sheetIndex` 和 `encoding`。返回 `{sheets, sheetIndex, rows, warnings}`。TwinCAT 文件另有 `sourceKind`。 |
| `POST /api/tags/export/plcopen` | 开发模式工程师及以上。发送 `{groupName, variables:[{name,dataType,description?,initialValue?}]}`。JSON 请求体上限 10 MiB。仅下载当前所选定义，返回 UTF-8 的 `application/xml`。不保存配置。 |
| `POST /api/tags/validate` | JSON 为 `{catalog, draftScreen?}`。服务端检查候选点表、磁盘画面和传入的画面草稿。HTTP 200 后仍须检查 `valid` 及 `diagnostics`。 |
| `PUT /api/tags` | 请求体为完整的 `{schemaVersion: "1.0", devices, tags}`。使用读取时的 `If-Match`。成功返回写入的 JSON 和新 `ETag`。 |
| `POST /api/ads/test` | 开发模式工程师及以上，且目标须匹配 `HMI_ADS_TARGETS`。请求体仅含 `{amsNetId, adsPort, timeoutMs?}`（未知字段因 `UnmappedMemberHandling.Disallow` 返回 400）。只读测试连通性并返回 `reachable`、`adsState`、`rawAdsState`、`symbolVersion`、`symbolCountEstimate`、`latencyMs` 与 `diagnostic`。白名单拒绝为 403 `ADS_TARGET_NOT_ALLOWED`，无效目标为 400 `INVALID_ADS_TARGET`。 |
| `POST /api/ads/symbols` | 同上权限。请求体仅含 `{amsNetId, adsPort, timeoutMs?, parentPath?, search?, excludeSystemVars?, maxNodes?, expandArrays?, maxArrayExpand?}`。按 `parentPath` 懒加载或搜索在线 ADS 符号树，默认隐藏系统变量，返回节点（`symbolPath`、`rawType`、`hmiType`、`canBind`、`rejectReason`、`hasChildren`、`arrayBounds`、`isSystem`）与统计数。越权 403 `ADS_TARGET_NOT_ALLOWED`，传输失败 502。 |
| `POST /api/tags/import/ads-preview` | 同上权限。请求体仅含 `{deviceId, selectedSymbols, defaultGroup?, catalog?}`，符号项仅允许 `symbolPath`、`name`、`rawType`、`comment`、`stringLength`、`sourceIndexGroup`、`sourceIndexOffset`。不保存配置；返回 `summary`（新增/保留/类型冲突/不支持）与候选 `tags`。 |

## 3. 原文、类型与版本

- [工作簿读取器](../../../backend/Hmi.Server/TagSheetParser.cs)使用 ExcelDataReader 读取 XLS 和 XLSX。仅取单元格值，不执行工作簿代码或重算公式。[CSV 读取器](../../../backend/Hmi.Server/TagSheetCsv.cs)按逗号和双引号解析。编码可选 `auto`、`utf-8`、`gb18030`。自动模式优先使用 UTF-8。Excel 使用 `auto`。
- 行格式示例为 `{"rowNumber":2,"cells":["001",null,false,0]}`。工作表行号从 1 开始，CSV 按记录计数。保留空列。编号按原文区分大小写、空格、全角字符和单引号。普通文件的 `001` 和 `'001` 可以同时存在。
- [CSV 导出](../../../frontend/src/tags/import/csv.ts)使用 UTF-8 BOM 和 CRLF。只有 CSV 中原始列和唯一的 `HMI CSV v1 文本保护 · <列名>` 列同时存在，同行内容完全一致且以 `HMI文本:` 开始时，才去掉一次前缀。更改过的原列按实际内容读取。
- [导入合并](../../../frontend/src/tags/import/merge.ts)以当前完整草稿为基础。空白和未映射的字段保留原值。零和 `false` 明确生效。只修改某项地址、报警或历史字段时保留其余子字段。导入不删除未列出的信号，不新建设备。
- 用户可见的 `float`、`double` 对应工程中的 `float32`、`float64`。TwinCAT 的 `INT` 对应 `int16`。核对[类型与地址示例](../../../docs/tag-table-guide.md)。Modbus 地址按设备、区域、偏移区分。只有从 0 开始的偏移接受 `0x8000`、`16#8000`。两者均保存为 `32768`。
- [正式保存](../../../backend/Hmi.Server/ProjectSession.cs)在持有点表文件句柄期间核对磁盘版本，重读已保存的画面，检查新增的绑定错误。写入前生成临时备份。手工保存记录 `tags.save`，仅 AI 提案使用 `X-Hmi-Action: ai.apply`。成功后发布 `project_reloaded`，其中 `scope` 为 `tags`。临时备份在成功或恢复成功后清理。
- [画面会话](../../../frontend/src/app/useProjectSession.ts)使用 PUT 响应中的点表和版本作为下一次保存的依据。后台刷新和实时读数单独处理。较早的读取结果不得改写更新的版本。外部更新不得直接替换正在编辑的点表草稿。

### TwinCAT 文件

[变量表解析](../../../backend/Hmi.Server/TwinCatTagSheet.cs)对 PLCopen 的 tc6_0200 结构化全局变量和 TcGVL 的简单 VAR_GLOBAL 声明分别返回 `plcopen`、`tcgvl`。使用自动编码。以变量表为工作表，生成“信号编号、信号名称、分组、数据类型、初始值”五列。完整编号形如 `BCDEMO.Temp`。不重复处理 XML 内的声明文本副本。文件不提供通信地址。新信号须明确选择已有设备，默认只读。已有信号保留没有提供的字段，可在预览中选择不更新指定字段。

[导出](../../../backend/Hmi.Server/TwinCatTagExport.cs)使用工程类型和字面初始值。不得拼接程序文本。导出前校验标识符、保留字、同组大小写重名、七种基本类型和数值范围。仅允许选择的名称、类型、说明和初始值进入请求。改导出名不改原信号。不得把当前值当作初始值。取消、改账号或关闭后不应产生迟到的下载。

[导出入口](../../../backend/Hmi.Server/TagEndpoints.cs)按编码后的 JSON 字节数检查大小。已知长度时先检查 `Content-Length`。流式读取时在每次写入内存前检查累计大小，超过上限就停止。保留服务器原有的传输限制，避免分块开销挤占 JSON 额度，或在返回业务错误时提前断开连接。

### TwinCAT 工程导入和重新核对

- 开发模式工程师及管理员使用 [工程文件解析接口](../../../backend/Hmi.Server/TwinCatUpload.cs) `POST /api/tags/import/twincat-symbols`。分项提交 `files` 和对应的相对 `paths`。单独选择 TMC、TPY、PLCopen XML 或同一 PLC 的源码。文件夹仅传工程索引和支持的源码。最多 256 个文件，合计 16 MiB。路径只在上传内容中匹配。禁止按文件中的引用访问宿主机。
- 用户明确选择在线核对时调用 [ADS 接口](../../../backend/Hmi.Server/AdsEndpoints.cs) `POST /api/ads/snapshot`。沿用已授权的 ADS 目标、权限和超时。上传文件不应触发在线读取。每项保留完整路径和原始类型。原始下标从文件或运行实例取得。TPY 数组下界只能声明一次，冲突时拒绝整份文件。源码注释中的状态说明要保留。
- [变更核对](../../../frontend/src/tags/import/twinCatSync.ts)按数据源与变量完整路径匹配。搜索、折叠和取消勾选不能让原变量变成缺失。不完整的文件、静态声明和版本无法确认的在线结果均不能断言删除。首次导入默认只读，改名必须同型且由用户明确关联。冲突保留原配置。禁止仅凭相似名称自动换绑。
- 可选 `sourceMeta` 保存来源、原路径、原始类型及其他确有依据的信息。只作核对记录。采集始终使用有效的配置地址。更改显示名、单位、报警、历史、从表格部分更新等操作要保留来源。手工换源或复制为新变量时不可冒用此前的核对结果。
- 使用[练习样本](../../../docs/examples/twincat-sync/README.md)复核新增、显式改名、缺失、类型冲突与重复导入。应先执行原有全表校验，再应用到草稿。正式保存仍需确认和版本检查。检查原有画面、编号、中文名称、单位、报警及历史均不被覆盖。

### Modbus 寄存器原始类型和读取计划

[点表模型](../../../backend/Hmi.Core/Models.cs)的 `address.modbus.rawType` 是可选字段。仅用于寄存器区，接受 int16、uint16、int32、uint32、float32。CSV 用“寄存器原始类型”列，支持 TwinCAT 别名。空白列保留，明确选“随信号类型”移除。未显式设置时不能因打开或保存界面而新增默认值。

- [地址规则](../../../backend/Hmi.Core/ModbusMapping.cs)与[前端判定](../../../frontend/src/tags/modbusMapping.ts)按设备编号、区域及占用区间比较。双字值从 65534 开始有效，从 65535 开始无效。非 Modbus 设备缺少原始类型的旧预留地址只确认起点。位区使用 bool，禁止指定寄存器原始类型。
- [离线读取计划](../../../backend/Hmi.Runtime/Modbus/ModbusReadPlan.cs)从完整的 `ProjectFile<TagCatalog>` 构造，保留原 JSON，检查多字值是否明确指定字节序。数据模型的缺省 ABCD 不能证明用户确认过顺序。HMI013 为配置警告，重叠双方均不能进入读取计划。跨区域同偏移允许。不同读取块不可跨越未配置空洞。
- [解码器](../../../backend/Hmi.Runtime/Modbus/ModbusValueDecoder.cs)先解码原始类型，只应用一次比例和偏置，最后按画面数据类型检查结果。用整数 624 乘 0.1 与浮点 62.4 对照测试。前者若直接按 float 读会多占一个寄存器。运行 [ModbusReadTests](../../../backend/tests/Hmi.Core.Tests/ModbusReadTests.cs) 并检查两种占用范围、字节排列、相邻冲突、错误长度和非有限数值。

### 设备读取与数据质量

**生效条件。** [后台服务](../../../backend/Hmi.Server/ModbusHostedService.cs)只为 `live` 工程中已启用、有有效可读点且目标获准的 Modbus TCP 设备发起读取。每个目标必须匹配本进程 `HMI_MODBUS_TCP_TARGETS` 中明确列出的 IPv4 和端口。许可为空时不连接。预览导入、读取状态和打开模拟工程都不能触发设备连接。每台设备独立工作，同一台设备逐条发送读取请求。仅允许功能码 01、02、03、04。

**状态接口。** 开发版工程师和管理员可读取 `GET /api/devices/status`。成功响应包含 `mode`、`tagsEtag` 和 `devices`，禁止缓存。每台设备返回 `deviceId`、`state`、`message`、`failureCount`、`issues` 和可选的 `lastAttemptMs`、`lastSuccessMs`。时间单位为自 Unix 纪元起的毫秒。每项问题含 `code`、`message` 和可选的 `tagId`。未登录返回 401，角色不足或生产模式返回 403。

**状态判定。** 以[读取计划及状态判定](../../../backend/Hmi.Runtime/Modbus/ModbusPollingPlan.cs)为准。配置状态为 `simulated`、`disabled`、`blocked`、`unconfigured` 或 `unsupported`。等首次读数时为 `connecting`。只有本轮读到有效值且没有问题时才显示 `connected`。部分点位未读或设备有响应但没有有效值时显示 `partial`。断开与重试分别为 `disconnected` 和 `retrying`。连接与单条请求分别限时 2 秒，连续失败时重试间隔从 1 秒递增至 30 秒。

**版本与失效。** [工程会话](../../../backend/Hmi.Server/ProjectSession.cs)在应用新配置时取消旧轮询。写入实时值前还要核对读取计划实例。旧结果不得改变新配置的值或状态。断线设备的读数为 `null` 且质量为 `bad`。开关状态未知，不能显示为停止。已触发的报警保持原状态，尚未达到报警延时的计时取消。恢复后用新值重新判断。

**实时小趋势。** [实时值存储](../../../backend/Hmi.Runtime/InMemoryTagStore.cs)为连续有效的数值保留同一个可选整数 `continuityId`。失效、移除或更换采集来源后分配新标识。只对同一个信号、同一次连接比较标识是否相等。断点由每个订阅者独立识别。旧消息没有该字段时仍接受，已收到的无效值、移除和断线仍须断开曲线。不把标识存进点表、历史或导出文件。

例如服务读到 25、有问题的值、30，浏览器可能只收到 25 和 30。只要标识不同，[实时小图](../../../frontend/src/widgets/trend-sparkline/index.tsx)在显示 30 的第一帧就不能继续显示旧线。30 后的连续有效读数可以连线。不能通过缩短推送周期或猜测时间差判断失效。用 [前端连续性测试](../../../frontend/src/widgets/trend-sparkline/continuity.test.tsx) 和后端 `SnapshotsRetainMissedBreakForBothSubscribers` 验证。浏览器实测要检查 SVG 折线，不能只看历史弹窗。

**历史示例。** 采样周期为 5 秒时，期间持续 1 秒的断线也要保留。正常读数 90 ℃、断线、恢复后 78 ℃ 应得到 `90 → null → 78`。不能用零代替空值，也不能把断点两侧的值直接连线。压缩查询遵守点数上限。预算不足时允许省去部分有效样本，保留剩余样本之间的断点。

**复测。** 运行 [ModbusPollingTests](../../../backend/tests/Hmi.Core.Tests/ModbusPollingTests.cs)、[ModbusAcquisitionApiTests](../../../backend/tests/Hmi.Core.Tests/ModbusAcquisitionApiTests.cs) 和 [ModbusHistoryTests](../../../backend/tests/Hmi.Core.Tests/ModbusHistoryTests.cs)。按[本机试验说明](../../../docs/modbus-loopback.md)在独立副本中验证两台设备、断开、超时、恢复、停用和服务停止。核对请求记录，设备写入次数须为零。本机模拟设备结果不能用于确认现场地址或 TF6250 配置。

### 倍福 ADS 只读采集与多协议共存

[点表 Schema](../../../schemas/tags.schema.json)新增 `beckhoff-ads` 协议、`device.ads` 与 `address.ads`。`device.ads` 必填 `amsNetId`（`local` 或规范 6 段 AmsNetId）与 `adsPort`（1–65535，常用 851），可选 `targetHost`、`timeoutMs`（200–30000，默认 2000）、`readBatchSize`（1–1000，默认 250）与 `excludeSystemVars`（默认 true）；`address.ads` 必填非空 `symbolPath` 与 `rawType`，可选 `stringLength`（1–65535，仅 STRING）与仅作诊断的 `sourceIndexGroup`/`sourceIndexOffset`。`beckhoff-ads` 测点必须配置 `address.ads` 且禁止混配 `address.modbus`（`HMI011`）；同设备 `symbolPath` 大小写归一化重复以 `HMI013` 提示。

- 类型映射与双显：保留 8 种 HMI 规范类型并双显 `HMI · RawType`。`BOOL/BIT→bool`、`SINT→int16`、`INT→int16`、`USINT→uint16`、`UINT→uint16`、`BYTE/WORD→uint16`、`DINT→int32`、`UDINT/DWORD→uint32`、`REAL→float32`、`LREAL→float64`、`STRING(N)→string`（默认 `STRING`=80）；`BYTE`/`WORD`/`DWORD` 标注位串语义。`LINT`/`ULINT`/`LWORD`（超出 JS 53 位安全整数精度）、`WSTRING`、时间/日期与未展开的 `ARRAY`/`STRUCT`/`FB` 一律拒绝并给出原因，严禁静默截断或强转；类型须与测点 `dataType` 一致（`HMI011`）。
- 白名单 fail-closed：[`AdsTargets`](../../../backend/Hmi.Runtime/Ads/AdsTargets.cs) 启动时读取命令行或环境变量 `HMI_ADS_TARGETS`，未配置或为空时拒绝全部 ADS 连接、测试、扫描与轮询。仅接受 `local:<port>` 或规范 6 段 `<amsNetId>:<port>`，拒绝 `0.0.0.0.0.0`、`255.255.255.255.255.255` 与非法段；`local:<port>` 仅覆盖 `local`、`127.0.0.1.1.1` 与本机解析出的同端口规范 AmsNetId。工程文件与 `targetHost` 不能扩容白名单。
- 接口门控：上述三个 ADS 接口仅限 `Engineer/Admin + devOnly`（生产模式不可探测），白名单拒绝统一为 `403 ADS_TARGET_NOT_ALLOWED`。前端请求体严格字段投影以适配后端 `UnmappedMemberHandling.Disallow`；该 403 只在 ADS 表单/面板内联报错，不踢出点表管理窗口。请求体上限 10 MiB，超限 413 `TAG_IMPORT_LIMIT`。
- 物理零写入：[`IAdsReadOnlyClient`](../../../backend/Hmi.Runtime/Ads/IAdsReadOnlyClient.cs) 仅有 `ConnectAsync`、`ReadStateAsync`、`LoadSymbolsAsync`、`CreateVariableHandlesAsync`、`ReleaseVariableHandlesAsync`、`SumHandleReadAsync` 六个只读方法，无写入、控制状态变更或符号修改 API；`CommandGateway` 在 `live` 模式保持只读锁并记录写指令拒审。
- 状态先行与符号版本：[`AdsPoller`](../../../backend/Hmi.Runtime/Ads/AdsPoller.cs) 每轮先 `ReadStateAsync`，仅 `AdsState == Run`（raw 5）允许发布 `good`；`Stop`(6)、`Config`(15)、`Error`、断连或句柄失效立即将本设备测点置 `(null, "bad")`、清空数值 `ContinuityId` 断点、保留活跃报警并置设备 `plc_stopped`/`disconnected`，停机周期不执行 `SumHandleRead`。`SymbolVersion` 变化自动释放并重建句柄，失效符号逐点标 `bad`；批量读取经 `SumHandleRead` 按 `readBatchSize` 分批（默认 250，范围 1–1000）。
- 多协议共存：`dataSourceMode == "live"` 下 `beckhoff-ads`、`modbus-tcp` 与显式启用的 `simulator` 按 owner/设备分区运行，同一工程与画面可混绑三协议测点；任一设备停机、断线或重配只影响自身测点，不得清零或阻塞其余协议。`dataSourceMode == "simulator"` 老工程、旧点表与 `dec-12mw-demo` 行为不变。
- 非破坏性导表：ADS 导表预览对同 `symbolPath` 已有测点保留 `id/name/group/access/unit/format/initialValue/initialQuality/alarm/history`，仅规范 ADS 地址；类型冲突显式标 `type_conflict` 并保留原测点，不支持类型标 `unsupported`，均不得静默强转。

完整契约、本机真实 TwinCAT 4026.27 ADS 9 变量实测与 100–5,000 点离线基准见 [`docs/twincat-ads-readonly.md`](../../../docs/twincat-ads-readonly.md)。

## 4. 校验与失败处理

| 情形 | 处理 |
|---|---|
| 未登录、权限不足或生产模式下修改配置 | 分别返回 401 或 403。切换账号时丢弃旧会话的工作内容。 |
| 引用查询缺少 `tagId`、传入空白或传入多个同名参数 | 查询参数接口返回 HTTP 400 和 `INVALID_TAG_REFS_QUERY`。两个引用接口遵守相同的项目读取权限。 |
| 工作表有错误单元格 | HTTP 400，`INVALID_TAG_CELL` 携带 `message`、`sheets`、`sheetIndex`，不返回可用数据行。由 `HmiApiError.detail` 保留整份错误，允许切换到其他工作表。 |
| TwinCAT 文件格式、变量或导出参数无效 | HTTP 400，分别为 `INVALID_TWINCAT_FILE`、`INVALID_TWINCAT_VARIABLE`、`INVALID_TWINCAT_EXPORT`。某一变量表的错误保留表名清单及当前序号，禁止跳过错误行悄悄应用。 |
| PLCopen 导出 JSON 超过 10 MiB，仍在服务器传输限制内 | HTTP 400，`INVALID_TWINCAT_EXPORT`，提示“变量表请求不能超过 10 MiB。”。 |
| 导入文件或工作表超限 | HTTP 413，`TAG_IMPORT_LIMIT`。文件上限 10 MiB，XLSX 展开上限 64 MiB。工作簿最多 256 张表。单页含表头最多 10,000 行、128 列、500,000 个非空单元格。单格最多 8,192 个字符。拒绝整个超限输入。 |
| 不支持的文件类型或上传格式 | HTTP 415。表单参数、编码、工作表编号或内容错误通常返回 400。 |
| 删除在用信号、破坏控件类型或读写权限 | [候选校验](../../../backend/Hmi.Core/TagCandidateValidation.cs)分别报告 `HMI006`、`HMI007`、`HMI008`。正式保存若不通过，返回 HTTP 400 和 `INVALID_TAGS`。 |
| 磁盘版本不匹配或文件被锁定 | HTTP 409，`REVISION_CONFLICT`。保留本地草稿。重新加载前要求用户明确确认放弃修改。 |
| 写入或审计失败 | 尝试从临时备份恢复原字节。恢复失败时保留备份。不得把失败报告为保存成功。 |

## 5. 典型结果

- 原表 210 项。导入两条新信号和 `T02.Temp1` 的新名称，保存后 212 项。只允许该旧信号的名称改变。再次导入应显示三项无变化。
- 倍福模拟表从同一初始副本新增四个只读信号。离散输入和输入寄存器可以使用同一偏移。保存后 214 项。
- 合法导出请求体为 10,485,760 字节时可以下载 XML。末尾再加一个 ASCII 空格应收到完整的中文错误响应。随后正常大小的请求仍可下载。
- 重复信号编号阻止整批应用。新建设备时若编号与已有设备相同，应提示更换编号并保留原设备。

## 6. 回归检查

运行 [TwinCatTagApiTests](../../../backend/tests/Hmi.Core.Tests/TwinCatTagApiTests.cs) 中的 `ExportEnforcesTheJsonByteLimitWithAndWithoutContentLength`。用已知长度和分块发送两种方式分别验证上限及超出 1 字节的情况。检查状态码、内容类型、错误码和完整提示，连接中断不能计为已正确拒绝。

运行 [TagSheetParserTests](../../../backend/tests/Hmi.Core.Tests/TagSheetParserTests.cs)、[TagImportApiTests](../../../backend/tests/Hmi.Core.Tests/TagImportApiTests.cs) 和 [TagRefsApiTests](../../../backend/tests/Hmi.Core.Tests/TagRefsApiTests.cs)。验证原始行列、读取限制、错误页切换、权限、草稿绑定、保存重验、编号原文和版本冲突。解析及候选校验不得改变项目文件、实时值或审计记录。

运行 `pnpm --dir frontend exec vitest run src/tags`。浏览器用隔离的模拟工程验证导出回读、导入取消、保存期间再导入、快速切换信号、界面撤权及保存后重新打开。使用临时数据库和独立配置，不修改工程原件。

TwinCAT 互通还要运行后端名称含 `TwinCat` 的测试。从正式界面分别导入[原生 XML](../../../backend/tests/Hmi.Core.Tests/Fixtures/TwinCAT-BCDEMO.xml)和 [TcGVL](../../../backend/tests/Hmi.Core.Tests/Fixtures/BCDEMO.TcGVL)。将实际下载件交给独立的空白 XAE 工程导入并重导，核对表名、变量名、类型、初始值和注释。此试验不激活配置，也不能代替通信实测。

## 7. 容易误改数据的做法

| 容易出错的做法 | 正确做法 |
|---|---|
| 统一去掉编号前的单引号 | 仅按第 3 节的版本化保护列解码，其余保留原文。 |
| 直接把点号当作网址中的一段，或用去掉首尾空格后的编号查找 | 点号和双点号走查询参数。已有和导入的编号保留原文。手动新建时明确提示用户处理首尾空格。 |
| 只保存筛选出的行，或把实时读数一起写回 | 保存完整的设备和信号配置。实时值只用于显示。 |
| 按本次被修改的行数决定是否查地址冲突 | 预览报告与本次文件中任一信号相关的冲突。无变化的行也要参加检查。宽度未知的信号保留已知起点，预留跨度不明时提示可能重叠，不能擅自推断尾地址。 |
| 读取旧信号时切走，切回后仍依赖旧的“读取中”标记 | 只复用已取得的引用，丢弃失效请求的结果。 |
| 把已保存画面和草稿的引用条数直接相加 | 详情和删除提示共用 `mergeTagReferences`。同一位置在两份画面中只算一次。仅在其中一份画面中使用的信号仍受删除保护。 |
| 保存成功的迟到响应替换当前所有修改 | 保存前冻结确认的内容。校验和保存期间禁止导入。成功后只替换本次确认的草稿。 |
| 在导出接口把服务器传输上限也设为 10 MiB | 保留服务器传输限制。接口按实际 JSON 字节数单独检查业务上限。 |
