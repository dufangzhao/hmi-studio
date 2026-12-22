import { describe, expect, it, vi } from 'vitest'
import type { ScreenVersion, ScreenJson } from '../contracts'
import { createScreenSync } from './screenSync'

function version(revision: number, id = 'main'): ScreenVersion {
  return {
    etag: `"${id}-${revision}"`,
    screen: {
      schemaVersion: '1.0', id, title: `${id} ${revision}`, revision,
      canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [], edges: [],
    },
  }
}

function frame({ screen, etag }: ScreenVersion) {
  return { scope: 'screen' as const, screenId: screen.id, revision: screen.revision, etag }
}

function setup() {
  const initial = version(1)
  let draft = initial.screen
  const edits = { editSeq: 0, dirty: false }
  const getScreen = vi.fn<(id: string) => Promise<ScreenVersion>>()
  const setPendingReload = vi.fn()
  const onAutoSync = vi.fn()
  const setReconnectUnverified = vi.fn()
  const setReloadingScreen = vi.fn()
  const setBaseline = vi.fn((next: ScreenVersion, replaceDraft: boolean) => {
    if (replaceDraft) {
      draft = next.screen
      edits.dirty = false
    }
  })
  const sync = createScreenSync({
    getScreen, readEdits: () => ({ ...edits }), setBaseline, setPendingReload, onAutoSync, setReconnectUnverified, setReloadingScreen,
  })
  sync.adoptScreen(initial)
  setBaseline.mockClear()
  setPendingReload.mockClear()
  setReconnectUnverified.mockClear()
  return {
    initial, edits, sync, getScreen, setBaseline, setPendingReload, onAutoSync, setReconnectUnverified, setReloadingScreen,
    draft: () => draft,
    edit(patch: Partial<ScreenJson>) {
      draft = { ...draft, ...patch }
      edits.editSeq += 1
      edits.dirty = true
    },
  }
}

function deferredRead() {
  let resolve!: (value: ScreenVersion) => void
  const promise = new Promise<ScreenVersion>((done) => { resolve = done })
  return { promise, resolve }
}

