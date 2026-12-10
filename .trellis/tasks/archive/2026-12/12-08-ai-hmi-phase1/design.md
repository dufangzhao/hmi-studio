# 架构与数据契约设计（`design.md`）

> 任务目录：`.trellis/tasks/12-08-ai-hmi-phase1/`  
> 目标框架：后端 C# / ASP.NET Core `net10.0`（`.NET 10` LTS 自包含离线发布）；前端 `React + TypeScript + Vite + @antv/x6` v3 + `ECharts`  
> 许可约束：核心与直接依赖选用 **MIT / Apache-2.0**，传递依赖仅允许宽松非传染许可（如 **ISC / BSD-3-Clause / Apache-2.0 WITH LLVM-exception**），严禁 GPL/AGPL/LGPL（满足离线闭源交付）

---

## 1. 系统总览与数据流

```mermaid
flowchart LR
    Agent["外部 AI Agent<br/>(读 SKILL.md + widget-reference.md)"]
    Files["工程目录 (Git)<br/>projects/&lt;name&gt;/*.json<br/>frontend/src/widgets/*"]
    Cli["Hmi.Cli<br/>hmi check / refs"]
    Server["Hmi.Server (ASP.NET Core)<br/>REST API · /ws · FileWatcher"]
    Core["Hmi.Core<br/>Schema · Topology BFS · Diagnostics"]
    Runtime["Hmi.Runtime<br/>TagStore · Simulator · CommandGateway"]
    Storage["Hmi.Storage<br/>P1: AuditSink 桩<br/>P2: SQLite WAL / PG+Timescale"]
    Drivers["Hmi.Drivers (P3)<br/>NModbus · S7NetPlus"]
    Browser["Web 画布 (React + AntV X6 v3)<br/>运行态 · 编辑态 · ?mode=embed"]
    CSharpApp["部门 C# 分析软件<br/>(WebView2 + REST/WS)"]

    Agent -->|"读写 JSON / 新增控件"| Files
    Agent -->|"静态校验"| Cli
    Cli --> Core
    Files <-->|"原子写 + Revision 校验<br/>FileSystemWatcher 热监听"| Server
    Server --> Core
    Server --> Runtime
    Runtime --> Storage
    Runtime -.->|"P3 接入"| Drivers
    Server <-->|"REST + /ws JSON 流"| Browser
    CSharpApp -.->|"内嵌页面 / 订阅数据"| Browser
    CSharpApp -.->|"API / WS 互通"| Server
```

**关键设计原则**：
- **单源真相（Single Source of Truth）**：
  - 工程画面与点表只存在一份 JSON（`projects/<name>/`），AI 与浏览器编辑器读写同一份文件。
  - 控件元数据只存在 `frontend/src/widgets/<id>/manifest.json`；构建/脚本 `gen-widget-ref.mjs` 自动汇总输出 `schemas/widget-manifests.bundle.json`（供 C# `Hmi.Core` / `Hmi.Cli` 校验与拓扑求解）与 `docs/widget-reference.md`（供 AI Skill 查阅），消除前后端两套清单漂移。
- **运行与预览同核**：开发态预览、运行态浏览器与 C# WebView2 嵌入均渲染同一 `HmiCanvas` 与同一服务端 `TopologySolver`。

---

## 2. 仓库目录结构

