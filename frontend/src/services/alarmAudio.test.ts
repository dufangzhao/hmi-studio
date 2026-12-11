import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlarmAudio } from './alarmAudio'

interface Recorded {
  type: OscillatorType
  frequency: number
  startAt: number
  stopAt: number
}

/** 极简 Web Audio 替身：只记录振荡器调度，不产生真实音频。 */
function installAudioStub(state: AudioContextState = 'running') {
  const recorded: Recorded[] = []
  const resume = vi.fn(async () => { context.state = 'running' })
  const close = vi.fn(async () => { context.state = 'closed' })
  const context = {
    state,
    currentTime: 0,
    destination: {},
    resume,
    close,
    createGain: () => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createOscillator: () => {
      const record: Recorded = { type: 'sine', frequency: 0, startAt: 0, stopAt: 0 }
      const oscillator = {
        type: 'sine' as OscillatorType,
        frequency: { setValueAtTime: (value: number) => { record.frequency = value } },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: (at: number) => { record.startAt = at },
        stop: (at: number) => {
          record.stopAt = at
          recorded.push({ ...record, type: oscillator.type })
        },
        onended: undefined as (() => void) | undefined,
      }
      return oscillator
    },
  }
  vi.stubGlobal('AudioContext', function AudioContextStub() { return context })
  return { context, recorded, resume, close }
}

beforeEach(() => {
  vi.useFakeTimers()
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('alarmAudio', () => {
  it('synthesizes an offline two-tone pattern with no network or file access', () => {
    const { recorded } = installAudioStub()
    const audio = new AlarmAudio(false)

    expect(audio.play('high')).toBe(true)

    // 双音：至少两个不同频率的振荡器，且全部为合成节点。
    const frequencies = new Set(recorded.map((item) => item.frequency))
    expect(recorded.length).toBeGreaterThanOrEqual(2)
    expect(frequencies.size).toBeGreaterThanOrEqual(2)
    expect(recorded.every((item) => item.type === 'triangle')).toBe(true)
    expect(recorded.every((item) => item.stopAt > item.startAt)).toBe(true)
  })

  it('escalates critical alarms above high priority ones', () => {
    const high = installAudioStub()
    const highAudio = new AlarmAudio(false)
    highAudio.play('high')
    const highPeak = Math.max(...high.recorded.map((item) => item.frequency))

    vi.unstubAllGlobals()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    const critical = installAudioStub()
    const criticalAudio = new AlarmAudio(false)
    criticalAudio.play('critical')
    const criticalPeak = Math.max(...critical.recorded.map((item) => item.frequency))

    expect(criticalPeak).toBeGreaterThan(highPeak)
  })

  it('stays silent while muted and persists the preference', () => {
    const { recorded } = installAudioStub()
    const audio = new AlarmAudio(true)

    expect(audio.play('critical')).toBe(false)
    expect(recorded).toHaveLength(0)
    expect(localStorage.getItem('hmi.alarmAudio.muted')).toBeNull()

    expect(audio.toggleMuted()).toBe(false)
    expect(localStorage.getItem('hmi.alarmAudio.muted')).toBe('0')
    expect(audio.play('critical')).toBe(true)
    expect(recorded.length).toBeGreaterThan(0)
  })

  it('throttles repeats of the same priority within the cooldown window', () => {
    installAudioStub()
    const audio = new AlarmAudio(false)

    expect(audio.play('high')).toBe(true)
    expect(audio.play('high')).toBe(false)
    // 超过节流窗口后允许再次鸣响（新报警）。
    vi.advanceTimersByTime(8_100)
    expect(audio.play('high')).toBe(true)
  })

  it('falls back to silence when Web Audio is unavailable or blocked', () => {
    vi.stubGlobal('AudioContext', undefined)
    const audio = new AlarmAudio(false)
    expect(audio.play('critical')).toBe(false)
    expect(audio.play('low')).toBe(false)

    // 自动播放被策略锁定时也只静默返回 false，绝不抛异常。
    vi.unstubAllGlobals()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    const blocked = installAudioStub('suspended')
    const blockedAudio = new AlarmAudio(false)
    expect(() => blockedAudio.play('high')).not.toThrow()
    expect(blockedAudio.play('high')).toBe(false)
    expect(blocked.resume).not.toHaveBeenCalled()
    expect(blockedAudio.isUnlocked).toBe(false)
  })

  it('retries unlock after a rejected gesture and plays only the highest queued priority once', async () => {
    const { recorded, resume } = installAudioStub('suspended')
    resume.mockRejectedValueOnce(new Error('blocked'))
    const audio = new AlarmAudio(false)
    try {
      for (const priority of ['high', 'critical', 'medium', 'low'] as const) {
        expect(audio.play(priority)).toBe(false)
      }
      await audio.unlock()
      expect(audio.isUnlocked).toBe(false)
      expect(recorded).toHaveLength(0)

      await audio.unlock()
      expect(audio.isUnlocked).toBe(true)
      expect(recorded.map(({ frequency }) => frequency)).toEqual([1046.5, 1318.5, 1568, 784])
      await audio.unlock()
      expect(recorded).toHaveLength(4)
      expect(audio.play('critical')).toBe(false)
    } finally {
      audio.dispose()
    }
  })

  it.each(['clear', 'mute', 'dispose'] as const)('drops queued audio on %s', async (action) => {
    const { recorded, context } = installAudioStub('suspended')
    const audio = new AlarmAudio(false)
    try {
      expect(audio.play('high')).toBe(false)
      if (action === 'clear') audio.clearPending()
      if (action === 'mute') {
        audio.setMuted(true)
        audio.setMuted(false)
      }
      if (action === 'dispose') audio.dispose()
      context.state = 'running'
      await audio.unlock()
      expect(recorded).toHaveLength(0)
    } finally {
      audio.dispose()
    }
  })

  it('consumes a queued alarm when the browser has already resumed the context', async () => {
    const { context, recorded, resume } = installAudioStub('suspended')
    const audio = new AlarmAudio(false)
    try {
      expect(audio.play('high')).toBe(false)
      context.state = 'running'
      await audio.unlock()
      expect(resume).not.toHaveBeenCalled()
      expect(recorded.map(({ frequency }) => frequency)).toEqual([880, 660, 440])
    } finally {
      audio.dispose()
    }
  })

  it('downgrades or clears queued audio via syncPending before unlock', async () => {
    const { recorded } = installAudioStub('suspended')
    const audio = new AlarmAudio(false)
    try {
      expect(audio.play('high')).toBe(false)
      expect(audio.play('critical')).toBe(false)
      audio.syncPending('high')
      await audio.unlock()
      expect(recorded.map(({ frequency }) => frequency)).toEqual([880, 660, 440])
    } finally {
      audio.dispose()
    }
  })

  it('stops scheduling after stop/dispose and never throws on repeated teardown', () => {
    installAudioStub()
    const audio = new AlarmAudio(false)
    audio.play('medium')
    expect(() => { audio.stop(); audio.stop() }).not.toThrow()
    expect(() => audio.dispose()).not.toThrow()
  })
})
