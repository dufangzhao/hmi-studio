# 历史工程分析与开源/商业方案调研

> 调研日期：2026-12-08  
> 关联任务：`.trellis/tasks/12-08-ai-hmi-phase1/`  
> 说明：本文档固化历史 FameView 工程扫描、主流 SCADA/图形引擎选型、`txp666/FluentHMI-Studio` 评估及本机工具链核查结果，供后续设计与开发 Agent 查阅，不依赖聊天记忆。

---

## 1. 历史 FameView 参考工程现状（只读样本）

样本位置（均已加入 `.gitignore`，**严禁原地修改**）：
- 工程目录：`东方电气上位机_200423/我的项目_200423/`（12MW 海上风力发电机组型式试验站控制系统，CMIE 中机国际）
- 界面截图：`界面截图/`（共 8 张：`初始界面.png`、`About界面.png`、`主界面.png`、`低压配电.png`、`风机.png`、`开关控制.png`、`变频器控制界面.png`、`同期表界面.png`）

### 关键实测事实
- **运行平台**：FameView `7.6.12.8`（`SysFile/System.ini`），Windows 10 局域网离线工控机（`SysFile/Local.ini`），后端 `SQL Server 2014 Express` + `Database.mdb`（1,380,352 bytes）；默认 `报警延迟=3` 秒。
- **画面与素材**：
  - `PictureFile/` 共 **28 个**专有二进制 `.drw` 画面文件，AI 无法直接读写或 Git Diff。
  - `MyFile/` 共 **247 个**文件：207 个 `.png`、11 个 `.gif`、9 个 `.jpg`、6 个 `.psd`、5 个 `.bmp`、4 个 `.xls`、2 个 `.wav`（`bell.wav`、`break.wav` 告警音）、1 个 `.txt`（`fmDbrPackage.txt`）、1 个 `.mdb`、1 个 `.mdf`。
  - 状态切换依赖多张静态位图（如 `断路器(开/关).png`、`变频(0/1/2).png`、`灯(红/绿/橙/灰).png`），甚至连 `1AH文字.png` 也为切图。
- **通讯痕迹**：`OpcFile/` 含 OPC 配置（`VFD#1.opc` 等）；`SysFile/` 保留 IEC101/IEC103 配置模板（`IEC103Info.ini` 含许继/南瑞/南自/西门子/四方配置）。
- **带电着色实现**：`ScriptFile/东方电气-自动变色.mac` 与 `东方电气DB自动变色.mac` 使用 **VBScript 手写逐条 `And` 逻辑**写虚拟点 `VD`（存在硬编码绕过注释，如 `'环网柜AH1,暂时不知道开关状态，先不进行判断`）。
- **典型画面特征**：
  1. **一次接线图 + 3D/拟物设备实物图混排**（`主界面.png`：标准 QF/QS/KM/PT 符号与配电房、环网柜 AH01/AH02、T01/T02 12500kVA 变压器、变频柜 1UC/2UC、DEC 风电机组实物图混排）。
  2. **高密度同构回路与卡片**（`低压配电.png` 20 路风机馈线 `3D.1QF..20QF` / `3D.1KM..20KM`；`风机.png` 20 张 10 参数电量卡 = 200 点位绑定）。
  3. **手工复制粘贴易错实证**（`变频器控制界面.png` 2019/12/17 截图中底部 12 处均误标为 `绕组1温度`、`额定频率` 单位误标为 `50.0 V`、右侧变频柜误标 `A/B`，次日 `主界面.png` 才修正）。
  4. **多类交互弹窗（Faceplate）与专业仪表**：开关合分闸确认窗（`开关控制.png`，伴随 `允许并网`/`禁止并网` 联锁提示）、变频器控制窗 `INU1`（`变频器控制界面.png`）、同期表（`同期表界面.png`）。
  5. **断线/无效值表现**：`---- A` / `---- kV`（如未接通回路遥测显示）。

---

## 2. 开源与商业 Web SCADA 方案对比

| 方案 | 协议 / 授权 | 核心栈 | 优势 | 排除原因 |
| :--- | :--- | :--- | :--- | :--- |
| **FUXA** (`frangoteam/FUXA`) | MIT | Node.js + Angular + SVG | 成熟开源 Web SCADA；内置 Modbus/OPC UA/S7/MQTT/BACnet；JSON+SVG 工程 | 源 SVG 模板修改后难以无损同步到已放置实例；Angular + SVG 字符串不利于 AI 造复杂 React/实物图叠加控件及整套换肤；审计偏基础；无图拓扑自动带电着色 |
| **JSON-SCADA** (`riclolsen/json-scada`) | **GPL-3.0** | Node + MongoDB + PG/Timescale + SVG | 变电站专用，支持 IEC 104/61850/OPC UA/Modbus | **GPL-3.0 闭源分发传染风险**；依赖桌面 Inkscape 画 SVG，无内置 Web 微调编辑器 |
| **ThingsBoard (3.8+)** | 开源 CE / 商业 PE | Java + Angular | 规则引擎、报警、审计日志完备，支持 SVG SCADA 符号 | 完整 SCADA 能力偏向商业版 PE；偏重型云端 IoT，对单机离线试验站过重；电气正交连线体验一般 |
| **Ignition Perspective** | 商业授权 | JVM + HTML5 | View 全为纯 JSON，AI/MCP 生态成熟 | 授权昂贵（基础平台 + Perspective 起步约 $12,400+/台），不利于沉淀自主代码级控件库 |
| **NEXT HMI / OpenWebHMI** | 双协议 / **AGPL-3.0** | FastAPI+React / Rust+React | 声明式 JSON 思路契合 | 社区尚早，授权对闭源商业分发有限制 |

