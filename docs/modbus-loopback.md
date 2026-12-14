# 在本机试验 Modbus TCP 只读采集

这份说明用于在**临时工程副本**里，用两台本机回环测试设备检查“看到读数 → 断开 → 恢复”的完整流程。测试服务只监听 `127.0.0.1`，只回答 01/02/03/04 读取，不访问现场网络，也不随正式程序打包。

> 本机试验使用真实的网络收发和模拟读数。两台模拟设备都运行在同一台电脑上。无需安装 TF6250，也不会改变 TwinCAT 的运行配置。试验通过后，仍需用真实的地址表和现场读数核对 PLC。

## 一、先分清验证层级

| 层级 | 本说明覆盖 | 能证明 |
|---|---|---|
| 本机 TCP 回环 + 合成工程 | 是 | 客户端实际发送了哪些请求、实验值是否按约定变化、断开/无响应/恢复是否按预期失效 |
| TwinCAT 文件互通 | 否 | 见第六阶段前两批的离线文件验收 |
| TF6250 映射、真实 PLC、现场点表 | 否 | 需要现场映射、授权和独立联调 |

本测试端的地址、站号、字节和数值都是约定样本，不是现场映射。

## 二、启动两台本机测试设备

需要 Python 3。默认端口为 `15020`（bench-1）和 `15021`（bench-2），站号都为 1。

```powershell
# 终端 1
py -3 -B tools/modbus-loopback/server.py --profile bench-1 --port 15020 --log "$env:TEMP\modbus-bench-1.jsonl"

# 终端 2
py -3 -B tools/modbus-loopback/server.py --profile bench-2 --port 15021 --log "$env:TEMP\modbus-bench-2.jsonl"
```

正常启动会打印：

```text
[READY] profile=bench-1 host=127.0.0.1 port=15020 unit=1 pid=12345 log=...
```

`--log` 可指向任意测试者选择的临时文件；不加 `--log` 时只在控制台输出。端口被占用时，可以改为 `--port 0` 让系统分配空闲端口：

```powershell
py -3 -B tools/modbus-loopback/server.py --profile bench-1 --port 0 --log "$env:TEMP\modbus-bench-1.jsonl"
# [READY] profile=bench-1 host=127.0.0.1 port=54321 unit=1 ...
```

动态端口下，需要在**临时工程副本**里把两个设备的端口改成实际端口，并把 `HMI_MODBUS_TCP_TARGETS` 改成同一组地址。不要修改仓库里的 `tools/modbus-loopback/project/`。

### 控制台输入

在运行测试服务的终端直接输入：

| 输入 | 结果 |
|---|---|
| `temp 90` | 温度改为 90 ℃（允许 25–90） |
| `run on` / `run off` | 运行状态改变 |
| `speed 1800` | 转速改为 1800 rpm（0–65535） |
| `count 42` | 累计件数改变（0–4294967295） |
| `ready off` | 就绪状态改变 |
| `scaled 700` | 缩放温度原始值改为 700，显示 70.0 ℃ |
| `ref 1600` | 只对 bench-2 生效，改独立参考转速 |
| `no-response` | 保持连接，但不再回复读数 |
| `disconnect` | 立即关闭所有已建立连接并暂停监听；新连接被拒绝 |
| `resume` | 恢复监听和回复 |
| `status` | 查看当前合成值和状态 |
| `quit` | 退出服务 |

每条控制指令都会输出带 `seq`、`state` 和 `effective` 的确认行，便于判断生效时点：

```text
[CTRL] seq=1 action=temp value=90.0 readback=90.0 unit=C state=serving effective=next_request
[CTRL] seq=2 action=no-response state=frozen activeConnections=1 effective=next_frame
[CTRL] seq=4 action=disconnect state=paused listening=false closedConnections=1 activeConnections=0 effective=now
```

## 三、准备临时工程副本

不要直接在仓库的 `projects/` 下启动；复制独立试验工程到临时目录，并让运行数据、SQLite 和 AI 配置都落在临时目录。请在准备启动 HMI 的**同一个终端**执行：

