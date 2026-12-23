import type { ReactNode } from 'react'

export interface IconProps {
  size?: number
  className?: string
}

/** 本地内联 SVG 图标：零外链图标库，描边统一 1.5px，颜色一律继承 `currentColor`。 */
function Glyph({ size = 16, className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

export function IconLogo(props: IconProps) {
  return (
    <Glyph {...props} size={props.size ?? 20}>
      <path d="M1.5 4.5h13" />
      <path d="M8 4.5V7" />
      <rect x="5" y="7" width="6" height="6" rx="1" />
      <path d="M8 13v1.5" />
    </Glyph>
  )
}

export function IconSun(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M12.6 3.4l-1 1M4.4 11.6l-1 1" />
    </Glyph>
  )
}

export function IconMoon(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z" />
    </Glyph>
  )
}

export function IconEdit(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M10.5 2.5l3 3L5 14H2v-3z" />
      <path d="M9 4l3 3" />
    </Glyph>
  )
}

export function IconBack(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13 8H3" />
      <path d="M6.5 4.5L3 8l3.5 3.5" />
    </Glyph>
  )
}

export function IconSave(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 2.5h9l2 2v9h-11z" />
      <path d="M5 2.5v4h6v-4" />
      <path d="M5 13V9.5h6V13" />
    </Glyph>
  )
}

export function IconUndo(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M5 4.5L2 7.5l3 3" />
      <path d="M2 7.5h6.5a3.5 3.5 0 0 1 0 7H6" />
    </Glyph>
  )
}

export function IconRedo(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M11 4.5l3 3-3 3" />
      <path d="M14 7.5H7.5a3.5 3.5 0 0 0 0 7H10" />
    </Glyph>
  )
}

export function IconSelectAll(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 4V2h2m3 0h2m3 0h2v2m0 3v2m0 3v2h-2m-3 0H7m-3 0H2v-2m0-3V7" />
      <rect x="5.5" y="5.5" width="5" height="5" rx=".75" />
    </Glyph>
  )
}

export function IconCut(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="4" cy="4" r="2.25" />
      <circle cx="4" cy="12" r="2.25" />
      <path d="M5.7 5.6 14 14M5.7 10.4 14 2" />
    </Glyph>
  )
}

export function IconCopy(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="5.5" y="5.5" width="8.5" height="9" rx="1.5" />
      <path d="M3 10H2.5a1 1 0 0 1-1-1V2.5a1 1 0 0 1 1-1H9a1 1 0 0 1 1 1V3" />
    </Glyph>
  )
}

export function IconPaste(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="5.5" y="1.5" width="5" height="3" rx="1" />
      <path d="M5 3H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1M6 8h4m-4 3h3" />
    </Glyph>
  )
}

export function IconDuplicate(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="4.5" y="4.5" width="10" height="10" rx="1.5" />
      <path d="M1.5 10V3A1.5 1.5 0 0 1 3 1.5h7M7.5 9.5h4m-2-2v4" />
    </Glyph>
  )
}

/** 批量复制阵列图标：左上源模板 + 其余阵列副本，与单次创建副本区分。 */
export function IconBatchClone(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2" y="2" width="4.8" height="4.8" rx="1" fill="currentColor" fillOpacity="0.22" />
      <rect x="9.2" y="2" width="4.8" height="4.8" rx="1" />
      <rect x="2" y="9.2" width="4.8" height="4.8" rx="1" />
      <rect x="9.2" y="9.2" width="4.8" height="4.8" rx="1" strokeDasharray="2 1.5" />
    </Glyph>
  )
}

/** 画面与弹窗管理：带顶栏的分层窗口。 */
export function IconScreens(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2" y="3" width="10" height="8" rx="1.4" />
      <path d="M2 5.8h10" />
      <path d="M5.5 13h7a1.5 1.5 0 0 0 1.5-1.5v-5" />
    </Glyph>
  )
}

/** 工程图片素材库：简明画框与山景。 */
export function IconImage(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <circle cx="5.6" cy="6" r="1.1" />
      <path d="M2.5 11.4l3.2-3 2.4 2.2 2-1.8 3.4 2.6" />
    </Glyph>
  )
}

/** 个人工程：独立文件夹工作区。 */
export function IconFolder(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.4 1.6h5.2A1.2 1.2 0 0 1 14 5.8v6A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8z" />
    </Glyph>
  )
}