---

## 3. `txp666/FluentHMI-Studio` 专项评估

通过 GitHub API 与源码文档核查（`2026-12-08`，版本 `v0.10.5`，创建于 `2026-10-26`，126 Stars，28 Forks）：

- **真实形态**：**并非 Web HMI**，而是原生 **C++ / Qt 6 Widgets** 桌面工作台（基于 `FluentQtWidgets`）。同作者浏览器端 [`txp666/modusignal`](https://github.com/txp666/modusignal)（Apache-2.0，10 Stars）是无后端纯静态硬件调试工具（Web Serial/WebUSB/WebSocket），不支持直连 S7 或后端持久化。
- **授权冲突**：**GPL-3.0**（且动态链接 LGPL-3.0 的 Snap7 1.4.3），与“离线闭源交付、不提供源程序代码”存在硬冲突。**洁净室红线：仅借鉴公开架构思路，严禁复制其任何源码。**
- **能力差距**：35+ 控件编译写死在 C++（`src/core/builtin_widgets.cpp`、`industrial_catalog.cpp`）；偏表单/仪表盘布局，无电气端口与拓扑带电着色；无后端时序历史库、只增操作审计与独立常驻报警引擎。
- **外部辅助工具备忘**：同作者 [`txp666/FluentPLC-Simulator`](https://github.com/txp666/FluentPLC-Simulator)（GPL-3.0 独立程序）可在 Phase 3 作为**外部联调仿真器**测试 S7 读写（不随产品打包分发）。

### 吸收的 5 项工程设计模式（Clean-Room）
1. **控件注册表自动生成 AI 参考文档**（参考其 `tools/uidp_reference.cpp` 思路）：从 `widgets/*/manifest.json` 自动生成 `docs/widget-reference.md` 与校验 bundle，防止 AI 编造属性/槽位名。
2. **命令行静态校验（`--check`）+ 结构化工程诊断**：AI 修改 JSON 后跑 CLI 检查未定义 Tag、类型不匹配、孤立连线、重复 ID、报警阈值倒挂。
3. **带版本号的声明式 JSON 格式（`schemaVersion`）**：从 v1.0 起为跨项目长期兼容留出升级锚点。
4. **Modbus 工程细节 + 点位上下游引用反查**：点表支持 4 种字节序/字序、双向缩放（`scale`/`offset`）、读写权限（`access`）、单寄存器 FC16；CLI/工作台支持反查引用某 Tag 的画面节点与报警。
5. **内嵌 AI 的 `Diff 预览 → Apply → 一键撤销` 交互**（留待 Phase 4 网页内嵌 Agent 复用）。

---

## 4. 前端图形引擎与工业协议库核查

### 前端图形引擎
- **`@antv/x6`（MIT，选用）**：SVG + DOM 混合渲染，支持 React 节点、端口（Port）、正交折线路由、对齐吸附、框选、撤销重做、整图序列化与图拓扑结构。
  - **重要版本提示**：`@antv/x6` 最新为 **v3.x**（如 `3.1.x`），已将 v2 的独立插件包（`Selection`、`Scroller`、`History`、`Transform`、`Snapline`、`Clipboard`、`Keyboard` 等）**合并进 `@antv/x6` 主包**，配合 **`@antv/x6-react-shape@^3.0.0`** 使用。实施时勿误装旧版 `@antv/x6-plugin-*`；并核验 `@antv/x6-react-shape` 的 React `peerDependencies`（必要时固定 React 18 LTS）。
- **`meta2d.js`（`@meta2d/core` MIT）**：Canvas 渲染，万级图元性能强，但 AI 编写现代 HTML/CSS/SVG 复杂交互控件与 CSS Token 换肤不如 DOM/SVG 自然，部分高级插件/图库为商业版。
- **`@xyflow/react`（React Flow，MIT）**：轻量现代，但工业组态所需的自由缩放/旋转、手动正交拐点、文字标注与对齐参考线需较多自补。

### C# 工业协议库（MIT 许可，纯托管无 C++ 编译坑）
- **Siemens S7**：`S7NetPlus`（`S7NetPlus/s7netplus`，**MIT**）
- **Modbus RTU/TCP**：`NModbus`（`NModbus/NModbus`，**MIT**）
- **数据库（Phase 2）**：`Microsoft.Data.Sqlite`（MIT）起步，接口层预留 `Npgsql`（PostgreSQL License）对接 PostgreSQL + TimescaleDB。

---

## 5. 本机实测开发环境（2026-12-08）

| 工具 | 实测版本 | 说明 |
| :--- | :--- | :--- |
| `.NET SDK` | `10.0.403` | 默认采用 `net10.0` 自包含离线发布（`win-x64`），客户机免装运行时 |
| `Node.js` | `v24.18.0` | 前端构建与脚本工具 |
| `pnpm` | `11.24.0` | 前端包管理 |
| `Python` | `3.12.10` | 通过 `py -3` 执行 Trellis 与派单脚本 |
