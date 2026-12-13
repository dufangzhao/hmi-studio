# 拾取元素设计

依据第三阶段定稿的 D4 和用户对第四阶段的确认。现有编辑器用 `selectedNodeId` 与 `currentDraftScreen` 发送草稿，后端目前仅在提示中写入节点编号。

## 交互与数据

1. 编辑态且 AI 可用时显示“选择控件”开关。开启后切到 AI 页签，显示明确的选中状态和选择光标。再次点击或按 Esc 退出。退出时保留最后一个普通选中节点，方便继续提问。切换到属性页时结束选择。
2. 复用 X6 单节点选择和现有选中条。拾取时左键选择一个节点，避免误拖、连线、缩放变形和设备弹窗。移除目标同步清除节点选择。清空、切屏、会话变化或节点删除后不保留旧标识。保留中键平移和视口缩放。
3. 侧栏提供紧凑摘要和可展开详情。显示节点字段、画面和绑定关系，长编号可读。名称优先使用草稿的 `label`，其次使用 `text`，缺失时显示可识别的控件名或编号。发送前复核节点仍属于当前草稿。
4. 沿用消息接口。后端从现有已解析的有效画面中按节点编号精确匹配，用结构化 JSON 提供 `screenId`、`nodeId`、`widgetId`、`label` 和 `tagBindings`。设备文字只作为数据。沿用草稿优先、版本校验和现有权限。模型不接收额外运行值或整份点表。

## 兼容与撤销

项目文件和 API 请求格式沿用现有版本，普通选择仍可用于 AI 提问。复用 AI 设置期间的发送保护和已有草稿审核流程。若要撤销本阶段功能，可独立撤销前端拾取交互和后端选中详情，不影响已保存画面。

## 追加需求：模型选择

