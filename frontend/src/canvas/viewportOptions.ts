import type { GraphManual } from '@antv/x6'

export function viewportOptions(embed: boolean): Pick<GraphManual, 'mousewheel' | 'panning' | 'clickThreshold'> {
  return {
    mousewheel: embed ? false : { enabled: true, modifiers: ['ctrl', 'meta'] },
    panning: !embed,
    clickThreshold: 5,
  }
}
