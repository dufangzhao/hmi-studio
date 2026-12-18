# Phase 9 · TwinCAT 离线工程变量导入与在线变更同步

> 所属总任务：[`12-15-twincat-ads-roadmap`](../12-15-twincat-ads-roadmap/prd.md)  
> 前置依赖已完成。[第八阶段](../archive/2026-12/12-15-phase8-ads-readonly/prd.md)已确立 `address.ads` 与双层类型映射规范。

## Goal

使上位机工程师无需现场连接运行中的 PLC，即可直接从 TwinCAT 3 工程产物与源码（优先完整解析编译后的 `.tmc` / `.tpy`，兼容 `.plcproj` + `.TcGVL` / `.TcPOU` / `.TcDUT` 与 PLCopen XML）导入完整层级变量树生成点表；并在后续 PLC 工程升级（增删变量、重命名、更改类型/注释）时，通过**非破坏性 Diff 同步向导**与在线 ADS / 离线工程对账，绝对不覆盖用户在上位机已手工配置的中文名称、工程单位、报警上下限、历史采集与画面绑定。

## Requirements

- **R1 · 离线工程文件优先解析栈**
  - **第一优先 `.tmc`（TwinCAT Module Class）**：直接解析完整 `DataTypes`（含结构体、功能块、枚举、一维/二维、`1-based` 数组边界、嵌套成员）与 `Modules/DataAreas/Symbols`，完整展开像缩比台 `Untitled3_TC3/Application.tmc`（旧基准 2,938 项，按[现行分类](research/sample-counts.md)为 2,926 个业务变量、93 个系统项，深度 6）级别的工程变量树。
  - **第二优先 `.tpy` / PLCopen XML / 多源码协同（`.plcproj` + `.TcGVL` + `.TcPOU` + `.TcDUT`）**：在用户仅提交未编译源码目录时，通过 `.plcproj` 索引跨文件展开 `STRUCT`/`FB` 与 GVL `{attribute 'qualified_only'}` 命名空间。
- **R2 · 统一变量树与过滤能力**
  - 复用 Phase 8 变量树筛选模型（系统变量隐藏、类型筛选、按节点路径批量导入、自动标明不可直绑叶子类型原因）。
- **R3 · 点表溯源与非破坏性 Diff 同步**
  - 为导入测点记录可选 `sourceMeta`（来源格式、`symbolPath`、原始 PLC 注释、工程模块名、最近同步时间戳/符号版本）。
  - 重新导入新版 `.tmc` 或重新连接在线 ADS 扫描时，自动比对现有点表并分类展示：
    1. `新增变量`（PLC 新加、点表暂无）；
    2. `待迁移/改名候选`（提供同 `rawType` / 相近路径重映射建议，支持手动匹配以保留既有画面 `tagId` 与历史数据库连续性）；
    3. `类型/数组边界变更`（提示变化并标出是否影响已有控件绑定）；
    4. `PLC 已删/失联孤儿点位`（标记失效而不静默删除历史数据）。
  - 同步应用时**默认锁定保留**用户的 `name`（中文显示名）、`unit`、`scale`/`offset`、`alarm`、`historian` 与画面 `bindings`。
- **R4 · 离线工程路径与 XML 安全防护**
  - 严格禁用 XML 外部实体（XXE）与不安全反序列化；目录导入限制文件白名单并拒绝路径遍历与修改原始工程目录。

## Acceptance Criteria

- [x] **A1 · 缩比台 `.tmc` 只读全量解析实测**：针对只读隔离复制的 `Untitled3_TC3/Application.tmc`，离线解析出的顶层/叶子变量数、深度与数据类型与实际工程一致，导入流程不修改源工程目录任何文件。
- [x] **A2 · 无编译源码回退解析**：仅导入 `.TcGVL` + `.TcDUT` + `.TcPOU`（无 `.tmc`）时可展开跨文件结构体与限定 GVL 变量。
- [x] **A3 · 非破坏性 Sync 验证**：修改复制 PLC 样本中的变量（新增 2 个、改名 1 个、删 1 个、改 1 个类型），通过同步向导更新点表后，既有测点的中文名称、单位、报警阈值、历史启用与画布绑定 100% 完好保留。
- [x] **A4 · 安全与全套测试门禁**：后端 XXE/路径安全单测、前端 Diff 向导交互单测及独立只读 Codex Gate `APPROVE`。
