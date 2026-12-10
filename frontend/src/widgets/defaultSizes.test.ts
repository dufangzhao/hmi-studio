import { expect, it } from 'vitest'
import busbar from './busbar/manifest.json'
import equipmentImage from './equipment-image/manifest.json'
import numericBox from './numeric-box/manifest.json'
import statusLed from './status-led/manifest.json'
import textLabel from './text-label/manifest.json'

it.each([
  { manifest: busbar, width: 320, height: 24 },
  { manifest: numericBox, width: 112, height: 32 },
  { manifest: statusLed, width: 84, height: 24 },
  { manifest: equipmentImage, width: 160, height: 120 },
  { manifest: textLabel, width: 120, height: 28 },
])('$manifest.id 的默认尺寸符合 UI 规范', ({ manifest, width, height }) => {
  expect(manifest.defaultSize).toEqual({ width, height })
})
