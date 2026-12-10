import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const repository = fileURLToPath(new URL('../../', import.meta.url))

async function readOptional(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return undefined
  }
}

async function loadWidgets(directory) {
  const directories = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  const widgets = []
  for (const entry of directories) {
    if (!entry.isDirectory()) continue
    const file = resolve(directory, entry.name, 'manifest.json')
    const raw = await readOptional(file)
    if (raw === undefined) continue
    const manifest = JSON.parse(raw)
    if (manifest?.schemaVersion !== '1.0' || typeof manifest.id !== 'string' || !manifest.id) {
      throw new Error(`无效的控件清单 ${file}`)
    }
    widgets.push(manifest)
  }
  widgets.sort((left, right) => left.id < right.id ? -1 : Number(left.id > right.id))
  for (const [index, widget] of widgets.entries()) {
    if (widget.id === widgets[index - 1]?.id) throw new Error(`重复的控件 ID ${widget.id}`)
  }
  return widgets
}

function escapeCell(value) {
  return String(value ?? '—').replaceAll('|', '\\|').replace(/\r?\n/g, ' ')
}

function table(headings, rows) {
  if (rows.length === 0) return ['无', '']
  const row = (fields) => `| ${fields.map(escapeCell).join(' | ')} |`
  return [row(headings), row(headings.map(() => '---')), ...rows.map(row), '']
}

function renderMarkdown(widgets) {
  const lines = ['# HMI 控件速查表', '', '由控件清单生成。', '', `共 ${widgets.length} 个控件。`, '']
  for (const widget of widgets) {
    lines.push(
      `## ${widget.id} — ${widget.name}`,
      '',
      `- 版本 ${widget.version} · 分类 ${widget.category} · 渲染 ${widget.renderKind}`,
      `- 默认尺寸 ${widget.defaultSize.width} × ${widget.defaultSize.height} · 可缩放 ${widget.resizable} · 可旋转 ${widget.rotatable}`,
      `- Faceplate ${widget.faceplate ?? '—'}`,
      `- 主题 Token ${widget.themeTokens.join(', ') || '—'}`,
      `- 动态端口 ${widget.dynamicPorts ? 'p1..pN（portCount、portOffsets、连线引用）' : '无'}`,
      '',
      '### 属性',
      '',
      ...table(['键', '名称', '类型', '默认值', '枚举选项'],
        Object.entries(widget.propsSchema).map(([name, prop]) => [
          name, prop.title, prop.type, JSON.stringify(prop.default), prop.options?.join(', '),
        ])),
      '### 点位绑定',
      '',
      ...table(['槽位', '键或表达式', '名称', '数据类型', '方向', '必填'], [
        ...Object.entries(widget.tagSlots).map(([key, slot]) => [
          '静态', key, slot.label, slot.dataTypes.join(', '), slot.direction, slot.required,
        ]),
        ...Object.entries(widget.dynamicSlots ?? {}).map(([key, slot]) => [
          '动态', key, slot.label, slot.dataTypes.join(', '), slot.direction, slot.required,
        ]),
      ]),
      '### 静态端口',
      '',
      ...table(['ID', '所在边', '偏移比例', '电气端口'],
        widget.ports.map((port) => [port.id, port.side, port.offset, port.electrical])),
      '### 拓扑',
      '',
      '```json',
      JSON.stringify(widget.topology, null, 2),
      '```',
      '',
    )
  }
  return lines.join('\n')
}

async function main() {
  const { values } = parseArgs({
    options: {
      'widgets-dir': { type: 'string' },
      'out-md': { type: 'string' },
      'out-bundle': { type: 'string' },
      check: { type: 'boolean' },
    },
  })
  const widgets = await loadWidgets(resolve(values['widgets-dir'] ?? resolve(repository, 'frontend/src/widgets')))
  const outputs = [
    [resolve(values['out-md'] ?? resolve(repository, 'docs/widget-reference.md')), renderMarkdown(widgets)],
    [resolve(values['out-bundle'] ?? resolve(repository, 'schemas/widget-manifests.bundle.json')),
      JSON.stringify({ schemaVersion: '1.0', widgets }, null, 2) + '\n'],
  ]
  for (const [path, content] of outputs) {
    if (values.check) {
      if (await readOptional(path) !== content) {
        console.error(`生成物与控件清单不一致 ${path}`)
        process.exitCode = 1
      }
    } else {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, content, 'utf8')
    }
  }
  if (!process.exitCode) console.log(`${values.check ? '已核验' : '已生成'} ${widgets.length} 个控件`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