```text
HMI/
├── docs/
│   └── widget-reference.md              # [自动生成] AI 控件与属性速查表
├── schemas/                             # [跨层契约] JSON Schema (Draft 2020-12)
│   ├── project.schema.json
│   ├── tags.schema.json
│   ├── screen.schema.json
│   ├── widget-manifest.schema.json
│   └── widget-manifests.bundle.json     # [自动生成] 供 C# 后端/CLI 加载的控件元数据快照
├── projects/
│   └── dec-12mw-demo/                   # Phase 1 验收示例工程（独立副本，不指向历史目录）
│       ├── project.json
│       ├── tags.json
│       ├── assets/                      # 变压器/环网柜/风机等设备图资源（PNG/SVG）
│       └── screens/
│           ├── main-power.json          # 一次主接线核心片段 + 实物图叠加
│           └── lv-switchgear.json       # 1DB/2DB/3DB + 20 路风机馈线
├── skills/
│   └── hmi-authoring/
│       └── SKILL.md                     # 外部 AI Agent 使用规范（造控件 / 改点表 / 搭画面 / 校验）
├── backend/
│   ├── HmiPlatform.sln
│   ├── Hmi.Core/                        # 领域模型、JSON 加载、拓扑着色引擎、静态诊断器、引用反查
│   ├── Hmi.Runtime/                     # InMemoryTagStore、SimulatorDriver、CommandGateway、IAuditSink
│   ├── Hmi.Storage/                     # 存储抽象接口（P1: JSONL 审计桩；P2: SQLite WAL / TimescaleDB）
│   ├── Hmi.Drivers/                     # (P3 预留) NModbus / S7NetPlus 驱动适配
│   ├── Hmi.Server/                      # ASP.NET Core 入口、REST、/ws、FileSystemWatcher、静态宿主
│   ├── Hmi.Cli/                         # 命令行 `hmi check` / `hmi refs`
│   └── tests/
│       └── Hmi.Core.Tests/              # xUnit 单元与 API 集成测试
├── frontend/
│   ├── package.json                     # pnpm 管理；@antv/x6@^3 + @antv/x6-react-shape@^3
│   ├── scripts/
│   │   └── gen-widget-ref.mjs           # 扫描 manifest.json -> widget-reference.md + bundle.json
│   └── src/
│       ├── contracts/                   # TypeScript 类型定义（与 schemas/ 对齐）
│       ├── core/                        # 主题 Token、控件注册表、属性面板映射、质量戳工具
│       ├── services/                    # REST API 客户端 + WebSocket 自动重连客户端
│       ├── canvas/                      # AntV X6 v3 适配层（运行/编辑态、正交路由、单点换控件、Undo）
│       ├── widgets/                     # 部门控件库（1 目录 = 1 控件，import.meta.glob 自动注册）
│       │   ├── power-source/
│       │   ├── busbar/
│       │   ├── breaker-qf/
│       │   ├── disconnector-qs/
│       │   ├── contactor-km/
│       │   ├── numeric-box/
│       │   ├── status-led/
│       │   ├── equipment-image/
│       │   └── text-label/
│       ├── faceplates/                  # 可复用设备控制弹窗（switch-control 等）
│       ├── editor/                      # 编辑态工具栏、控件面板、动态属性栏、点位选择器、冲突条
│       └── app/                         # 主壳层、导航、主题切换、模拟器抽屉、?mode=embed 布局
└── (只读忽略) 东方电气上位机_200423/、界面截图/、*.rar
```

> **依赖版本提示**：`@antv/x6` v3.x 已将 `Selection`、`Scroller`、`History`、`Transform`、`Snapline`、`Keyboard`、`Clipboard` 合并进主包，禁止混装旧版 `@antv/x6-plugin-*`；实施时核对 `@antv/x6-react-shape@^3` 的 React `peerDependencies`（若仅声明 React 18 则固定 `react@^18.3`）。

---

## 3. 核心 JSON 数据契约（`schemaVersion: "1.0"`）

### 3.1 `project.json`
```json
{
  "schemaVersion": "1.0",
  "id": "dec-12mw-demo",
  "name": "12MW海上风电机组型式试验站（原型）",
  "defaultScreen": "main-power",
  "defaultTheme": "engineering-light",
  "dataSourceMode": "simulator",
  "screens": [
    { "id": "main-power", "title": "电力系统", "file": "screens/main-power.json" },
    { "id": "lv-switchgear", "title": "低压开关柜", "file": "screens/lv-switchgear.json" }
  ]
}
```

