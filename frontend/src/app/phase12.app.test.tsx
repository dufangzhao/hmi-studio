import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ProjectResponse, TagDefinition, WidgetManifest } from '../contracts'
import {
  LedMatrixItemsEditor,
  MultiStateMappingsEditor,
  TelemetryCardRowsEditor,
  TelemetryTableAxisEditor,
} from '../editor/InspectorStructuredProps'
import { PropsForm } from '../editor/PropsForm'
import { createHookRenderer, findElement } from '../test/renderHooks'
import breakerQfManifest from '../widgets/breaker-qf/manifest.json'
import contactorKmManifest from '../widgets/contactor-km/manifest.json'
import disconnectorQsManifest from '../widgets/disconnector-qs/manifest.json'
import earthSwitchManifest from '../widgets/earth-switch/manifest.json'
import switchPairManifest from '../widgets/switch-pair/manifest.json'
import { ScreenManagerModal } from './ScreenManagerModal'
import { TopBar } from './TopBar'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const noop = () => {}

const sampleProject: ProjectResponse = {
  project: {
    schemaVersion: '1.0',
    id: 'dec-12mw-demo',
    name: '12MW 示范工程',
    defaultScreen: 'main-power',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'simulator',
    screens: [
      { id: 'main-power', title: '主接线', file: 'screens/main-power.json', kind: 'screen' },
      { id: 'lv-switchgear', title: '低压柜', file: 'screens/lv-switchgear.json', kind: 'screen' },
      {
        id: 'popup-vfd-inu1',
        title: '1# 变频器',
        file: 'screens/popup-vfd-inu1.json',
        kind: 'popup',
        popup: { width: 760, height: 520, closeOnBackdrop: true },
      },
    ],
  },
  mode: 'dev',
  themes: ['engineering-light', 'control-dark'],
  projectDirName: 'dec-12mw-demo',
  projectEtag: '"etag-p1"',
  liveControlEnabled: false,
}

const sampleTags: TagDefinition[] = [
  { id: 'WT1.Ia', name: '1# A相电流', dataType: 'float32', unit: 'A', access: 'ro', deviceId: 'sim-1' },
  { id: 'VFD.OC', name: '过流报警', dataType: 'bool', access: 'ro', deviceId: 'sim-1' },
]

describe('Phase 12 Wave 2 UI & structured inspector', () => {
  it('TopBar filters popup screens from main nav, unifies right utility icons into one cluster, and exposes explorer toggle', () => {
    const html = renderToStaticMarkup(
      <TopBar
        projectName="12MW 示范工程"
        screens={sampleProject.project.screens}
        activeScreenId="main-power"
        status="connected"
        dataSourceMode="simulator"
        theme="engineering-light"
        editing={true}
        canEdit={true}
        simulatorAvailable={true}
        simulatorOpen={false}
        diagnosticErrors={0}
        switching={false}
        saving={false}
        auth={{ ready: true, authenticated: true, sessionExpired: false, sessionVersion: 1, devQuickAccounts: [], user: { id: 1, username: 'eng', role: 'engineer' } }}
        unacknowledgedAlarms={0}
        urgentAlarms={false}
        muted={false}
        alarmDrawerOpen={false}
        auditDrawerOpen={false}
        aiAvailable={true}
        aiOpen={false}
        explorerOpen={true}
        onToggleExplorer={noop}
        onToggleAi={noop}
        onOpenTagManager={noop}
        onOpenAssetManager={noop}
        onSelectScreen={noop}
        onToggleTheme={noop}
        onToggleEdit={noop}
        onToggleSimulator={noop}
        onOpenDiagnostics={noop}
        onToggleAlarmDrawer={noop}
        onToggleMute={noop}
        onOpenAudit={noop}
        onOpenLogin={noop}
        onOpenUsers={noop}
        onLogout={noop}
        lastSyncLabel="12:00:00"
      />,
    )
    expect(html).toContain('主接线')
    expect(html).toContain('低压柜')
    expect(html).not.toContain('1# 变频器')
    expect(html).toContain('工程目录')
    expect(html).toContain('素材库')
    expect(html).toContain('点表管理')
    expect(html).not.toContain('返回默认工程')
    expect(html.match(/class="hmi-topbar__cluster"/g)).toHaveLength(1)
  })

  it('ScreenManagerModal renders main/popup counts and screen entries', () => {
    const html = renderToStaticMarkup(
      <ScreenManagerModal
        open={true}
        project={sampleProject}
        activeScreenId="main-power"
        onClose={noop}
        onOpenScreen={noop}
        onProjectChanged={async () => {}}
        onNotify={noop}
      />,
    )
    expect(html).toContain('主画面 (2)')
    expect(html).toContain('业务弹窗 (1)')
    expect(html).toContain('工程设置')
    expect(html).toContain('主接线')
    expect(html).toContain('画面名称')
    expect(html).not.toContain('main-power')
    expect(html).not.toContain('画面 ID')
  })

  it('PropsForm renders asset picker button for asset schema fields', () => {
    const html = renderToStaticMarkup(
      <PropsForm
        schema={{ src: { type: 'asset', title: '设备图' } }}
        props={{ src: 'images/motor.svg' }}
        onChange={noop}
        onPickAsset={noop}
      />,
    )
    expect(html).toContain('images/motor.svg')
    expect(html).toContain('选择素材')
  })

  it('structured inspector editors render rows, LED items, mappings, and table axes', () => {
    const cardHtml = renderToStaticMarkup(
      <TelemetryCardRowsEditor
        value={[{ key: 'row1', label: 'A相电流', unit: 'A', decimals: 1, format: 'decimal' }]}
        onChange={noop}
        disabled={false}
        tags={sampleTags}
        tagBindings={{ row1: 'WT1.Ia' }}
        onBind={noop}
      />,
    )
    expect(cardHtml).toContain('row1')
    expect(cardHtml).toContain('WT1.Ia')

    const ledHtml = renderToStaticMarkup(
      <LedMatrixItemsEditor
        value={[{ key: 'led1', label: '过流', onTone: 'alarm', offTone: 'good' }]}
        onChange={noop}
        disabled={false}
        tags={sampleTags}
        tagBindings={{ led1: 'VFD.OC' }}
        onBind={noop}
      />,
    )
    expect(ledHtml).toContain('led1')
    expect(ledHtml).toContain('VFD.OC')

    const mapHtml = renderToStaticMarkup(
      <MultiStateMappingsEditor
        value={[{ match: '1', text: '运行中', tone: 'good' }]}
        onChange={noop}
        disabled={false}
      />,
    )
    expect(mapHtml).toContain('运行中')

    const axisHtml = renderToStaticMarkup(
      <TelemetryTableAxisEditor
        axis="columns"
        value={[{ title: '电压', unit: 'kV' }]}
        onChange={noop}
        disabled={false}
      />,
    )
    expect(axisHtml).toContain('电压')
  })
})

