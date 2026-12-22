# 视觉优化、首次建工程引导与左侧工程目录树验收记录

- **日期**：2026-12-22
- **对应任务**：`.trellis/tasks/12-19-phase12-screens-widgets-fameview/`
- **交付模式**：本地仿真隔离预览（端口 `5183`，`.hmi-runtime/experience-15/`，零真实 PLC 通信与写入）

## 1. 交付范围核对

| 需求项 | 实现摘要 | 验收结论 |
|---|---|---|
| 1. 消除中文字体等宽回退（宋体感） | 在 `--hmi-font-mono` 加入微软雅黑/苹方中文无衬线回退；将检查器 `节点` 徽标与常规中文标签切回 `--hmi-font-sans`，数值输入与遥测读数保留 `tabular-nums` 等宽数字 | ✅ 已核验 |
| 2. 纯白明亮主题与清晰边框 | `engineering-light` 切为 `#FFFFFF` 纯白画布与面板主表面 + `#CBD5E1`/`#94A3B8` 清晰边框 + `#F8FAFC` 浅灰辅助底，暗色主题 `control-dark` 与工业安全语义色保持不变 | ✅ 已核验 |
| 3. 顶栏统一胶囊 + 首次建工程引导 + 移除「返回默认工程」 + 左侧多级工程目录树 | 后端扩展 `GET /api/workspaces` 返回 `defaultScreen`/`screens`、`POST /api/workspaces` 支持可选 `initialScreenTitle`；前端顶栏右侧工具按钮收口为单一 `.hmi-topbar__cluster` 胶囊并移除常规「返回默认工程」；零个人工程工程师/管理员登录自动弹出 `ProjectOnboardingModal`；左侧新增 `ProjectExplorerSidebar`（编辑态 3 页签 `工程`｜`控件`｜`变量`，点选画面切至 `控件`；运行态可折叠停靠 `工程目录`） | ✅ 已核验 |
| 4. 检查器排版字号与行距节奏统一 | 修复 `ScreenInspector` 中「画面主题」与「网格」输入框紧贴问题，统一面板标题、字段标签与表单控件垂直间距 | ✅ 已核验 |
| 5. 并发与会话边界加固 | 补齐账号切换/同账号降权/嵌入页 `1008` 会话失效隔离、画面采用与 `subscribe_screen` 同步原子性、延后重载只读保护、根工程重登清理及手动重载忙碌态保护 | ✅ 已核验 |

## 2. 自动化门禁与独立只读审查

| 门禁项 | 命令 / 范围 | 实测结果 |
|---|---|---|
| 后端构建 | `dotnet build backend/HmiPlatform.sln -c Release --nologo` | 通过（0 错误，0 警告） |
| 后端工程接口单测 | `Hmi.Core.Tests.exe -class "Hmi.Core.Tests.Workspace*"` | **11 / 11 通过**（含新增 4 项） |
| 空白工程检查 | `Hmi.Cli check projects/blank` | 通过（0 错误，0 警告） |
| 控件清单一致性 | `node frontend/scripts/gen-widget-ref.mjs --check` | 通过（43 个控件一致） |
| 前端类型检查 | `pnpm --dir frontend exec tsc --noEmit` | 通过（0 错误） |
| 前端全量单测 | `pnpm --dir frontend test -- --run` | **130 文件，2,128 / 2,128 通过** |
| 前端生产构建 | `pnpm --dir frontend build` | 通过（7.48s） |
| 格式与差异检查 | `git diff --check` | 通过 |
| 独立只读 Codex Gate | `codex-gate-visual-sidebar-20261222-final2` | **`APPROVE`**（P0: 0，P1: 0，P2: 0；只读校验前后 git status / SHA-256 一致） |
| 只读历史样本保护 | `东方电气上位机_200423/`、`界面截图/` | 0 修改 |

## 3. 真机无头浏览器视觉实测（端口 5183，1440×900）

使用 `agent-browser`（Chromium 1440×900）针对实跑 `http://127.0.0.1:5183/` 完成全流程操作并逐张人工检视截图：

1. `outputs/web-authoring/视觉优化-首次建工程引导.png`：零个人工程工程师登录即自动弹出 `ProjectOnboardingModal`。
2. `outputs/web-authoring/视觉优化-白底明亮与编辑态.png`：纯白明亮底色、清晰边框、顶栏单一右侧胶囊（`clusterCount: 1`）、无「返回默认工程」、自动进入编辑态且「画面设置」行距宽松无贴靠。
3. `outputs/web-authoring/视觉优化-节点检查器字体.png`：放置断路器后右侧检查器「节点」徽标呈清晰无衬线中文字体。
4. `outputs/web-authoring/视觉优化-左侧工程目录树.png`：左侧 `工程`｜`控件 43`｜`变量 0` 三页签及多级目录树（`主画面`、`业务弹窗`、`工程资源`），点选树中画面自动切回 `控件 43`。
5. `outputs/web-authoring/视觉优化-暗色主题核验.png`：切换暗色主题显示锐利、无样式回归。

验收完成后已清空 `.hmi-runtime/experience-15/` 中的验证数据并重启为全新空白仿真实例（0 个人工程），供直接登录体验首次引导。

## 4. 后续收口：移除独立「工程设置」并分散至各自对应位置

- **改动内容**：从左侧「工程资源」移除独立「工程设置」按钮与表单卡片（仅保留点表管理、设备管理、素材库）；工程名称改由工程节点 `···` 行内重命名（锚定 `projectEtag`）；默认主画面保留左侧主画面 `···` →「设为默认」并在编辑态右侧「画面设置」补充状态标/「设为工程默认主画面」（业务弹窗与已删画面草稿均隐藏）；工程默认主题可在工程节点 `···` 菜单或右侧「画面设置」中紧邻「画面主题」修改并即时生效（旧称「浅蓝工程」同步修正为「明亮工程」）。
- **自动化门禁与独立复核**：
  - `node frontend/scripts/gen-widget-ref.mjs --check`（43 个控件一致）、`tsc --noEmit`（0 错误）、`pnpm --dir frontend test -- --run`（**130 文件，2,159 / 2,159 通过**）、`pnpm --dir frontend build`（通过）、`git diff --check`（通过）。
  - 独立只读 Codex Gate Round 2（`codex-gate-remove-project-settings-20261222-02`）返回 **`APPROVE`**（P0: 0，P1: 0，P2: 0；含本地重命名冲突跨会话/降权护栏、保存主题后 `stale` 刷新保留预览、已删草稿隐藏默认按钮等回归复验）。
- **实机浏览器截图（端口 5183，1440×900）**：
  - `outputs/web-authoring/视觉优化-无独立工程设置-目录菜单与画面设置.png`
  - `outputs/web-authoring/视觉优化-无独立工程设置-次画面设默认.png`
  - `outputs/web-authoring/视觉优化-无独立工程设置-工程默认暗色.png`
- 核验完毕后已再次清空 `.hmi-runtime/experience-15/` 并重启为全新空白 5183 预览实例，等待用户确认后统一提交。
