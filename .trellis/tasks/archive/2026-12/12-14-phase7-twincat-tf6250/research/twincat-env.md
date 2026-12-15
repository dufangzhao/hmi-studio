# 本机 TwinCAT 4026 与 TF6250 环境核查（2026-12-14）

> 2026-12-15 追加说明。用户确认本机没有生产工程，允许使用默认 TwinCAT。早期仅使用专用实例的限制已取消。第二轮试验以 [最新设计](../design.md) 和 WP-7B3 为准。试验前已核实默认空工程，并备份了 10 份本机配置文件。

> 第 1–4 节是安装前核查。第 5 节记录用户确认后实际执行的安装与核验。三处原有预览保持运行。

## 1. 已安装组件与运行态

- **TwinCAT 工程与运行环境**：`TwinCAT.Standard.XAE 4026.27.0`、`TwinCAT.Standard.XAR 4026.27.0`、`TwinCAT.XAE.PLC.TcXaeShell64 7.1.3`、`TwinCAT.XAR.UserModeRuntime 1.27.1`。
- **虚拟化安全状态**：本机已开启 Windows VBS（`VirtualizationBasedSecurityStatus = 2`）。在 VBS 开启状态下，优先使用 **TwinCAT 3 Usermode Runtime（UMRT）** 可避免内核实时驱动与 Hyper-V/VBS 冲突，也无需修改系统引导或重启操作系统。
- **当前运行服务与进程**。Windows 服务记录显示，`TcSysSrv` 以 `TcSystemServiceUm.exe` 运行，实际配置和工作目录指向 `UmRT_Default`。现场核查时进程号 3520，服务正在运行。服务启动不等于 PLC 程序正在运行。
- **现有运行情况**。使用已安装的倍福本地 ADS 库，仅对本机调用状态读取。系统服务返回 15，按本机 `TcAdsDef.h` 为配置模式。第一个 PLC 运行实例未返回有效状态（返回码 6）。未对外部目标进行查询。参见倍福[本机服务编号](https://infosys.beckhoff.com/content/1033/tc3_ads_intro/116159883.html)。
- **启动工程**。默认实例 Boot 下只有 `CurrentConfig.xml` 和 `LoggedEvents.db`。默认启动配置与 `UmRT_Template` 中原始文件的 SHA-256 同为 `870BDC623DE194FF4D30DB759DE3BC380174908A3A0D42E2E809B613604F61AD`。这些证据仅说明检查时没有发现运行中的用户控制工程。安装前须再核实。
- **隔离方式**。可以使用独立名称、配置目录和 AmsNetId 建立本地测试实例。倍福[多实例说明](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11666126859.html)指出包管理器会同步更新模板及默认目录，还需避免多实例占用同一端口。独立工程不能消除机器级安装影响。
- **端口检查**：本机 TCP `502` 空闲；既有预览端口 `5187`、`5188`、`5189` 及模拟设备端口 `15020`、`15021` 正常监听，需持续保留。

## 2. TcPkg 源与 TF6250 安装核查

- **包管理器**：`C:\Program Files\Beckhoff\TcPkg\TcPkg.exe`（TcPkg 2.6.24），已认证接入 `Beckhoff Stable Feed`。
- **源内相关包**：
  - `TF6250.ModbusTCP.XAR 2.0.28`（依赖 `TwinCAT.XAR.ModbusTcpServer 2.0.28` + `TwinCAT.XAR.ModbusTcpServer.UM 2.0.28`）
  - `TF6250.ModbusTCP.XAE 3.5.1`（依赖 `TwinCAT.XAE.PLC.Lib.Tc2_ModbusSrv 3.5.1`，含 PLC 客户端/服务端功能块库；若仅将 TwinCAT 作为 Modbus TCP 服务端供 HMI 读取，XAR 侧包即可提供服务端）
- **Dry-Run 实测**（`TcPkg install TF6250.ModbusTCP.XAR --dry-run -y`）：
  - 计划安装顺序：`TwinCAT.XAR.ModbusTcpServer 2.0.28` → `TwinCAT.XAR.ModbusTcpServer.UM 2.0.28` → `TF6250.ModbusTCP.XAR 2.0.28`。
  - 包标签含 `UM` 与 `SystemServiceRestart`。安装可能引起 `TcSysSrv` 重启。未执行安装，不能先行认定无中断或确定无需重启。
  - **权限要求**：当前终端为非管理员身份（`IsAdmin=False`），TcPkg 明确提示 `Administrator privileges are required to install ...`，安装时需用户通过管理员权限终端或确认 UAC 提权弹窗执行。

## 3. 官方包核对

`TcPkg install TF6250.ModbusTCP.XAR --dry-run -y` 返回 740。管理员权限不足，未执行安装。使用 TcPkg 从 Beckhoff Stable Feed 下载上述三份 2.0.28 软件包到系统临时目录。对每份运行 `TcPkg verify`，完整性和倍福签名均通过。详见[官方安装说明](https://infosys.beckhoff.com/content/1033/tf6250_tc3_modbus_tcp/21674081547.html)。

| 软件包 | SHA-256 |
|---|---|
| TF6250.ModbusTCP.XAR | `877dd397c6b4b297fe32563e963939f0083fd393f139947fb23c1bde98794b99` |
| TwinCAT.XAR.ModbusTcpServer | `5f57e839fb09f6314399c42e4c54f40983225e1cf5f42fbdad367567b9d49685` |
| TwinCAT.XAR.ModbusTcpServer.UM | `dc8b9ab0e884ee94f5bc0130cafe7a0bdf9f14efe50d100a0ac5dd5239ba3b85` |

以只读方式查看安装包的 Directory、File、Component 和 Wix4XmlFile 表。服务器包包含程序、配置工具和 `TcModbusSrv.xml.sample`。UM 包会向 `UmRT_Template` 和 `UmRT_Default` 下的 `3.1/Target/StartManConfig/` 分别添加 `tf6250-modbus-tcp.xml`，并填入服务程序路径。它是启动配置，和定义设备通信地址的 `TcModbusSrv.xml` 作用不同。安装前未发现这两处启动文件。不得自行手改默认工程或复制二进制绕过安装、权限和授权检查。

## 4. 许可与配置文件机制

- **运行许可**。先核对所选独立实例的实际许可。基础用户态运行方式不免除 PLC 和其他功能的许可要求。仅在产品支持且确有需要时采用官方 7 天试用。参见[运行许可说明](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319883275.html)。
- **人工边界**。[官方试用流程](https://infosys.beckhoff.com/content/1033/tc3_licensing/3510308491.html)若出现图形安全码，由用户本人在官方窗口输入。不得代填、保留安全码或自动购买许可。
- **配置文件**：`TcModbusSrv.xml` 控制监听 IP、端口（默认 502）与 Modbus 区域到 PLC 变量的映射（默认将 `0x8000–0x80FF` 映射到 `GVL.mb_Input_Coils` / `mb_Output_Coils` / `mb_Input_Registers` / `mb_Output_Registers`，也可自定义 `<VarName>` 映射）。修改配置后需重启对应运行态或 Modbus 服务生效。
- **字节序注意**：TwinCAT 运行在 x86/x64 小端平台，Modbus 寄存器为 16 位 `WORD`；`REAL`/`UDINT`/`DINT` 跨两个寄存器时，线上实际排列（`ABCD`/`BADC`/`CDAB`/`DCBA`）取决于 PLC 侧映射方式与 TF6250 服务端行为，须以实测已知非对称数值对照确认，不可凭空假设。

## 5. 实际安装与验后核对

用户于 2026-12-14 确认先检查没有运行中的控制任务，再通过 Windows 管理员提示安装。执行前两次调用本机 ADS 状态读取。系统服务均为 15（配置模式），第一 PLC 实例返回 6。唯一用户态运行进程归默认服务所有。启动文件与出厂模板一致。未发现其他工程软件窗口、控制工程或已占用的 502 端口。

通过 Windows 管理员提示启动发布者为 Beckhoff Automation 的 TcPkg 2.6.24，指定 Beckhoff Stable Feed 和 `TF6250.ModbusTCP.XAR=2.0.28`。进程退出 0，厂商日志记录三项成功。已装包数量由 102 增至 105，差异只有本文件第 3 节列出的三项。未加装工程侧功能库。未重启电脑、未购买或激活许可。

安装后默认环境和模板分别新增 `Target/StartManConfig/tf6250-modbus-tcp.xml`。两份内容一致，均指向厂商服务程序。默认服务在检查前后进程号相同。安装后服务启动了 `TcModbusSrv.exe`，其签名有效。检查时该进程没有 TCP 监听，系统服务仍处于配置模式。未将服务进程出现当成 Modbus 通信成功。

默认启动配置、TcRegistry.xml、StaticRoutes.xml、模板启动文件以及用户主接线图、点表哈希均未变化。原预览 5187、5188、5189 返回 HTTP 200。前两处仍为 210 条信号，后一处模拟设备的 7 项读数有效。

安装目录中查到的 `TcModbusSrv.xml.sample` 哈希为 `3DF10080616E379C00A4463C58C8D46D0FAEB1D720BA5C1BAE853BD346E0699C`。它是示例，IpAddr 为空，无法据此断言服务只面向本机。必须在独立测试环境核准实际使用的配置、地址和服务归属，才能开始读取。

## 6. 选择工程目标后的核对

2026-12-14 续测时，默认启动工程保持原样。新用户态实例来自单独的模板副本，未包含外部输入输出、控制程序或用于自动启动 Modbus 服务的配置。默认实例和测试实例的进程、工作目录和运行标识各不相同。两者系统状态均为配置模式，专用实例没有网络监听。

独立工程软件调用 [SetTargetNetId](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21841774603.html) 时，默认环境的 `TcRegistry.xml` 在目标选择前后检查之间发生变化。它的 `DefaultTransportAmsNetId` 现为测试标识。默认环境自身的 `AmsNetId` 与测试标识不同。193 项核对记录中只有这个文件的摘要不同。默认启动文件、静态路由、启动配置、用户工程及原离线工程核对无变化。

| 文件检查 | SHA-256 |
|---|---|
| 选择前，和安装前记录一致 | `6927ABB6E5F3F0D55317FE52D87C740BACF5DEDB07988A66F7277A6DCB008ECF` |
| 选择后，主线程复核时一致 | `C12E38CFD423A932A67E3B90D8272172C4C22264F073C1A0FA33EBDE11488AD4` |

之前保存的是摘要。限定范围内未找到对应的原文件，无法确定原目标值或断言该文件内只有一项变化。厂商目标选择说明未解释该字段的全局影响。没有手动写入默认文件，也没有尝试通过切换其他目标恢复它。恢复必须有可靠的原值或厂商支持的明确步骤，并核实操作范围。

主线程只读复核了已打开的工程目标、独立实例及所选授权页。TC1200 与 TF6250 尚需许可。按[试用授权说明](https://infosys.beckhoff.com/content/1033/tc3_licensing/3510308491.html)由用户在目标一致时自行输入官方窗口的图形码。授权状态、工程激活、PLC 运行和真实读数均需分别核实。不得收集、截图或转发图形码。

## 7. 用户完成试用授权后的复查

2026-12-14 用户在官方窗口完成试用操作。主线程重新读取原工程窗口中的产品状态。TC1200 和 TF6250 均显示有效的试用版授权。专用工程保存的目标标识、工程软件当前选择的目标、独立进程的参数、控制台标识、运行配置和本机 ADS 状态相互吻合。两份启动工程均为 EmptyProject。测试工程没有物理设备映射，测试实例没有远程路由、额外服务启动项或网络监听。系统默认实例仍为配置模式。

对照上次选择目标后的 193 项记录，授权后没有新增差异。对照最初记录，仍只有默认环境的 TcRegistry.xml 摘要不同。当前 DefaultTransportAmsNetId 与测试标识相同，但本机路由器自身标识仍与默认实例的 AmsNetId 一致，并且不同于测试实例。[倍福用户态实例说明](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/16309329035.html)说明不同实例有各自的路由器和标识。以上证据足以区分本次两个运行实例，不能据此断言该字段对其他程序没有影响。

第一轮试验当时只获准使用已核实的专用实例。专用试验结束后已正常退出。默认目标记录的原始值仍未查明，不能将其记为已恢复。

## 8. 本机默认环境的第二次试用授权

2026-12-15，用户确认本机没有生产工程，允许使用本机默认环境。默认系统由 TcSysSrv 管理。核对 Windows 服务、ADS 本机标识和 XAE 工程目标后，确认三者指向同一本机实例。默认启动工程为空，PLC 自动启动关闭。此前选择专用实例留下的 DefaultTransportAmsNetId 字段与实际试验目标不同。未手工更改该字段。

用户在默认目标完成试用授权后，06:26:43 UTC 的倍福系统服务查询返回 TC1200 与 TF6250 两项试用均有效，结束时间均为 2026-12-23 00:00 UTC。此时服务处于配置模式。备份中的 10 个配置文件逐一核对相同。许可核对和只读通信分别验收。

## 9. Windows 配置器停机超时与现场恢复

2026-12-15，用户同意用 Windows 界面自动化操作倍福配置器和所属文件窗口，管理员提示由用户处理。厂商[配置器说明](https://infosys.beckhoff.com/content/1033/tf6250_tc3_modbus_tcp/192744971.html)指出工具会停止 TwinCAT。[错误码说明](https://infosys.beckhoff.com/content/1033/tcadscommon/374277003.html)将 0x98110745 定义为同步请求超时。结合 Windows 的 TcSysSrv 日志和实际查询，必须区分操作是否完成和配置器是否收到回复。

| 本机事件，时间为 UTC | 实际观察 |
|---|---|
| 06:42:18–06:42:33 | 读取配置时出现停机确认。确认后配置器报告 0x98110745。系统服务记录 Modbus 进程退出，随后记录停机完成。Windows 服务仍运行，系统状态请求返回 18。没有取得配置文件。 |
| 06:53:27 | 按倍福[启动目录说明](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/16309326731.html)，先将本次安装新增的 TF6250 启动文件暂存到上一级目录。只重启 Windows 的 TcSysSrv 服务，系统返回配置模式 15。配置器未取得可导出的原配置。 |
| 06:57:06 | 在不启动 Modbus 进程的情况下，导出原配置时出现相同停机提示和超时。Windows 仍记录停机完成。暂不能把超时归因于 Modbus 进程、许可或项目内容。 |
| 06:59–07:01 | 完全停止 Windows 的 TcSysSrv，并重开配置器。读取仍显示空白，导出仍未出现保存框。没有导入试验文件。07:01:14 启动 TcSysSrv 后，日志和 ADS 均确认配置模式 15。PLC 端口返回 6，尚未运行试验程序。 |

**本次尚未恢复的变动**。在默认实例的 `3.1/Target/` 内，原 `StartManConfig/tf6250-modbus-tcp.xml` 暂存为 `tf6250-modbus-tcp.xml.HMI-P7B3-paused`。启动文件的 SHA-256 为 `E95CD41E925E74BE5039AA1C09A02ADE1AE3391FAF3124003BC5D856B2D6B4A5`。此文件只控制伴随进程启动。它不包含六变量通信配置。还原前应核对文件摘要和原路径是否为空，并先明确启动时的监听范围。不得覆盖新配置。按暂存位置核对后十个文件的内容均未改变。未改动模板、许可、注册表、防火墙或用户原工程。

## 10. 用 30 秒等待时间单独核实停机

本机未找到 TcXaeMgmt 的 Set-AdsState 命令。2026-12-15 通过已安装的倍福 [ADS 接口](https://infosys.beckhoff.com/content/1033/tcadsdll2/12444757771.html)进行一次本机系统停机对照试验。运行前逐一核对了默认实例、空白工程、启动文件、未运行 PLC 和未监听 Modbus 端口。仅为本次 ADS 客户端设定 30 秒等待。没有更改 Windows 或配置器的等待设置。

| 时间，UTC | 记录 |
|---|---|
| 07:11:09.700 | 系统处于配置模式 15。仅向本机系统服务请求停止 TwinCAT。 |
| 07:11:24.644 | Windows 的 TcSysSrv 记录停机完成。比请求开始晚约 14.9 秒。 |
| 07:11:39.704 | 本次调用返回 1861，和配置器的 0x98110745 同为同步等待超时。重新打开客户端后，系统状态读取返回 18，没有取得状态值。 |
| 07:12:13.130 | 仅重启 TcSysSrv，Windows 事件和 ADS 均确认系统已恢复配置模式 15。默认工程仍为空。未启动 PLC，502 和 15170 未监听。 |

查阅[错误码表](https://infosys.beckhoff.com/content/1033/tf6250_tc3_modbus_tcp/374277003.html)时要区分接口返回码和状态值。18 在此次记录中表示 ADS 通信端口停用。没有证据据此断言版本不兼容。等待超过实际停机时间仍然超时，继续重复停机没有已知收益。仍缺少当前 Windows 用户态版本首次初始化和回读通信配置的可靠方法。
