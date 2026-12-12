# Phase 3 视觉柔化与 AI 侧栏重设计 · 三套方案对比

> 预览文件（1440×900，全部离线自包含）：
> - [方案 A · 柔化精密工业风](./option-a-soft-industrial.html) / [截图](./option-a-soft-industrial.png)
> - [方案 B · 现代极简圆润](./option-b-modern-clean.html) / [截图](./option-b-modern-clean.png)
> - [方案 C · 深色柔光座舱](./option-c-dark-cockpit.html) / [截图](./option-c-dark-cockpit.png)

## 1. 三套方案速览

| 维度 | A 柔化精密工业 | B 现代极简圆润 | C 深色柔光座舱 |
|---|---|---|---|
| 气质 | 中控室专业设备，克制柔和 | 轻盈、留白、接近现代 SaaS | 值班座舱，沉浸、低亮度 |
| 画布底 | 浅灰点阵 `#eef1f6` | 浅灰网格 `#f6f7fb` | 深石板蓝 `#0b1220` + 微光网格 |
| 表面层级 | 白卡 + 浮层 + 1px 淡描边 | 纯白浮卡 + 极淡描边 + 柔和阴影 | 深色浮层 + 玻璃模糊 + 青色描边 |
| 圆角阶梯 | 8 / 10 / 12 | 12 / 14 / 16 / 999 | 10 / 12 / 14 / 999 |
| 主色 | 雾蓝 `#2f6fed` | 靛蓝 `#4f46e5` | 青蓝 `#38bdf8` |
| 带电 / 失电 | `#d93a3a` / `#94a3b8` | `#ef4444` / `#9ca3af` | `#ff5a6a` / `#64748b` |
| 告警 / 正常 | `#d97706` / `#16a34a` | `#f59e0b` / `#10b981` | `#fbbf24` / `#34d399` |
| 信息密度 | 高（适合工程师长时编辑） | 中（编辑 + 演示都好看） | 中高（适合值班大屏/暗环境） |
| 风险 | 与现状差异适中，落地最快 | 留白增大，小屏需压缩 | 需要完整暗色 Token，工作量大 |

## 2. 右侧 AI 助手重设计的共同结论

三套方案都按同一结构重写，落地时可直接复用：

1. **头部**：`AI 助手` 标题 + 模型状态胶囊（已连接 / 模型名）+ 设置齿轮，不再把模型配置塞进侧栏正文。
2. **上下文条**：显示「当前选中节点 · 关联连接数 · 联锁数」，让用户知道 AI 看到的是什么。
3. **消息流**：用户消息右对齐浅色气泡；助手消息白卡/深卡，正文与工具轨迹分离。
4. **工具轨迹**：默认折叠为一条「工具轨迹 · N 步」摘要，展开后逐步显示读取/校验/生成结果，避免长日志淹没对话。
5. **Diff 提案卡**：统计胶囊（+节点 / ~节点 / -连线）+ 逐行变更（左侧增/改/删色条 + 变更码），“应用到画布 / 查看完整 JSON / 撤销”三键并排。
6. **快捷提示**：3 个 chips（生成联锁说明 / 导出本次 Diff / 检查命名规范），降低首次使用门槛。
7. **输入区**：悬浮一体式卡片（附件 + 占位提示 + 发送圆钮），与消息流有明确层级分隔。

## 3. 落地 Token 建议（以选定方案为准）

```css
/* 示例：方案 B */
--hmi-radius-sm: 12px;
--hmi-radius-md: 16px;
--hmi-radius-lg: 20px;
--hmi-surface: #ffffff;
--hmi-surface-2: #f6f7fb;
--hmi-border: #eceef4;
--hmi-shadow-card: 0 8px 24px rgba(20, 30, 60, .06);
--hmi-accent: #4f46e5;
--hmi-energized: #ef4444;
--hmi-deenergized: #9ca3af;
--hmi-alarm-high: #f59e0b;
--hmi-good: #10b981;
--hmi-font-sans: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
```

暗色方案需额外提供 `[data-theme="dark"]` 下的同名 Token，并保证：
- 带电/失电/告警/正常对比度 ≥ 4.5:1（文字）与 ≥ 3:1（图形）；
- 画布网格与连线在暗底下不产生摩尔纹；
- 报警浮条与报警中心仍保持现有 `z-index` 层级。

## 4. 交给 DSH 落地的改造清单

1. `frontend/src/core/themes.ts`：替换/新增主题 Token（圆角、表面、阴影、主色、安全色）。
2. `frontend/src/index.css`、`app.css`、`canvas.css`、`panels/panels.css`、`widgets/_shared/widgets.css`：按 Token 收敛硬编码颜色与圆角。
3. `frontend/src/editor/WidgetLibrary.tsx`、`Inspector.tsx`、`EditorToolbar.tsx`：控件库分组/行高/搜索框、属性面板卡片化。
4. `frontend/src/ai/AiSidebar.tsx`、`ProposalDiffCard.tsx`、`AiSettingsModal.tsx`、`ai.css`：按第 2 节结构重写。
5. 保持既有交互契约不变：`data-faceplate` 点击、X6 单事务应用、`If-Match`、Undo/Redo、账号切换清理会话。

## 5. 建议

- 若目标是**尽快稳定落地、兼顾现网可读性**：选 **A**。
- 若希望**整体观感明显现代化、同时不牺牲编辑效率**：选 **B**（推荐）。
- 若现场多为**暗环境值班大屏**，或希望与深色 IDE 统一：选 **C**，但需额外一轮暗色 Token 适配与对比度验收。

可混合：例如采用 **B 的圆角与留白 + A 的画布密度**，或 **C 的深色画布 + B 的 AI 侧栏**。请在选定后告知是否需要混合。
