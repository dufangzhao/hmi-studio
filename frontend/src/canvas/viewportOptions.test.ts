import { expect, it } from 'vitest'
import { viewportOptions } from './viewportOptions'

it('allows modified-wheel zoom and panning on a standalone runtime canvas', () => {
  expect(viewportOptions(false)).toEqual({
    mousewheel: { enabled: true, modifiers: ['ctrl', 'meta'] },
    panning: true,
    clickThreshold: 5,
  })
})

it('leaves wheel and drag gestures to the host in embed mode', () => {
  expect(viewportOptions(true)).toMatchObject({ mousewheel: false, panning: false })
})
