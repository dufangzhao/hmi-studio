# 视觉、主题、字体间距与左侧工程目录优化设计

> Active task: `.trellis/tasks/12-19-phase12-screens-widgets-fameview/`
> Date: 2026-12-22

## 1. 需求清单

1. **消除难看字体**：排查所有把中文渲染为 Windows 新宋体（NSimSun）的位置（`--hmi-font-mono` 缺少中文字体回退、`.tabular-nums` 强制切到等宽字体、`.hmi-badge` 及各类面板中文标签误用等宽字体），全部改为正常无衬线字体体系。
2. **明亮主题纯白底 + 清晰边框**：将 `engineering-light` 从偏暗蓝灰底改为干净白色基调（`#FFFFFF` 表面与画布、`#F8FAFC` 极浅壳层底），用清晰的描边（`#CBD5E1` / `#94A3B8`）突出模块、卡片、输入框与控件界限；保持工业安全语义色不变，暗色主题不受影响。
3. **顶栏整合、无工程首次引导与左侧多级工程/画面目录**：
   - 顶栏右侧工具图标合并为一个统一分组，移除「返回默认工程」按钮，移除顶栏旧的「个人工程」「画面管理」弹窗按钮。
   - 登录后若启用了个人工程且当前处于宿主工程、名下尚无任何个人工程，自动弹出引导框让用户创建第一个工程与首个画面（支持直接新建空白或导入 ZIP，也允许本次会话跳过）。
   - 将工程管理、画面/弹窗管理与工程相关资源（点表管理、设备管理、素材库、工程设置、已发布版本）收拢到左侧边栏的多级文件夹目录树中；编辑态左侧栏支持 `工程 / 控件 / 变量` 切换，选中进入某个工程的某个画面后自动切换到 `控件` 视图；运行态支持折叠/展开左侧工程目录。
4. **全局字体层级与内容间距统一**：全面梳理属性检查器（画面设置、节点属性、连线、多选批量、文字属性、变量绑定、设备关联、结构化属性）及抽屉/弹窗的字号、字重、标签色彩与纵向节奏，消除「画面主题」紧贴上方输入框、标题与数值字号倒挂、flex gap 与 margin-bottom 叠加失衡等问题。

## 2. 跨层契约增量（向后兼容）

### 后端 `GET /api/workspaces` & `POST /api/workspaces`
- `WorkspaceScreenInfo`: `{ id: string, title: string, kind: "screen" | "popup" }`
- `WorkspaceInfo` 新增可选字段：`defaultScreen?: string`、`screens?: WorkspaceScreenInfo[]`（`ListAsync` 与 `StoreAsync` 返回时填充）。
- `CreateWorkspace` 新增可选字段：`initialScreenTitle?: string`（仅 `template === "blank"` 使用；缺省或纯空白回退 `"主画面"`；含控制字符或超过 100 字符返回 400）。

### 前端路由与工作区跳转
- `WorkspaceNavigationTarget` 新增可选 `screenId?: string | null` 与 `edit?: boolean`。
- `buildWorkspacePageUrl` 在切换工程时先清除旧 `screen` / `workspace` / `version` / `edit`，再按目标附加参数。
- `AppUrlParams` 新增 `edit: boolean`（解析 `?edit=1`）；首次进入且具备编辑权限时自动进入编辑态并定位到 `控件` 面板。

## 3. 波次拆分

- **WP-1A（后端 · DSH Max）**：修改 `backend/Hmi.Server/WorkspaceEndpoints.cs`、`backend/Hmi.Server/WorkspaceArchive.cs` 与 `backend/tests/Hmi.Core.Tests/WorkspaceTests.cs`，运行后端 Release 构建与单测。
- **WP-1B（前端视觉与交互 · 主会话 Gemini 4 Neon XHigh）**：主题 Token、字体体系、统一排版间距、`TopBar`、首次引导弹窗 `ProjectOnboardingModal`、左侧多级工程/画面目录 `ProjectExplorerSidebar`、`WidgetLibrary`/`EditorShell`/`App` 集成及测试同步。
- **Gate（独立只读复核 · Codex Astra XHigh）**：核验跨层契约、权限与只读发布版边界、脏草稿保护、无硬编码颜色与全量门禁。
- **真机浏览器验收**：在隔离端口 `5183` 启动全新空白仿真体验服务（不改动 5179–5182），无头 Chromium 走查全流程并截图目视核验。