describe('screen save and reload synchronization', () => {
  it('never installs an old alarm location if a new binding arrives while entering that screen', async () => {
    const editor = setup()
    const old = deferredRead()
    const current = version(2, 'equipment')
    editor.getScreen.mockReturnValueOnce(old.promise).mockResolvedValueOnce(current)
    const loading = editor.sync.loadScreen('equipment')
    await editor.sync.onReload(frame(current))
    old.resolve(version(1, 'equipment'))
    expect(await loading).toBe(true)
    expect(editor.getScreen).toHaveBeenCalledTimes(2)
    expect(editor.setBaseline).toHaveBeenCalledExactlyOnceWith({ ...current, revision: 2, retainedDraft: false }, true)
  })

  it('keeps the prior screen if the replacement read fails or a cancelled request returns late', async () => {
    const editor = setup()
    const old = deferredRead()
    editor.getScreen.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('offline'))
    const loading = editor.sync.loadScreen('other')
    await editor.sync.onReload(frame({ ...version(1, 'other'), etag: 'changed-without-revision' }))
    old.resolve(version(1, 'other'))
    expect(await loading).toBe(false)
    const pending = deferredRead()
    editor.getScreen.mockReturnValueOnce(pending.promise)
    const cancelled = editor.sync.loadScreen('other')
    editor.sync.cancelAutoReloads()
    pending.resolve(version(2, 'other'))
    expect(await cancelled).toBe(false)
    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.sync.activeScreenId()).toBe('main')
  })

  it('keeps edits made during the PUT and uses the newer etag and revision for the next PUT', () => {
    const editor = setup()
    editor.edit({ title: '发送保存时的标题' })
    expect(editor.sync.beginSave(editor.edits.editSeq)).toEqual({ etag: editor.initial.etag, revision: 1 })
    editor.edit({
      title: '继续编辑的标题',
      nodes: [{ id: 'n', widgetId: 'text-label', x: 10, y: 20, width: 80, height: 30, props: {}, tagBindings: {} }],
    })
    const draft = editor.draft()
    const saved = version(2)
    expect(editor.sync.endSave(saved)).toBe(true)

    expect(editor.setBaseline).toHaveBeenCalledExactlyOnceWith({
      screen: editor.initial.screen, etag: saved.etag, revision: 2, retainedDraft: true,
    }, false)
    expect(editor.draft()).toBe(draft)
    expect(editor.sync.beginSave(editor.edits.editSeq)).toEqual({ etag: saved.etag, revision: 2 })
    const resaved = { ...version(3), screen: { ...draft, revision: 3 } }
    expect(editor.sync.endSave(resaved)).toBe(false)
    expect(editor.draft()).toBe(resaved.screen)
  })

  it('defers an early self-written WebSocket frame and drops it when the PUT returns the same etag', async () => {
    const editor = setup()
    editor.edit({ title: '本地编辑' })
    const saved = { ...version(2), etag: '"abc123"' }
    editor.sync.beginSave(editor.edits.editSeq)
    await editor.sync.onReload({ ...frame(saved), etag: 'abc123' })
    expect(editor.setPendingReload).not.toHaveBeenCalled()
    editor.sync.endSave(saved)
    await editor.sync.onReload({ ...frame(saved), etag: '  W/"ABC123"  ' })

    expect(editor.draft()).toBe(saved.screen)
    expect(editor.setPendingReload.mock.calls).toEqual([[null]])
    expect(editor.getScreen).not.toHaveBeenCalled()
    expect(editor.onAutoSync).not.toHaveBeenCalled()
  })

  it('keeps a differing frame when a self-written frame is the last one to arrive', async () => {
    const editor = setup()
    const saved = version(2)
    const external = version(3)
    editor.edit({ title: '本地编辑' })
    editor.sync.beginSave(editor.edits.editSeq)
    editor.edit({ title: '保存期间的新草稿' })
    await editor.sync.onReload(frame(external))
    await editor.sync.onReload(frame(saved))
    editor.sync.endSave(saved)

    expect(editor.setPendingReload).toHaveBeenLastCalledWith({ revision: 3, etag: external.etag })
    expect(editor.draft().title).toBe('保存期间的新草稿')
  })

  it('keeps controls locked across a save, a deferred read and a superseded response', async () => {
    const editor = setup()
    const old = deferredRead()
    const latest = deferredRead()
    editor.getScreen.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise)
    const superseded = editor.sync.onReload(frame(version(3)))
    expect(editor.sync.beginSave(0)).toEqual({ etag: editor.initial.etag, revision: 1 })
    await editor.sync.onReload(frame(version(4)))
    await editor.sync.onReload(frame(version(2)))
    editor.sync.endSave(version(2))
    expect(editor.getScreen).toHaveBeenCalledTimes(2)
    old.resolve(version(3))
    await superseded
    expect(editor.setReloadingScreen.mock.calls).toEqual([[true]])
    expect(editor.draft().revision).toBe(2)

    latest.resolve(version(4))
    await latest.promise
    expect(editor.draft().revision).toBe(4)
    expect(editor.setReloadingScreen.mock.calls).toEqual([[true], [false]])
  })

  it('releases the save lock and processes a deferred frame after a failed PUT', async () => {
    const editor = setup()
    editor.edit({ title: '等待重试的草稿' })
    const external = version(2)
    editor.sync.beginSave(editor.edits.editSeq)
    expect(editor.sync.beginSave(editor.edits.editSeq)).toBeUndefined()
    await editor.sync.onReload(frame(external))
    editor.sync.endSave()

    expect(editor.setPendingReload).toHaveBeenLastCalledWith({ revision: 2, etag: external.etag })
    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.sync.beginSave(editor.edits.editSeq)).toEqual({ etag: editor.initial.etag, revision: 1 })
  })

  it.each([false, true])('keeps the draft if editing starts during an automatic GET (reverted: %s)', async (reverted) => {
    const editor = setup()
    const read = deferredRead()
    const disk = version(3)
    editor.getScreen.mockReturnValueOnce(read.promise)
    const reloading = editor.sync.onReload(frame(version(2)))
    editor.edit({ title: '热重载期间的新草稿' })
    if (reverted) {
      editor.edit({ title: editor.initial.screen.title })
      editor.edits.dirty = false
    }
    read.resolve(disk)
    await reloading

    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.onAutoSync).not.toHaveBeenCalled()
    expect(editor.setPendingReload).toHaveBeenLastCalledWith({ revision: 3, etag: disk.etag })
    expect(editor.draft().title).toBe(reverted ? editor.initial.screen.title : '热重载期间的新草稿')

    editor.getScreen.mockResolvedValueOnce(disk)
    expect(await editor.sync.loadScreen('main')).toBe(true)
    expect(editor.draft()).toBe(disk.screen)
    expect(editor.setPendingReload).toHaveBeenLastCalledWith(null)
  })

  it('ignores a GET for the old screen after switching', async () => {
    const editor = setup()
    const read = deferredRead()
    const target = version(1, 'other')
    editor.getScreen.mockReturnValueOnce(read.promise).mockResolvedValueOnce(target)
    const oldReload = editor.sync.onReload(frame(version(2)))
    expect(await editor.sync.loadScreen('other')).toBe(true)
    read.resolve(version(2))
    await oldReload

    expect(editor.draft()).toBe(target.screen)
    expect(editor.onAutoSync).not.toHaveBeenCalled()
  })

  it('adopts a newer GET only while the editor is clean', async () => {
    const editor = setup()
    const newer = version(3)
    editor.getScreen.mockResolvedValueOnce(editor.initial).mockResolvedValueOnce(newer)
    const notification = frame(version(2))

    await editor.sync.onReload(notification)
    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.onAutoSync).not.toHaveBeenCalled()

    await editor.sync.onReload(notification)
    expect(editor.draft()).toBe(newer.screen)
    expect(editor.onAutoSync).toHaveBeenCalledOnce()
  })
})