### 3.2 `tags.json`
支持 P1 仿真与 P2/P3 完整字段（P2/P3 字段在 P1 阶段即可被 `hmi check` 校验合法性）：
```json
{
  "schemaVersion": "1.0",
  "devices": [
    {
      "id": "sim-1",
      "protocol": "simulator",
      "pollIntervalMs": 500,
      "enabled": true
    },
    {
      "id": "plc-s7-1",
      "protocol": "s7",
      "enabled": false,
      "s7": { "cpu": "S71500", "host": "192.168.1.10", "rack": 0, "slot": 1 }
    },
    {
      "id": "meter-mb-1",
      "protocol": "modbus-tcp",
      "enabled": false,
      "modbus": { "host": "192.168.1.20", "port": 502, "unitId": 1 }
    }
  ],
  "tags": [
    {
      "id": "3AH.1QF.status",
      "name": "3AH断路器合闸反馈",
      "group": "HV/3AH",
      "dataType": "bool",
      "access": "ro",
      "deviceId": "sim-1",
      "initialValue": true,
      "address": {
        "s7": { "spec": "DB1.DBX0.0" },
        "modbus": {
          "area": "coil",
          "offset": 0,
          "byteOrder": "ABCD",
          "scale": 1.0,
          "bias": 0.0,
          "writeFunc": "fc05"
        }
      },
      "alarm": {
        "enabled": false,
        "hh": null, "h": null, "l": null, "ll": null,
        "onState": null,
        "deadband": 0,
        "delaySec": 3,
        "priority": "medium",
        "sound": "bell"
      },
      "history": {
        "enabled": false,
        "mode": "cov",
        "intervalSec": 5,
        "deadband": 0.1,
        "retentionDays": 90
      }
    }
  ]
}
```
- `dataType` 枚举：`bool | int16 | uint16 | int32 | uint32 | float32 | float64 | string`
- `access` 枚举：`ro | rw | wo`
- `modbus.byteOrder` 枚举：`ABCD | BADC | CDAB | DCBA`；`writeFunc` 枚举：`fc05 | fc06 | fc16`
- 工程量换算公式（P3 生效）：读 `eng = raw * scale + bias`；写 `raw = (eng - bias) / scale`（校验 `scale != 0`）。
- 质量戳 `quality` 枚举：`good | bad | uncertain | simulated`。

### 3.3 控件契约：`widgets/<id>/manifest.json`
```json
{
  "schemaVersion": "1.0",
  "id": "breaker-qf",
  "version": "1.0.0",
  "name": "断路器 (QF)",
  "category": "electrical",
  "renderKind": "svg",
  "defaultSize": { "width": 56, "height": 72 },
  "resizable": true,
  "rotatable": true,
  "propsSchema": {
    "label": { "type": "string", "title": "位号", "default": "1QF" },
    "showLabel": { "type": "boolean", "title": "显示位号", "default": true },
    "labelPosition": { "type": "enum", "title": "标签位置", "options": ["top", "left", "right", "bottom"], "default": "top" },
    "interlockText": { "type": "string", "title": "联锁提示", "default": "禁止并网" }
  },
  "tagSlots": {
    "status":    { "label": "合闸反馈", "dataTypes": ["bool"], "direction": "read",  "required": true },
    "cmdClose":  { "label": "合闸指令", "dataTypes": ["bool"], "direction": "write", "required": false },
    "cmdOpen":   { "label": "分闸指令", "dataTypes": ["bool"], "direction": "write", "required": false },
    "interlock": { "label": "联锁禁止", "dataTypes": ["bool"], "direction": "read",  "required": false }
  },
  "ports": [
    { "id": "top",    "side": "top",    "offset": 0.5, "electrical": true },
    { "id": "bottom", "side": "bottom", "offset": 0.5, "electrical": true }
  ],
  "topology": {
    "role": "switch",
    "conduction": {
      "mode": "conditional",
      "whenSlot": "status",
      "equals": true,
      "pairs": [["top", "bottom"]]
    }
  },
  "faceplate": "switch-control",
  "themeTokens": ["--hmi-energized", "--hmi-deenergized", "--hmi-unknown", "--hmi-alarm-high"]
}
```
- **前端组件接口**（`widgets/<id>/index.tsx`）：纯受控 React 组件，严禁直接发 HTTP/WS 请求：
  ```ts
  export interface WidgetRenderProps {
    nodeId: string;
    width: number;
    height: number;
    mode: 'run' | 'edit';
    props: Record<string, unknown>;
    values: Record<string, TagRuntimeValue | undefined>; // keyed by slotKey
    topology: NodeTopologyState;                         // energized | deenergized | unknown (含端口级)
    selected: boolean;
    onOpenFaceplate: (faceplateId: string, nodeId: string) => void;
  }
  ```
