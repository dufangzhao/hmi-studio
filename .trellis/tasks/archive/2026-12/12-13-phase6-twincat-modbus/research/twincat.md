# 本机 TwinCAT 文件互通验证

## 验证对象与证据

2026-12-13 在用户许可下，使用独立临时目录和新建的 XAE Shell 实例。`TcPkg list --installed` 返回 102 个软件包，含 TwinCAT.Standard.XAE 与 TwinCAT.Standard.XAR 4026.27.0、TwinCAT.XAE.PLC.TcXaeShell64 7.1.3。未发现 TF6250 或 TF6255。工程软件与运行组件已安装，不等于 PLC 提供 Modbus 服务。

- 在独立的 SourcePLC 创建 BCDEMO 全局变量表。通过 [TwinCAT Automation Interface](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/242870539.html) 执行导出，在 ReadbackPLC 导入再导出。四个名称、类型、初始值和中文注释逐项一致。
- 用临时转换程序读取导出文件，把四个变量转为第五阶段 CSV。用独立的模拟工程、HMI.Server、SQLite 和 Chromium，从点表窗口导入，210 条变为 214 条。第一次无通信地址。第二次由第五阶段模拟样表按编号补充地址。重新打开，原样表预览为 4 条无变化，原 210 条和画面均未修改。CLI 为 0 错误、0 警告。
- 从实际 HMI 界面导出 CSV，提取四个 BCDEMO 变量。临时程序只生成变量定义，在第三个空白工程 FromHMI 导入并重新导出。名称、类型、初始值和生成的中文注释一致。导入的全局变量表可能出现在工程根下，不能假设总在 GVLs 文件夹内。
- 未在产品里实现这些转换。当前 HMI 保持第五阶段状态。未激活工程、修改运行配置、登录目标控制器、写入现场设备或访问外部模型。此次成功仅说明四个已测试的简单变量能在文件层面交换。

| 变量 | 源类型 | 用户界面 | 存储类型 | 试验值 |
|---|---|---|---|---|
| BCDEMO.Run | BOOL | bool | bool | false |
| BCDEMO.Temp | REAL | float | float32 | 25.0 |
| BCDEMO.Speed | UINT | uint16 | uint16 | 1500 |
| BCDEMO.Count | UDINT | uint32 | uint32 | 123456 |

## 实际文件

| 证据 | 实际结构和用途 |
|---|---|
| [倍福直接导出的 PLCopen XML](native/TwinCAT-BCDEMO.xml) | 根为 `project`，命名空间 `http://www.plcopen.org/xml/tc6_0200`。本机文件把 `globalVars` 放在根的 `addData/data` 内。该 data 的 name 为 `http://www.3s-software.com/plcopenxml/globalvars`。 |
| [原生全局变量定义](native/BCDEMO.TcGVL) | `TcPlcObject/GVL@Name` 表示变量表名，`Declaration` 中包含属性、VAR_GLOBAL、变量声明、注释与 END_VAR。 |
| [上位机 CSV 经临时程序生成的 XML](native/From-HMI.xml) | 实际导入 XAE 成功的最小样本。只包含声明、初始值和注释，不含控制程序、设备参数、现场地址或 HMI 报警设置。 |

原生 XML 中的 `variable/@name`、`type` 子元素、`initialValue/simpleValue/@value` 和 `documentation/xhtml` 才是本次测试使用的数据。文件中还包含同一段声明的 `InterfaceAsPlainText` 副本，不得计为第二组信号。中文注释中的方括号单位是示例约定，累计件数的“件”来自原有模板。不要把任意方括号文本直接当成设备工程量单位。

## 支持范围与注意事项

倍福提供[工程对象的导出和导入](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2526208651.html)，官方说明该格式只表达 TwinCAT 对象的子集。[导出选项](https://infosys.beckhoff.com/content/1033/tc3_userinterface/2533249163.html)会影响注释和文件夹信息。保留可识别的变量语义，不承诺往返恢复全部工程。用上位机生成的文件只在新建的离线工程中测试，避免覆盖同名变量。使用真实软件回读时先比较声明，再比较重新导出的变量内容。对象 GUID、自动生成的时间和文件夹信息不作为相等条件。

在 Windows 机器上可从 [XAE 项目模板](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/242726411.html)创建独立工程。实测使用 `TcXaeShell.DTE.17.0`、单线程单元和本机 TCatSysManagerLib 3.4。`ITcProjectRoot.NestedProject` 与 `ITcPlcIECProject` 要通过对应的强类型接口访问。测试只关闭自己创建的新实例。产品运行无需安装 TwinCAT。