用户要求简化配置并增加“获取模型列表”。参考 [Codex](https://developers.openai.com/codex/models/) 和 [Antigravity](https://antigravity.google/docs/models/) 的模型选择方式，以及 [DSH](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.zh.md) 的密钥管理。沿用 HMI 的明暗主题和现有 OpenAI 兼容服务。

- 主表单依次为接口地址、API 密钥、可手填或从列表选择的模型。高级设置默认收起。保存和测试沿用已有接口和数值范围。
- 浏览器按需发送 `POST /api/ai/models`。JSON 使用 `baseUrl`、可选 `apiKey`、`clearApiKey` 和 `timeoutSec`。成功返回 `{"models":["model-id"]}`。沿用开发模式和工程师以上权限。查询仅用于发现模型，配置文件只在用户明确保存时写入。
- 后端按现有同端点规则解析凭据，向兼容接口发送 [GET /models](https://developers.openai.com/api/reference/resources/models/methods/list)，读取 `data[].id`。换地址不携带原地址保存的密钥。沿用已禁用重定向和 Cookie 的请求客户端，服务商错误正文和密钥不得返回前端。
- 列表仅存在于本次窗口和当前连接中。加载、取消、空列表、失败均保留手填内容。点击结果只更新模型字段。连接测试由用户另行发起。

## 对话输入框

根据用户最新截图调整第四阶段的输入区。参考 [Codex 的模型入口](https://developers.openai.com/codex/models/) 和 [DSH 的附件操作](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/attachment/attachment/README.md)，沿用方案 D 的颜色、圆角和焦点样式。输入区上部按文字行数增长，底部使用加号、当前模型及下拉箭头、圆形发送箭头。发送期间由停止按钮替换箭头。附件置于输入区上方，可以看见图片缩略图、文件名和移除操作。

### 前后端约定

- `POST /api/ai/chat` 在原有请求顶层增加可选 `model` 和 `attachments`。无临时选择时沿用已存模型。显式选择仅适用于当前对话的后续请求。保存模型设置、清空对话或切换用户后回到配置中的默认模型。
- 附件为 `{name: string, mediaType: string, dataBase64: string}`。使用不含 data URL 前缀的标准 Base64。每次最多 4 个，单文件不超过 5 MiB，总计不超过 10 MiB。UTF-8 文字文件每个最多 256 KiB。支持 PNG、JPEG、WebP、PDF、TXT、MD、CSV、JSON、LOG。发送时按扩展名映射到 `image/png`、`image/jpeg`、`image/webp`、`application/pdf`、`text/plain`、`text/markdown`、`text/csv`、`application/json`、`text/plain`。
- 附件只随本轮最后一条用户消息提交。允许仅附件，此时消息正文为空。历史记录保留文件名与原文，后续轮次不重复上传文件。前端在读取期间保护输入，切换会话后丢弃过时的文件和模型列表。编辑草稿和运行抽屉相互隔离。
- 后端复用已有模型配置与鉴权，仅在内存中覆盖当前请求的模型 ID。按 [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 把图片转换成 `image_url` 数据，PDF 转成 `file`，文本文件转成用户消息中的文本段。纯文字继续用原有字符串。附件内容只作为用户数据，避免把它拼成系统指令、访问客户端本地路径、保存文件或写入日志。
- 校验数量、编码、格式和大小，错误提示支持用户修正。使用原有工具调用及审核路径。模型能力取决于用户选定的服务，模型不接受附件时向用户说明。

## 实物图与端口

按最新主接线图截图改进实物图和多状态设备图。保持工程文件、节点尺寸、端口位置和拓扑不变。设备图按比例完整显示，名称、规格与实时测量值使用独立的空间。优先保留图形可读尺寸，避免大面积不透明的说明框。柜内单元数以原图为准，不根据点位或端口数量推算。

画布使用已有连线的两端和启用端口计算可见接点。运行时只标出实物类控件真正接有外线的端口，标记不接受鼠标操作。编辑时保留全部启用的连接手柄。控件从真实端口位置向图形或明确的设备边框画短引线，按各端口状态分别着色。引线不得穿过读数、名称或对侧端口。短联络线的文字与线身错开。以上均为显示处理，不写入画面。

### 属性中的连接点

用户进一步要求在控件属性中自定义连接点。对 equipment-image 和 state-equipment 开放此项。旧工程继续使用清单和 enabledPorts。用户编辑时才写入节点 props.connectionPoints，完整列出每个点的 id、side、offset。缺省沿用旧规则，空数组表示无点，显式列表优先，编辑时清理同节点的旧 enabledPorts。位置仅用于显示，连线依旧引用稳定的 id。连接点依照原设备拓扑角色参加计算，不改变固定电气符号或母线。

- id 保留旧 top/right/bottom/left 或使用 p1、p2 等独立编号。新点用最小未占用的正整数编号，删除中间的点不重排其它编号。side 为 top/right/bottom/left，offset 是 0 到 1 的有限数。上、下边从左向右计，左、右边从上向下计。禁止重复编号或同一物理位置，角点也要检查。无效数据由工程检查和保存接口拒绝。
- 属性页在同一区域提供“添加连接点”、边、位置百分比、已接线状态、移除及直观位置提示。已接线点和锁定项有明确的保护提示。编辑复用现有草稿和撤销机制。画布使用 resolveBusbarPorts 已有入口解析实际位置，WidgetRenderProps.visiblePorts? 为 readonly WidgetPort[]，编辑时包含所有启用点，运行时只含已接线的点。未编辑属性时不改旧工程。撤销或删除新增连接后撤回该属性可以恢复原方案。

### 电源与设备信息标签

R14 的绿框标注了参照对象。复用开关名称现有的主题底色、细边框、小圆角、字重、等宽字体和留白。截图上的红绿标注线不进入画面。电源名称优先放在符号左侧，避开上方开关位号。首次显示前检查左侧空间。空间不足时将标签移到上方，平移后有足够空间时恢复到左侧。实物图和多状态设备图沿用独立说明区，每个名称、规格、读数和带灯状态各用一个完整标签。保留故障色、质量异常虚线和方向独立的引线。按可用宽度自然换行，避免挤压图片和遮住柜底。无须更改节点、端口、信号、工程文件和其余测点区。

## 单独编辑标签

用户希望直接点选和拖动上一轮统一的标签，双击更改文字，在右侧编辑详细属性。标签属于原控件，沿用其选择权限、画面草稿、历史和保存流程。移动标签只改它相对于自动位置的偏移，整台设备移动时标签跟随。保留自动排版原来的空间，不让其它标签、设备图和连接点跟着一次拖动重新排列。恢复自动位置时去掉偏移。运行时不显示编辑标记。

### 三包共用接口

- 目标由 nodeId 和 labelKey 确定。普通标签使用 `label`，规格使用 `subtitle`，设备叠加项使用 `overlay:0`、`overlay:1` 等原始 props.overlays 数组下标，不能使用显示排序后的下标。覆盖共享开关、电源、实物图、多状态设备图和同类电气符号名称。独立 text-label 的 `text` 保留原生节点拖动和检查器，仅增加双击就地编辑。动态故障、禁止操作提示、信号值本身均不作为任意文本。
- 属性保存在节点 `props.labelStyle`、`props.subtitleStyle` 或对应 `props.overlays[i].labelStyle`。均可省略。仅写改过的字段。样式为 `{ dx?: number, dy?: number, fontSize?: number, bold?: boolean, color?: string, background?: boolean, border?: boolean }`。dx/dy 为未缩放画布像素。字号 8–48，文字色仅 #RRGGBB，底色与边框走主题，缺省沿用控件。清除某字段用 null，不能注入任意 CSS。保持设备的旧 x/y 排序、状态着色、绑定、连接点和其它属性。文本仍用原字段。value 类型的 label 为新增可选前缀，unit 和 decimals 沿用原字段。小数位 0–6。不得改数值或重写信号。
- J1 在 `frontend/src/core/editableLabels.ts` 导出 `LabelStyle`、`LabelPatch = { text?: string, unit?: string, decimals?: number, style?: { [K in keyof LabelStyle]?: LabelStyle[K] | null } }`、`readLabelStyle(props: Record<string, unknown>, key: string): LabelStyle`、`readEditableLabel(node: ScreenNode, key: string)` 返回 `{kind:'label'|'subtitle'|'led'|'badge'|'value'|'text', text:string, style:LabelStyle, unit?:string, decimals?:number, slot?:string} | undefined`、`patchLabelProps(node: ScreenNode, key: string, patch: LabelPatch): Record<string, unknown>`。从明确的字段安全读写。J2 和 J3 共用上述模块。现有 props 允许可选扩展，采用显示层限定的字段，不新增服务端写入和协议。
- J2 在标签文字的外层实际标签标记 `data-label-key`。独立文字注明 `data-label-key="text"`。编辑状态的标签可命中，使用 `translate` 保留原 transform；拖动临时位移由 J1 在命中元素添加 CSS 变量 `--hmi-label-drag-x` 和 `--hmi-label-drag-y`（含 px，仅增量），J2 叠加到已存 dx、dy。J2 负责运行和编辑显示，不注册交互监听。不可裁掉拖到设备外的标签。J1 在画布通过 `data-label-key` 委托事件和高亮，保护模式切换、缩放、锁定、输入法和设备交互，使用现有历史和保存接口。
- J1 在 CanvasEditorState 新增 `selectedLabelKey?: string | null`，selectedNodeId 是所属设备。App 和 EditorShell 透传到 Inspector 的 `selectedLabelKey?: string | null`、`onClearLabelSelection?: () => void`。J3 在 Inspector 使用这两个可选 prop 和现有 onUpdateNode({props})；结束标签编辑可回到设备属性。选中标签时禁用删除整机和移动整机。切屏、撤权、Esc、切回普通选择或 AI 选择后，清理在途交互。

### 验收

点击空白不应写盘。单次拖动或确认改字只产生一步可撤销改动。拖动时可连续预览，释放后保存位置，Esc 取消。双击时显示预填文字输入框，Enter 或失焦确认，Esc 取消，输入法选词不提交。双击温度仅编辑说明。属性面板改动须即时反映到标签。检查拖到设备外后再次选中、跨缩放拖动、撤销/重做、锁定、故障提示、切屏与模拟工程重载。用户的示例文件保持原样。