- **三种控件形态**：
  - `svg`：矢量电气符号（`breaker-qf`、`disconnector-qs`、`contactor-km`、`busbar`、`power-source`）。
  - `image-overlay`：通用实物图容器（`equipment-image`），支持绑定 `projects/<name>/assets/*.png|svg`，并在 `props` 中声明相对坐标的指示灯/文本/状态滤镜叠加，AI 现场生成实物图放入 `assets/` 即可直接当控件使用。
  - `composite`：数值框（`numeric-box`）、状态灯（`status-led`）、文字标注（`text-label`）以及后续同期表/转速表/趋势图。

- **Phase 1 核心 9 控件接口冻结表**（Wave 2 并行实施唯一准绳）：

  | `widgetId` | `category` / `renderKind` | 电气端口 `ports` | `topology.role` | 关键 `tagSlots`（`*` 必填） | `faceplate` |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | `power-source` | `electrical` / `svg` | `out` | `source` | `active` (`bool`, r) | — |
  | `busbar` | `electrical` / `svg` | 动态 `p1..pN` | `conductor` | — | — |
  | `breaker-qf` | `electrical` / `svg` | `top`, `bottom` | `switch` | `status*` (`bool`, r), `cmdClose` (`bool`, w), `cmdOpen` (`bool`, w), `interlock` (`bool`, r) | `switch-control` |
  | `disconnector-qs` | `electrical` / `svg` | `top`, `bottom` | `switch` | `status*` (`bool`, r), `cmdClose` (`bool`, w), `cmdOpen` (`bool`, w), `interlock` (`bool`, r) | `switch-control` |
  | `contactor-km` | `electrical` / `svg` | `top`, `bottom` | `switch` | `status*` (`bool`, r), `cmdClose` (`bool`, w), `cmdOpen` (`bool`, w), `interlock` (`bool`, r) | `switch-control` |
  | `numeric-box` | `display` / `composite` | 无 | `none` | `value*` (数值, r) | — |
  | `status-led` | `display` / `composite` | 无 | `none` | `state*` (`bool`/整数, r) | — |
  | `equipment-image` | `equipment` / `image-overlay` | 可选 `top`, `bottom`, `left`, `right` | `conductor` / `terminal` / `none`（可配） | 动态/可选 `status`, `fault`, `temp1..temp6` | 可选 |
  | `text-label` | `annotation` / `composite` | 无 | `none` | — | — |

### 3.4 画面契约：`screens/<id>.json`
```json
{
  "schemaVersion": "1.0",
  "id": "main-power",
  "title": "电力系统一次主接线",
  "revision": 1,
  "canvas": {
    "width": 1920,
    "height": 960,
    "gridSize": 10,
    "backgroundToken": "--hmi-bg-canvas"
  },
  "themeOverride": null,
  "nodes": [
    {
      "id": "n-3ah-qf",
      "widgetId": "breaker-qf",
      "x": 380, "y": 210, "width": 56, "height": 72,
      "rotation": 0, "zIndex": 10, "locked": false,
      "props": { "label": "3AH.1QF", "showLabel": true },
      "tagBindings": {
        "status": "3AH.1QF.status",
        "cmdClose": "3AH.1QF.cmdClose",
        "cmdOpen": "3AH.1QF.cmdOpen",
        "interlock": "3AH.1QF.interlock"
      }
    }
  ],
  "edges": [
    {
      "id": "e-bus-3ah",
      "source": { "nodeId": "n-bus-ah", "portId": "p3" },
      "target": { "nodeId": "n-3ah-qf", "portId": "top" },
      "kind": "cable",
      "voltageLevel": "35kV",
      "vertices": [{ "x": 408, "y": 170 }],
      "label": ""
    }
  ]
}
```
- **动态端口支持（针对母线 `busbar`）**：`manifest.json` 可声明 `dynamicPorts: true`，母线根据 `props.portCount` 或 `edges` 引用的 `p1..pN` 按等距或自定义 `props.portOffsets` 生成端口，轻松支撑 20 路风机馈线排布。

