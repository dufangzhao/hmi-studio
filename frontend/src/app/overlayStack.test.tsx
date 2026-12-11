import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { AlarmEvent } from '../contracts'
import { AlarmBanner } from '../panels/AlarmBanner'
import { ScreenOverlays } from './banners'

const noop = () => {}

const alarm: AlarmEvent = {
  id: 5, tagId: 'N1.temp', ruleType: 'hh', priority: 'critical', state: 'active_unack',
  raisedAtMs: 1_700_000_000_000, triggerValue: 99.5, message: '绕组温度超高限',
}

it('renders the alarm banner as the first child of a single overlay stack', () => {
  const markup = renderToStaticMarkup(
    <ScreenOverlays
      conflict={null} pendingReload={null} reloadError={null} saving={false}
      leading={(
        <AlarmBanner
          alarms={[alarm]} canAck pending={false} muted={false}
          onAck={noop} onOpenAll={noop} onToggleMute={noop} onDismiss={noop}
        />
      )}
      onReload={noop} onForce={noop} onKeep={noop} onDismissError={noop}
    />,
  )

  // 只有一个 stack：报警浮条与冲突提示共用同一定位容器，不得嵌套。
  expect(markup.match(/hmi-overlay-stack/g)).toHaveLength(1)
  expect(markup.indexOf('hmi-alarm-banner')).toBeGreaterThan(markup.indexOf('hmi-overlay-stack'))
  expect(markup).toContain('立即确认')
})

it('keeps conflict controls ahead of the banner and preserves precedence over pending reload', () => {
  const markup = renderToStaticMarkup(
    <ScreenOverlays
      conflict={{
        localRevision: 1, diskRevision: 2, localNodes: 0, localEdges: 0, diskNodes: 0, diskEdges: 0,
        message: '磁盘已更新',
      }}
      pendingReload={{ revision: 2, etag: 'external' }}
      reloadError={null} saving={false}
      leading={(
        <AlarmBanner
          alarms={[alarm]} canAck pending={false} muted={false}
          onAck={noop} onOpenAll={noop} onToggleMute={noop} onDismiss={noop}
        />
      )}
      onReload={noop} onForce={noop} onKeep={noop} onDismissError={noop}
    />,
  )

  expect(markup).toContain('画面版本冲突，已暂停保存')
  expect(markup).not.toContain('继续编辑')
  // 冲突条仍在浮条之后，说明「先报警、后冲突」的阅读顺序稳定。
  expect(markup.indexOf('hmi-alarm-banner')).toBeLessThan(markup.indexOf('画面版本冲突'))
})

it('renders nothing when there is neither a banner nor an alert', () => {
  expect(renderToStaticMarkup(
    <ScreenOverlays
      conflict={null} pendingReload={null} reloadError={null} saving={false}
      onReload={noop} onForce={noop} onKeep={noop} onDismissError={noop}
    />,
  )).toBe('')
})

it('layers the shared drawer above alarm overlays and below the shell controls', () => {
  const css = readFileSync(new URL('./app.css', import.meta.url), 'utf8') +
    readFileSync(new URL('../panels/panels.css', import.meta.url), 'utf8')
  const zIndex = (className: string) => Number(css.match(new RegExp(`\\.${className}\\s*\\{[^}]*z-index:\\s*(\\d+)`))?.[1])

  const drawer = zIndex('hmi-drawer')
  expect(drawer).toBeGreaterThan(zIndex('hmi-overlay-stack'))
  for (const layer of ['hmi-embed-dot', 'hmi-account__menu', 'hmi-modal-backdrop', 'hmi-toasts']) {
    expect(drawer).toBeLessThan(zIndex(layer))
  }
})
