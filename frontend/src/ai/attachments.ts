import type { AiChatAttachment } from '../contracts'

/**
 * 对话附件：只在本窗口内存中管理，不写工程、不进日志、不进入设置存储。
 *
 * 契约与 `design.md`「对话输入框」一致：标准 Base64（不带 data URL 前缀），
 * 每次最多 4 个、单个 5 MiB、总计 10 MiB；UTF-8 文本文件单个 256 KiB。
 */
export const AI_ATTACHMENT_LIMITS = {
  maxCount: 4,
  maxFileBytes: 5 * 1024 * 1024,
  maxTextBytes: 256 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
} as const

/** `accept` 与扩展名映射保持同一份来源，避免文件选择器与校验规则漂移。 */
export const AI_ATTACHMENT_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'txt', 'md', 'csv', 'json', 'log'] as const
export const AI_ATTACHMENT_ACCEPT = AI_ATTACHMENT_EXTENSIONS.map((extension) => `.${extension}`).join(',')

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  log: 'text/plain',
}

const TEXT_MEDIA_TYPES = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json'])
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export interface AiPendingAttachment {
  id: string
  name: string
  mediaType: string
  size: number
  /** 标准 Base64，不含 `data:` 前缀。 */
  dataBase64: string
  /** 图片缩略图使用的 data URL；非图片为 null。 */
  previewUrl: string | null
}

/** 已发送消息只需保留可识别信息，绝不重复携带旧附件二进制。 */
export interface AiTurnAttachment {
  name: string
  mediaType: string
  size: number
  previewUrl: string | null
}

export interface AttachmentValidation {
  ok: boolean
  message?: string
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  return index < 0 ? '' : name.slice(index + 1).toLowerCase()
}

/** 按扩展名映射媒体类型；未支持返回 null，绝不按 MIME 猜测可执行类型。 */
export function attachmentMediaType(name: string): string | null {
  const extension = extensionOf(name)
  return Object.hasOwn(MEDIA_TYPES, extension) ? MEDIA_TYPES[extension] : null
}

export function isImageAttachment(mediaType: string): boolean {
  return IMAGE_MEDIA_TYPES.has(mediaType)
}

export function isTextAttachment(mediaType: string): boolean {
  return TEXT_MEDIA_TYPES.has(mediaType)
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`
}

function quote(name: string): string {
  return `“${name || '附件'}”`
}

/**
 * 校验单个候选文件。`existing` 传入当前已接受的文件（含本批次已接受的），
 * 以便一次多选/拖入时仍严格守住数量与总量上限。
 */
export function validateAttachment(
  file: { name: string; size: number },
  existing: readonly { size: number }[] = [],
): AttachmentValidation {
  const mediaType = attachmentMediaType(file.name)
  if (file.size === 0) return { ok: false, message: `${quote(file.name)}是空文件，请重新选择。` }
  if (!mediaType) {
    return {
      ok: false,
      message: `${quote(file.name)}的文件类型不支持。仅支持 PNG、JPEG、WebP、PDF、TXT、MD、CSV、JSON、LOG。`,
    }
  }
  if (existing.length >= AI_ATTACHMENT_LIMITS.maxCount) {
    return { ok: false, message: `每条消息最多添加 ${AI_ATTACHMENT_LIMITS.maxCount} 个附件。` }
  }
  if (file.size > AI_ATTACHMENT_LIMITS.maxFileBytes) {
    return { ok: false, message: `${quote(file.name)}超过单个文件 5 MiB 限制。` }
  }
  if (isTextAttachment(mediaType) && file.size > AI_ATTACHMENT_LIMITS.maxTextBytes) {
    return { ok: false, message: `${quote(file.name)}超过文本文件 256 KiB 限制。` }
  }
  const total = existing.reduce((sum, item) => sum + Math.max(0, item.size), 0)
  if (total + Math.max(0, file.size) > AI_ATTACHMENT_LIMITS.maxTotalBytes) {
    return { ok: false, message: '附件总大小超过 10 MiB。' }
  }
  return { ok: true }
}

/** 文件名去空白；粘贴截图等无文件名时给出可识别的中文名。 */
export function attachmentName(name: string | undefined, mediaType: string, index = 0): string {
  const trimmed = (name ?? '').trim()
  if (trimmed) return trimmed
  const extension = Object.entries(MEDIA_TYPES)
    .find(([, type]) => type === mediaType)?.[0] ?? 'png'
  const suffix = index > 0 ? `-${index + 1}` : ''
  return `粘贴的图片${suffix}.${extension}`
}

/** 分块转换，避免大文件展开参数过多触发调用栈上限。 */
export function base64FromBytes(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

let attachmentSeq = 0

function nextAttachmentId(): string {
  attachmentSeq += 1
  return `att-${Date.now().toString(36)}-${attachmentSeq.toString(36)}`
}

/**
 * 读取一个文件为待发送附件。
 *
 * 只读取用户明确选择/拖入/粘贴的文件；读取期间不触碰网络。
 * 失败时抛错由调用方给出中文提示，不把浏览器原始异常正文展示给用户。
 */
export async function readAttachmentFile(
  file: File,
  name = attachmentName(file.name, file.type || 'image/png'),
): Promise<AiPendingAttachment> {
  const mediaType = attachmentMediaType(name)
  if (!mediaType) throw new Error('UNSUPPORTED_ATTACHMENT_TYPE')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const dataBase64 = base64FromBytes(bytes)
  return {
    id: nextAttachmentId(),
    name,
    mediaType,
    size: bytes.byteLength,
    dataBase64,
    previewUrl: isImageAttachment(mediaType) ? `data:${mediaType};base64,${dataBase64}` : null,
  }
}

/** 只提取接口需要的三个字段；`id`、大小与预览图绝不外发。 */
export function toChatAttachments(pending: readonly AiPendingAttachment[]): AiChatAttachment[] {
  return pending.map(({ name, mediaType, dataBase64 }) => ({ name, mediaType, dataBase64 }))
}

/** 发送后的历史摘要：保留名称/类型/大小/缩略图，丢弃二进制。 */
export function toTurnAttachments(pending: readonly AiPendingAttachment[]): AiTurnAttachment[] {
  return pending.map(({ name, mediaType, size, previewUrl }) => ({ name, mediaType, size, previewUrl }))
}