---

## 4. 关键机制设计

### 4.1 服务端电气拓扑自动带电着色（`Hmi.Core.TopologySolver`）
- **为何放服务端**：保证多浏览器客户端、WebView2 嵌入端、C# 分析软件与 CLI 单元测试得出完全一致的状态；单画面 < 500 节点一次 BFS 耗时 < 0.2 ms。
- **三态模型**：`energized`（带电） / `deenergized`（失电） / `unknown`（上游经过 `bad` 质量开关或电源点质量为 `bad`，**保守处理，绝不误报为安全失电或强行带电**）。
- **求解算法（两趟端口级 BFS，支持环网、双电源与预充磁反送电）**：
  1. 构图：每个电气端口 `(nodeId, portId)` 为图顶点；每条 `edge` 在两端点间建无向边。
  2. 节点内部导通边：
     - `conductor`（如 `busbar`）：所有电气端口两两连通（`definite` 边）。
     - `switch`（如 `breaker-qf`/`disconnector-qs`/`contactor-km`）：
       - 绑定点 `quality` 为 `good` 或 `simulated` 且 `value == equals` → 加 `definite` 边；
       - `quality` 为 `good` 或 `simulated` 且 `value != equals` → 不加边；
       - `quality` 为 `bad` 或 `uncertain` → 加 `uncertain` 边。
     - `source`（如 `power-source`）：若 `sourceWhen` 为真且质量有效 → 入 `definite` 种子队列；若质量为 `bad/uncertain` → 入 `uncertain` 种子队列。
  3. **Pass 1（确定带电）**：仅沿 `definite` 边 BFS → 标记可达端口为 `energized`。
  4. **Pass 2（保守未知）**：从 `energized` 集合 + `uncertain` 种子出发，允许穿过 `definite` 与 `uncertain` 边 BFS → 未标记 `energized` 的新可达端口标为 `unknown`；其余标为 `deenergized`。
  5. **节点/边汇总**：边两端任一为 `energized` 则 `energized`，否则任一为 `unknown` 则 `unknown`，否则 `deenergized`；节点同理按其电气端口汇总（并保留端口级映射供断路器上下端分别着色）。

### 4.2 人机共编同步、乐观并发与防回声
- **版本锚点**：`PUT /api/screens/{id}` 请求头带 `If-Match: "<sha256-etag>"`（并校验 `expectedRevision`）。
  - 匹配 → 以独占写共享模式（`FileShare.Read`）持有原文件句柄期间完成磁盘 SHA-256/`revision` 核验、同目录 `.bak` 刷盘备份、就地覆写截断并 `Flush(flushToDisk: true)`（完成后清理 `.bak`；消除 Windows 下校验与 `File.Move` 间的外部编辑 TOCTOU 窗口），服务端自动将 `revision + 1` 并返回新 `etag`。
  - 不匹配（例如外部 AI 刚改过文件）→ 返回 **`409 Conflict`** 及磁盘当前 `revision`/`etag`/简要变更统计；前端弹出顶部冲突条，提供「重新加载磁盘版本」或「强制覆盖保存」，**绝不静默丢改动**。
- **文件热监听防抖与防回声**：
  - `FileSystemWatcher` 监听 `projects/<active>/` 下 `.json` 变更，按 150 ms 防抖合并编辑器多事件。
  - 服务端自身 `PUT` 写盘时在内存记录 `(path, sha256, expireAt = now + 1s)`；若 watcher 读到相同哈希则跳过广播，避免浏览器保存后自身闪烁重载。
  - 外部（AI/人工文本编辑）修改文件 → 后端先跑快速校验：
    - 若 JSON 合法 → 重新加载点表/画面/拓扑，通过 `/ws` 广播 `project_reloaded`；
    - 若 JSON 正在半写入或语法损坏 → **保留上一份有效内存态**，广播 `project_reload_error`（带行号/诊断），前端给出非破坏性提示。

