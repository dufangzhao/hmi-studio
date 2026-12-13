# 第五阶段首批接口约定

本文件固定并行实现的边界。第一批三包互不修改对方文件。新界面组件先接受参数与回调，实际服务和主程序由第二批接入。共享的 TagsJson、TagDefinition、TagRefsResponse、TagsVersion、TagRuntimeValue、DiagnosticsReport、ScreenJson 均从 frontend/src/contracts 引用。所有可视文本使用中文。

## A 与 B、D 的接口

- POST /api/tags/import/parse。开发模式且工程师或管理员，multipart/form-data，单个 file 及可选 sheetIndex（从 0 起，不传默认 0）、encoding（auto、utf-8、gb18030，仅 CSV）。不要要求先写入工程。成功 200 返回 ParsedTagSheet。严格限制文件、展开量和单元格总量，建议 10 MiB 输入、64 MiB 解压、1万数据行、128 列、50万非空单元格、单格 8192 字符，超限给出明确错误，不截断。支持取消。错误返回 400、413 或 415 和 {code,message}，消息适合用户。401/403 延用原规则。列序保留，空列不左移。不执行工作簿代码或公式。
- ParsedTagSheet = { sheets: string[], sheetIndex: number, rows: { rowNumber: number, cells: (string | number | boolean | null)[] }[], warnings: string[] }。rowNumber 是从 1 开始的工作表行号，CSV 按逻辑记录编号。CSV 编号按文本保留，Excel 数值类型需如实反映。只返回选中页。空表返回空行数组供前端切页。
- 当选定工作表有错误单元格时，HTTP 400 的 INVALID_TAG_CELL 返回 message、sheets 与 sheetIndex，无数据行。D 必须沿用 apiClient 的 HmiApiError(status, detail)，保留整个响应对象。向导据此关闭本页预览并允许改选有效页。普通 Error 即使带有 detail 也不能替代该异常类型。
- POST /api/tags/validate。相同权限，JSON 请求为 { catalog: TagsJson, draftScreen?: ScreenJson }。使用同一候选清单校验磁盘画面与可选未保存画面。成功执行校验即返回 200 DiagnosticsReport，包括可解析的无效候选。格式错误可返回 400。不能改盘、改实时数据、改审计或通知重载。诊断项要提供 severity、code、file、path、message。涉及不兼容绑定时给出信号、控件及画面身份，避免把画面节点下标误报为表格行号。
- 正式保存仍用 PUT /api/tags 和 If-Match。只写完整 TagsJson，不能含 values。对已保存画面的引用失效、读写方向和数据类型不兼容应在正式保存时重验。保留原权限、备份、审计和版本冲突语义。历史有效工程加载不收紧。只针对候选导致的问题，勿阻塞修复旧工程。

## B 的交付

- 用户新增要求优先使用倍福 Modbus 和英文短名。B 在 import/index.ts 具名导出 tagTypeLabel(type: TagDataType): string 供 C、D 复用。对应关系详见 [倍福适配](beckhoff.md)。程序使用既有标准类型，界面和导出用短名。导入后先归一化再比对差异。只在从零开始的偏移模式支持 0x8000 和 16#8000。区域与偏移是两个独立字段。

- frontend/src/tags/import/index.ts 导出具名 TagImportWizard、ParsedTagSheet、TagImportWizardProps、downloadTagTemplate()、downloadTagCatalog(catalog: TagsJson)。B 独占 import 子目录。模板与导出为带 BOM 的 UTF-8 CSV，模板明确示例，导出保留原始配置，不能直接暴露实时值。
- TagImportWizardProps = { catalog: TagsJson, parseFile: (file: File, sheetIndex: number, encoding: 'auto' | 'utf-8' | 'gb18030', signal: AbortSignal) => Promise<ParsedTagSheet>, validate: (catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>, onApply: (catalog: TagsJson) => void, onCancel: () => void }。导入作为点表窗口内部视图，不弹第二个全屏模态。以 catalog 草稿生成复制候选。选页、重新选文件、取消或卸载必须丢弃旧异步结果。应用前查最新候选。导入时允许把设备、权限和 Modbus 编号规则作为明确选择，不凭空赋予写权限。
- 导出仅信号配置，设备信息仅引用设备编号，导入不修改设备列表。不传任意对象路径，明确映射并校验字段。已有编号原样匹配。保留旧历史、报警和协议子对象中的未提供字段。
- 普通表格中的前导单引号属于编号原文。只有明确带版本保护列的 HMI 导出 CSV、且该行对应的文本与保护格完全匹配时才还原原文。未改动的 HMI CSV 应能完整回读。解析服务不改写原始单元格。

## C 与 D 的接口

- C 独占 frontend/src/tags/ 下除 import/ 以外的文件。frontend/src/tags/TagManager.tsx 具名导出 TagManager 和 TagManagerProps。打开由 App 挂载、关闭卸载。使用原生模态窗口及应用明暗主题。弹窗内切换信号、设备、导入视图，不能让背后画布收到快捷键。
- TagManagerProps = { initial: TagsVersion, values: Readonly<Record<string, TagRuntimeValue>>, draftScreen?: ScreenJson, parseFile: TagImportWizardProps['parseFile'], validate: TagImportWizardProps['validate'], getRefs: (id: string) => Promise<TagRefsResponse>, onSave: (catalog: TagsJson, etag: string, signal: AbortSignal) => Promise<TagsVersion>, onClose: () => void, onReload: (signal: AbortSignal) => Promise<TagsVersion> }。用 initial.tags.devices 和 initial.tags.tags 构建 schemaVersion 1.0。values 由 D 接到实时数据，只作查看。当前画面草稿由 D 在 validate 中随候选传送。若并行 B 模块尚未生成，C 先完成信号及设备表单逻辑，再导入同一 index.ts，不能创建替代模块或同名类型。
- C 处理草稿、变更状态、引用、手动增删、导入视图、重新加载确认和错误显示。遇到 409 不覆盖，保留未保存修改。保存成功用 onSave 的返回值整体更新版本。手工删除先调用 getRefs 并检查 draftScreen。D 接入前端状态和 HTTP，请勿在 A/B/C 中改动 App、现有服务或其他工作包。
