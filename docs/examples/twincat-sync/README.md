# TwinCAT 离线变量导入练习样本

本目录是本地测试样本，仅供练习变量导入和同步预览，不能部署，也不代表现场控制器。文件均为合成的练习数据，不是真实 PLC 工程导出。

## 文件说明

- `01-原变量.tmc`：9 个变量，`HmiTrial.Temp`、`Speed`、`SignedValue`、`Count`、`Run`、`NetCount`、`PreciseEnergy`、`Heartbeat`、`StatusText`。
- `02-变量改动.tmc`：10 个变量。相较 01 新增 `RunningTime` 和 `PumpOK`，`Temp` 拟改为 `MotorTemp`，`SignedValue` 缺失，`Speed` 从 `UINT` 改为 `DINT`。
- `03-三相电流.tmc`：含 `Meter.Currents[1..3]` 数组，以及 `Meter.Enable`、`Meter.Flags`。
- `Lab.tpy`：2 项模拟样本：`MAIN.Speed`、`MAIN.Temp`。
- `source/`：选择工程文件夹的样本，包含 `Lab.plcproj`、`Workshop.TcGVL`、`ST_Pump.TcDUT`、`MAIN.TcPOU`，合计 12 个末级成员。

## 重复核对

在仓库根目录运行：

```powershell
py -3 -B docs/examples/twincat-sync/check_examples.py
```