### 4.3 单点替换控件（保留绑定与连线）
编辑态将节点从 `oldWidget` 替换为 `newWidget` 时：
1. 保留 `id`、`x`、`y`、`zIndex`、`rotation`；尺寸默认沿用旧值（可选重置为 `newWidget.defaultSize`）。
2. `tagBindings`：遍历旧绑定，若 `slotKey` 存在于 `newWidget.tagSlots` 且已绑 Tag 的 `dataType` 与 `direction` 兼容，则自动保留；否则移除并在 Toast 提示清单。
3. `props`：保留同名且类型一致的属性，其余填充 `newWidget.propsSchema` 默认值。
4. `edges`：保留 `portId` 在 `newWidget.ports` 中仍存在的连线；失效连线高亮提示或断开。
5. 整个替换封装为 AntV X6 `History` 的**单个事务**，支持一次 `Ctrl+Z` 完整撤销。

### 4.4 主题与换肤（CSS Tokens）
核心语义变量（内置 `engineering-light` 与 `control-dark` 两套，项目可通过 `themes/*.json` 覆盖）：
`--hmi-bg-shell`、`--hmi-bg-canvas`、`--hmi-grid-dot`、`--hmi-surface`、`--hmi-surface-elevated`、`--hmi-border`、`--hmi-text-primary`、`--hmi-text-muted`、`--hmi-energized`、`--hmi-deenergized`、`--hmi-unknown`、`--hmi-good`、`--hmi-alarm-high`、`--hmi-alarm-warn`、`--hmi-interlock-bg`、`--hmi-accent`。

---

## 5. REST API 与 WebSocket 协议

| 方法与路径 | 用途 | 备注 |
| :--- | :--- | :--- |
| `GET /api/project` | 获取当前工程元数据、导航列表、运行模式（`dev`/`production`）、主题列表 | |
| `GET /api/widgets` | 获取 `widget-manifests.bundle.json` 控件元数据 | 供外部工具/未来内嵌 Agent 调用 |
| `GET /api/tags` | 获取点表定义与当前实时快照 | 支持 `?group=` 过滤 |
| `GET /api/tags/{id}/refs` | 反查引用该 Tag 的画面节点与报警规则 | 与 `hmi refs` 共用 `Hmi.Core` |
| `GET /api/screens/{id}` | 获取画面 JSON（响应头带 `ETag`） | |
| `PUT /api/screens/{id}` | 保存编辑态画面 JSON（需 `If-Match` / `expectedRevision`） | 仅 `dev` 模式或授权工程师 |
| `GET /api/diagnostics` | 执行当前工程静态校验并返回结构化诊断 | 与 `hmi check` 共用 `Hmi.Core` |
| `POST /api/commands/write` | **唯一受控写点入口**（合/分闸、调档、给定） | 校验权限(P2)/读写属性/联锁/范围 → 写驱动 → 写 `IAuditSink` |
| `POST /api/simulator/set` | 仿真态强制设置任意点位值与 `quality`（模拟反馈/联锁/断线） | **仅 `dataSourceMode == simulator` 且非生产锁定开启** |
| `GET /api/assets/{*path}` | 读取当前工程 `projects/<name>/assets/` 下静态图片 | 严格路径穿越校验（禁止 `..`） |
| `WS /ws` | 实时双向通道（服务端推送 JSON 帧） | 消息类型见下表 |

**WebSocket 帧格式**：`{ "type": "<event>", "tsMs": 1733660000000, "payload": { ... } }`
- `tag_snapshot`（连接建立/重连时全量下发）
- `tag_delta`（周期合并 100ms 或变化推送：`[{ id, value, quality, tsMs }]`）
- `topology_state`（`{ screenId, nodes, ports, edges }`，仅在开关/电源变化或切屏订阅时推送）
- `project_reloaded`（`{ scope: "screen"|"tags"|"project", screenId?, revision, etag }`）
- `project_reload_error`（`{ file, diagnostics: [...] }`）
- `alarm_event`（P2 启用）
- 客户端上行订阅：`{ "type": "subscribe_screen", "screenId": "main-power" }`

---

## 6. 后台三合一数据库表结构（Phase 2 落地，现锁定契约）

