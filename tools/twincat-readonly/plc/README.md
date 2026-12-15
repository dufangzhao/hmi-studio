# HmiTrial 离线试验

上位机点表窗口可用自动编码导入 [HmiTrial.xml](HmiTrial.xml) 或 [HmiTrial.TcGVL](HmiTrial.TcGVL)。两份文件来自同一张变量表。文件只提供六个变量的定义和初值。通信地址、站号和字节顺序需要另行实测。

## 预期变化

[MAIN.TcPOU](MAIN.TcPOU) 用标准定时器循环产生以下数值。每个阶段约 20 秒。后两段只有温度改变，便于检查高温报警和恢复。

| 计时器 t（秒） | Run | SignedValue | Speed | NetCount | Count | Temp（℃） |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 0 ≤ t < 20 | FALSE | -1234 | 1500 | -1234567 | 305419896 | 25.0 |
| 20 ≤ t < 40 | TRUE | 2345 | 40001 | 7654321 | 2309737967 | 37.5 |
| 40 ≤ t < 60 | TRUE | 2345 | 40001 | 7654321 | 2309737967 | 90.0 |
| 60 ≤ t ≤ 80 | TRUE | 2345 | 40001 | 7654321 | 2309737967 | 78.0 |

变量完整编号以 `HmiTrial.` 开头。`MAIN.cycleTimer` 在计满 80 秒后的下一次扫描复位。程序重新初始化时从 25.0 ℃ 开始。检查 90.0 ℃ 降至 78.0 ℃ 时，请观察同一轮连续变化。

## 从空白工程重建

1. 在独立临时目录用 TwinCAT XAE 新建 `TwinCAT Project`。用 `Standard PLC Template` 添加 `TrialPLC`。保留模板中调用 `MAIN` 的 `PlcTask`。
2. 在 `GVLs` 下新建 `HmiTrial`。用 `HmiTrial.TcGVL` 中的 `Declaration` 文本替换默认声明。
3. 分别用 `MAIN.TcPOU` 中的 `Declaration` 和 `Implementation/ST` 文本替换模板 `MAIN` 的声明和程序体。只复制各段 `CDATA` 内的文字。
4. 保存并生成解决方案。选择 `GVLs.HmiTrial` 单独导出 PLCopen XML。原生变量表在 PLC 工程的 `GVLs/HmiTrial.TcGVL`。重建时对象编号和时间戳会变化。

本次使用 TwinCAT XAE 3.1.4026.27、TcXaeShell 17.0 和 Release / TwinCAT OS (x64)。离线编译结果为 0 个错误、0 个警告。未激活配置，未下载或运行程序。表中数值仅用于后续核对。
