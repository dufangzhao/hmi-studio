# 个人仿真工程与版本

## 适用范围

使用同一套登录服务。站点默认工程由原有配置决定。启用个人工程时，每个工程师或管理员只能管理自己名下的个人工程。没有跨账号浏览、共享发布或生产设备投运。单个站点部署使用独立的账号库和个人工程目录，两者需要一起保管。

开发模式的仿真站点默认使用账号数据库所在目录下的 `workspaces`。生产模式须显式设置 `HMI_WORKSPACE_ROOT`，同时默认工程须为仿真工程。不要把个人工程放在静态网站或素材目录下。生产站点的默认工程仍拒绝开发写操作。个人工程不会启动真实采集或设备写入服务。

## 接口

工程管理要求工程师或管理员登录。列表只返回当前用户的项目。

| 请求 | 输入 | 响应 |
|---|---|---|
| GET /api/workspaces | 无 | `{projects:[{id,name,versions:[{id,createdAt}],defaultScreen?,screens?:[{id,title,kind}]}]}` |
| POST /api/workspaces | `{name,template,initialScreenTitle?}`，template 可为 blank 或 current；仅 blank 使用可选首张画面名（1–100 可见字符，留空默认“主画面”） | 201 和工程摘要（含 `defaultScreen`、`screens`） |
| POST /api/workspaces/{id}/publish | 空 | `{id,createdAt}`，服务端校验已保存内容后生成只读版本 |
| POST /api/workspaces/{id}/copy | `{name,version?}` | 201 和新草稿摘要（含 `defaultScreen`、`screens`），指定 version 时使用发布快照 |
| GET /api/workspaces/{id}/export | 可选 version 查询参数 | application/zip |
| POST /api/workspaces/import | multipart，file 和可选 name | 201 和新工程摘要（含 `defaultScreen`、`screens`） |

## 数据约定

- 工程与版本 id 为服务端生成的 32 位小写十六进制串。createdAt 为 Unix 毫秒。
- `GET /api/project` 返回 workspaceEnabled。工程网页、资源、业务请求和 WebSocket 共享查询参数 `workspace` 与可选的 `version`；跨工程定位画面或直达编辑可使用 `?screen=<id>&edit=1`（前端加载后自动清理一次性 `edit` 参数）。用户身份及管理请求使用站点级地址。工程切换整页加载，避免使用旧标签页的画面、测点或地址。
- 左侧工程目录（`ProjectExplorerSidebar`）统一收口个人工程列表、主画面/业务弹窗多级目录树及工程资源入口（点表管理、设备管理、素材库、已发布版本）；不再提供独立的「工程设置」入口——工程名称改由工程节点 `···` 行内重命名，默认主画面由主画面节点菜单或右侧「画面设置」切换，工程默认主题由工程节点菜单或右侧「画面设置」切换；顶栏与常规管理区不提供“返回默认工程”按钮（仅在致命启动错误页保留兜底回退）。当 `workspaceEnabled` 为真且工程师/管理员首次登录个人工程列表为空时，自动弹出 `ProjectOnboardingModal` 引导新建空白工程、复制默认工程或导入备份。
- 个人工程的普通页与嵌入页均须隔离账号与权限状态：账号切换、同账号降权为操作员或实时连接 `1008` 会话失效时，立即隐藏旧工程并作废在途的工程读取、画面读取、保存及自动回退请求，须重新通过归属核验后方可恢复显示。
- 请求解析器按登录用户和编号选择同一份 ProjectSession、报警、历史和审计存储。从连接建立到关闭，WebSocket 使用同一工程。已发布版本独立初始化仿真运行值。发布与导入不会拷贝数据库。
- 个人工程采用 simulator 模式。仅允许启用 simulator 数据源。点表可以保留未启用的设备定义。当前工程模板包含保存的定义和图片。空白工程包含一张空白画面、一个模拟数据源及空点表。
- 导入、复制和发布先在独立临时目录写入并校验，再移动到新目录。ZIP 限 24 MB，解压后总量限 64 MB，最多 2048 项。图片每份最多 5 MB。只允许 project.json、tags.json、索引列出的 screens 下的 JSON 和 assets 内支持的图片。

## 验证与错误

| 条件 | 结果 |
|---|---|
| 未登录访问个人工程 | 401 |
| 权限不足、功能关闭、尝试修改发布版或访问个人工程下的设备通信和 AI 接口 | 403 |
| 访问其他账号或不存在的工程 | 404，禁止切回默认工程继续请求 |
| 非仿真工程、错误备份或画面引用校验失败 | 400，原工程不变 |
| 编辑冲突 | 延用项目、点表、画面的 ETag 和修订号检查 |
| 站点文件或数据库不可写 | 操作失败并记录日志 |

## 对照场景

创建空白工程并保存画面，发布后再改草稿。检查两个页面的标题分别保持对应版本。第二个账号应查不到该工程。导出备份并导入为新草稿，检查素材与画面，但不得复制用户、密钥、旧备份及日志。

## 必跑检查

[WorkspaceTests](../../../backend/tests/Hmi.Core.Tests/WorkspaceTests.cs) 验证创建、隔离、版本不可写、恢复及 ZIP 目录约束。[WorkspaceRuntimeTests](../../../backend/tests/Hmi.Core.Tests/WorkspaceRuntimeTests.cs) 验证实时连接、运行数据、生产模式和复制变量。浏览器另检查用户切换、未保存的画面、资源请求及发布模式下的控制入口。

## 易错点

切勿把一个全局“当前工程”变量用于所有账号。也不要只给 HTTP 请求附加工程编号。若 WebSocket 或图片缺少同一编号，网页会显示另一个工程的数据。新增工程相关接口必须显式使用 ProjectRequest，并加入 WorkspaceService.ScopedRoute 的允许范围。