```powershell
$qa = Join-Path $env:TEMP ("hmi-modbus-loopback-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
New-Item -ItemType Directory -Path $qa | Out-Null
Copy-Item -Recurse tools\modbus-loopback\project (Join-Path $qa "project")

$env:HMI_PROJECT_DIR = (Join-Path $qa "project")
$env:HMI_MANIFESTS_PATH = (Resolve-Path schemas\widget-manifests.bundle.json).Path
$env:HMI_DB_PATH = (Join-Path $qa "hmi.db")
$env:HMI_AI_CONFIG_PATH = (Join-Path $qa "ai-config.json")
$env:HMI_MODE = "dev"
$env:HMI_MODBUS_TCP_TARGETS = "127.0.0.1:15020,127.0.0.1:15021"

$env:HMI_PROJECT_DIR
$env:HMI_DB_PATH
$env:HMI_AI_CONFIG_PATH
```

这些 `$env:` 只对当前终端及其子进程有效，关闭终端即失效。不要用 `setx` 或系统“环境变量”窗口写成系统级配置。`HMI_AI_CONFIG_PATH` 必须指向工程目录之外，上面已在临时目录内。

## 四、启动 HMI 并看到读数

### 方式 A · 在临时目录运行前端和服务

在**已执行第三节命令**的终端中，从仓库根目录运行以下命令。需要 .NET 10、已安装的前端依赖和 pnpm。端口设为 0，系统会自动分配可用端口。

```powershell
pnpm --dir frontend exec vite build --outDir "$qa/wwwroot"
if ($LASTEXITCODE -ne 0) { throw "前端构建失败" }
dotnet build backend/Hmi.Server/Hmi.Server.csproj -c Release --artifacts-path "$qa/out" --nologo
if ($LASTEXITCODE -ne 0) { throw "服务构建失败" }
dotnet "$qa/out/bin/Hmi.Server/release/Hmi.Server.dll" --urls http://127.0.0.1:0 --webroot "$qa/wwwroot"
```

复制终端中 `Now listening on` 后面的地址到浏览器。打开登录窗口，选择开发版的工程师快捷入口。点击顶栏的「点表管理」，切换到「设备」。如果顶部是「已连接」而某台设备是「已断开」，说明浏览器还能访问上位机，但上位机暂时读不到那台设备。

### 方式 B：开发模式

只在 5179 端口空闲时使用；若已有预览，请改用方式 A，不要停止现有服务。下面的 HMI 命令也在**已执行第三节环境变量**的终端中运行：

```powershell
# 终端 3（已设置本次临时工程环境变量）：确认 5179 空闲后启动 HMI 服务
if (Get-NetTCPConnection -LocalPort 5179 -State Listen -ErrorAction SilentlyContinue) {
  throw "5179 已被占用；请改用方式 A 的独立端口，不要停止现有预览。"
}
dotnet run --project backend/Hmi.Server -c Release

# 终端 4：前端开发服务器（现有代理指向 127.0.0.1:5179）
pnpm --dir frontend dev
```

打开 `http://127.0.0.1:5173/`。切换主题可用顶部工具栏的 `engineering-light` / `control-dark`；画布与读数在 1440×900、1100×800 的默认 100% 缩放下都应完整可见，无需先点「适配画面」。

### 读数预期

试验画面只展示，不含任何控制按钮。画面分为 bench-1、bench-2 两块，标题标明测试数据与只读；设备端口不写在画面上，以「设备」页为准。7 个信号全部为 `ro`：

| 信号 | 读取功能与地址 | 初始显示 |
|---|---|---|
| `BCDEMO.Run` | 02 离散输入 32768 | 停止 |
| `BCDEMO.Temp` | 04 输入寄存器 32768–32769 | 25.0 ℃ |
| `BCDEMO.Speed` | 04 输入寄存器 32770 | 1500 rpm |
| `BCDEMO.Count` | 04 输入寄存器 32771–32772 | 123456 件 |
| `BCDEMO.Ready` | 01 线圈 32768 | 就绪 |
| `BCDEMO.Scaled` | 03 保持寄存器 32768，原始值 624 × 0.1 | 62.4 ℃ |
| `REF.Speed` | 04 输入寄存器 32770（bench-2） | 1450 rpm |

