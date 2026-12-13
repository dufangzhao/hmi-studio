# 点表文件和通信地址调研 · 2026-12-13

## 1. 先看哪些数据可以相信

用户确认了点表管理、Excel 和 CSV 导入方案，并委托按调研结果推荐常见格式与技术选择。用户暂时缺少项目资料。本阶段用自带模拟数据验证文件、画面和配置，不把示例地址当成现场依据。

- 对四个只读历史文件的内存副本用 xlrd 检查。G2T.xls 是空表，In2T.xls、Out2T.xls、Uut2T.xls 各有 5、12、15 行，均为两列档位文字和数值对照。没有完整的信号编号、类型、设备和地址。导入时缺少必要列要提示，不能将“断开”自动变成开关信号。
- 当前 210 个信号都属于 sim-1。13 个没有配置地址，187 个布尔值预留 DBX，10 个浮点量预留 DBW。部分浮点量的 Modbus 地址逐个寄存器递增。画面显示的工程量可以为小数，设备里可能是整数经比例换算，也可能是两寄存器浮点数。现有数据无法证明编码，保留原值，提示待现场核实，不能自行把 DBW 改成 DBD、批量改偏移或启用通信。
- 用 T02.Temp1 进行部分更新验收。这个点已有摄氏度单位、温度报警和按变化采样的历史设置。仅改名称不应影响这些配置。

## 2. 文件约定

| 场景 | 依据与推荐 |
| --- | --- |
| 团队标准表 | 中文表头，信号编号、信号名称、设备编号、数据类型、读写权限五列可建立模拟信号。单位、分组、格式、地址、报警、历史等可选。新增不猜测写权限。重复导入相同表预览为未变化。 |
| 西门子导出 | [STEP 7 的 .xlsx 导出格式](https://docs.tia.siemens.cloud/r/en-us/v21/declaring-plc-tags/editing-plc-tag-tables/exporting-and-importing-plc-tags/format-of-the-export-file-.xlsx) 给出 PLCTags 数据页和 TagTableProperties 属性页。优先识别数据页与英文表头。Name 可建议为编号，Comment 用于名称，Path 用于分组，Data Type 对应类型，Logical Address 对应 S7 地址。预览供用户改列。缺设备或权限时可明确统一指定，不能把软件中的可写标志直接当作 HMI 的写许可。 |
| 中文 CSV | 按 [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180) 处理双引号、逗号和单元格内换行。导出带 UTF-8 BOM，[微软说明](https://support.microsoft.com/en-gb/excel/opening-csv-utf-8-files-correctly-in-excel) 指出这能帮助 Excel 正确识别 UTF-8。读取时支持 UTF-8 和常用的 GB18030/GBK。错误编码不应静默替换成乱码。 |
| 编号与精度 | [微软说明](https://support.microsoft.com/en-us/excel/keeping-leading-zeros-and-large-numbers) 解释表格软件可能去掉前导零。把编号和地址列按文本处理，保留 001 和 1 的差异。数字单元格有风险时提示核对，不能凭空补回已经丢失的位。 |
| 离线解析 | 采用 [ExcelDataReader 的流式接口](https://github.com/ExcelDataReader/ExcelDataReader)，优先 [NuGet 3.9.0](https://www.nuget.org/packages/ExcelDataReader/3.9.0)。仅本地处理值，不执行公式、宏或外部数据连接，不依赖安装 Office。测试旧 XLS、XLSX 及分隔文件。 |

## 3. 地址和设备通信

[Modbus 规范 §6.3](https://www.modbus.org/docs/Modbus_Application_Protocol_V1_1b3.pdf#page=15) 规定读保持寄存器请求中的起始地址从 0 起。[施耐德的示例](https://www.se.com/us/en/faqs/FA168406/) 将 40001 对应到保持寄存器偏移 0。**只在明确采用这种编号规则时才转换**。在表格中分开显示区域和从 0 开始的偏移。其他手册可能已经给了偏移，或在区域内从 1 起编号。不能把普通数字列一律减一或一律减 40001。导入预览显示原文、解释规则与结果。保留字节序、比例和偏置。仅改单位不会自动换算。后续真实设备选择字节顺序需对照手册和已知读数验证。

[西门子绝对寻址说明](https://docs.tia.siemens.cloud/r/simatic_s7_1200_g2_manual_collection_enus_20/plc-concepts-configuration-and-programming/program-structure/data-storage-memory-areas-i/o-and-addressing/using-absolute-addressing-to-access-cpu-data) 区分位、字节、字和双字地址。[标准和优化数据块说明](https://docs.tia.siemens.cloud/r/en-us/v20/programming-basics/blocks-in-the-user-program/blocks-with-optimized-access/basics-of-block-access) 指出优化块不提供固定绝对地址。地址字段支持按原字符串展示。对可识别的格式检查数字和位索引。未知的符号寻址、缺少实际编码等情况应提示核实，不推算设备地址。不得更改 PLC 设置。

## 4. 下一步通信建议

完成点表验收后优先用本机 Modbus TCP 测试从站验证只读采集，核对一个开关和一个带单位读数，然后验证断开、恢复、历史和报警。西门子 S7 接入先确认设备系列、访问方式和数据块声明。Modbus RTU 再核对串口、站号和校验参数。真实写控制需专门验收，不在点表页面触发。