默认 **SQLite（WAL + `busy_timeout=5000` + `synchronous=NORMAL`）**；全部通过 `Hmi.Storage` 仓储接口访问，DDL 保持与 **PostgreSQL + TimescaleDB** 兼容（时间统一存 UTC 毫秒 `BIGINT`，TimescaleDB 对 `tag_history` 开启 hypertable + compression + retention policy）。

```sql
-- 1. 历史时序表（按变量 TTL 定时清理 / TimescaleDB hypertable）
CREATE TABLE tag_history (
  ts_utc_ms  INTEGER NOT NULL,
  tag_id     TEXT    NOT NULL,
  val_num    REAL,
  val_text   TEXT,
  quality    TEXT    NOT NULL,
  PRIMARY KEY (tag_id, ts_utc_ms)
);

-- 2. 操作审计表（严格 Append-only 只增不改）
CREATE TABLE audit_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_utc_ms       INTEGER NOT NULL,
  actor           TEXT    NOT NULL,
  role            TEXT    NOT NULL,
  client_ip       TEXT    NOT NULL,
  action          TEXT    NOT NULL,          -- e.g. 'command.write'
  target_screen   TEXT,
  target_node     TEXT,
  tag_id          TEXT    NOT NULL,
  old_value       TEXT,
  new_value       TEXT    NOT NULL,
  interlock_tag   TEXT,
  interlock_state TEXT,
  result          TEXT    NOT NULL,          -- ok | blocked_interlock | rejected_auth | timeout | driver_error
  reason          TEXT,
  request_id      TEXT    NOT NULL
);
CREATE INDEX idx_audit_ts ON audit_logs (ts_utc_ms DESC);
-- SQLite 防篡改触发器（禁止 UPDATE / DELETE）
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

-- 3. 安全报警事件表（后端常驻独立引擎维护状态机）
CREATE TABLE alarm_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  tag_id          TEXT    NOT NULL,
  rule_type       TEXT    NOT NULL,          -- hh | h | l | ll | di_state | bad_quality
  priority        TEXT    NOT NULL,          -- low | medium | high | critical
  state           TEXT    NOT NULL,          -- active_unack | active_ack | returned_unack | cleared
  trigger_value   TEXT,
  threshold       TEXT,
  raised_at_ms    INTEGER NOT NULL,
  acked_at_ms     INTEGER,
  acked_by        TEXT,
  returned_at_ms  INTEGER,
  message         TEXT    NOT NULL
);
CREATE INDEX idx_alarm_state_ts ON alarm_events (state, raised_at_ms DESC);

-- 4. 用户与角色表（P2 登录鉴权）
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL,            -- viewer | operator | engineer | admin
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL
);
```

> **Phase 1 衔接**：`Hmi.Runtime` 通过 `IAuditSink` 写审计，Phase 1 提供 `JsonlAuditSink`（只追加写本地运行日志目录），Phase 2 替换为 `SqliteAuditSink`，调用方零改动。

---

## 7. CLI 静态校验与诊断码（`Hmi.Cli`）

命令入口：
- `dotnet run --project backend/Hmi.Cli -- check projects/dec-12mw-demo [--json] [--manifests schemas/widget-manifests.bundle.json]`
- `dotnet run --project backend/Hmi.Cli -- refs projects/dec-12mw-demo <tagId> [--json]`

| 诊断码 | 级别 | 检查内容 |
| :--- | :--- | :--- |
| `HMI001` | error | JSON 语法错误或必需根字段缺失 |
| `HMI002` | error | `schemaVersion` 缺失或不受支持 |
| `HMI003` | error | 重复 ID（`tag.id` / `device.id` / `screen.id` / `node.id` / `edge.id`） |
| `HMI004` | error | 节点引用未知 `widgetId` |
| `HMI005` | error | 缺少控件 `required: true` 的 `tagSlot` 绑定 |
| `HMI006` | error | `tagBindings` 引用未定义 `tagId` |
| `HMI007` | error | Tag `dataType` 与控件槽位允许类型不兼容 |
| `HMI008` | error | 写槽位（`direction: write`）绑定了只读（`ro`）Tag，或读槽位绑定了 `wo` Tag |
| `HMI009` | error | 连线引用不存在的 `nodeId` 或 `portId` |
| `HMI010` | error | 报警阈值倒挂（不满足 `ll < l < h < hh`）或负数 `deadband` / `delaySec` |
| `HMI011` | error | Modbus `scale == 0` 或非法的字节序/功能码 |
| `HMI012` | error | 引用了不存在或越界路径（`..`）的 `assets/` 图片文件 |
| `HMI013` | warn | 不同 Tag 映射到同一设备的相同 Modbus/S7 硬件地址 |
| `HMI014` | warn | 节点坐标超出 `canvas.width/height` 边界或存在无连线孤立电气开关 |