运行和就绪是开关量，没有工程单位；其余五个量在数值框旁显示单位。

只有同时满足以下条件，HMI 才会发起读取：

1. `project.json` 的 `dataSourceMode` 为 `live`；
2. 设备 `bench-1`、`bench-2` 启用，协议为 `modbus-tcp`，主机为 `127.0.0.1`，端口分别为 15020、15021，站号 1；
3. 启动 HMI 的**进程**设置了 `HMI_MODBUS_TCP_TARGETS=127.0.0.1:15020,127.0.0.1:15021`。

缺少启动许可时设备页应显示未获允许/待配置，画面不出现假读数。仅打开点表、预览导入、查看状态或使用 `simulator` 模式都不会建立新连接。写入按钮和写信号都不在本工程中。

在运行态点击“风机温度”数值框，可打开温度历史弹窗。画面上的迷你趋势只保留本页打开后的滚动采样，不是完整历史。

## 五、演示断开与恢复

测试服务的日志和 HMI 设备页应同时观察。两种故障不同：

| 操作 | 网络行为 | 恢复方式 |
|---|---|---|
| `no-response` | 模拟设备收到请求但不回复。上位机等待 2 秒后关闭这条连接 | 输入 `resume` 后等待上位机自动重连 |
| `disconnect` | 立即关闭已建立连接并关闭监听；新连接被拒绝 | `resume` 重新监听同一端口 |

建议步骤：

1. 确认画面读数为上表值，服务终端出现 `[REQ] ... result=ok`，功能覆盖 01/02/03/04。
2. 在 bench-1 终端输入 `no-response`。确认：
   - 设备页状态从正常变为连接中/重试/已断开，最近成功时间停在断开前；
   - 温度、转速、件数、缩放温度、运行和就绪显示无效（`----` 或等价无效态），不显示 0；
   - 当前高温报警不会被清除，也不会因坏质量重新触发；
   - bench-2 的参考转速继续更新。
3. 输入 `resume`。HMI 按退避间隔自动重连（从 1 s 逐步增大，最多 30 s），无需刷新页面；恢复后应使用新收到的有效值和新的时间戳，不把断线前的旧值继续画成连续趋势。
4. 再输入 `disconnect`。已建立连接会立即断开；HMI 侧同样进入失效状态，且新连接在暂停期间被拒绝。输入 `resume` 后恢复。
5. 断线期间查询温度历史：应在质量变化处出现缺口，不能跨缺口画一条连续曲线。为了看到“短于采样周期”的断线，可在断开约 2 s 后立即恢复，再查询最近一小时历史。

控制行中的 `seq` 和 `effective` 可用于确定生效时点：`next_frame` 表示从下一帧请求起不再回复，`now` 表示监听/连接已按该行完成关闭或重建。

## 六、温度高限、报警和历史

试验工程对 `BCDEMO.Temp` 配置了：

| 项目 | 值 |
|---|---|
| 高限 `h` | 80 ℃ |
| 延时 `delaySec` | 3 s |
| 死区 `deadband` | 1 ℃ |
| 回落 | 温度 ≤ 79 ℃ 时恢复 |
| 历史 | 每 5 s 定时采样，保留 30 天 |

在第一台模拟设备的终端中逐条输入命令。每一步先观察结果，再进行下一步。

1. 输入 `temp 90`。等高温报警出现后再输入 `disconnect`。温度应显示为 `----`，高温报警仍在。
2. 在第二台模拟设备的终端输入 `ref 1601`。右侧的参考转速应更新到 1601 rpm。
3. 回到第一台设备的终端，先输入 `temp 78`，再输入 `resume`。上位机收到 78 ℃ 后，高温条件解除。未确认的消息仍会保留，方便操作员核对。
4. 输入 `no-response`。等读数失效后，依次输入 `temp 35` 和 `resume`。点击「风机温度」。历史曲线在两次断线处都应中断。若两次断线之间只有一个有效读数，图中会显示一个独立的点。

## 七、日志与固定字节