/** 键盘快捷键速查：简洁键帽轮廓。 */
export function IconKeyboard(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="1.8" y="3.5" width="12.4" height="9" rx="1.5" />
      <path d="M4.5 6.5h1M7.5 6.5h1M10.5 6.5h1M5 9.8h6" />
    </Glyph>
  )
}

/** 上传 / 导入备份：与 IconDownload 对称。 */
export function IconUpload(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 10V2.8" />
      <path d="M5 5.5l3-3 3 3" />
      <path d="M2.8 12.8h10.4" />
    </Glyph>
  )
}

/** 发布快照：向上的发布框与核验感。 */
export function IconPublish(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 10.5V3.2" />
      <path d="M5.2 6l2.8-2.8L10.8 6" />
      <path d="M3 10.2v2a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2v-2" />
    </Glyph>
  )
}

/** 历史版本：逆时针时钟。 */
export function IconHistory(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3 8a5 5 0 1 0 1.5-3.6L3 5.8" />
      <path d="M3 3v2.8h2.8" />
      <path d="M8 5.2V8l2 1.2" />
    </Glyph>
  )
}

/** 向上折叠/排序箭头：与 IconChevronDown 对称。 */
export function IconChevronUp(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3.5 10L8 5.5 12.5 10" />
    </Glyph>
  )
}

/** 设为默认星标。 */
export function IconStar(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2.2l1.8 3.6 4 .6-2.9 2.8.7 4L8 11.3 4.4 13.2l.7-4-2.9-2.8 4-.6z" />
    </Glyph>
  )
}

export function IconGrid(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 6h12M2 10h12M6 2v12M10 2v12" />
    </Glyph>
  )
}

export function IconZoomIn(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
      <path d="M7 5v4M5 7h4" />
    </Glyph>
  )
}

export function IconZoomOut(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
      <path d="M5 7h4" />
    </Glyph>
  )
}

export function IconFit(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 5.5V2h3.5M14 5.5V2h-3.5M2 10.5V14h3.5M14 10.5V14h-3.5" />
    </Glyph>
  )
}

export function IconTrash(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 4.5h11" />
      <path d="M5.5 4.5V2.5h5v2" />
      <path d="M4 4.5l.7 9h6.6l.7-9" />
    </Glyph>
  )
}

export function IconText(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3 3h10" />
      <path d="M8 3v10" />
      <path d="M5.5 13h5" />
    </Glyph>
  )
}

export function IconClose(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </Glyph>
  )
}

export function IconWarning(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2.5l6 10.5H2z" />
      <path d="M8 6.5v3.5" />
      <circle cx="8" cy="11.4" r="0.6" fill="currentColor" stroke="none" />
    </Glyph>
  )
}

export function IconError(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" />
    </Glyph>
  )
}

export function IconInfo(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v4" />
      <circle cx="8" cy="5" r="0.6" fill="currentColor" stroke="none" />
    </Glyph>
  )
}

export function IconSliders(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 5h12M2 11h12" />
      <circle cx="6" cy="5" r="1.6" />
      <circle cx="10.5" cy="11" r="1.6" />
    </Glyph>
  )
}

export function IconPulse(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M1.5 8h3l1.5-4 2.5 8 1.5-4h4" />
    </Glyph>
  )
}

export function IconSwap(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3 5.5h8l-2.5-2.5M13 10.5H5l2.5 2.5" />
    </Glyph>
  )
}

export function IconSearch(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </Glyph>
  )
}

export function IconRefresh(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13 2.5V5h-2.5" />
    </Glyph>
  )
}

/** 拾取元素：准星中心加十字细线，与网格/缩放的线性图标区分。 */
export function IconPick(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="3.4" />
      <path d="M8 1.2v2.2M8 12.6v2.2M1.2 8h2.2M12.6 8h2.2" />
      <circle cx="8" cy="8" r="0.8" fill="currentColor" stroke="none" />
    </Glyph>
  )
}

export function IconCheck(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3 8.5l3 3 7-7" />
    </Glyph>
  )
}

export function IconRefs(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 8h11" />
      <circle cx="4" cy="8" r="1.5" />
      <circle cx="12" cy="8" r="1.5" />
    </Glyph>
  )
}

export function IconLock(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </Glyph>
  )
}

export function IconLayers(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 1.8l6 3-6 3-6-3z" />
      <path d="M2 8.2l6 3 6-3" />
      <path d="M2 11.4l6 3 6-3" />
    </Glyph>
  )
}

