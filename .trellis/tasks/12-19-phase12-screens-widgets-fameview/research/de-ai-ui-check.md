# De-AI UI 全项目视觉优化验收记录

- 日期：2026-12-22
- 设计基准：`tinydesign-wq/chris-skills` (`de-ai-ui` 4 步工作流：01 Unify Spacing → 02 Visual De-noising → 03 Icons & Charts → 04 Copy & Typography)
- 基线分支：`main`（`20351017` 之上，待用户确认后提交）

## 1. 核心设计落地

1. **01 间距与结构层次**：统一 8px 节奏（8 / 12 / 16 / 20px），标准按钮与输入框高度收口为 32px（工具栏 28px、微型按钮 24px），去除控件库卡片与检查器分区双层嵌套描边，单画面时顶栏 `.hmi-tabs` 紧贴标签消除右侧空轨余白（多画面仍保留 `min(100px, 30%)` 窄屏保护）。
2. **02 视觉降噪与纯中性灰阶**：
   - `engineering-light`（`#F5F5F5` / `#FFFFFF` / `#F7F7F7` / `#EFEFEF` / `rgba(17,17,17,0.09)`）与 `control-dark`（`#0A0A0A` / `#101010` / `#161616` / `#1F1F1F` / `rgba(255,255,255,0.08)`）严格遵循 `R === G === B` 纯中性灰阶，完全消除蓝紫偏移。
   - 统一克制工程蓝主色（`#2563EB` / `#3B82F6`），保留全部 35 个 `--hmi-*` 变量名、5 档圆角 Token（`6/10/14/18/999px`）与两套主题共 14 个工业安全语义色值。
   - 全局清零 CSS `backdrop-filter`、`linear-gradient`、`radial-gradient` 装饰性特效（移除暗色画布顶光、Logo 渐变、AI 头像渐变与弹窗模糊）。
   - 同心圆角层级收口：常规按钮与输入框统一 `8px`、图标/微按钮 `var(--hmi-radius-sm)`（6px），保留顶部工具组单胶囊。
   - 暗色主题白字主按钮统一加深至 `color-mix(in srgb, var(--hmi-accent) 85%, var(--hmi-bg-shell))`（默认 4.77:1 / 悬停 5.65:1），AI 停止按钮亮暗悬停对比度统一 ≥ 4.78:1（14% 混色）。
3. **03 图标与数据可视化**：
   - 清除 `widgetRegistry.ts` 缺失控件占位残留 `⚠`，全站零装饰性 Emoji。
   - `TrendDialog.tsx`、`AnalysisPlot.tsx`、`widgets/trend-panel/index.tsx` 升级柔滑面积渐变、虚线网格、垂直十字准星与平滑贝塞尔编辑态骨架，完整保留 `connectNulls: false`、孤立有效点圆点、开关量 `step: 'end'` 与提示框 HTML 转义。
   - `TrendDialog.tsx` `trendArea()` 加固 ECharts 模块守卫（`'graphic' in engine` / `'color' in engine`）、`NaN`/百分比/非法色值过滤与主题安全回退。
4. **04 字体排印与工业数据对齐**：升级 `'Inter', 'Plus Jakarta Sans', 'MiSans', 'PingFang SC', 'HarmonyOS Sans SC', 'Microsoft YaHei UI', 'Noto Sans SC'` 现代字体栈，全面覆盖表格、遥测、操作面板、趋势与抽屉 `font-variant-numeric: tabular-nums lining-nums`。

## 2. 独立只读审查与自动化门禁

- **Codex Gate（`codex / gpt-6.3-astra`, `xhigh`）**：共经 4 轮独立只读复审，最终第 4 轮（`codex-gate-deai-ui-20261222-04`）返回 **`APPROVE`**（P0: 0、P1: 0、P2: 0）。
  - 独立复核并确认：36 项明暗中性色严格 `R === G === B`；14 项工业安全色与 5 档圆角零漂移；38 个 CSS 文件硬编码颜色 / 渐变 / `backdrop-filter` 扫描均为 0；Chromium 152 + ECharts 6.1.0 实测 6 组异常/百分比/不完整色值均零异常绘制且切回主题后逐像素差异为 0。
- **最终前端全量门禁**（含两项截图验收微调后复跑）：
  - `node frontend/scripts/gen-widget-ref.mjs --check`：通过（43 个控件一致）
  - `pnpm --dir frontend exec tsc --noEmit`：通过（0 错误）
  - `pnpm --dir frontend test -- --run`：通过（**130 个文件，2,160 项全部通过**）
  - `pnpm --dir frontend build`：通过（耗时 7.84s；存在既有单包 > 500 kB 体积提示）
  - `git diff --check`：通过（退出码 0；历史只读样本目录 `东方电气上位机_200423/` 与 `界面截图/` 0 变更）

## 3. 真实 Chromium（1440×900）实机视觉验收

运行实例：`http://127.0.0.1:5183/`（仿真/空白演示工程环境，未接入现场实体 PLC；交接前已重置为 0 个个人工程的干净空白态，`GET /api/project` 返回 200）。

已逐张检视全部 10 张真机截图（`outputs/web-authoring/`）：
1. `去AI味-01-登录弹窗.png` — 登录弹窗纯白表单、圆角与主按钮对比度
2. `去AI味-02-首次建工程引导.png` — 首次建工程引导弹窗层次与留白
3. `去AI味-03-编辑态明亮全景.png` — 明亮工程编辑态三栏、扁平 Logo 与检查器
4. `去AI味-04-点表管理弹窗.png` — 点表管理三栏表格与等宽数字排版
5. `去AI味-05-设备管理弹窗.png` — 设备管理表单、必填左侧色条与读写标签
6. `去AI味-06-控件库趋势骨架与AI侧栏.png` — 控件库无双层描边卡片与趋势贝塞尔骨架
7. `去AI味-07-暗色纯中性编辑全景.png` — 暗色纯中性碳黑画布（零顶光、零蓝紫偏移）与对比度
8. `去AI味-08-暗色工程检查弹窗.png` — 暗色诊断弹窗与 SVG 警告图标
9. `去AI味-09-精修顶栏与AI侧栏-亮色.png` — 单画面紧贴顶栏标签轨与亮色 AI 侧栏抽屉
10. `去AI味-10-精修顶栏与AI侧栏-暗色.png` — 单画面紧贴顶栏标签轨与暗色 AI 侧栏抽屉