`--log` 文件每行一个 JSON 对象。读取记录包含功能码、站号、区域、起点和数量：

```json
{"ts":"2026-12-14T09:47:40.166Z","event":"request","profile":"bench-1","peer":"127.0.0.1:53993","transaction":7,"unit":1,"function":4,"functionName":"readInputRegisters","area":"inputRegister","start":32768,"quantity":2,"result":"ok","write":false,"executed":false,"dataHex":"41 c8 00 00"}
```

写请求即使地址和值看起来合法，也只记录并返回异常 01：

```json
{"ts":"2026-12-14T09:47:40.167Z","event":"request","profile":"bench-1","peer":"127.0.0.1:53993","transaction":9,"unit":1,"function":6,"functionName":"writeSingleRegister","area":"holdingRegister","start":32768,"quantity":1,"result":"exception_01","write":true,"executed":false,"value":999,"exception":1}
```

固定线上字节可作为对照：

| 读取 | 响应 PDU |
|---|---|
| 04，32768，数量 2 | `04 04 41 C8 00 00` |
| 04，32770，数量 1 | `04 02 05 DC` |
| 04，32771，数量 2 | `04 04 00 01 E2 40` |
| 02，32768，数量 1 | `02 01 00` |
| 01，32768，数量 1 | `01 01 01` |
| 03，32768，数量 1 | `03 02 02 70` |
| bench-2 04，32770，数量 1 | `04 02 05 AA` |

`temp 90` 后 temp 的响应为 `04 04 42 B4 00 00`。这些是测试常量，不代表现场设备编码。

## 八、自动检查

在本机仓库根目录执行：

```powershell
py -3 -B -m unittest discover -s tools/modbus-loopback -p 'test*.py'
py -3 -B -m unittest discover -s tools/modbus-loopback -p 'test_project_schema.py' -v
dotnet run --project backend/Hmi.Cli -c Release -- check tools/modbus-loopback/project --manifests schemas/widget-manifests.bundle.json
git diff --check HEAD
```

第一条包含固定字节、01–04、写入拒绝、无响应、断开/恢复、双设备独立和 CLI 测试；第二条用 Draft 2020-12 校验工程、点表、画面和 7 个只读信号。CLI 应输出 `0 error(s), 0 warning(s)` 并以 0 退出。

## 九、常见问题

| 现象 | 检查 |
|---|---|
| 启动报端口占用 | 换 `--port 0` 或空闲端口；同步修改**临时副本**的设备端口和 `HMI_MODBUS_TCP_TARGETS` |
| 设备页一直未连接 | 是否 `dataSourceMode=live`、设备是否启用、目标是否精确为 `127.0.0.1:<port>`、进程环境变量是否在启动 HMI 的同一终端设置 |
| 日志完全没有请求 | 确认启动的是本阶段构建的上位机。对照模拟设备启动行、已保存的设备页和进程允许读取的地址，检查三处端口是否一致 |
| 画面显示 `----` | 这是无有效读数的预期失效态；检查测试服务是否 `frozen`/`paused`，或点表地址是否被改过 |
| 断线后报警状态异常 | 记录断开时间和控制行 `seq`。核对报警记录，检查断线期间是否出现误解除或重复报警 |
| 历史曲线跨过断点 | 检查查询是否把缺口当成连续样本；短于采样周期的断开也必须留有质量缺口 |

## 十、清理

1. 两个测试服务终端输入 `quit`，确认打印 `[STOP]`。
2. 停止 HMI 服务和前端开发服务器。
3. 确认 `$qa` 指向本次临时目录后，再删除它。不要删除仓库里的 `tools/modbus-loopback/project/`、其他工程的 `.hmi-runtime` 或正在使用的预览。
4. 关闭设置过 `$env:` 的终端；不需要修改系统环境变量。

## 十一、范围

- 测试服务固定绑定 `127.0.0.1`，没有远程控制接口，不写共享配置，不主动连接外部目标。
- 它不是 TF6250、TwinCAT 运行时、现场 PLC 或正式部署的一部分。
- 本说明不包含真实设备信息、现场点表、截图或用户工程内容。
