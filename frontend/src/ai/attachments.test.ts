import { describe, expect, it } from 'vitest'
import {
  AI_ATTACHMENT_ACCEPT, AI_ATTACHMENT_LIMITS, attachmentMediaType, attachmentName, base64FromBytes,
  formatFileSize, isImageAttachment, isTextAttachment, readAttachmentFile, toChatAttachments, toTurnAttachments,
  validateAttachment,
} from './attachments'

const MiB = 1024 * 1024
const KiB = 1024

describe('attachment contract', () => {
  it('maps only the documented extensions and keeps accept in sync', () => {
    expect(attachmentMediaType('a.PNG')).toBe('image/png')
    expect(attachmentMediaType('a.jpg')).toBe('image/jpeg')
    expect(attachmentMediaType('a.jpeg')).toBe('image/jpeg')
    expect(attachmentMediaType('a.webp')).toBe('image/webp')
    expect(attachmentMediaType('a.pdf')).toBe('application/pdf')
    expect(attachmentMediaType('a.txt')).toBe('text/plain')
    expect(attachmentMediaType('a.md')).toBe('text/markdown')
    expect(attachmentMediaType('a.csv')).toBe('text/csv')
    expect(attachmentMediaType('a.json')).toBe('application/json')
    expect(attachmentMediaType('a.log')).toBe('text/plain')
    expect(attachmentMediaType('a.svg')).toBeNull()
    expect(attachmentMediaType('a.exe')).toBeNull()
    expect(attachmentMediaType('a.constructor')).toBeNull()
    expect(attachmentMediaType('no-extension')).toBeNull()
    for (const extension of ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'txt', 'md', 'csv', 'json', 'log']) {
      expect(AI_ATTACHMENT_ACCEPT).toContain(`.${extension}`)
    }
    expect(isImageAttachment('image/jpeg')).toBe(true)
    expect(isImageAttachment('application/pdf')).toBe(false)
    expect(isTextAttachment('application/json')).toBe(true)
    expect(isTextAttachment('image/png')).toBe(false)
  })

  it('enforces count, per-file, text and total limits with clear Chinese messages', () => {
    expect(validateAttachment({ name: 'a.gif', size: 1 }).message).toContain('文件类型不支持')
    expect(validateAttachment({ name: 'blank.txt', size: 0 }).message).toContain('空文件')
    expect(validateAttachment({ name: 'a.png', size: 1 }, new Array(4).fill({ size: 1 })).message)
      .toContain('最多添加 4 个附件')
    expect(validateAttachment({ name: 'a.png', size: 5 * MiB + 1 }).message)
      .toContain('单个文件 5 MiB')
    expect(validateAttachment({ name: 'a.txt', size: 256 * KiB + 1 }).message)
      .toContain('文本文件 256 KiB')
    // 图片允许 256 KiB 以上，只要不超过单个 5 MiB。
    expect(validateAttachment({ name: 'a.png', size: 300 * KiB })).toEqual({ ok: true })
    expect(validateAttachment({ name: 'a.txt', size: 200 * KiB }, [{ size: 9.9 * MiB }]).message)
      .toContain('总大小超过 10 MiB')
    expect(validateAttachment({ name: 'a.txt', size: 10 })).toEqual({ ok: true })
  })

  it('formats sizes and Base64 without a data URL prefix', () => {
    expect(formatFileSize(0)).toBe('0 KB')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2 KB')
    expect(formatFileSize(5 * MiB)).toBe('5.0 MB')
    expect(base64FromBytes(new TextEncoder().encode('hello'))).toBe(btoa('hello'))
    // 跨越 0x8000 分块边界仍得到完整编码。
    const large = new Uint8Array(0x8000 + 3).fill(65)
    expect(base64FromBytes(large)).toBe(btoa('A'.repeat(0x8000 + 3)))
  })

  it('derives readable names for pasted screenshots', () => {
    expect(attachmentName('report.txt', 'text/plain')).toBe('report.txt')
    expect(attachmentName('', 'image/png')).toBe('粘贴的图片.png')
    expect(attachmentName('', 'image/jpeg', 1)).toBe('粘贴的图片-2.jpg')
  })

  it('reads image previews but never adds a data URL prefix to the payload', async () => {
    const image = await readAttachmentFile(new File(['png-bytes'], 'shot.png', { type: 'image/png' }))
    expect(image.mediaType).toBe('image/png')
    expect(image.dataBase64).toBe(btoa('png-bytes'))
    expect(image.dataBase64).not.toContain('data:')
    expect(image.previewUrl).toBe(`data:image/png;base64,${btoa('png-bytes')}`)

    const text = await readAttachmentFile(new File(['hello'], 'notes.md', { type: 'text/markdown' }))
    expect(text.previewUrl).toBeNull()
    expect(text.dataBase64).toBe(btoa('hello'))

    const payload = toChatAttachments([image, text])
    expect(payload).toEqual([
      { name: 'shot.png', mediaType: 'image/png', dataBase64: btoa('png-bytes') },
      { name: 'notes.md', mediaType: 'text/markdown', dataBase64: btoa('hello') },
    ])
    expect(payload[0]).not.toHaveProperty('id')
    expect(payload[0]).not.toHaveProperty('previewUrl')

    const history = toTurnAttachments([image, text])
    expect(history[0]).toMatchObject({ name: 'shot.png', size: 9, previewUrl: image.previewUrl })
    expect(history[0]).not.toHaveProperty('dataBase64')
    expect(AI_ATTACHMENT_LIMITS.maxTotalBytes).toBe(10 * MiB)
  })
})
