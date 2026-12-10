import type { ProjectReloaded, ScreenVersion } from '../contracts'

type ScreenReload = Extract<ProjectReloaded, { scope: 'screen' }>
export type ReloadHint = Pick<ScreenReload, 'revision' | 'etag'>

export interface ScreenBaseline extends ScreenVersion {
  revision: number
  retainedDraft: boolean
}

export function normalizeEtag(etag: string): string {
  return etag.trim().replace(/^W\/\s*/i, '').replace(/^"(.*)"$/, '$1').toLowerCase()
}

export function sameEtag(a: string, b: string): boolean {
  return normalizeEtag(a) === normalizeEtag(b)
}

interface ScreenSyncOptions {
  getScreen: (screenId: string) => Promise<ScreenVersion>
  readEdits: () => { editSeq: number; dirty: boolean }
  setBaseline: (baseline: ScreenBaseline, replaceDraft: boolean) => void
  setPendingReload: (hint: ReloadHint | null) => void
  onAutoSync: () => void
  setReconnectUnverified: (unverified: boolean) => void
}

export function createScreenSync(options: ScreenSyncOptions) {
  let baseline: ScreenBaseline | undefined
  let automatic: { hint?: ScreenReload } | undefined
  let inFlightSave: { startSeq: number } | undefined
  let loading = false
  let reconnectUnverified = false
  const deferredReloads = new Map<string, ScreenReload>()

  function setReconnectUnverified(unverified: boolean) {
    reconnectUnverified = unverified
    options.setReconnectUnverified(unverified)
  }

  function adoptScreen(version: ScreenVersion) {
    automatic = undefined
    baseline = { ...version, revision: version.screen.revision, retainedDraft: false }
    options.setBaseline(baseline, true)
    options.setPendingReload(null)
  }

  function deferReload(payload: ScreenReload) {
    const key = normalizeEtag(payload.etag)
    deferredReloads.delete(key)
    deferredReloads.set(key, payload)
  }

  async function refreshActiveScreen(hint?: ScreenReload) {
    if (!baseline) return
    const screenId = baseline.screen.id
    if (hint && (hint.screenId !== screenId || typeof hint.etag !== 'string')) return
    if (inFlightSave || loading) {
      if (hint) deferReload(hint)
      return
    }
    const matchesBaseline = hint !== undefined && sameEtag(hint.etag, baseline.etag)
    // A frame matching the baseline can still supersede an older in-flight GET.
    if (matchesBaseline && !automatic) return

    const start = options.readEdits()
    const keepDraft = start.dirty || baseline.retainedDraft
    automatic = undefined
    if (hint && !matchesBaseline && keepDraft && !reconnectUnverified) {
      options.setPendingReload({ revision: hint.revision, etag: hint.etag })
      return
    }

    const request = { hint }
    automatic = request
    try {
      const version = await options.getScreen(screenId)
      if (automatic !== request || baseline?.screen.id !== screenId) return
      if (version.screen.id !== screenId) throw new Error('画面响应与当前画面不匹配。')
      if (sameEtag(version.etag, baseline.etag)) {
        if (reconnectUnverified) setReconnectUnverified(false)
        return
      }
      const live = options.readEdits()
      if (keepDraft || live.dirty || live.editSeq !== start.editSeq) {
        options.setPendingReload({ revision: version.screen.revision, etag: version.etag })
        return
      }
      adoptScreen(version)
      if (reconnectUnverified) setReconnectUnverified(false)
      options.onAutoSync()
    } catch {
      if (automatic === request && hint && !matchesBaseline) {
        options.setPendingReload({ revision: hint.revision, etag: hint.etag })
      }
    } finally {
      if (automatic === request) automatic = undefined
    }
  }

  function pauseAutoReload() {
    if (automatic?.hint) deferReload(automatic.hint)
    automatic = undefined
  }

  function flushDeferredReloads() {
    // An echo can arrive after an external frame. Keep the latest differing frame.
    const pending = Array.from(deferredReloads.values()).reverse().find((payload) =>
      payload.screenId === baseline?.screen.id && !sameEtag(payload.etag, baseline.etag))
    deferredReloads.clear()
    if (pending || reconnectUnverified) void refreshActiveScreen(pending)
  }

  return {
    adoptScreen(version: ScreenVersion) {
      adoptScreen(version)
      setReconnectUnverified(false)
    },
    onReload: (payload: ScreenReload) => refreshActiveScreen(payload),
    onReconnect() {
      // The Faceplate must stay read-only until its active binding is verified.
      setReconnectUnverified(true)
      return refreshActiveScreen()
    },
    cancelAutoReloads() {
      automatic = undefined
      reconnectUnverified = false
      deferredReloads.clear()
    },
    activeScreenId: () => baseline?.screen.id,
    async loadScreen(screenId: string) {
      if (inFlightSave || loading) return false
      pauseAutoReload()
      loading = true
      try {
        adoptScreen(await options.getScreen(screenId))
        return true
      } catch {
        return false
      } finally {
        loading = false
        flushDeferredReloads()
      }
    },
    beginSave(saveStartSeq: number) {
      if (!baseline || inFlightSave || loading) return undefined
      pauseAutoReload()
      inFlightSave = { startSeq: saveStartSeq }
      return { etag: baseline.etag, revision: baseline.revision }
    },
    endSave(version?: ScreenVersion) {
      if (!inFlightSave || !baseline) return false
      const keepDraft = !!version && options.readEdits().editSeq !== inFlightSave.startSeq
      inFlightSave = undefined
      if (version && keepDraft) {
        baseline = { ...baseline, etag: version.etag, revision: version.screen.revision, retainedDraft: true }
        options.setBaseline(baseline, false)
        options.setPendingReload(null)
      } else if (version) {
        adoptScreen(version)
      }
      flushDeferredReloads()
      return keepDraft
    },
  }
}
