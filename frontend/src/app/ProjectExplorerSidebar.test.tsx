import { readFileSync } from 'node:fs'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectResponse, ScreenJson, WorkspaceProjectSummary } from '../contracts'
import { themes } from '../core/themes'
import { EditorShell } from '../editor/EditorShell'
import { Inspector } from '../editor/Inspector'
import { WidgetLibrary } from '../editor/WidgetLibrary'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { buildWorkspacePageUrl, isBlankStarterRoot } from '../services/workspaceScope'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { parseAppUrlParams } from './urlParams'
import { createScreenSync } from './screenSync'
import { ProjectExplorerSidebar } from './ProjectExplorerSidebar'
import { ProjectOnboardingModal } from './ProjectOnboardingModal'
import { TopBar } from './TopBar'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const WS_A = '0123456789abcdef0123456789abcdef'
const WS_B = '11111111111111111111111111111111'
const VER_1 = 'fedcba9876543210fedcba9876543210'

const sampleProject: ProjectResponse = {
  mode: 'dev',
  themes: ['engineering-light', 'control-dark'],
  projectDirName: 'demo',
  projectEtag: '"p1"',
  workspaceEnabled: true,
  project: {
    id: 'demo',
    schemaVersion: '1.0',
    name: '12MW 仿真工程',
    defaultScreen: 'main',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'simulator',
    equipment: [{ id: 'qf1', name: 'QF1 进线', kind: 'breaker-qf', bindings: {} }],
    screens: [
      { id: 'main', title: '主接线', file: 'screens/main.json', kind: 'screen' },
      { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
      { id: 'pop-vfd', title: '变频器弹窗', file: 'screens/pop-vfd.json', kind: 'popup' },
    ],
  },
}

const sampleScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main',
  title: '主接线',
  revision: 2,
  canvas: { width: 1920, height: 1080, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [],
  edges: [],
}

const workspaces: WorkspaceProjectSummary[] = [
  {
    id: WS_A,
    name: '12MW 仿真工程',
    defaultScreen: 'main',
    screens: [
      { id: 'main', title: '主接线', kind: 'screen' },
      { id: 'lv', title: '低压柜', kind: 'screen' },
      { id: 'pop-vfd', title: '变频器弹窗', kind: 'popup' },
    ],
    versions: [{ id: VER_1, createdAt: 1734600000000 }],
  },
  {
    id: WS_B,
    name: '备用风机工程',
    defaultScreen: 'overview',
    screens: [
      { id: 'overview', title: '总览画面', kind: 'screen' },
      { id: 'pop-alarm', title: '报警详情', kind: 'popup' },
    ],
    versions: [],
  },
]

const noop = () => {}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props?: { children?: unknown } }).props?.children)
  }
  return ''
}

let renderer: ReturnType<typeof createHookRenderer> | null = null

