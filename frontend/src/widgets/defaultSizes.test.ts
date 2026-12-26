import { expect, it } from 'vitest'
import analogGauge from './analog-gauge/manifest.json'
import busbar from './busbar/manifest.json'
import cableHead from './cable-head/manifest.json'
import clockDisplay from './clock-display/manifest.json'
import earthSwitch from './earth-switch/manifest.json'
import equipmentImage from './equipment-image/manifest.json'
import flowArrow from './flow-arrow/manifest.json'
import fuse from './fuse/manifest.json'
import generator from './generator/manifest.json'
import groupFrame from './group-frame/manifest.json'
import image from './image/manifest.json'
import motor from './motor/manifest.json'
import navButton from './nav-button/manifest.json'
import numericBox from './numeric-box/manifest.json'
import numericInput from './numeric-input/manifest.json'
import pushButton from './push-button/manifest.json'
import selectorSwitch from './selector-switch/manifest.json'
import stateEquipment from './state-equipment/manifest.json'
import statusBadge from './status-badge/manifest.json'
import statusLed from './status-led/manifest.json'
import surgeArrester from './surge-arrester/manifest.json'
import switchPair from './switch-pair/manifest.json'
import synchroscope from './synchroscope/manifest.json'
import textLabel from './text-label/manifest.json'
import thermalRelay from './thermal-relay/manifest.json'
import toggleSwitch from './toggle-switch/manifest.json'
import transformer2w from './transformer-2w/manifest.json'
import trendSparkline from './trend-sparkline/manifest.json'

it.each([
  { manifest: busbar, width: 320, height: 24 },
  { manifest: numericBox, width: 112, height: 32 },
  { manifest: statusLed, width: 84, height: 24 },
  { manifest: equipmentImage, width: 160, height: 120 },
  { manifest: textLabel, width: 120, height: 28 },
  { manifest: transformer2w, width: 60, height: 80 },
  { manifest: thermalRelay, width: 40, height: 52 },
  { manifest: pushButton, width: 120, height: 36 },
  { manifest: selectorSwitch, width: 196, height: 36 },
  { manifest: navButton, width: 120, height: 36 },
  { manifest: statusBadge, width: 96, height: 24 },
  { manifest: analogGauge, width: 168, height: 168 },
  { manifest: stateEquipment, width: 180, height: 150 },
  { manifest: fuse, width: 40, height: 48 },
  { manifest: earthSwitch, width: 44, height: 64 },
  { manifest: surgeArrester, width: 44, height: 68 },
  { manifest: cableHead, width: 44, height: 56 },
  { manifest: motor, width: 76, height: 76 },
  { manifest: generator, width: 76, height: 76 },
  { manifest: flowArrow, width: 36, height: 48 },
  { manifest: numericInput, width: 208, height: 40 },
  { manifest: switchPair, width: 184, height: 40 },
  { manifest: toggleSwitch, width: 168, height: 36 },
  { manifest: trendSparkline, width: 200, height: 72 },
  { manifest: clockDisplay, width: 180, height: 64 },
  { manifest: synchroscope, width: 220, height: 220 },
  { manifest: groupFrame, width: 320, height: 200 },
  { manifest: image, width: 200, height: 140 },
])('$manifest.id 的默认尺寸符合 UI 规范', ({ manifest, width, height }) => {
  expect(manifest.defaultSize).toEqual({ width, height })
})