退出码：存在 `error` → `1`；仅 `warn` 或全通过 → `0`。

---

## 8. 安全边界、离线闭源打包与 C# 集成

- **开发态（`dev`）vs 生产态（`production`）**：
  - `dev`：Vite 热更新 + `Hmi.Server` 文件监听热重载 + 允许 `PUT /api/screens/{id}` + 允许 `simulator` 写点。
  - `production`：由 `Hmi.Server` 直接托管编译混淆后的 `wwwroot/` 静态产物（`build.sourcemap: false`）；禁用 `simulator` 强写接口；写点严格校验权限与联锁；禁用任何 AI 直接写点。
- **控制写点软保护链路**（`POST /api/commands/write`）：
  1. 校验 `tag.access != "ro"`；
  2. 校验请求携带的 `confirmed == true`（前端二次确认弹窗产出）；
  3. 若请求或绑定声明了 `interlockTag`，读取服务端实时值：若为 `true` 或质量为 `bad/uncertain`，**拒绝下发**，返回 `409 { code: "BLOCKED_INTERLOCK" }` 并记录审计 `blocked_interlock`；
  4. 调用驱动写入（P1 为 `SimulatorDriver`，支持将 `cmdClose`/`cmdOpen` 联动更新对应 `status` 反馈以模拟真实断路器动作）；
  5. 写入 `IAuditSink`（包含 `oldValue`、`newValue`、`result`、`requestId`）。
- **离线打包命令（P3 正式交付形态，P1 保证前端 build 可由 `Hmi.Server` 托管）**：
  - 前端：`pnpm --dir frontend build` → 输出至 `backend/Hmi.Server/wwwroot/`（零外链 CDN，字体与 SVG 图标全部本地内联/打包）。
  - 后端：`dotnet publish backend/Hmi.Server -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false`（含 `wwwroot/`，免装 .NET 运行时，不含源码）。
- **C# WebView2 嵌入契约**：
  - URL 参数：`?mode=embed&screen=<id>&readonly=1&theme=<themeId>`。
  - 行为：隐藏顶部导航栏、屏幕切换栏与编辑工具栏，画布自适应容器并 `zoomToFit`。
  - 可选消息桥：若存在 `window.chrome?.webview?.postMessage`，推送 `{ source: "hmi", event: "ready" | "screenChanged" | "tagSelected", payload }`。

---

## 9. 关键取舍与回滚形态

| 取舍点 | 选择 | 放弃方案 | 原因与回退路径 |
| :--- | :--- | :--- | :--- |
| 实时通信协议 | 原生 WebSocket + JSON 帧 | SignalR | 更轻量、语言无关，C#/Python/CLI/浏览器零黑盒互通；封装在 `services/wsClient.ts` 与 `RealtimeHub.cs`，随时可替换 |
| 拓扑着色位置 | 服务端 `Hmi.Core` 计算并推送 | 前端本地计算 | 单源真相，C# 分析软件与多端状态一致，CLI 单测直接覆盖；数据协议已解耦，若极端高频可下沉局部缓存 |
| 控件元数据同步 | `gen-widget-ref.mjs` 产出 `widget-manifests.bundle.json` | 前后端手写两份清单 | 杜绝字段漂移；CI/门禁校验生成物与源码同步 |
| 目标运行时 | `.NET 10`（本机实测 `10.0.403`） | 强行降装 `.NET 8` | 本机即刻可用，且自包含发布不依赖客户机预装框架；若未来需嵌进 `.NET 8` 宿主进程，核心 `Hmi.Core` 无 `net10` 专有语法，改 `TargetFramework` 即可回退 |
