# Phase 3：UI 柔化、AI 侧栏重设计与 FameView 控件库扩充

## 背景

Phase 1（画布/控件契约）与 Phase 2（SQLite 历史/审计/报警、RBAC、AI 共编）已通过独立终验。用户在实机预览后提出三项体验诉求：

1. 审计日志的显示内容全部使用中文。
2. 控件库尚未覆盖历史 FameView 工程中的常用控件；编辑器左侧控件库图标显示为空白比例方框。
3. 整体 UI 偏「硬朗」，希望提供多版圆角柔化设计预览供挑选；右侧 AI 助手需要重新设计；后续前端由 `dsh / DeepSeek-v4.1-flash` 落地。

> 用户明确指令（2026-12-10）：**不再派发 Antigravity 子代理，后续实施统一交给 DSH DeepSeek。** 独立只读审查仍按协同规范由 Codex 承担。

## 范围

### 1. 审计中文化（已交付，待门禁）

- 覆盖 `backend/` 实际写入的全部 `action` / `result` / `code` / `role` / `source` / `reason` / `interlockQuality` 及布尔值。
- 审计抽屉的列表、筛选、详情三级均不得裸露英文枚举键；未知值以「未知（原文）」兜底。

### 2. 控件库扩充（FameView 对齐）

以 `东方电气上位机_200423/我的项目_200423/MyFile/` 的素材族与 `界面截图/` 的实际用法为依据，新增 8 个控件并导入可复用位图资产：

| 类别 | 控件 | 对应 FameView 素材/截图 |
|---|---|---|
| electrical | `transformer-2w` 双绕组变压器 | PT / 变压器双圈；主界面 T01/T02 |
| electrical | `thermal-relay` 热继电器 | 低压配电馈线热继电器符号 |
| control | `push-button` 命令按钮 | 启动/停止/复位/急停、合闸/分闸 |
| control | `selector-switch` 档位选择 | 测量选择、档位选择、远程/就地 |
| control | `nav-button` 画面导航 | 底部菜单（选中/未选中/划过） |
| display | `status-badge` 状态徽标 | 允许并网/禁止并网、远程/就地 |
| display | `analog-gauge` 指针仪表 | 转速表、同期表角度盘 |
| equipment | `state-equipment` 多状态设备图 | 变频(0/1/2)、整流、逆变、风机 |

配套：

- 新增 `category: "control"`（操作控制），同步 `schemas/widget-manifest.schema.json`、`contracts/widget.ts`、`WidgetLibrary` / `SwapWidgetDialog` 分类标签与兜底图标。
- 将 FameView 中可复用的 PNG 资产按族复制到 `projects/dec-12mw-demo/assets/fameview/`（开关、指示灯、按钮、显示框、电气元件、设备），供 `equipment-image` / `state-equipment` 直接引用。
- 新控件必须走 Manifest + 属性 Schema + 主题 Token，禁止硬编码颜色；默认尺寸、端口、拓扑角色、写点槽位与现有 9 个控件保持一致风格。
- 生成文档 `docs/widget-reference.md` 与 `gen-widget-ref --check` 零漂移。

### 3. 视觉柔化与 AI 侧栏重设计

- 先产出 3 套 1440×900 高保真 HTML 预览（柔化精密工业 / 现代极简圆润 / 深色柔光座舱），每套完整展示顶栏 + 控件库 + 12MW 画布 + 右侧 AI 助手。
- 用户选定后，由 DSH 在 React 中落地：主题 Token、全局圆角/表面层级/阴影、控件库与检查器、AI 侧栏（消息流、快捷提示、Diff 卡、设置弹窗）、报警/审计/趋势面板同步适配。
- 保持工业安全色（带电/失电/告警/联锁）语义与对比度；不引入外部 CDN/字体；不降低可读性。

## 验收标准

1. `pnpm --dir frontend exec tsc --noEmit`、`pnpm --dir frontend test -- --run`、`pnpm --dir frontend build`、`node frontend/scripts/gen-widget-ref.mjs --check` 全绿。
2. `dotnet build backend/HmiPlatform.sln -c Release` 与 `dotnet test` 全绿（Schema/后端存在改动时）。
3. `dotnet run --project backend/Hmi.Cli -- check projects/dec-12mw-demo --manifests schemas/widget-manifests.bundle.json` 0 错误 0 警告。
4. 浏览器实机走查：控件库 17 个控件图标清晰、可拖入画布并正确渲染；审计抽屉全中文；AI 侧栏在选中主题下无布局溢出。
5. 历史只读样本 `东方电气上位机_200423/`、`界面截图/` 零改动（哈希比对）。

## 非目标

- 不接入真实 PLC / 真实模型服务（沿用模拟器与本地桩）。
- 不在本阶段引入新的后端业务能力。
- 不做移动端适配。