describe('screen reconciliation after WebSocket reconnect', () => {
  it('verifies the active screen and adopts new bindings before restoring control', async () => {
    const editor = setup()
    const disk = version(2)
    disk.screen.nodes = [{
      id: 'qf1', widgetId: 'breaker-qf', x: 10, y: 10, width: 56, height: 72,
      props: {}, tagBindings: { cmdOpen: 'qf2.open' },
    }]
    const read = deferredRead()
    editor.getScreen.mockReturnValueOnce(read.promise)

    const syncing = editor.sync.onReconnect()
    expect(editor.getScreen).toHaveBeenCalledExactlyOnceWith('main')
    expect(editor.setReconnectUnverified.mock.calls).toEqual([[true]])
    read.resolve(disk)
    await syncing

    expect(editor.draft()).toBe(disk.screen)
    expect(editor.onAutoSync).toHaveBeenCalledOnce()
    expect(editor.setReconnectUnverified.mock.calls).toEqual([[true], [false]])
  })

  it.each(['dirty before GET', 'edited and reverted during GET'])('preserves the draft when %s', async (when) => {
    const editor = setup()
    const disk = version(2)
    const read = deferredRead()
    editor.getScreen.mockReturnValueOnce(read.promise)
    if (when === 'dirty before GET') editor.edit({ title: '草稿' })
    const syncing = editor.sync.onReconnect()
    if (when === 'edited and reverted during GET') {
      editor.edit({ title: '重连期间修改' })
      editor.edit({ title: editor.initial.screen.title })
      editor.edits.dirty = false
    }
    const draft = editor.draft()
    read.resolve(disk)
    await syncing

    expect(editor.draft()).toBe(draft)
    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.onAutoSync).not.toHaveBeenCalled()
    expect(editor.setPendingReload).toHaveBeenCalledExactlyOnceWith({ revision: 2, etag: disk.etag })
    expect(editor.setReconnectUnverified.mock.calls).toEqual([[true]])
  })

  it('keeps baseline, draft and toast unchanged when the etag matches', async () => {
    const editor = setup()
    editor.edit({ title: '草稿' })
    const draft = editor.draft()
    editor.getScreen.mockResolvedValueOnce({ ...editor.initial, etag: ' W/"MAIN-1" ' })
    await editor.sync.onReconnect()

    expect(editor.draft()).toBe(draft)
    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.setPendingReload).not.toHaveBeenCalled()
    expect(editor.onAutoSync).not.toHaveBeenCalled()
    expect(editor.setReconnectUnverified.mock.calls).toEqual([[true], [false]])
  })

  it('ignores an older reconnect GET when a newer frame returns to the current version', async () => {
    const editor = setup()
    const read = deferredRead()
    editor.getScreen.mockReturnValueOnce(read.promise).mockResolvedValueOnce(editor.initial)
    const syncing = editor.sync.onReconnect()
    await editor.sync.onReload(frame(editor.initial))
    read.resolve(version(2))
    await syncing

    expect(editor.draft()).toBe(editor.initial.screen)
    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.onAutoSync).not.toHaveBeenCalled()
    expect(editor.setReconnectUnverified.mock.calls).toEqual([[true], [false]])
  })

  it('verifies against the saved baseline when reconnecting during a PUT', async () => {
    const editor = setup()
    editor.sync.beginSave(editor.edits.editSeq)
    await editor.sync.onReconnect()
    expect(editor.getScreen).not.toHaveBeenCalled()

    const saved = version(2)
    editor.getScreen.mockResolvedValueOnce(saved)
    editor.sync.endSave(saved)
    await vi.waitFor(() => expect(editor.setReconnectUnverified).toHaveBeenLastCalledWith(false))

    expect(editor.getScreen).toHaveBeenCalledExactlyOnceWith('main')
    expect(editor.setBaseline).toHaveBeenCalledOnce()
    expect(editor.onAutoSync).not.toHaveBeenCalled()
  })

  it('keeps control blocked when it cannot verify the current screen', async () => {
    const editor = setup()
    editor.getScreen.mockRejectedValueOnce(new Error('GET failed'))
    await editor.sync.onReconnect()

    expect(editor.setBaseline).not.toHaveBeenCalled()
    expect(editor.setReconnectUnverified.mock.calls).toEqual([[true]])
  })
})
