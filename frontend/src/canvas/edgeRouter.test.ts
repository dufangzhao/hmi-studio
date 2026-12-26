import { describe, expect, it } from 'vitest'
import { routeHmiOrthogonal } from './edgeRouter'

describe('hmi-orth electrical orthogonal edge router', () => {
  it('routes perpendicular right -> top with a single end L-bend (no mid-span jog even for 5px vertical offset)', () => {
    const pts = routeHmiOrthogonal(
      { x: 100, y: 566, side: 'right' },
      { x: 300, y: 572, side: 'top' },
    )
    expect(pts).toEqual([{ x: 300, y: 566 }])
  })

  it('routes motor bottom -> torque-sensor left with a single clean L-bend', () => {
    const pts = routeHmiOrthogonal(
      { x: 200, y: 740, side: 'bottom' },
      { x: 360, y: 810, side: 'left' },
    )
    expect(pts).toEqual([{ x: 200, y: 810 }])
  })

  it('bends at the target end instead of mid-span for offset opposite ports (right -> left, bottom -> top)', () => {
    const horizontal = routeHmiOrthogonal(
      { x: 100, y: 200, side: 'right' },
      { x: 400, y: 208, side: 'left' },
      [],
      14,
    )
    // Stays straight horizontal all the way to x=386 (14px before target), never bends at midpoint x=250.
    expect(horizontal).toEqual([
      { x: 386, y: 200 },
      { x: 386, y: 208 },
    ])

    const vertical = routeHmiOrthogonal(
      { x: 200, y: 100, side: 'bottom' },
      { x: 260, y: 300, side: 'top' },
      [],
      14,
    )
    expect(vertical).toEqual([
      { x: 200, y: 286 },
      { x: 260, y: 286 },
    ])
  })

  it('produces zero waypoints for collinear facing ports and clean outer U-bends for same-side ports', () => {
    expect(routeHmiOrthogonal(
      { x: 100, y: 200, side: 'right' },
      { x: 300, y: 200, side: 'left' },
    )).toEqual([])

    expect(routeHmiOrthogonal(
      { x: 100, y: 200, side: 'bottom' },
      { x: 260, y: 220, side: 'bottom' },
      [],
      14,
    )).toEqual([
      { x: 100, y: 234 },
      { x: 260, y: 234 },
    ])
  })

  it('preserves user-defined manual vertices while keeping every segment strictly orthogonal', () => {
    const pts = routeHmiOrthogonal(
      { x: 100, y: 100, side: 'right' },
      { x: 400, y: 300, side: 'top' },
      [{ x: 250, y: 180 }],
    )
    expect(pts).toEqual([
      { x: 250, y: 100 },
      { x: 250, y: 180 },
      { x: 400, y: 180 },
    ])
    // Verify every segment (source -> pts... -> target) is horizontal or vertical.
    const chain = [{ x: 100, y: 100 }, ...pts, { x: 400, y: 300 }]
    for (let i = 0; i < chain.length - 1; i++) {
      const a = chain[i]
      const b = chain[i + 1]
      expect(a.x === b.x || a.y === b.y).toBe(true)
    }
  })
})
