# 主要现场对象为通过 Modbus 通信的倍福 PLC

用户确认倍福 Modbus 优先，数据类型以常用英文为主。将“用户怎么写”“工程内部怎么存”和“现场具体怎么解码”分开。旧模拟点表不做批量改写。

## 类型

| 输入文件可识别的 TwinCAT 类型 | 点表可见名称 | 存入工程的类型 |
|---|---|---|
| BOOL | bool | bool |
| INT / UINT | int16 / uint16 | int16 / uint16 |
| DINT / UDINT | int32 / uint32 | int32 / uint32 |
| REAL | float | float32 |
| LREAL | double | float64 |
| STRING | string | string |

参考倍福 [整数](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2529399691.html)与[浮点](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2529405067.html)。导入兼容大小写和当前工程的类型名。不能把 INT 当成 32 位。WORD 可能是原始整数、打包位或浮点的一部分，遇到不明确的字段应提示核实。字符串和打包位在实际通信前需要核实长度、编码或位索引。

## 地址与设备

倍福 [TF6250](https://infosys.beckhoff.com/content/1033/tf6250_tc3_modbus_tcp/192708875.html) 同时描述客户端和服务端。默认方案为 HMI 作为客户端主动读取已提供 Modbus TCP 服务的倍福端。现场是否采用此方式尚未确认。串口另见 [TF6255](https://infosys.beckhoff.com/content/1033/tf6255_tc3_modbus_rtu/186519307.html)。本阶段不探测、不连接、不改 PLC。

按[官方默认映射](https://infosys.beckhoff.com/content/1033/tf6250_tc3_modbus_tcp/192746507.html)，四类区域均可能出现 0x8000–0x80FF。Digital inputs 对应 discreteInput，Digital outputs (coils) 对应 coil，Input registers 对应 inputRegister，Output registers 对应 holdingRegister。地址身份包含设备编号、区域和偏移。不能只按偏移查重。依据[配置说明](https://infosys.beckhoff.com/content/1033/tf6250_tc3_modbus_tcp/192744971.html)，映射可自定义，实际配置优先。不能根据变量名、%MW 或其他厂商地址推算。不要在现场未经安排使用可能中断 TwinCAT 的配置工具。

十进制 32768、十六进制 0x8000 和 [16#8000](https://infosys.beckhoff.com/content/1033/tcplccontrol/925620363.html) 等价。明确给出偏移的列不做减一。若选择其他编号规则则拒绝十六进制混用。浮点值如果直接映射到两个 16 位寄存器，字顺序必须由实际映射和测试值确认。不能将仿真约定 ABCD 当成倍福所有设备的默认值。

## 仿真验收样例

独立副本中的 sim-1 添加四个只读信号。离散输入 0x8000 为风机运行，输入寄存器 0x8000–0x8001 为 float 温度，0x8002 为 uint16 转速，0x8003–0x8004 为 uint32 累计数。另备对应的 BOOL、REAL、UINT、UDINT 与 16# 写法，预览和重复导入应一致。样表数值和地址仅供练习，不能直接用于现场。下一阶段用已知数据在模拟器中验证实际读取、字节序、寄存器跨度、超时和重连，再考虑硬件联调。
