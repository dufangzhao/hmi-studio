import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ScreenOverlays } from '../app/banners'
import { EditorShell } from './EditorShell'

it('places stacked alerts below the toolbar and gives conflict controls precedence', () => {
  const noop = () => {}
  const overlays = (
    <ScreenOverlays
      conflict={{ localRevision: 1, diskRevision: 2, localNodes: 0, localEdges: 0, diskNodes: 0, diskEdges: 0, message: '磁盘已更新' }}
      pendingReload={{ revision: 2, etag: 'external' }}
      reloadError={{ file: 'main.json', message: '无效文件', diagnostics: [] }}
      saving={false}
      onReload={noop} onForce={noop} onKeep={noop} onDismissError={noop}
    />
  )
  const markup = renderToStaticMarkup(
    <EditorShell
      screen={{ schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
        canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' } }}
      revision={1} edges={[]} tags={[]} tagsMap={new Map()}
      editorState={{ selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: false, canRedo: false }}
      selectedNode={null} selectedEdge={null} selectedManifest={null} meta={{}}
      saving={false} errorCount={0} zoomLabel="100%" gridVisible={false} snapEnabled
      overlays={overlays} canvasHost={{ current: null }}
      onAddWidget={noop} onDropWidget={noop} onSave={noop} onUndo={noop} onRedo={noop}
      onToggleGrid={noop} onToggleSnap={noop} onZoomIn={noop} onZoomOut={noop} onZoomToFit={noop}
      onInsertText={noop} onDeleteSelected={noop} onOpenDiagnostics={noop} onUpdateNode={noop} onUpdateEdge={noop}
      onBindTag={noop} onSwapWidget={() => undefined} onMetaChange={noop} onNotify={noop}
    >
      <div className="test-canvas" />
    </EditorShell>,
  )

  expect(markup).toContain('aria-label="切换网格" aria-pressed="false"')
  expect(markup).toContain('title="切换对齐吸附" aria-pressed="true">吸附')
  expect(markup.indexOf('保存画面（Ctrl+S）')).toBeLessThan(markup.indexOf('hmi-editor__canvas'))
  expect(markup).toContain('<div class="hmi-editor__canvas"><div class="test-canvas"></div><div class="hmi-overlay-stack">')
  expect(markup).toContain('画面版本冲突，已暂停保存')
  expect(markup).toContain('强制覆盖保存')
  expect(markup).toContain('外部文件校验失败')
  expect(markup.match(/重新加载磁盘版本/g)).toHaveLength(1)
  expect(markup).not.toContain('继续编辑')
})
