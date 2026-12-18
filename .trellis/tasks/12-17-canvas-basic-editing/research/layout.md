# 第二批接口

各包先按此约定实现，其他在途文件不要修改。原有契约不破坏。保持同一编辑会话的权限、撤销和 AI 选择边界。

## A 与 B 之间

- A 在 canvas/selectionEditing.ts 的 CanvasCommand 字符串联合类型中增加 alignLeft、alignCenter、alignRight、alignTop、alignMiddle、alignBottom、distributeX、distributeY、bringToFront、sendToBack、bringForward、sendBackward、group、ungroup。alignCenter 对齐 x 中心，alignMiddle 对齐 y 中心。B 用现有 EditorShell 与 EditorToolbar 的 onCommand 调用。
- A 在 CanvasEditorState 增加可选字段 selectedNodeIds?: string[]、selectionUnitCount?: number、canGroup?: boolean、canUngroup?: boolean、canResizeSelection?: boolean。节点数继续用 selectedNodeCount，按组计算单元数用 selectionUnitCount。现有锁定和标签状态优先。A 在 selectionEditing.ts 导出 CanvasBatchPatch { dx?: number, dy?: number, width?: number, height?: number }。B 在 EditorShellProps 增加 onBatchEdit?: (patch: CanvasBatchPatch) => void 与 onAddVariable?: (tagId: string, client?: Point) => void，A 在 App.tsx 传递并调用对应 HmiCanvas 方法。B 不改 App.tsx。
- 单层组合。Ctrl+G 组合，Ctrl+Shift+G 取消组合。不隐式破坏已有分组。选中组合后对齐、分布视为一个整体。批量位移按画布坐标，宽高是所选各个控件的新尺寸。尺寸和位置必须为有限数值，尺寸大于 0。空输入不改。旋转控件按可见边界。至少两个单元才可对齐，至少三个才分布。负间距时提示并不改画面。保持组内部相对次序、真实端点与变量，避免递归联动。受影响内部折点随同向位移平移一次。
- B 左侧保留控件库，新增变量入口。不依赖点表弹窗。拖动用专用 MIME，不把变量编号当控件编号解析。点击添加或拖到画布由 A 在会话当前已保存点表中再次取变量，按缩放坐标居中，单次写入历史。只允许编辑画面。禁止将外部任意文本直接当变量创建。首版拖入新建，原控件绑定仍用属性面板，避免覆盖原有连接。

## C 提供

- 仅给 ScreenNode 增加可选 groupId（TS 为 groupId?: string，C# 记录末尾 string? GroupId = null，JSON Schema 为非空且非纯空白字符串）。分组只用于编辑，不改连线和控件清单。确保旧画面省略该字段时可读写。A 负责 X6 持久化和复制时重建 groupId。
- C 创建 frontend/src/editor/variableWidget.ts，导出常量 VARIABLE_DRAG_MIME = 'application/x-hmi-tag-id' 和函数 variableWidget(tag: TagDefinition)。返回带判别字段的联合类型 { ok:true, widgetId:'numeric-box'|'status-badge', props:Record<string,unknown>, tagBindings:Record<string,string>, width:number, height:number } 或 {ok:false,reason:string}。数值六类选 numeric-box，value 绑定原编号，label 用名称，unit 沿用原单位，整数默认 0 小数，浮点默认 1，简单 0.00 等格式可保留。宽 180 高 56。bool 选 status-badge，state 绑定原编号，文案为名称加“是”或“否”，用中性颜色，不臆测合闸或报警。宽 168 高 36。只写、string 或不支持类型给出简短中文原因。A 调用时同现有 widgetDefaults 合并。B 用同一函数决定是否可拖动，并显示类型和不可用原因。