export function IconBell(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M4 6.5a4 4 0 0 1 8 0c0 2.6.7 4 1.5 5H2.5c.8-1 1.5-2.4 1.5-5Z" />
      <path d="M6.3 13a1.8 1.8 0 0 0 3.4 0" />
    </Glyph>
  )
}

export function IconMute(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3 6.2h2.2L8.5 3.6v8.8L5.2 9.8H3z" />
      <path d="M11 6l3 4M14 6l-3 4" />
    </Glyph>
  )
}

export function IconSound(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3 6.2h2.2L8.5 3.6v8.8L5.2 9.8H3z" />
      <path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8" />
      <path d="M12.6 3.9a6 6 0 0 1 0 8.2" />
    </Glyph>
  )
}

export function IconUser(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="5.4" r="2.6" />
      <path d="M3 13.2c.6-2.4 2.6-3.8 5-3.8s4.4 1.4 5 3.8" />
    </Glyph>
  )
}

export function IconAudit(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M5 5.8h6M5 8h6M5 10.2h3.6" />
    </Glyph>
  )
}

export function IconDownload(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2.5v7.2" />
      <path d="M5 7.2l3 3 3-3" />
      <path d="M2.8 12.8h10.4" />
    </Glyph>
  )
}

export function IconFilter(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.4 3.2h11.2L9.4 8.6v4.2L6.6 11V8.6z" />
    </Glyph>
  )
}

export function IconChevron(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M6 3.5L10.5 8 6 12.5" />
    </Glyph>
  )
}

/** 模型下拉：与右向 `IconChevron` 同一描边，仅改变朝向。 */
export function IconChevronDown(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3.5 6L8 10.5 12.5 6" />
    </Glyph>
  )
}

/** 添加附件：细线加号，避免与发送箭头混淆。 */
export function IconPlus(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2.8v10.4M2.8 8h10.4" />
    </Glyph>
  )
}

/** 发送：向上的箭头，与 Codex/DSH 的圆形发送入口一致。 */
export function IconArrowUp(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 13V3.2" />
      <path d="M3.8 7.4L8 3.2l4.2 4.2" />
    </Glyph>
  )
}

/** 请求中：实心方块表示停止，仍沿用 16px 网格。 */
export function IconStop(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="4" y="4" width="8" height="8" rx="1.2" fill="currentColor" stroke="none" />
    </Glyph>
  )
}

/** 非图片附件：折角文件，用于文件名旁的轻量标识。 */
export function IconFile(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M3.5 1.8h5.2l3.8 3.8v8.6H3.5z" />
      <path d="M8.7 1.8v3.8h3.8" />
    </Glyph>
  )
}

/** AI 助手：对话气泡 + 内嵌火花，保持与其它图标一致的 1.5px 描边风格。 */
export function IconSparkle(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13.5 2v3M12 3.5h3" />
      <path d="M2.5 4.5h7a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5H6L3 14v-2.5H2.5A1.5 1.5 0 0 1 1 10V6a1.5 1.5 0 0 1 1.5-1.5Z" />
      <path d="M4.5 7.5h3.5M4.5 9.5h2" />
    </Glyph>
  )
}

/* ---------- 画布排列、组合与层级图标 ---------- */

export function IconAlignLeft(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 2.5v11" />
      <rect x="5" y="3.5" width="8.5" height="3.2" rx="0.8" />
      <rect x="5" y="9.3" width="5.5" height="3.2" rx="0.8" />
    </Glyph>
  )
}

export function IconAlignCenter(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M8 2v2M8 7v2M8 12.2V14" />
      <rect x="3" y="3.8" width="10" height="3.2" rx="0.8" />
      <rect x="4.8" y="9" width="6.4" height="3.2" rx="0.8" />
    </Glyph>
  )
}

export function IconAlignRight(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M13.5 2.5v11" />
      <rect x="2.5" y="3.5" width="8.5" height="3.2" rx="0.8" />
      <rect x="5.5" y="9.3" width="5.5" height="3.2" rx="0.8" />
    </Glyph>
  )
}

export function IconAlignTop(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 2.5h11" />
      <rect x="3.5" y="5" width="3.2" height="8.5" rx="0.8" />
      <rect x="9.3" y="5" width="3.2" height="5.5" rx="0.8" />
    </Glyph>
  )
}

export function IconAlignMiddle(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 8h2M7 8h2M12.2 8H14" />
      <rect x="3.8" y="3" width="3.2" height="10" rx="0.8" />
      <rect x="9" y="4.8" width="3.2" height="6.4" rx="0.8" />
    </Glyph>
  )
}