const simulationFeedbackManifests = [
  ['breaker-qf', breakerQfManifest],
  ['disconnector-qs', disconnectorQsManifest],
  ['contactor-km', contactorKmManifest],
  ['earth-switch', earthSwitchManifest],
  ['switch-pair', switchPairManifest],
] as const

const simulationFeedbackLabels = {
  bound: '自动跟随绑定',
  manual: '手动模拟',
  legacy: '按旧编号匹配',
} as const

describe('Phase 12 simulation feedback option labels', () => {
  it('declares simulationFeedback enum with legacy default on the five switch manifests', () => {
    for (const [id, raw] of simulationFeedbackManifests) {
      const manifest = raw as unknown as WidgetManifest
      expect(manifest.id, id).toBe(id)
      expect(manifest.propsSchema.simulationFeedback, id).toEqual({
        type: 'enum',
        title: '仿真位置反馈',
        options: ['bound', 'manual', 'legacy'],
        default: 'legacy',
      })
    }
  })

  it('renders Chinese labels, simulation-only title, and keeps raw values selected', () => {
    for (const [id, raw] of simulationFeedbackManifests) {
      const manifest = raw as unknown as WidgetManifest
      for (const value of ['bound', 'manual', 'legacy'] as const) {
        const html = renderToStaticMarkup(
          <PropsForm
            schema={manifest.propsSchema}
            props={{
              simulationFeedback: value,
              ...(manifest.propsSchema.labelPosition ? { labelPosition: 'top' } : {}),
            }}
            onChange={noop}
          />,
        )
        expect(html, id).toContain('仿真位置反馈')
        expect(html, id).toContain('id="prop-simulationFeedback"')
        expect(html, `${id}:${value}`).toContain('title="仅仿真有效"')
        for (const option of ['bound', 'manual', 'legacy'] as const) {
          expect(html, `${id}:${value}:${option}`).toContain(
            `<option value="${option}"${option === value ? ' selected=""' : ''}>${simulationFeedbackLabels[option]}</option>`,
          )
        }
        if (manifest.propsSchema.labelPosition) {
          expect(html, `${id}:${value}`).toContain('<option value="top" selected="">上方</option>')
        }
      }
    }
  })

  it('preserves an unknown stored value and localizes other choices while retaining their stored values', () => {
    const manifest = breakerQfManifest as unknown as WidgetManifest
    const html = renderToStaticMarkup(
      <PropsForm
        schema={manifest.propsSchema}
        props={{ simulationFeedback: 'custom', labelPosition: 'top' }}
        onChange={noop}
      />,
    )
    expect(html).toContain('<option value="custom" selected="">custom（不在枚举内）</option>')
    expect(html).toContain('<option value="top" selected="">上方</option>')
    expect(html.match(/title="仅仿真有效"/g)).toHaveLength(1)
  })

  it('emits raw enum values when the selection changes', () => {
    const manifest = breakerQfManifest as unknown as WidgetManifest
    const renderer = createHookRenderer()
    const onChange = vi.fn()
    const tree = renderer.render(() => PropsForm({
      schema: manifest.propsSchema,
      props: { simulationFeedback: 'legacy' },
      onChange,
    }))
    const control = findElement<{ name: string }>(
      tree,
      (element) => typeof element.type === 'function' && element.props.name === 'simulationFeedback',
    )
    expect(control).toBeDefined()
    const select = findElement<{ onChange?: (event: { target: { value: string } }) => void }>(
      (control!.type as (props: unknown) => ReactNode)(control!.props),
      (element) => element.type === 'select',
    )
    expect(select).toBeDefined()
    select!.props.onChange!({ target: { value: 'manual' } })
    expect(onChange).toHaveBeenCalledExactlyOnceWith('simulationFeedback', 'manual')
    renderer.unmount()
  })
})
