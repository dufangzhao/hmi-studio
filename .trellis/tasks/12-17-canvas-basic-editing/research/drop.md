# 第三批变量拖放约定

仅编辑画面。按已保存点表编号取变量。只读和可读写变量可绑到读值位置，绝不改写命令或联锁。已有对象优先于空白创建。取真实最上层命中节点，注意 X6 SVG、标签、选中框、旋转、缩放及滚动。受阻时不可在其上新增控件。明确空白才沿用 onAddVariable。加号保持按钮创建。点表内容、实时质量与设备通信规则保持原样。

### C 提供纯函数

在 frontend/src/editor/variableBinding.ts 导出如下 API。由 A 调用。B 仅引用类型。

```ts
export interface VariableBindingOption {
  key: string
  label: string
  currentId?: string
  note?: string
  confirm?: boolean
}
export function bindingOptions(node: ScreenNode, tag: TagDefinition, tags: ReadonlyMap<string, TagDefinition>): VariableBindingOption[]
export function bindVariableToNode(node: ScreenNode, tag: TagDefinition, key: string, tags: ReadonlyMap<string, TagDefinition>): ScreenNode | undefined
```

- 以 getWidgetManifest、resolveWidgetSlot 和 isTagCompatible 为准。对 ro/rw 只列 direction 为 read、类型兼容且非 interlock 的位置。动态位置限原绑定中已存在或由设备图 readEquipmentOverlays 给出的实际 slot，去重并标明编号。排除不存在的类型、未登记或不匹配的编号、锁定节点。仅同一变量重复绑定时不改动。bindVariableToNode 返回新节点，若不合法返回 undefined，若相同返回原节点。不改输入。
- 对 numeric-box、trend-sparkline、analog-gauge 的 value，当前标签或单位为空、为清单占位值，或与旧变量名称或单位相同时，跟随新变量，缺单位则清空示例单位。保留已定制名称。已定制非空单位和新单位不同，需 confirm=true，note 说明会将旧单位换为新单位（新单位缺失则清空），明确不做换算。替换时若保留自定义标题，note 提醒核对标题。不要猜量程、阈值或改变其他属性。对 status-badge 的原厂并网文案或前次自动文案，用 variableWidget 的中性文案和颜色，定制的保持不变。

### B 提供界面

在 frontend/src/editor/VariableBindingUI.tsx 提供具名导出，样式独立引入。通过 A 传入的属性直接使用，不依赖画布内部方法。

```ts
export function VariableDropHint(props: { client: Point, tone: 'bind'|'choose'|'reject'|'create', message: string })
export function VariableBindingDialog(props: {
  widgetName: string, nodeId: string, tag: TagDefinition, options: readonly VariableBindingOption[],
  tags: ReadonlyMap<string, TagDefinition>, onConfirm: (key: string) => void, onCancel: () => void
})
```

- 使用主题色。提示在指针旁避开视口边缘，pointer-events:none。B 的 CSS 对 A 在目标 .x6-node 上临时设置的 data-hmi-drop="bind|choose|reject" 提供醒目的描边，不改变尺寸，不影响其他控件。A 清理属性。选择窗口使用原生 dialog.showModal()。单位置已占用时明确列出原、新变量，按钮“替换绑定”。多个时明确选择位置后才能点“绑定”或“替换绑定”。重复项不可提交。展示 note。Esc、取消、关闭、键盘、焦点可用。在调用 onConfirm 前先关闭自身 dialog，让 App 已有弹窗守卫正常工作。
- VariableLibrary.tsx 增加可选 onVariableDrag?: (id: string | null) => void，变量 dragstart 报告 id，dragend 报告 null。WidgetLibrary.tsx 同名可选参数向下传递。用简洁文字说明“拖到控件绑定，拖到空白处新建”，不要让原来的卡片目标类型看起来是唯一操作。保留专用 MIME 与加号。

### A 负责主流程

- A 管理 EditorShell、App、canvas。EditorShell 传递 onVariableDrag。拖动预览使用本次 dragstart 的编号，因为浏览器通常不能在 dragover 读取数据内容。drop 复查专用 MIME。通过最新画布状态判断真实目标，不能依赖初始 props.screen 或已选节点。保护锁定组。没有合适位置应提示，不能新建。已有绑定不同或 confirm=true 或有多个候选才显示 B 的窗口。单个空位置立即绑定。重复时给出简短反馈。成功时提供可观察的反馈。
- 绑定前再次检查身份、会话、点表、目标及候选位置，过期结果拒绝，保留现有权限检查。一次历史操作，正确刷新草稿及属性面板。拖动结束、Esc、弹窗、切换模式、取消或组件卸载不能留下提示或高亮。不要在拖动时修改工程。原有控件拖拽独立。测试注意 EditorShell 现有用例直接调用组件函数，按需拆小组件或升级测试，不降低断言。
