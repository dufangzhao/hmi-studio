# 本机 Modbus TCP 回环测试端

这是第六阶段只读采集验收使用的独立测试服务。它只监听 `127.0.0.1`，只实现 01/02/03/04 读取，写入一律拒绝；不访问任何外部地址，不读取工程配置，也不进入正式程序、解决方案或发布目录。

完整使用步骤见 [docs/modbus-loopback.md](../../docs/modbus-loopback.md)。本目录还包含一个独立的只读试验工程 [project/](project/)，用于本机回环联测，不代表 TF6250 或现场映射。

## 文件

| 路径 | 用途 |
|---|---|
| [server.py](server.py) | 测试服务与本地控制台入口，Python 3 标准库 |
| [test_protocol.py](test_protocol.py) | 固定字节、01–04、写入拒绝、单位号与边界测试 |
| [test_server.py](test_server.py) | 真实 TCP 回环、无响应、断开/恢复、双设备独立、CLI 测试 |
| [test_project_schema.py](test_project_schema.py) | 用 Draft 2020-12 JSON Schema 校验试验工程、点表与画面 |
| [project/](project/) | `dataSourceMode=live`、两台本机设备、7 个只读信号、纯展示画面 |

## 启动

默认端口：`bench-1` 为 15020，`bench-2` 为 15021；站号均为 1。

```powershell
# 终端 1
py -3 -B tools/modbus-loopback/server.py --profile bench-1 --port 15020 --log "$env:TEMP\modbus-bench-1.jsonl"

# 终端 2
py -3 -B tools/modbus-loopback/server.py --profile bench-2 --port 15021 --log "$env:TEMP\modbus-bench-2.jsonl"
```

联测需要避开固定端口时，用 `--port 0` 让系统分配空闲本机端口，启动行会打印实际端口：

```powershell
py -3 -B tools/modbus-loopback/server.py --profile bench-1 --port 0
# [READY] profile=bench-1 host=127.0.0.1 port=54321 unit=1 pid=...
```

`--log` 指定的文件会新建或截断，每行一个 JSON 对象。测试用例不依赖 15020/15021 固定可用。

## 控制台指令

| 指令 | 作用 |
|---|---|
| `temp 25` … `temp 90` | 改 bench-1 温度为 float32 |
| `run on` / `run off` | 改 bench-1 运行状态（02 离散输入 32768） |
| `speed 0..65535` | 改 bench-1 转速（04 输入寄存器 32770） |
| `count 0..4294967295` | 改 bench-1 累计件数（04 输入寄存器 32771–32772） |
| `ready on` / `ready off` | 改 bench-1 就绪状态（01 线圈 32768） |
| `scaled 0..65535` | 改 bench-1 缩放温度原始值（03 保持寄存器 32768，显示为原始值 × 0.1） |
| `ref 0..65535` | 只用于 bench-2，改独立参考转速（04 输入寄存器 32770） |
| `no-response` | 保持连接但不回复；请求记 `result=no_response` |
| `disconnect` | 关闭所有已建立连接并暂停监听；新连接被拒绝 |
| `resume` | 恢复监听与回复 |
| `status` | 打印当前合成值、状态与端口 |
| `help` | 打印指令表 |
| `quit` | 退出 |

控制回复示例（`seq` 单调递增，`effective`/`state` 说明生效时点）：

```text
[CTRL] seq=1 action=temp value=90.0 readback=90.0 unit=C state=serving effective=next_request
[CTRL] seq=2 action=no-response state=frozen activeConnections=1 effective=next_frame
[CTRL] seq=3 action=resume state=serving listening=true port=15020 effective=now
[CTRL] seq=4 action=disconnect state=paused listening=false closedConnections=1 activeConnections=0 effective=now
```

## 固定测试基准

| 信号 | 读取 | 地址 | 初始线上字节 | 显示 |
|---|---|---|---|---|
| `BCDEMO.Run` | 02 离散输入 | 32768 | `00`（false） | 停止 |
| `BCDEMO.Temp` | 04 输入寄存器 | 32768–32769 | `41 C8 00 00`（float32 ABCD） | 25.0 ℃ |
| `BCDEMO.Speed` | 04 输入寄存器 | 32770 | `05 DC`（uint16） | 1500 rpm |
| `BCDEMO.Count` | 04 输入寄存器 | 32771–32772 | `00 01 E2 40`（uint32） | 123456 件 |
| `BCDEMO.Ready` | 01 线圈 | 32768 | `01`（true） | 就绪 |
| `BCDEMO.Scaled` | 03 保持寄存器 | 32768 | `02 70`（原始值 624 × 0.1） | 62.4 ℃ |
| `REF.Speed` | 04 输入寄存器 | 32770（bench-2） | `05 AA`（uint16） | 1450 rpm |

`temp 90` 后温度为 `42 B4 00 00`。测试用不重叠的字节验证字节顺序，不用全零数据判断。

## 日志示例

```json
{"ts":"2026-12-14T09:47:40.166Z","event":"request","profile":"bench-1","peer":"127.0.0.1:53993","transaction":7,"unit":1,"function":4,"functionName":"readInputRegisters","area":"inputRegister","start":32768,"quantity":2,"result":"ok","write":false,"executed":false,"dataHex":"41 c8 00 00"}
{"ts":"2026-12-14T09:47:40.167Z","event":"control","profile":"bench-1","seq":1,"action":"temp","value":90.0,"readback":90.0,"unit":"C","state":"serving","effective":"next_request"}
{"ts":"2026-12-14T09:47:40.167Z","event":"request","profile":"bench-1","peer":"127.0.0.1:53993","transaction":9,"unit":1,"function":6,"functionName":"writeSingleRegister","area":"holdingRegister","start":32768,"quantity":1,"result":"exception_01","write":true,"executed":false,"value":999,"exception":1}
```

每条读取记录都包含功能、站号、区域、起点、数量；写入只记录并返回异常，不执行。

## 测试

```powershell
py -3 -B -m unittest discover -s tools/modbus-loopback -p 'test*.py'
```

测试只用本机回环地址、临时日志和动态端口；不依赖 C1/C2，不启动 HMI，不访问现场网络。若 `jsonschema` 未安装，工程 Schema 用例会跳过，其余协议与故障恢复用例仍会运行。
