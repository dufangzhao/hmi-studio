# 第七阶段实施顺序与验收

## 已完成的前期核查

- [x] 用户选择先验证倍福软件只读通信。项目基线为 main / f472af7。第六阶段已有原生文件互通和本机模拟程序的记录。
- [x] 核对 [本机软件和安装清单](research/twincat-env.md) 与 [现有代码](research/codebase.md)。三份官方软件包均已下载并验签。安装预演返回 740，未安装。
- [x] 核对默认环境的系统服务状态和启动配置。记录主接线图、点表及三处预览。原始工程的 SHA-256 以第六阶段归档记录和本次开工记录共同核对。
- [x] 用户接受默认环境新增启动配置和可能的短暂重启。按其要求将安装作为环境准备步骤，在启动新工程窗口前完成。已复核方案、任务范围和两个上下文文件。
- [x] WP-7B1 · L4，主线程负责安装。在用户同意新启动配置和服务短暂中断后，再次确认默认实例处于配置模式、无在用控制工程。经 Windows 管理员提示，由官方签名有效的 TcPkg 安装稳定源 TF6250.ModbusTCP.XAR 2.0.28。退出码 0。三项预期包均成功。核对结果见 [安装记录](research/twincat-env.md#5-实际安装与验后核对)。默认实例保持配置模式，未启用任何控制工程。
- [x] 初始检查。开发任务在用户确认后启动，两个上下文清单各 9 项验证通过。类型检查、前端 29 文件 296 项、Vite 构建和 32 份清单通过。后端 Release 构建无错误、无警告，原始工程副本 CLI 无诊断。Vite 仍有两个大分包提示。

## 第一批 · 独立试验工程及文件验证

以下三项可以并行。所有实施者只使用各自的系统临时目录及明确分配的仓库路径。工作包不得安装、激活、启动或停止任何 TwinCAT 运行实例。

- [x] WP-7A1 · L3，Codex gpt-6.3-astra xhigh。在 `tools/twincat-readonly/plc/` 提供原生 XML、TcGVL、MAIN.TcPOU 和离线说明。TwinCAT XAE 3.1.4026.27 在独立空白工程编译 Release x64，BuildState=3，LastBuildInfo=0，0 错误、0 警告。业务变量共六项。主线程核实三份文件与该工程原件逐字节相同。程序设计为四段各约 20 秒，温度预期依次为 25、37.5、90、78 ℃。尚未在虚拟 PLC 上实际运行。
- [x] 主线程用开工时的独立 Release 构建及前端 index-D8wiOQYV.js 进行文件预检。正式窗口在 1440×900 明亮和 1100×800 暗色分别导入 XML 和 TcGVL。两份独立模拟工程各从 210 条增加至 216 条。逐项比对六个编号、类型、说明、初值和只读权限。两次同格式及两次交叉重导都显示 6 条无变化。两份下载件的变量定义与原生 XML 一致，未再导入 XAE。每份工程仅 tags.json 变化，原 210 项和设备未变。CLI 各为 0 错误、0 警告。未填写地址或许可真实读取。后端修复后的最终复验另计。
- [x] WP-7A2 · L2，DSH deepseek-v4.1-flash xhigh。`tools/twincat-readonly/hmi/` 交付两个独立工程。start 的点表为空，project 提供六项显示及温度历史和报警。设备 tc-local 默认停用，六个只读变量均未赋通信地址。端口与站号仅是格式占位。主线程缩短试验工程名称、统一 float 显示和调整起始页提示。自检 14 项含两份工程的正式 CLI 核验全部通过。
- [x] 主线程用修复后的独立构建从两份空白 start 工程分别导入 XML、TcGVL，选择 tc-local，按预览确认后各保存一次。均从 0 项增加至 6 项，无通信地址、只有只读权限、实时值为空且质量 bad。同格式与交叉重导均显示 6 项无变化。另用 project 试验工程验证亮暗两主题和 1440×900、1100×800 四组显示。设备为已停用，没有尝试读取，数值框均为短横线、开关和趋势未知。能打开温度历史。无误报警。试验画面检查只有登录请求，无工程或设备写入。运行通信尚待第二批。
- [x] WP-7A3 · L3，Codex gpt-6.3-astra xhigh。在本轮必跑的 TwinCAT 文件检查中，`TwinCatTagApiTests.cs:125` 首轮超限 XML 导出请求偶发连接中断，154 项中 1 项失败。重跑 154 项通过，单独重复三次仍有一次同位置中断。复现了分块发送正好 10 MiB 时的误拒绝。未发现与 TF6250 安装有关的证据。`backend/Hmi.Server/TagEndpoints.cs` 保留宿主传输限制，按实际 JSON 字节单独限制 10 MiB。`backend/tests/Hmi.Core.Tests/TwinCatTagApiTests.cs` 保留旧断言并增加定长及分块边界测试。
- [x] 主线程在独立目录重建 A3 后端，0 错误、0 警告。文件接口 6 项、后端全部 419 项均通过，0 跳过。TypeScript、Vite、前端 73 文件 1049 项、32 个控件清单及 210 点工程检查通过。Vite 仍提示两个文件超过 500 kB。两个 Chromium 会话各发送一次恰好 10 MiB 的合法 JSON，均收到 XML。共 10 次超出 1 字节的请求均收到 HTTP 400、INVALID_TWINCAT_EXPORT 和完整中文提示。随后两次小请求均成功。使用同一构建重跑 XML 和 TcGVL 首次导入、保存、同格式及交叉重导和正常下载，六项内容一致。测试限独立模拟工程，未向设备发起读取。
- [x] G-P7-1 · L3，独立只读 Codex gpt-6.3-astra xhigh，APPROVE。六个变量的原生声明和两个浏览器下载件在三个新建 XAE 工程中编译通过，均为 0 错误、0 警告。六种类型、初值和中文注释相同。导出不包含 PLC 专有的 qualified_only 属性。两份 start 点表保存后字节一致。正常、超限、取消、权限和设备停用均通过。工程自检 14 项、后端定向 67 项、读取计划 2 项通过。另有一处 P2 文档问题，已按 ModbusMapping、ModbusReadPlan 和 ModbusPollingPlan 的实际逻辑更正。六项齐备是本次试验的人工核对要求。部分有效信号也可能开始采集。以上结果只适用于离线工程与文件交换。

## 第二批 · 只在批准范围内运行试验

- [x] 2026-12-14 续测前核对。上一次测试记录只证明专用空白实例可进入配置模式、身份可区分。未启动真实控制程序，未证实许可或 TF6250 读数。电脑重启后任务恢复超时。确认没有遗留试验实例或工程软件窗口。默认实例的启动配置及相关文件仍与安装前一致。已在同一工程重新安排原定 Codex 角色，不使用旧进程号。
- [x] 重启后恢复既有预览。两套服务目录各缺 31 个依赖文件。核对依赖版本及包哈希后，仅补回缺失文件。两份预览工程分别从已核实的原项目补齐 121 个缺失的图片文件，保留现有点表、画面和数据库。三个预览项目均通过 CLI 检查。浏览器验证 5187 和 5188 各有 49 个节点、22 条线及 7 张设备图，5189 模拟试验台 7 项读数正常且能打开历史图。此结果不属于倍福在线通信证据。
- [x] 用当前源文件在独立目录重建后端。Release 构建无错误或警告，419 项后端测试全部通过，0 跳过。14 项试验工程检查和 32 份控件清单通过。原始工程 129 个文件与既有记录一致。
- [x] 用重建的独立服务在空白点表分别导入 XML 和 TcGVL，保存后两份点表 SHA-256 均为 `7C09FD76E8F02FF11EFC043F649021B0BA7AB896A1B83E9E390AE315092AFC6B`，与 G-P7-1 完全一致。正式界面同格式和交叉重导均为六项无变化。两份下载的变量定义与原件一致。设备停用时无有效读数和误报警。
- [x] WP-7B2 第一部分 · L4，Codex gpt-6.3-astra max。专用试验实例已运行无外部 I/O 的 TrialPLC。2026-12-15 用本机 ADS 读取六变量。两份记录在 228.480 秒内取得 364 组读数，采样程序判定 362 组双读一致，2 组跨切换时刻未纳入。四种预期状态均出现。25 ℃ 至下一次 25 ℃ 的两个首次稳定样本间相差 83.743 秒，不能把采样时间当成精确切换时间。首次采样到首次状态改变间隔 61.512 秒，原因待查。试验人员报告本机套接字错误 10004，缺少独立原文，不能用于推断首次保持时间偏长的原因。
- [x] 主线程运行 inspect_only.py 和 validate_trace.py 均通过。专用实例已经回到配置模式，自动启动关闭。默认工程仍为空。193 项文件与选择测试目标后的记录相同。测试程序已部署在专用实例，不能再使用以空白实例为前提的旧脚本。三处预览保持运行。
- [x] WP-7B2 第二部分停止采用双实例方案。Windows 安装目录只找到示例，未证明 TF6250 配置可以独立。没有按该配置启动第二台服务器，也未据 ADS 数据猜测上位机的地址、站号和传输顺序。用户确认改用下述本机默认环境。通信验收仍未完成。
- [x] G-P7-2A · L4 独立只读 Codex gpt-6.3-astra max，APPROVE。验收范围限专用虚拟 PLC 及已有 ADS 证据。独立复算了 364 组首遍字节和两组不一致时保存的第二遍字节。其余 362 组的第二遍仅有程序当时的比较结论。两份记录重叠 26.233 秒，362 组有效记录对应 361 个不同的毫秒时间戳。相同时间戳的两组数值一致。29 次记录中，核对的 193 项与选择目标后保持一致。未证实专用 TF6250 的配置文件、目标归属及首次监听范围，不批准按默认配置启动。
- [x] 补充检查 · 使用独立模拟工程按阶段回放上面试验里的五组六变量，测试前将设备改为本地模拟器，禁用设备通信。温度达到 90 ℃ 后约 3.39 秒观察到一次高温报警。人为标为无效时报警保持，五个数值框失效，开关和趋势显示未知。恢复到 78 ℃ 后原报警返回且待确认。历史弹窗及导出保留人为插入的空值和 bad。该时间是压缩回放时测得的，不能代表实际 TF6250 的故障、报警和恢复时间。
- [x] 用户完成试用后，主线程核对授权页。TC1200 与 TF6250 均为有效试用。工程窗口、工程文件和专用实例的实际目标一致。两实例仍为配置模式。专用实例未配置物理设备、远程路由或自动启动的 Modbus 服务。
- [x] **默认目标复核。** 见[授权后复查](research/twincat-env.md#7-用户完成试用授权后的复查)。DefaultTransportAmsNetId 在上次选择专用目标时变化。新工程的实际目标由 XAE、本机 ADS 和默认服务自身的标识交叉核实。该字段仍指向前次试验实例，未猜测或手写历史值。2026-12-15 06:25 UTC，默认环境的 10 份配置文件均与第二轮试验前的备份一致。
- [x] 2026-12-15 用户确认没有生产工程，允许按建议使用本机默认 TwinCAT。主线程在配置模式核对 EmptyProject、原试验程序自动启动已关闭。10 个配置文件已逐项备份、校验，另保存厂商示例。备份时没有发现生效的通信 XML。备份不含许可、密钥和事件库。
- [x] WP-7B3 · L4，Codex gpt-6.3-astra max（已由 `WP-7B3-Close` 补齐实测、去标识化导出与环境还原）。仅限本机默认实例、倍福官方配置工具和本次六变量测试工程副本。核准默认目标与许可，配置专用回环端点、只读试验映射，识别真实站号与顺序。可按需停启本机 TwinCAT。实测后仅允许向 `tools/twincat-readonly/verified/` 写入去标识化的配置、变量定义与说明。若出现 UAC 或需本人输入图形码，保持可交接的状态交由用户本人完成。不涉及现场设备、控制写入、外部监听或邮件发送。
- [x] WP-7B3 初检。已正常关闭前次专用试验实例及其工程窗口。新的本机工程副本只有一个 PLC，未配置外部设备。六变量源码一致，XAE Release x64 编译完成，BuildState 3、LastBuildInfo 0。主线程复核工程目标，默认启动工程仍为 EmptyProject，自动启动关闭，系统处于配置模式，TF6250 无监听。06:22 和 06:25 UTC 的本机 GetLicensesCommand 查询均成功，当时有效许可列表为空。
- [x] 用户确认已在本机默认目标完成授权。2026-12-15 06:26:43 UTC，主线程复查同一目标的 GetLicensesCommand 返回 TC1200、TF6250 均为 Demo、valid=true，结束时间均为 2026-12-23 00:00 UTC。再次核对了默认目标、测试工程、配置模式和 10 份备份。许可核验通过，尚不能据此认定上位机已读到 PLC 数据。
- [x] WP-7B3 续测准备。已保存并退出本轮 XAE 试验窗口，已打开官方配置器。主线程复核候选 XML 与项目原生变量声明和点表。开关量占一个输入位，五个数值占八个输入寄存器，未配置任何输出或现场设备。06:32 UTC 记录中，配置器未导出或导入配置，默认工程保持空白，服务未监听。试验配置尚需经官方工具导入和回读。人工或自动操作均须先导出原配置。未把候选地址记为实测结果。
- [x] 配置器问题核查与绕行方案闭环：用户授权使用 Windows 界面自动化，两次停机均报 `0x98110745` 超时但系统实际停机；改用倍福 TF6250 4026 UMRT 默认 `0x8000` 只读数组映射（`GVL.mb_Input_Coils` / `GVL.mb_Input_Registers`）完成实测，并在测试结束后恢复默认空工程配置模式与暂停 `tf6250-modbus-tcp.xml.HMI-P7B3-paused` 保持 `502` 关闭。
- [x] 2026-12-15 主线程在两份空白试验副本中分别导入原生 XML、TcGVL。用正式点表窗口按编号补充初始质量、单位、温度高限、历史周期等设置。导入定义及追加设置分别确认保存，重导均为 6 项无变化。两份最终点表 SHA-256 均为 `FC0111E42B698C9339C5765952A528F5C0D9BE9524F45D47A2A815776D9F74F4`。把实际保存的点表用于总览副本，三份副本的 CLI 均为 0 错误、0 警告。两种窗口尺寸和两套主题中，五个数值、开关和曲线均显示失效，设备无读取尝试，无报警。未填写通信地址，尚不计入 A3–A5。
- [x] **WP-7B3 完整收口复测与默认环境安全还原（2026-12-15 `WP-7B3-Close`，Codex `gpt-6.3-astra` max）**：
      - 停掉结束观察的 `5195` 服务（PID 27928）；保护 `5187`/`5188`/`5189` 与已切换至外部正式工程的 `TcXaeShell`（PID 37992）未关停。
      - 在沙盒使用本地只读转发器全程抓包，完成 `A2`（正式 UI 导入 XML -> 保存/启用前 0 请求 -> 补 `spaced.csv` 保存 -> 重导 TcGVL 0 变化）、`A3`（四阶段六变量 + 间隔与连续 `32788..32795` 单条 `FC04 q=8` + 未映射保持寄存器 `32768` 返回 `83 04` 判 `bad` + 明亮 `1440×900`/暗色 `1100×800` 正式画面截图）、`A4`（全时段共 **1389** 请求 / **1388** 响应全部为读取、**0 写功能码**；四角色拒写命中 `403 FORBIDDEN`、`400 READ_ONLY`、`503 DRIVER_UNAVAILABLE` 并匹配 SQLite 审计）。
      - `A5` 明确区分两种停机实测结果：① **TwinCAT 切回配置模式（系统状态 `15`）**：TF6250 异常 `04` 与断连，六项立即转 `bad`，高温报警保持不误清，约 `61.181 s` 后自动恢复且历史弹窗/CSV 导出保留断线缺口（通过）；② **仅停止 PLC 851（`AdsState=6`）而保留系统与 TF6250 运行**：**发现重要厂商局限——约 `28.182 s` 内 `56` 次读取均仍返回 `90 ℃` 冻结旧值且上位机保持 `good` 并记入 `5` 条历史采样**（严格未改采集源码掩盖，已记入实测限制供后续决策与 Phase 8/10 治本）。
      - 核查防火墙与监听：实测本机 `Public` 配置存在 `FMNetServerTCP` 入站允许 TCP `502` 规则，启动期间 TF6250 实际监听 `0.0.0.0:502`（未改动系统防火墙）。
      - 默认环境 `UmRT_Default` 已完整还原：系统恢复配置模式 `15`、`EmptyProject`、`CurrentConfig.xml`（`870BDC623DE194FF4D30DB759DE3BC380174908A3A0D42E2E809B613604F61AD`）与 `TcRegistry.xml` 回到备份哈希，清理 `Port_851.autostart` 与 14 个 `TrialPLC` 启动文件，暂停 `tf6250-modbus-tcp.xml.HMI-P7B3-paused` 并关闭 `TcModbusSrv`；`502`、`5195`、`5196`、`15173` 均已关闭，原工程 129 文件与历史样本 307 文件哈希一致。
      - 已向 `tools/twincat-readonly/verified/` 输出去标识化可复用样本、CSV、PLC 原生件、`project-check.json` 与 `README.md`（仅此 8 个新增仓库文件）。
- [~] G-P7-2（原第二批直出分支）· 已由用户拍板采纳方案二转入第三批处置与终审（见下文 `WP-7-Fix-Backend` ～ `G-P7-2 终审 Gate`）。

## 第三批 · 按实际问题处理（方案二：Modbus PLC 心跳看门狗）和整理结论

- [x] 已应用户授权清理遗留的三处旧网页（`5187`/`5188`/`5189` 进程及对应 `15020`/`15021` 模拟源）。
- [x] **WP-7-Fix-Backend · L3，Codex `gpt-6.3-astra` high**（`schemas/tags.schema.json`, `backend/`）：已实现 `device.modbus.heartbeat`（`tagId`, `timeoutMs`）契约、校验（`HMI006`/`HMI011`/`HMI008`）、`ModbusPoller` 整轮读取统一防假死看门狗与 `stale` 状态上报；新增 18 项心跳单测及后端 437/437 全绿。
- [x] **WP-7-Fix-Frontend · L2，DSH**（`frontend/src/`）：已实现设备表单心跳配置、本地校验与 `'stale'`（`PLC 心跳停滞`）徽章展示；`src/tags` 229 项单测、`tsc`、`vite build` 与 32 控件清单校验全绿。
- [x] **Gate `G-P7-Fix1-R4` · L3，独立只读 Codex `gpt-6.3-astra` high**：首行 **`APPROVE`**！P1-01/P1-02/P2-01/P2-02/P2-03 全部闭环验证通过，后端 `454/454`、前端 `73` 文件 `1,066/1,066` 及全套构建/Schema/CLI 门禁全绿。
- [x] **WP-7-Fix-Live · L4，`antigravity_4 / gemini-4-neon` xhigh**（`antigravity_3` 限额后按多号轮换改派 `antigravity_4`）：已完成带 7 号心跳信号 `HmiTrial.Heartbeat`（10 ms 递增 `UINT`，分别映射至间隔 `32782` 与连续 `32788..32796` `FC04 q=9`）的双形态 `TrialPLC` 实测。实测 `Only PLC Stop (AdsState=6)` 在 `+3359 ms` 自动触发 `HMI_MODBUS_PLC_STALE`、`stale` 徽章与 7 信号 `null/bad`（进入 `stale` 后的停滞期 **0 条** `90 ℃ good` 误采样落库，停机全长 `14.706 s` 内高温报警保持 `active_unack`）；恢复 PLC 后 `+781 ms` 自动重连并保留 `12.101 s` 历史缺口，全时段 **194** 条请求 / **194** 条响应全部为只读（`FC02: 67`、`FC04: 127`，**0 写功能码**）。已更新 `tools/twincat-readonly/verified/`（8 份去标识化样本与 `project-check.json`）并完整还原 `UmRT_Default`（系统 `15`、`EmptyProject`、`CurrentConfig.xml`/`TcRegistry.xml` 回到备份哈希、`502`/`5198`/`15175` 关闭，未干扰 `TcXaeShell` PID `37992`）。
- [x] **WP-7-Docs-Final · L1，DSH** & **G-P7-2 终审 Gate · L4（`antigravity / gemini-4-neon` xhigh，`APPROVE`）**：已同步更新 `docs/twincat-readonly.md`（14 条相对链接有效、零敏感信息）并微调 `P2-1`/`P2-2` 摘要精确表述；`G-P7-2` 在隔离 `$qa` 完成 11 项全量门禁与双套实测/现时状态核查后首行给出 `APPROVE`（0 项 P0/P1）。即将按用户确认执行分批提交与 `task.py archive`。

## 执行检查

从仓库根目录运行。每条检查退出码。构建及测试使用独立临时根 `$qa`，内含 schemas、skills、docs 和示例工程副本。真实试验使用独立数据库、AI 设置路径、工程和本机端口。核对实际加载的前端与服务文件。已有三处预览不可用于改写测试。

```powershell
py -3 -B ./.trellis/scripts/task.py validate .trellis/tasks/12-14-phase7-twincat-tf6250
git diff --check HEAD
node frontend/scripts/gen-widget-ref.mjs --check
pnpm --dir frontend exec tsc --noEmit
pnpm --dir frontend exec vitest run --configLoader runner --no-cache --maxWorkers=2 src/tags src/services src/widgets/trend-sparkline
pnpm --dir frontend exec vite build --outDir "$qa/wwwroot"
dotnet build backend/HmiPlatform.sln -c Release --artifacts-path "$qa/out" --nologo
$env:HMI_TEST_CLI_DLL = (Resolve-Path -LiteralPath "$qa/out/bin/Hmi.Cli/release/hmi.dll").Path
dotnet $env:HMI_TEST_CLI_DLL check "$qa/project" --manifests "$qa/schemas/widget-manifests.bundle.json"
Push-Location $qa
dotnet test out/bin/Hmi.Core.Tests/release/Hmi.Core.Tests.dll --nologo --filter 'FullyQualifiedName~Modbus|FullyQualifiedName~TwinCat|FullyQualifiedName~TelemetryRuntimeTests'
Pop-Location
```

若改动产品则再跑完整前后端测试。执行失败时只停止自己创建的进程，保留失败证据。禁止覆盖、还原或暂存用户原件、历史目录、设计预览及上一阶段的协作规则变更。
