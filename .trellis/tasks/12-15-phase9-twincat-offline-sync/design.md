# Phase 9 技术设计：`.tmc`/源码离线解析与非破坏性 Sync 架构

> 12 月 17 日执行版以[接口约定](research/interfaces.md)为准。复用 Runtime 的 ADS 变量树。Core 只保留点表来源字段。源码文件统一记录为 source。缺失标记只描述上次核对结果。任何地址变更都需要人工选择、校验、再次保存。

## 1. 解析器分层 (`backend/Hmi.Core/TwinCatOffline/` & `Hmi.Server/`)

1. **统一符号快照 DTO (`TwinCatSymbolSnapshot`)**：与 Phase 8 在线 ADS 返回的 `AdsSymbolNode` 对齐同一树形契约，使前端变量树浏览器同时支持「在线 ADS 扫描」与「离线工程上传/目录读取」。
2. **解析引擎优先级**：
   - `TmcSymbolParser`：使用安全 `XmlReaderSettings`（`DtdProcessing.Prohibit`, `XmlResolver = null`）解析 `.tmc` 中的 `<DataTypes>` 字典与 `<Symbols>` 树，递归展开结构成员、`SubItem` 与数组维度（`LBound`/`Elements`）。
   - `TpySymbolParser`：兼容早期/特定导出生成的 `.tpy` 符号清单。
   - `PlcProjSourceParser`：基于现有 `TwinCatTagSheet.cs` 扩展，结合 `.plcproj` 清单收集 `.TcDUT` 类型声明、`.TcGVL` 全局变量与 `.TcPOU` `VAR_INPUT`/`VAR_OUTPUT`/`VAR` 结构并做可控深度静态展开（防循环引用）。
3. **跨层类型复用**：直接复用 Phase 8 `AdsTypeMapper`，确保离线与在线对同一变量的 `dataType` / `rawType` / `rejectReason` 裁决 100% 一致。

## 2. Schema 兼容扩展 (`schemas/tags.schema.json`)

- 在 `tag` 上可选新增 `sourceMeta`：
  - `origin`: `"ads-online" | "tmc" | "tpy" | "tcgvl" | "xml" | "manual"`
  - `plcProject`: 源 PLC 工程/模块名称
  - `rawComment`: 从 PLC 注释提取的原始备注（与界面可编辑 `description`/`name` 分离）
  - `syncedAt`: ISO 8601 最近同步时间
  - `status`: `"active" | "missing"`（用于标记 PLC 侧已移除但 HMI 需暂留历史归档的孤儿测点）

## 3. 非破坏性 Diff 与重绑定机制 (`TagSyncDiffer`)

- 按 `(deviceId, symbolPath)` 精确匹配现有点表与新扫描快照：
  - **保留列**：`id`, `name`, `unit`, `scale`, `offset`, `alarm`, `historian`, `uiMetadata`。
  - **可更新列**：`rawType`、`rawComment`（在用户确认后刷新或升级 `dataType`）、`sourceMeta.syncedAt`。
  - **改名关联**：对“原 `symbolPath` 消失且新出现同类型孤儿变量”的条目提供推荐配对，用户确认后仅更新 `address.ads.symbolPath` 而**保持 `tag.id` 不变**，从而让画面控件绑定与 SQLite 历史表零断裂。
- 具体 Wave/WP/Gate 拆分将在 Phase 8 验收并启动本阶段时细化为 `implement.md`。
