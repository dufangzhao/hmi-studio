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

const STYLE_SETS = {
  tone: ['auto', 'neutral', 'accent', 'warning', 'alarm', 'success'],
  variant: ['solid', 'soft', 'outline', 'ghost'],
  density: ['compact', 'normal', 'large'],
  radius: ['none', 'sm', 'md', 'lg', 'pill'],
}
const LABEL_POSITIONS = ['top', 'bottom', 'left', 'right', 'inside']

/**
 * 与 `frontend/src/widgets/_shared/style.ts` 的 `resolveWidgetStyle` 同一条规则：
 * - 无 `style` 块：四个维度按全部支持（旧 Manifest 兼容）；
 * - 有 `style` 块：只列出的维度，未列出即不支持；
 * - 控件自有同名属性（如 text-label 的 plain/badge/card）：保留旧语义，不参与通用维度；
 * - 控件自有的通用枚举决定属性面板实际域，`style` 只能收窄；
 * - showLabel/labelPosition 以同义 propsSchema 为准，icon 必须显式声明。
 */
function resolveStyle(widget) {
  const declared = widget.style
  const support = {}
  const native = []
  for (const [key, generic] of Object.entries(STYLE_SETS)) {
    const own = widget.propsSchema?.[key]
    const options = own?.type === 'enum' ? own.options : undefined
    if (own !== undefined && (!options || !options.every((option) => generic.includes(option)))) {
      native.push(key)
      support[key] = []
      continue
    }
    if (own !== undefined && options) {
      support[key] = declared?.[key]
        ? declared[key].filter((value) => options.includes(value))
        : [...options]
      continue
    }
    support[key] = declared ? [...(declared[key] ?? [])] : [...generic]
  }
  const ownPositions = widget.propsSchema?.labelPosition?.type === 'enum'
    ? widget.propsSchema.labelPosition.options.filter((option) => LABEL_POSITIONS.includes(option))
    : []
  return {
    support,
    native,
    inherited: declared === undefined,
    showLabel: declared?.showLabel === true || widget.propsSchema?.showLabel?.type === 'boolean',
    labelPosition: ownPositions.length > 0 ? ownPositions : (declared?.labelPosition ?? []),
    icon: declared?.icon === true || widget.propsSchema?.icon !== undefined,
  }
}

function styleValueCell(widget, support, key) {
  if (support.native.includes(key)) {
    const own = widget.propsSchema?.[key]
    const options = own?.type === 'enum' ? own.options?.join(', ') : undefined
    return `控件自有属性${options ? `（${options}）` : ''}，不参与通用 ${key}`
  }
  const values = support.support[key]
  if (values.length === 0) return '不支持（显式 style 未声明）'
  return `${values.join(', ')}${support.inherited ? '（未声明 style，按全部支持）' : ''}`
}

function styleCapability(widget, support) {
  const parts = Object.keys(STYLE_SETS).map((key) => {
    const values = support.support[key]
    if (support.native.includes(key)) return `${key}: 控件自有属性`
    return `${key}: ${values.length === 0 ? '不提供' : values.join(', ')}`
  })
  parts.push(`icon: ${support.icon ? '支持' : '不提供'}`)
  return parts.join('；')
}

function renderMarkdown(widgets) {
  const lines = ['# HMI 控件速查表', '', '由控件清单生成。', '', `共 ${widgets.length} 个控件。`, '']
  for (const widget of widgets) {
    const support = resolveStyle(widget)
    lines.push(
      `## ${widget.id} — ${widget.name}`,
      '',
      `- 版本 ${widget.version} · 分类 ${widget.category} · 渲染 ${widget.renderKind}`,
      `- 默认尺寸 ${widget.defaultSize.width} × ${widget.defaultSize.height} · 可缩放 ${widget.resizable} · 可旋转 ${widget.rotatable}`,
      `- Faceplate ${widget.faceplate ?? '—'}`,
      `- 样式能力 ${styleCapability(widget, support)}`,
      `- 主题 Token ${widget.themeTokens.join(', ') || '—'}`,
      `- 动态端口 ${widget.dynamicPorts ? 'p1..pN（portCount、portOffsets、连线引用）' : '无'}`,
      '',
      '### 样式能力',
      '',
      ...table(['维度', '可选值', '属性入口'], [
        ...Object.keys(STYLE_SETS).map((key) => [
          key,
          styleValueCell(widget, support, key),
          support.native.includes(key) ? '动态属性' : '通用样式',
        ]),
        ['showLabel', support.showLabel ? '支持（同义 propsSchema 属性）' : '不提供', '动态属性'],
        ['labelPosition', support.labelPosition.length ? support.labelPosition.join(', ') : '不提供', '动态属性'],
        ['icon', support.icon ? '内置图形名或 assets/ 相对路径（仅非安全装饰用途）' : '不提供', '通用样式'],
      ]),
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
      const existing = await readOptional(path)
      if (existing?.replaceAll('\r\n', '\n') !== content) {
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