export function IconAlignBottom(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 13.5h11" />
      <rect x="3.5" y="2.5" width="3.2" height="8.5" rx="0.8" />
      <rect x="9.3" y="5.5" width="3.2" height="5.5" rx="0.8" />
    </Glyph>
  )
}

export function IconDistributeX(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 2.5v11M13.5 2.5v11" />
      <rect x="6.2" y="4.2" width="3.6" height="7.6" rx="0.8" />
    </Glyph>
  )
}

export function IconDistributeY(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 2.5h11M2.5 13.5h11" />
      <rect x="4.2" y="6.2" width="7.6" height="3.6" rx="0.8" />
    </Glyph>
  )
}

export function IconGroup(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2 4.5V2.8A.8.8 0 0 1 2.8 2h1.7M11.5 2h1.7a.8.8 0 0 1 .8.8v1.7M14 11.5v1.7a.8.8 0 0 1-.8.8h-1.7M4.5 14H2.8a.8.8 0 0 1-.8-.8v-1.7" />
      <rect x="4.3" y="4.3" width="4.4" height="4.4" rx="0.8" />
      <rect x="7.3" y="7.3" width="4.4" height="4.4" rx="0.8" />
    </Glyph>
  )
}

export function IconUngroup(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.2" y="2.2" width="5.2" height="5.2" rx="0.9" />
      <rect x="8.6" y="8.6" width="5.2" height="5.2" rx="0.9" />
      <path d="M10.5 3.5l2 2M12.5 3.5l-2 2M3.5 10.5l2 2M5.5 10.5l-2 2" />
    </Glyph>
  )
}

export function IconBringToFront(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.2" y="2.2" width="7.2" height="7.2" rx="1" />
      <path d="M11.5 6.6h1.5a.8.8 0 0 1 .8.8v5.6a.8.8 0 0 1-.8.8H7.4a.8.8 0 0 1-.8-.8v-1.5" />
      <path d="M4.2 5.8h3.2M5.8 4.2v3.2" />
    </Glyph>
  )
}

export function IconBringForward(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.2" y="5.8" width="6.2" height="6.2" rx="1" />
      <path d="M7.6 3.5h5.2a.8.8 0 0 1 .8.8v5.2" />
      <path d="M10.8 7.5V2.8M8.8 4.8l2-2 2 2" />
    </Glyph>
  )
}

export function IconSendBackward(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2.2" y="4" width="6.2" height="6.2" rx="1" />
      <path d="M7.6 12.5h5.2a.8.8 0 0 0 .8-.8V6.5" />
      <path d="M10.8 8.5v4.7M8.8 11.2l2 2 2-2" />
    </Glyph>
  )
}

export function IconSendToBack(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="6.6" y="6.6" width="7.2" height="7.2" rx="1" />
      <path d="M4.5 9.4H3a.8.8 0 0 1-.8-.8V3a.8.8 0 0 1 .8-.8h5.6a.8.8 0 0 1 .8.8v1.5" />
      <path d="M8.6 10.2h3.2" />
    </Glyph>
  )
}

export function IconEquipment(props: IconProps) {
  return <Glyph {...props}>
    <rect x="2" y="1.5" width="12" height="12.5" rx="2"/>
    <path d="M2 8h12M5 4.75h.1M8 4.75h3M5 11h.1M8 11h3"/>
  </Glyph>
}

/** 左侧工程目录边栏切换图标。 */
export function IconSidebar(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.6" />
      <path d="M6.2 2.5v11" />
    </Glyph>
  )
}

/** 更多操作三点菜单图标。 */
export function IconMore(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
    </Glyph>
  )
}

/** 业务弹窗画面图标。 */
export function IconPopup(props: IconProps) {
  return (
    <Glyph {...props}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 6h12" />
      <rect x="5" y="7.8" width="6" height="3.2" rx="0.6" />
    </Glyph>
  )
}

/** 工程设置图标。 */
export function IconSettings(props: IconProps) {
  return (
    <Glyph {...props}>
      <circle cx="8" cy="8" r="2.3" />
      <path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9L11 5M5 11l-1.1 1.1" />
    </Glyph>
  )
}

/** 进入全屏图标。 */
export function IconFullscreen(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" />
    </Glyph>
  )
}

/** 退出全屏图标。 */
export function IconExitFullscreen(props: IconProps) {
  return (
    <Glyph {...props}>
      <path d="M6 2.5V6H2.5M10 2.5V6h3.5M6 13.5V10H2.5M10 13.5V10h3.5" />
    </Glyph>
  )
}
