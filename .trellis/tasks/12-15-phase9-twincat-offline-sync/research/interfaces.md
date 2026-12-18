# 文件导入与在线核对接口

## 后端分工

为复用已有 ADS 树和可绑定类型，文件解析放在 Hmi.Runtime/Ads 下，不让 Core 反向引用 Runtime。WP-9A 新建以下两个共享记录，命名空间 Hmi.Runtime.Ads。

```cs
public sealed record OfflineInputFile(string Path, byte[] Content);
public sealed record OfflineSymbolSet(string Origin, string? PlcProject, IReadOnlyList<AdsRawSymbol> Roots, bool Complete, IReadOnlyList<string> Warnings);
```

WP-9B 提供同命名空间下的 `public static class OfflineSourceParser`，入口 `public static OfflineSymbolSet Parse(IReadOnlyList<OfflineInputFile> files, CancellationToken cancellationToken)`。文件为上传副本，Path 是 / 分隔的逻辑相对路径。禁止访问宿主机文件系统或执行代码。A 只调用 B 的入口，不复制其代码。不合法输入用 InvalidDataException 返回简短中文原因，取消照常传播。TPY 单文件 origin 为 tpy，PLCopen XML 单文件为 xml，TcGVL、TcPOU、TcDUT 可配合一个 plcproj 为 source。多文件名按不区分大小写检查重复。解析不确定要警示或拒绝，不能编造类型和注释。A 处理单文件 tmc 和传输限制。B 如需先测可在临时独立测试工程中引用同名记录，不在仓库重复定义。

## 前后端分工

1. 开发模式工程师或管理员使用 `POST /api/tags/import/twincat-symbols`，multipart，重复的 files + 等量的 paths 表单值同序，文件名使用原名，paths 保留文件夹相对路径。仅允许上述扩展名，至多 256 个文件，合计至多 16 MiB。拒绝绝对路径、路径越界、重复和不合法组合。仅读上传内容，不调用设备或保存工程。
2. 用户主动在线核对使用 `POST /api/ads/snapshot`，JSON `{amsNetId,adsPort,timeoutMs?}`。沿用 /api/ads/symbols 的模式、权限、目标限制和超时。只读一次完整树，保留符号版本。失败或不完整不能推断变量已删除。
3. 两个响应都为 `{origin,plcProject?,symbolVersion?,complete,warnings:string[],nodes:Array<{parentPath?:string|null,node:AdsSymbolNode}>}`。父节点在子节点之前；根节点 parentPath 可为空。包含分组、原下标、可选说明、不可绑定条目和系统项，前端默认隐藏系统项。节点的 symbolPath 全局唯一。保留数组边界。异常按原有 {code,message} 约定。数组、递归、总节点数、内存和解压前的上传体均需有界，超限明确报错或标为不完整。
4. 可选标签字段 `sourceMeta?: {origin:'tmc'|'tpy'|'xml'|'source'|'ads-online',symbolPath:string,rawType:string,plcProject?:string,rawComment?:string,syncedAt?:string,symbolVersion?:number,status?:'active'|'missing',arrayBounds?:string}`。缺省字段不补写。syncedAt 用 ISO 时间。status 是上一次核对结论，仅记录证据，不参与采集决策或冒充实时质量。用户明确标记缺失才落盘，不移除地址、历史或画面绑定。没有证据的字段不猜测。
5. C 按 [同步接口](sync-api.md) 在 frontend/src/tags/import/twinCatSync.ts 导出纯函数，D 实现界面。C 在契约中导出 TwinCatSnapshot、TagSourceMeta，提供 apiClient.readTwinCatFiles(files: readonly File[], signal: AbortSignal) 和 apiClient.readAdsSnapshot(body: AdsTestRequest, signal: AbortSignal)。D 负责 TagManagementDialog.tsx 与 TagManager.tsx 注入、页面和组件测试。C、D 不互改同一文件。
6. 离线目标允许已有倍福 ADS 或模拟器。ADS 地址保存完整路径。模拟器用 sourceMeta 记录来源，后续允许显式核对并转到另一台选定 ADS 设备，须确认、避免冲突，保留变量编号和已有配置。由本机已有在线读取入口显式请求快照。不能自动联系 PLC。对现有变量按设备、完整路径匹配，不能仅凭末段相似自动重绑。同步展示新增、保留、改名候选、类型变化、缺失或无法确认、数组边界、影响绑定。冲突和类型变化默认保留，改名需要明确认可并且同型且一对一。保留原始属性，新增只读。用户选择的修改在完整校验通过后才应用到草稿，再手动保存。重复读取无差异不应仅为时间变化生成修改。