afterEach(() => {
  renderer?.unmount()
  renderer = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Visual & typography polish contracts', () => {
  it('eliminates NSimSun fallback by giving --hmi-font-mono CJK sans fallback and keeping Chinese UI elements on --hmi-font-sans', () => {
    const light = themes['engineering-light']
    expect(light['--hmi-font-mono']).toContain('Microsoft YaHei UI')
    expect(light['--hmi-font-mono']).toContain('PingFang SC')

    const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
    const tabularRule = indexCss.match(/\.tabular-nums\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(tabularRule).toContain('font-variant-numeric: tabular-nums')
    expect(tabularRule).not.toContain('var(--hmi-font-mono)')

    const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')
    const badgeRule = appCss.match(/\.hmi-badge\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(badgeRule).toContain('var(--hmi-font-sans)')
    expect(badgeRule).not.toContain('var(--hmi-font-mono)')

    const shellHtml = renderToStaticMarkup(
      <EditorShell
        screen={sampleScreen}
        revision={2}
        edges={[]}
        tags={[]}
        tagsMap={new Map()}
        editorState={{ selectedNodeId: 'n1', selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false }}
        selectedNode={{ id: 'n1', widgetId: 'text-label', x: 0, y: 0, width: 80, height: 24, props: {}, tagBindings: {} }}
        selectedEdge={null}
        selectedManifest={null}
        meta={{}}
        saving={false}
        zoomLabel="100%"
        gridVisible
        snapEnabled
        canvasHost={{ current: null }}
        onAddWidget={noop}
        onDropWidget={noop}
        onSave={noop}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onToggleSnap={noop}
        onZoomIn={noop}
        onZoomOut={noop}
        onZoomToFit={noop}
        onInsertText={noop}
        onCommand={noop}
        onUpdateNode={noop}
        onUpdateEdge={noop}
        onBindTag={noop}
        onSwapWidget={() => undefined}
        onMetaChange={noop}
        onNotify={noop}
      />,
    )
    expect(shellHtml).toContain('class="hmi-muted hmi-editor__right-kind">节点</span>')
  })

  it('uses clean white surfaces with crisp borders in engineering-light and zero hardcoded colors in new sidebar/onboarding CSS', () => {
    const light = themes['engineering-light']
    expect(light['--hmi-bg-canvas']).toBe('#FFFFFF')
    expect(light['--hmi-surface']).toBe('#FFFFFF')
    expect(light['--hmi-surface-elevated']).toBe('#F7F7F7')
    expect(light['--hmi-border']).toBe('rgba(17, 17, 17, 0.09)')
    expect(light['--hmi-border-strong']).toBe('rgba(17, 17, 17, 0.17)')

    for (const file of ['./projectExplorer.css', './projectOnboarding.css']) {
      const css = readFileSync(new URL(file, import.meta.url), 'utf8')
      expect(css, file).not.toMatch(/#[0-9a-f]{3,8}\b/i)
      expect(css, file).not.toMatch(/\brgba?\(/i)
      expect(css, file).not.toMatch(/\bhsla?\(/i)
    }
  })

  function renderSettings(id: string, screenEntries = sampleProject.project.screens) {
    return renderToStaticMarkup(
      <Inspector
        screen={{ ...sampleScreen, id }}
        projectDefaultTheme="engineering-light"
        onChangeProjectDefaultTheme={noop}
        defaultScreenId="main"
        onSetDefaultScreen={noop}
        screenEntries={screenEntries}
        onManageScreens={noop}
        revision={2}
        edges={[]}
        node={null}
        edge={null}
        manifest={null}
        tags={[]}
        tagsMap={new Map()}
        meta={{}}
        onUpdateNode={noop}
        onUpdateEdge={noop}
        onBind={noop}
        onSwap={() => undefined}
        onMetaChange={noop}
        onNotify={noop}
      />,
    )
  }

  it.each(['pop-vfd', 'lv', 'main'])('目录已移除 %s 时，保留的草稿不显示默认主画面按钮或状态', (id) => {
    const html = renderSettings(id, sampleProject.project.screens.filter(entry => entry.id !== id))
    expect(html).toContain('画面设置')
    expect(html).not.toContain('默认主画面')
  })

  it('uses uniform stacked form rows and section flex gap in ScreenInspector', () => {
    const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')
    const sectionRule = appCss.match(/\.hmi-inspector__section\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(sectionRule).toContain('display: flex')
    expect(sectionRule).toContain('flex-direction: column')
    expect(sectionRule).toContain('gap: 12px')

    const html = renderSettings('main')
    expect(html).toContain('hmi-inspector__screen-name')
    expect(html).toContain('当前为工程默认主画面')
    expect(html).not.toContain('设为工程默认主画面')
    expect(html).toContain('aria-label="工程默认主题"')
    expect(html).not.toContain('浅蓝工程')
    expect(html.match(/>明亮工程<\/option>/g)).toHaveLength(2)
    expect(html.match(/>暗色中控<\/option>/g)).toHaveLength(2)
    expect(html.match(/>跟随工程默认主题<\/option>/g)).toHaveLength(1)
    const other = renderSettings('lv')
    expect(other).toContain('设为工程默认主画面')
    expect(other).not.toContain('当前为工程默认主画面')
    const popup = renderSettings('pop-vfd')
    expect(popup).toContain('弹窗名称')
    expect(popup).toContain('工程默认主题')
    expect(popup).not.toContain('默认主画面')
    for (const label of ['画面名称', '画布宽', '画布高', '网格', '工程默认主题', '画面主题']) {
      expect(html, label).toContain(`<span class="hmi-form__label">${label}</span>`)
    }
  })
})

describe('Workspace navigation URL builder with screen & edit params', () => {
  it('encodes screenId and edit=1 for drafts, clears stale params, and never adds edit=1 on published versions', () => {
    expect(buildWorkspacePageUrl(
      { kind: 'workspace', workspaceId: WS_A, screenId: 'lv', edit: true },
      { pathname: '/', search: '?screen=old&workspace=old' },
    )).toBe(`/?workspace=${WS_A}&screen=lv&edit=1`)

    expect(buildWorkspacePageUrl(
      { kind: 'workspace', workspaceId: WS_A, versionId: VER_1, screenId: 'lv', edit: true },
      { pathname: '/', search: '?edit=1' },
    )).toBe(`/?workspace=${WS_A}&version=${VER_1}&screen=lv`)

    expect(buildWorkspacePageUrl(
      { kind: 'root' },
      { pathname: '/', search: `?workspace=${WS_A}&screen=lv&edit=1` },
    )).toBe('/')

    // P1-7: 保留带首尾空格的旧画面编号，避免误匹配同名去空格画面
    const spacedUrl = buildWorkspacePageUrl(
      { kind: 'workspace', workspaceId: WS_A, screenId: ' lv ', edit: true },
      { pathname: '/', search: '' },
    )
    expect(parseAppUrlParams(spacedUrl.slice(spacedUrl.indexOf('?'))).screenId).toBe(' lv ')
  })
})

describe('ProjectOnboardingModal', () => {
  it('creates a blank project with custom initial screen title and navigates directly into edit mode', async () => {
    const createSpy = vi.spyOn(apiClient, 'createWorkspace').mockResolvedValue({
      id: WS_B,
      name: '风电监控工程',
      defaultScreen: 'main',
      screens: [{ id: 'main', title: '主接线总览', kind: 'screen' }],
      versions: [],
    })
    const onNavigate = vi.fn()
    const onDismiss = vi.fn()
    const onNotify = vi.fn()
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })

    renderer = createHookRenderer()
    const draw = () => renderer!.render(() => ProjectOnboardingModal({
      open: true,
      onDismiss,
      onNavigate,
      onNotify,
    }))

    let tree = draw()
    findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '工程名称',
    )!.props.onChange({ target: { value: '风电监控工程' } })
    tree = draw()
    findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '首个画面名称',
    )!.props.onChange({ target: { value: '主接线总览' } })
    tree = draw()

    const form = findElement<{ onSubmit: (e: { preventDefault: () => void }) => void }>(
      tree,
      (el) => el.type === 'form',
    )!
    form.props.onSubmit({ preventDefault: noop })
    await new Promise<void>((r) => setImmediate(r))

    expect(createSpy).toHaveBeenCalledWith({
      name: '风电监控工程',
      template: 'blank',
      initialScreenTitle: '主接线总览',
    })
    expect(onNavigate).toHaveBeenCalledWith({
      kind: 'workspace',
      workspaceId: WS_B,
      screenId: 'main',
      edit: true,
    })
  })
})

describe('ProjectExplorerSidebar & 3-tab WidgetLibrary', () => {
  it('renders multi-level folder tree (projects, screens, popups, resources, versions) with no return-to-root and supports cross-project navigation', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { addEventListener: noop, removeEventListener: noop })
    const onSelectScreen = vi.fn()
    const onNavigateWorkspace = vi.fn()

    renderer = createHookRenderer()
    const draw = () => renderer!.render(() => ProjectExplorerSidebar({
      variant: 'embedded',
      project: sampleProject,
      activeScreenId: 'main',
      editing: true,
      canEdit: true,
      hasUnsavedChanges: false,
      workspaceEnabled: true,
      workspaceManagerAvailable: true,
      currentWorkspaceId: WS_A,
      currentVersionId: null,
      workspaces,
      workspacesLoading: false,
      tagCount: 12,
      equipmentCount: 1,
      onRefreshWorkspaces: async () => {},
      onProjectChanged: async () => {},
      onSelectScreen,
      onEditScreen: noop,
      onNavigateWorkspace,
      onOpenTagManager: noop,
      onOpenEquipment: noop,
      onOpenAssetManager: noop,
      onNotify: noop,
    }))

    let tree = draw()
    const html = renderToStaticMarkup(tree as ReactNode)
    expect(html).toContain('12MW 仿真工程')
    expect(html).toContain('备用风机工程')
    expect(html).toContain('主画面')
    expect(html).toContain('业务弹窗')
    expect(html).toContain('工程资源')
    expect(html).toContain('点表管理')
    expect(html).toContain('设备管理')
    expect(html).toContain('素材库')
    expect(html).not.toContain('工程设置')
    expect(html).toContain('>默认</span>')
    expect(html).toContain('已发布版本')
    expect(html).not.toContain('返回默认工程')

    // 点击当前工程中的「低压柜」画面
    const lvBtn = findElement<{ onClick: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('低压柜'),
    )!
    lvBtn.props.onClick()
    expect(onSelectScreen).toHaveBeenCalledWith('lv')

    // 展开第二个工程并点击其中的「总览画面」，跨工程携带 screenId 与 edit=true 跳转
    const expandB = findElement<{ onClick: () => void }>(
      tree,
      (el) => el.type === 'button' && el.props['aria-label'] === '展开 备用风机工程',
    )!
    expandB.props.onClick()
    tree = draw()
    const overviewBtn = findElement<{ onClick: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('总览画面'),
    )!
    overviewBtn.props.onClick()
    expect(onNavigateWorkspace).toHaveBeenCalledWith({
      kind: 'workspace',
      workspaceId: WS_B,
      screenId: 'overview',
      edit: true,
    })
  })

  it('switches WidgetLibrary between project, widgets, and variables tabs without role=tablist', () => {
    const html = renderToStaticMarkup(
      <WidgetLibrary
        tags={[]}
        tab="project"
        projectPanel={<div className="mock-explorer">目录内容</div>}
        onAdd={noop}
      />,
    )
    expect(html).toContain('data-cols="3"')
    expect(html).toContain('>工程<')
    expect(html).toContain('>控件<')
    expect(html).toContain('>变量<')
    expect(html).toContain('目录内容')
    expect(html).not.toContain('role="tablist"')
  })

  it('P1-2/P1-3: warns before deleting active dirty screen, passes discardDirty on success, and only offers force-delete on 409 SCREEN_IN_USE', async () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { addEventListener: noop, removeEventListener: noop, querySelector: () => null })
    const onSelectScreen = vi.fn()
    const onProjectChanged = vi.fn(async () => {})
    const onNotify = vi.fn()
    const deleteSpy = vi.spyOn(apiClient, 'deleteScreen')

    renderer = createHookRenderer()
    const currentSession = authStore.getState().sessionVersion
    const draw = (proj = sampleProject, dirty = true) => renderer!.render(() => ProjectExplorerSidebar({
      variant: 'embedded',
      sessionVersion: currentSession,
      project: proj,
      activeScreenId: 'lv',
      editing: true,
      canEdit: true,
      hasUnsavedChanges: dirty,
      workspaceEnabled: true,
      workspaceManagerAvailable: true,
      currentWorkspaceId: WS_A,
      currentVersionId: null,
      workspaces,
      workspacesLoading: false,
      tagCount: 0,
      equipmentCount: 0,
      onRefreshWorkspaces: async () => {},
      onProjectChanged,
      onSelectScreen,
      onEditScreen: noop,
      onNavigateWorkspace: noop,
      onNotify,
    }))

    // 1. 打开删除确认框时，提示将放弃未保存修改；点取消不发 DELETE
    let tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '低压柜 操作')!.props.onClick()
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '删除')!.props.onClick()
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactNode)).toContain('放弃修改并删除')
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '取消')!.props.onClick()
    expect(deleteSpy).not.toHaveBeenCalled()

    // 2. 409 ETAG_MISMATCH 不得显示强制删除，直接取消并刷新目录
    deleteSpy.mockRejectedValueOnce(new HmiApiError(409, { code: 'ETAG_MISMATCH', message: '版本已变化' }))
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '低压柜 操作')!.props.onClick()
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '删除')!.props.onClick()
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '放弃修改并删除')!.props.onClick()
    await new Promise<void>((r) => setImmediate(r))
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactNode)).not.toContain('强制删除')
    expect(onProjectChanged).toHaveBeenCalled()

    // 3. 409 SCREEN_IN_USE 才显示强制删除，强制删除成功后带 discardDirty=true 切回默认画面
    deleteSpy.mockRejectedValueOnce(new HmiApiError(409, { code: 'SCREEN_IN_USE', message: '仍被引用' }))
    deleteSpy.mockResolvedValueOnce({ project: sampleProject.project, projectEtag: '"p2"', deletedId: 'lv' })
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '低压柜 操作')!.props.onClick()
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '删除')!.props.onClick()
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '放弃修改并删除')!.props.onClick()
    await new Promise<void>((r) => setImmediate(r))
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactNode)).toContain('强制删除')
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '强制删除')!.props.onClick()
    await new Promise<void>((r) => setImmediate(r))
    expect(deleteSpy).toHaveBeenLastCalledWith('lv', '"p1"', { force: true })
    expect(onSelectScreen).toHaveBeenCalledWith('main', { discardDirty: true })
  })

  it('anchors screen rename to its opening ETag and keeps published versions read-only', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { addEventListener: noop, removeEventListener: noop, querySelector: () => null })
    const saveSpy = vi.spyOn(apiClient, 'saveProject')
    const publishSpy = vi.spyOn(apiClient, 'publishWorkspace')
    const onNotify = vi.fn()

    renderer = createHookRenderer()
    const currentSession = authStore.getState().sessionVersion
    const draw = (over: { project?: ProjectResponse; currentVersionId?: string | null; canEdit?: boolean; sessionVersion?: number } = {}) =>
      renderer!.render(() => ProjectExplorerSidebar({
        variant: 'docked',
        sessionVersion: over.sessionVersion ?? currentSession,
        project: over.project ?? sampleProject,
        activeScreenId: 'main',
        editing: false,
        canEdit: over.canEdit ?? true,
        hasUnsavedChanges: false,
        workspaceEnabled: true,
        workspaceManagerAvailable: true,
        currentWorkspaceId: WS_A,
        currentVersionId: over.currentVersionId ?? null,
        workspaces,
        workspacesLoading: false,
        tagCount: 0,
        equipmentCount: 0,
        onRefreshWorkspaces: async () => {},
        onProjectChanged: async () => {},
        onSelectScreen: noop,
        onEditScreen: noop,
        onNavigateWorkspace: noop,
        onNotify,
      }))

    // P1-5: 打开重命名后若工程刷新到 p2，提交被拦截且不发 saveProject
    let tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '低压柜 操作')!.props.onClick()
    tree = draw()
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).trim() === '重命名')!.props.onClick()
    tree = draw({ project: { ...sampleProject, projectEtag: '"p2"' } })
    findElement<{ onSubmit: (e: { preventDefault: () => void }) => void }>(tree, (el) => el.type === 'form')!.props.onSubmit({ preventDefault: noop })
    expect(saveSpy).not.toHaveBeenCalled()

    const nextSession = currentSession + 1
    tree = draw({ currentVersionId: VER_1, canEdit: false, sessionVersion: nextSession })
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '12MW 仿真工程 更多操作')!.props.onClick()
    tree = draw({ currentVersionId: VER_1, canEdit: false, sessionVersion: nextSession })
    const pubMenuHtml = renderToStaticMarkup(tree as ReactNode)
    expect(pubMenuHtml).toContain('打开草稿')
    expect(pubMenuHtml).toContain('另存为新草稿')
    expect(pubMenuHtml).not.toContain('发布只读版本')
    expect(pubMenuHtml).not.toContain('重命名工程')
    expect(pubMenuHtml).not.toContain('默认主题：')
    expect(publishSpy).not.toHaveBeenCalled()
  })

  function projectMenu(root = false) {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', { addEventListener: noop, removeEventListener: noop, querySelector: () => null })
    const save = vi.spyOn(apiClient, 'saveProject').mockResolvedValue({ project: sampleProject.project, projectEtag: '"p2"' })
    const onNotify = vi.fn()
    const onProjectChanged = vi.fn(async () => {})
    const onRefreshWorkspaces = vi.fn(async () => {})
    const onProjectDefaultThemeSaved = vi.fn()
    const sessionVersion = authStore.getState().sessionVersion
    renderer = createHookRenderer()
    const draw = (over: { project?: ProjectResponse; canEdit?: boolean; sessionVersion?: number } = {}) =>
      renderer!.render(() => ProjectExplorerSidebar({
        variant: 'embedded', project: sampleProject, activeScreenId: 'main', sessionVersion,
        editing: true, canEdit: true, hasUnsavedChanges: false, workspaceEnabled: !root,
        workspaceManagerAvailable: !root, currentWorkspaceId: root ? null : WS_A,
        currentVersionId: null, workspaces: root ? [] : workspaces, workspacesLoading: false,
        tagCount: 0, equipmentCount: 0, onRefreshWorkspaces, onProjectChanged, onProjectDefaultThemeSaved,
        onSelectScreen: noop, onEditScreen: noop, onNavigateWorkspace: noop, onNotify, ...over,
      }))
    const click = (tree: ReactNode, name: string) => findElement<{ onClick: () => void }>(tree,
      (el) => el.type === 'button' && (el.props['aria-label'] ?? textOf(el.props.children)) === name)!.props.onClick()
    const open = (project = sampleProject) => {
      click(draw({ project }), project.project.name + ' 更多操作')
      return draw({ project })
    }
    const input = (tree: ReactNode) => findElement<{ value: string; onChange: (e: { target: { value: string } }) => void }>(
      tree, (el) => el.type === 'input' && el.props['aria-label'] === '工程名称')?.props
    const rename = (value: string) => {
      click(open(), '重命名工程')
      input(draw())!.onChange({ target: { value } })
    }
    const submit = (tree: ReactNode) => findElement<{ onSubmit: (e: { preventDefault: () => void }) => void }>(
      tree, (el) => el.type === 'form' && el.props.className === 'hmi-tree__rename')!.props.onSubmit({ preventDefault: noop })
    const settle = () => new Promise<void>(resolve => setImmediate(resolve))
    return { win, draw, click, open, input, rename, submit, save, settle, sessionVersion, onNotify,
      onProjectChanged, onRefreshWorkspaces, onProjectDefaultThemeSaved }
  }

  it('后台更新保留重命名输入，旧版本不能提交，Esc、会话切换和失去编辑权限都会清空输入', () => {
    const menu = projectMenu()
    menu.rename('我的新名字')
    const project = { ...sampleProject, projectEtag: '"p2"', project: { ...sampleProject.project, name: '他人已改名' } }
    const refreshed = menu.draw({ project })
    expect(menu.input(refreshed)?.value).toBe('我的新名字')
    menu.submit(refreshed)
    expect(menu.save).not.toHaveBeenCalled()
    expect(menu.onNotify).toHaveBeenCalledWith(expect.stringContaining('版本冲突'), 'warn')
    expect(menu.onProjectChanged).toHaveBeenCalledOnce()
    menu.win.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
    expect(menu.input(menu.draw())).toBeUndefined()
    menu.rename('草稿名')
    expect(menu.input(menu.draw({ canEdit: false }))).toBeUndefined()
    expect(menu.input(menu.draw())).toBeUndefined()
    menu.rename('旧账号输入')
    const next = { sessionVersion: menu.sessionVersion + 1 }
    expect(menu.input(menu.draw(next))).toBeUndefined()
    expect(menu.input(menu.draw(next))).toBeUndefined()
  })

  it.each([409, 500])('工程重命名收到 %i 时保留输入与原版本', async (status) => {
    const menu = projectMenu()
    menu.save.mockRejectedValueOnce(new HmiApiError(status, null))
    menu.rename('  我的新名字  ')
    menu.submit(menu.draw())
    await menu.settle()
    expect(menu.save).toHaveBeenCalledWith({ ...sampleProject.project, name: '我的新名字' }, '"p1"')
    expect(menu.input(menu.draw())?.value).toBe('  我的新名字  ')
    expect(menu.onProjectChanged).toHaveBeenCalledTimes(status === 409 ? 1 : 0)
    expect(menu.onNotify).toHaveBeenCalledWith(expect.any(String), status === 409 ? 'warn' : 'error')
    expect(menu.onRefreshWorkspaces).not.toHaveBeenCalled()
  })

  it.each([true, false])('根工程或个人草稿都可重命名，空白或同名不提交 (root=%s)', async (root) => {
    const menu = projectMenu(root)
    menu.rename('   ')
    menu.submit(menu.draw())
    expect(menu.onNotify).toHaveBeenCalledWith('工程名称不能为空。', 'warn')
    menu.input(menu.draw())!.onChange({ target: { value: sampleProject.project.name } })
    menu.submit(menu.draw())
    expect(menu.input(menu.draw())).toBeUndefined()
    expect(menu.save).not.toHaveBeenCalled()
    const actions = textOf(menu.open())
    if (root) expect(actions).not.toMatch(/发布只读版本|导出备份|另存为新草稿/)
    menu.click(menu.draw(), '重命名工程')
    menu.input(menu.draw())!.onChange({ target: { value: ' 新工程 ' } })
    menu.submit(menu.draw())
    await menu.settle()
    expect(menu.save).toHaveBeenCalledWith({ ...sampleProject.project, name: '新工程' }, '"p1"')
    expect(menu.input(menu.draw())).toBeUndefined()
    expect(menu.onProjectChanged).toHaveBeenCalledOnce()
    expect(menu.onRefreshWorkspaces).toHaveBeenCalledTimes(root ? 0 : 1)
    expect(menu.onProjectDefaultThemeSaved).not.toHaveBeenCalled()
  })

  it('工程行可双向切换默认主题，只有保存成功才通知宿主结束预览，主画面仍可设为默认', async () => {
    const menu = projectMenu()
    menu.save.mockRejectedValueOnce(new HmiApiError(409, null))
    menu.click(menu.open(), '默认主题：切换为暗色中控')
    await menu.settle()
    expect(menu.onProjectDefaultThemeSaved).not.toHaveBeenCalled()
    menu.click(menu.open(), '默认主题：切换为暗色中控')
    await menu.settle()
    const dark = { ...sampleProject.project, defaultTheme: 'control-dark' }
    expect(menu.save).toHaveBeenLastCalledWith(dark, '"p1"')
    expect(menu.onProjectDefaultThemeSaved).toHaveBeenCalledOnce()
    menu.click(menu.open({ ...sampleProject, project: dark, projectEtag: '"p2"' }), '默认主题：切换为明亮工程')
    await menu.settle()
    expect(menu.save).toHaveBeenLastCalledWith(sampleProject.project, '"p2"')
    expect(menu.onProjectDefaultThemeSaved).toHaveBeenCalledTimes(2)
    menu.click(menu.draw(), '低压柜 操作')
    menu.click(menu.draw(), '设为默认')
    await menu.settle()
    expect(menu.save).toHaveBeenLastCalledWith({ ...sampleProject.project, defaultScreen: 'lv' }, '"p1"')
    expect(menu.onProjectDefaultThemeSaved).toHaveBeenCalledTimes(2)
  })

  it('P1-4: aborts in-flight screen switch when edits occur during load, preserving current draft', async () => {
    let editSeq = 1
    let resolveLoad!: (v: { screen: ScreenJson; etag: string }) => void
    const setBaseline = vi.fn()
    const sync = createScreenSync({
      getScreen: () => new Promise((resolve) => { resolveLoad = resolve }),
      readEdits: () => ({ editSeq, dirty: editSeq > 1 }),
      setBaseline,
      setPendingReload: noop,
      onAutoSync: noop,
      setReconnectUnverified: noop,
    })
    sync.adoptScreen({ screen: sampleScreen, etag: '"e1"' })
    setBaseline.mockClear()

    const pending = sync.loadScreen('lv', editSeq)
    // 切屏请求在途期间用户修改了当前画面（editSeq 递增）
    editSeq = 2
    resolveLoad({ screen: { ...sampleScreen, id: 'lv', title: '低压柜' }, etag: '"e2"' })
    await expect(pending).resolves.toBe(false)
    expect(setBaseline).not.toHaveBeenCalled()
    expect(sync.activeScreenId()).toBe('main')
  })

  it('P1-A/P2-A/P2-B/P2-1: clears ZIP across all close paths, disables cancel while importing, resets create-project fields, and blocks late redirect on downgrade even before re-render', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', { addEventListener: noop, removeEventListener: noop, querySelector: () => null })
    const onNavigateWorkspace = vi.fn()
    let resolveImport!: (ws: WorkspaceProjectSummary) => void
    const importSpy = vi.spyOn(apiClient, 'importWorkspace').mockImplementation(
      () => new Promise<WorkspaceProjectSummary>((resolve) => { resolveImport = resolve }),
    )

    vi.spyOn(apiClient, 'getMe').mockResolvedValueOnce({
      authenticated: true, user: { id: 7, username: 'eng', role: 'engineer' },
    })
    await authStore.refresh()
    const currentSession = authStore.getState().sessionVersion

    renderer = createHookRenderer()
    const draw = (workspaceManagerAvailable = true) => renderer!.render(() => ProjectExplorerSidebar({
      variant: 'docked',
      sessionVersion: currentSession,
      project: sampleProject,
      activeScreenId: 'main',
      editing: false,
      canEdit: workspaceManagerAvailable,
      hasUnsavedChanges: false,
      workspaceEnabled: true,
      workspaceManagerAvailable,
      currentWorkspaceId: WS_A,
      currentVersionId: null,
      workspaces,
      workspacesLoading: false,
      tagCount: 0,
      equipmentCount: 0,
      onRefreshWorkspaces: async () => {},
      onProjectChanged: async () => {},
      onSelectScreen: noop,
      onEditScreen: noop,
      onNavigateWorkspace,
      onNotify: noop,
    }))

    const file = new File(['PK'], 'old.zip', { type: 'application/zip' })
    const selectImportAndFill = (current: ReturnType<typeof draw>) => {
      findElement<{ onClick: () => void }>(current, (el) => el.type === 'button' && el.props['aria-label'] === '导入工程备份')!.props.onClick()
      let t = draw(true)
      findElement<{ onChange: (e: { target: { files: File[] } }) => void }>(
        t,
        (el) => el.type === 'input' && el.props['aria-label'] === '选择备份 ZIP 文件',
      )!.props.onChange({ target: { files: [file] } })
      findElement<{ onChange: (e: { target: { value: string } }) => void }>(
        t,
        (el) => el.type === 'input' && el.props['aria-label'] === '导入工程名称（可选）',
      )!.props.onChange({ target: { value: '旧导入名' } })
      return draw(true)
    }
    const assertImportCleared = () => {
      let t = draw(true)
      findElement<{ onClick: () => void }>(t, (el) => el.type === 'button' && el.props['aria-label'] === '导入工程备份')!.props.onClick()
      t = draw(true)
      const importBtn = findElement<{ disabled?: boolean }>(
        t,
        (el) => el.type === 'button' && textOf(el.props.children).trim() === '导入为新工程',
      )!
      const importNameInput = findElement<{ value?: string }>(
        t,
        (el) => el.type === 'input' && el.props['aria-label'] === '导入工程名称（可选）',
      )!
      expect(importBtn.props.disabled).toBe(true)
      expect(importNameInput.props.value).toBe('')
      return t
    }

    // P2-A 路径 1：点击「取消导入」
    let tree = selectImportAndFill(draw(true))
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '取消导入')!.props.onClick()
    tree = assertImportCleared()

    // P2-A 路径 2：按 Esc 关闭导入面板
    findElement<{ onChange: (e: { target: { files: File[] } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '选择备份 ZIP 文件',
    )!.props.onChange({ target: { files: [file] } })
    tree = draw(true)
    win.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }))
    tree = assertImportCleared()

    // P2-A 路径 3：切换到新建工程面板
    findElement<{ onChange: (e: { target: { files: File[] } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '选择备份 ZIP 文件',
    )!.props.onChange({ target: { files: [file] } })
    tree = draw(true)
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '新建个人工程')!.props.onClick()
    tree = assertImportCleared()

    // P2-B：填写工程名称与首个画面名称后权限撤销再恢复，两项均须清空
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '新建个人工程')!.props.onClick()
    tree = draw(true)
    findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '新工程名称',
    )!.props.onChange({ target: { value: '草稿名' } })
    findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '首个画面名称',
    )!.props.onChange({ target: { value: '首屏草稿' } })
    draw(false)
    tree = draw(true)
    findElement<{ onClick: () => void }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '新建个人工程')!.props.onClick()
    tree = draw(true)
    expect(findElement<{ value?: string }>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '新工程名称')!.props.value).toBe('')
    expect(findElement<{ value?: string }>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '首个画面名称')!.props.value).toBe('')

    // P2-1 + P1-A：发起导入在途时，取消按钮必须禁用；同账号降权后即使尚未重渲染，迟到响应也不得跳转
    tree = selectImportAndFill(tree)
    findElement<{ onClick: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).trim() === '导入为新工程',
    )!.props.onClick()
    expect(importSpy).toHaveBeenCalledTimes(1)
    const busyTree = draw(true)
    const cancelBtnWhileBusy = findElement<{ disabled?: boolean; onClick: () => void }>(
      busyTree,
      (el) => el.type === 'button' && el.props['aria-label'] === '取消导入',
    )!
    expect(cancelBtnWhileBusy.props.disabled).toBe(true)
    cancelBtnWhileBusy.props.onClick()
    const stillOpenTree = draw(true)
    expect(findElement(stillOpenTree, (el) => el.type === 'input' && el.props['aria-label'] === '选择备份 ZIP 文件')).toBeDefined()

    // 同账号降权为 operator（刻意不重渲染侧栏组件，验证直接读 authStore.getState() 仍能阻断跳转）
    vi.spyOn(apiClient, 'getMe').mockResolvedValueOnce({
      authenticated: true, user: { id: 7, username: 'eng', role: 'operator' },
    })
    await authStore.refresh()
    expect(authStore.getState().sessionVersion).toBe(currentSession)
    resolveImport({ id: WS_B, name: '迟到工程', defaultScreen: 'main', screens: [], versions: [] })
    await new Promise<void>((r) => setImmediate(r))
    expect(onNavigateWorkspace).not.toHaveBeenCalled()
    authStore.reset()
  })

  it('P2-2 & onboarding downgrade: clears ZIP state before FIRST render of next open across Esc/close/backdrop/later and blocks late import redirect on downgrade', async () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', { querySelector: () => null })

    vi.spyOn(apiClient, 'getMe').mockResolvedValueOnce({
      authenticated: true, user: { id: 8, username: 'eng2', role: 'engineer' },
    })
    await authStore.refresh()
    const startedSession = authStore.getState().sessionVersion
    const onNavigate = vi.fn()
    let open = true
    const onDismiss = vi.fn(() => { open = false })
    let resolveImport!: (ws: WorkspaceProjectSummary) => void
    vi.spyOn(apiClient, 'importWorkspace').mockImplementation(
      () => new Promise<WorkspaceProjectSummary>((resolve) => { resolveImport = resolve }),
    )

    renderer = createHookRenderer()
    const drawModal = () => renderer!.render(() => ProjectOnboardingModal({
      open,
      sessionVersion: startedSession,
      onDismiss,
      onNavigate,
      onNotify: noop,
    }))

    const file = new File(['PK'], 'old.zip', { type: 'application/zip' })
    const openAndFillImport = () => {
      open = true
      let t = drawModal()
      const expandBtn = findElement<{ onClick: () => void }>(
        t,
        (el) => el.type === 'button' && textOf(el.props.children).includes('或导入已有工程备份'),
      )
      if (expandBtn) {
        expandBtn.props.onClick()
        t = drawModal()
      }
      findElement<{ onChange: (e: { target: { files: File[] } }) => void }>(
        t,
        (el) => el.type === 'input' && el.props['aria-label'] === '选择工程备份 ZIP 文件',
      )!.props.onChange({ target: { files: [file] } })
      findElement<{ onChange: (e: { target: { value: string } }) => void }>(
        t,
        (el) => el.type === 'input' && el.props['aria-label'] === '导入后工程名称',
      )!.props.onChange({ target: { value: 'old' } })
      return drawModal()
    }
    const assertCleanOnFirstReopenRender = () => {
      // 刻意不渲染 open=false 关闭态，直接以 open=true 首次渲染，验证关闭回调自身已同步清空 ZIP 与名称。
      open = true
      const firstRender = drawModal()
      expect(findElement(firstRender, (el) => el.type === 'input' && el.props['aria-label'] === '导入后工程名称')).toBeUndefined()
      // 再展开导入区，确认无残留文件名与名称
      findElement<{ onClick: () => void }>(
        firstRender,
        (el) => el.type === 'button' && textOf(el.props.children).includes('或导入已有工程备份'),
      )!.props.onClick()
      const expanded = drawModal()
      expect(findElement<{ value?: string }>(expanded, (el) => el.type === 'input' && el.props['aria-label'] === '导入后工程名称')!.props.value).toBe('')
      const btn = findElement<{ disabled?: boolean }>(
        expanded,
        (el) => el.type === 'button' && textOf(el.props.children).includes('导入并进入工程'),
      )!
      expect(btn.props.disabled).toBe(true)
    }

    // 路径 1：按 Esc 关闭整个引导
    openAndFillImport()
    win.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }))
    expect(open).toBe(false)
    assertCleanOnFirstReopenRender()

    // 路径 2：点击「关闭引导」按钮
    let t = openAndFillImport()
    findElement<{ onClick: () => void }>(t, (el) => el.type === 'button' && el.props['aria-label'] === '关闭引导')!.props.onClick()
    expect(open).toBe(false)
    assertCleanOnFirstReopenRender()

    // 路径 3：点击遮罩背景关闭引导
    t = openAndFillImport()
    const backdrop = findElement<{ onMouseDown: (e: { target: unknown; currentTarget: unknown }) => void }>(
      t,
      (el) => el.type === 'div' && el.props.className === 'hmi-modal-backdrop',
    )!
    const selfNode = {}
    backdrop.props.onMouseDown({ target: selfNode, currentTarget: selfNode })
    expect(open).toBe(false)
    assertCleanOnFirstReopenRender()

    // 路径 4：点击「稍后再建」按钮
    t = openAndFillImport()
    findElement<{ onClick: () => void }>(t, (el) => el.type === 'button' && textOf(el.props.children).trim() === '稍后再建')!.props.onClick()
    expect(open).toBe(false)
    assertCleanOnFirstReopenRender()

    // 路径 5：直接收起导入区
    t = openAndFillImport()
    findElement<{ onClick: () => void }>(t, (el) => el.type === 'button' && textOf(el.props.children).includes('收起导入工程备份'))!.props.onClick()
    t = drawModal()
    expect(findElement(t, (el) => el.type === 'input' && el.props['aria-label'] === '导入后工程名称')).toBeUndefined()

    // 引导导入期间同账号降权为 operator，迟到响应不得触发跳转
    t = openAndFillImport()
    findElement<{ onClick: () => void }>(
      t,
      (el) => el.type === 'button' && textOf(el.props.children).includes('导入并进入工程'),
    )!.props.onClick()
    vi.spyOn(apiClient, 'getMe').mockResolvedValueOnce({
      authenticated: true, user: { id: 8, username: 'eng2', role: 'operator' },
    })
    await authStore.refresh()
    resolveImport({ id: WS_B, name: '迟到引导工程', defaultScreen: 'main', screens: [], versions: [] })
    await new Promise<void>((r) => setImmediate(r))
    expect(onNavigate).not.toHaveBeenCalled()
    authStore.reset()
  })

  it('renders themed file picker with filename, formatted size, and clear action in ProjectOnboardingModal', () => {
    renderer = createHookRenderer()
    const draw = () => renderer!.render(() => ProjectOnboardingModal({
      open: true,
      onDismiss: noop,
      onNavigate: noop,
      onNotify: noop,
    }))

    let tree = draw()
    findElement<{ onClick: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('或导入已有工程备份'),
    )!.props.onClick()
    tree = draw()

    const picker = findElement<{ className?: string }>(
      tree,
      (el) => el.type === 'div' && typeof el.props.className === 'string' && el.props.className.includes('hmi-file-picker'),
    )
    expect(picker).toBeDefined()
    expect(textOf(picker)).toContain('选择文件')
    expect(textOf(picker)).toContain('点击或拖拽 .zip 备份文件到此处')
    expect(findElement(tree, (el) => el.type === 'button' && el.props['aria-label'] === '清除已选文件')).toBeUndefined()

    const file = new File([new Uint8Array(2048)], 'station-backup.zip', { type: 'application/zip' })
    findElement<{ onChange: (e: { target: { files: File[] } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '选择工程备份 ZIP 文件',
    )!.props.onChange({ target: { files: [file] } })
    tree = draw()

    const selectedPicker = findElement<{ className?: string; 'data-has-file'?: string }>(
      tree,
      (el) => el.type === 'div' && typeof el.props.className === 'string' && el.props.className.includes('hmi-file-picker'),
    )!
    expect(selectedPicker.props['data-has-file']).toBe('true')
    expect(textOf(selectedPicker)).toContain('更换文件')
    expect(textOf(selectedPicker)).toContain('station-backup.zip')
    expect(textOf(selectedPicker)).toContain('2.0 KB')

    const clearBtn = findElement<{ onClick: (e: { preventDefault: () => void; stopPropagation: () => void }) => void }>(
      tree,
      (el) => el.type === 'button' && el.props['aria-label'] === '清除已选文件',
    )!
    clearBtn.props.onClick({ preventDefault: noop, stopPropagation: noop })
    tree = draw()

    const importBtn = findElement<{ disabled?: boolean }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('导入并进入工程'),
    )!
    expect(importBtn.props.disabled).toBe(true)
    expect(findElement(tree, (el) => el.type === 'button' && el.props['aria-label'] === '清除已选文件')).toBeUndefined()
  })

  it('hides the phantom blank starter project in TopBar and ProjectExplorerSidebar while opening import mode on demand', () => {
    const blankProject: ProjectResponse = {
      ...sampleProject,
      projectDirName: 'blank',
      workspaceEnabled: true,
      project: {
        ...sampleProject.project,
        id: 'blank',
        name: '空白工程',
        defaultScreen: 'main',
        screens: [{ id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' }],
      },
    }

    expect(isBlankStarterRoot(blankProject, null)).toBe(true)
    expect(isBlankStarterRoot(blankProject, WS_A)).toBe(false)
    expect(isBlankStarterRoot(sampleProject, null)).toBe(false)

    // TopBar in emptyWorkspace mode omits 空白工程, 主画面 tabs, and project-specific actions
    const topBarHtml = renderToStaticMarkup(
      <TopBar
        projectName={blankProject.project.name}
        screens={blankProject.project.screens}
        activeScreenId="main"
        status="connected"
        dataSourceMode="simulator"
        theme="engineering-light"
        editing={false}
        canEdit={false}
        simulatorAvailable={false}
        simulatorOpen={false}
        diagnosticErrors={0}
        switching={false}
        saving={false}
        auth={{ ready: true, authenticated: false, sessionExpired: false, sessionVersion: 1, user: null, devQuickAccounts: [] }}
        unacknowledgedAlarms={0}
        urgentAlarms={false}
        muted={false}
        alarmDrawerOpen={false}
        auditDrawerOpen={false}
        aiAvailable={false}
        aiOpen={false}
        emptyWorkspace
        onToggleAi={noop}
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
        lastSyncLabel="--"
      />,
    )
    expect(topBarHtml).toContain('HMI 组态平台')
    expect(topBarHtml).not.toContain('空白工程')
    expect(topBarHtml).not.toContain('主画面')
    expect(topBarHtml).not.toContain('工程检查')
    expect(topBarHtml).not.toContain('编辑画面')

    // ProjectExplorerSidebar omits the phantom __root__ 空白工程 node and 复制默认工程 button
    renderer = createHookRenderer()
    const drawSidebar = () => renderer!.render(() => ProjectExplorerSidebar({
      variant: 'docked',
      project: blankProject,
      activeScreenId: 'main',
      editing: false,
      canEdit: false,
      hasUnsavedChanges: false,
      workspaceEnabled: true,
      workspaceManagerAvailable: true,
      currentWorkspaceId: null,
      currentVersionId: null,
      workspaces: [],
      workspacesLoading: false,
      tagCount: 0,
      equipmentCount: 0,
      onRefreshWorkspaces: async () => {},
      onProjectChanged: async () => {},
      onSelectScreen: noop,
      onEditScreen: noop,
      onPreviewPopup: noop,
      onNavigateWorkspace: noop,
      onOpenOnboarding: noop,
      onNotify: noop,
    }))
    let sidebarTree = drawSidebar()
    expect(textOf(sidebarTree)).not.toContain('空白工程')
    findElement<{ onClick: () => void }>(
      sidebarTree,
      (el) => el.type === 'button' && el.props['aria-label'] === '新建个人工程',
    )!.props.onClick()
    sidebarTree = drawSidebar()
    expect(textOf(sidebarTree)).not.toContain('复制默认工程')
    expect(textOf(sidebarTree)).toContain('创建工程')

    // ProjectOnboardingModal supports opening directly to the ZIP import panel
    renderer.unmount()
    renderer = createHookRenderer()
    const importModalTree = renderer.render(() => ProjectOnboardingModal({
      open: true,
      initialImportOpen: true,
      onDismiss: noop,
      onNavigate: noop,
      onNotify: noop,
    }))
    expect(
      findElement(importModalTree, (el) => el.type === 'input' && el.props['aria-label'] === '选择工程备份 ZIP 文件'),
    ).toBeDefined()
  })
})
