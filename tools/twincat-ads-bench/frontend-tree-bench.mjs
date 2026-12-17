import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..', '..')
const frontendDir = path.join(repoRoot, 'frontend')
const resultsPath = path.join(scriptDir, 'results', 'bench-metrics.json')

// Production constants from frontend/src/tags/import/AdsImportPanel.tsx.
const ROW_HEIGHT = 32
const VIEWPORT_HEIGHT = 360
const OVERSCAN = 8
const SCROLL_SAMPLES = 500
const FLATTEN_WARMUPS = 3
const FLATTEN_RUNS = 21
const PRNG_SEED = 20261215

function makePrng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index]
}

function round(value, digits = 4) {
  const factor = 10 ** digits
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function elapsedMs(startNs) {
  return Number(process.hrtime.bigint() - startNs) / 1e6
}

function makeNode(symbolPath, { hasChildren = false, canBind = true, rawType = 'LREAL', hmiType = 'float64', arrayBounds = null } = {}) {
  const name = symbolPath.includes('.') ? symbolPath.slice(symbolPath.lastIndexOf('.') + 1) : symbolPath
  return {
    symbolPath,
    name,
    rawType,
    hmiType: canBind ? hmiType : null,
    canBind,
    rejectReason: canBind ? null : '未展开的复合容器节点，请展开至标量叶子后再绑定。',
    hasChildren,
    arrayBounds,
    isSystem: false,
  }
}

// Exact node budget: R roots + R*3 groups + R*3*32 leaves => R * 100.
function buildTree(nodeCount) {
  if (nodeCount % 100 !== 0) throw new Error('Frontend benchmark tree size must be a multiple of 100.')
  const rootCount = nodeCount / 100
  const groupsPerRoot = 3
  const leavesPerGroup = 32
  const roots = []
  const childrenByPath = new Map()
  const expandedPaths = new Set()
  let created = 0

  for (let r = 0; r < rootCount; r++) {
    const rootPath = `GVL_Branch_${String(r).padStart(3, '0')}`
    const root = makeNode(rootPath, {
      hasChildren: true,
      canBind: false,
      rawType: 'ST_BRANCH',
      arrayBounds: `[${leavesPerGroup}]`,
    })
    roots.push(root)
    expandedPaths.add(rootPath)
    created++

    const groups = []
    for (let g = 0; g < groupsPerRoot; g++) {
      const groupPath = `${rootPath}.Group_${String(g).padStart(2, '0')}`
      const group = makeNode(groupPath, {
        hasChildren: true,
        canBind: false,
        rawType: 'ARRAY [1..32] OF LREAL',
        arrayBounds: '[1..32]',
      })
      expandedPaths.add(groupPath)
      groups.push(group)
      created++

      const leaves = []
      for (let l = 0; l < leavesPerGroup; l++) {
        leaves.push(makeNode(`${groupPath}.Signal_${String(l).padStart(2, '0')}`))
        created++
      }
      childrenByPath.set(groupPath, leaves)
    }
    childrenByPath.set(rootPath, groups)
  }

  if (created !== nodeCount) {
    throw new Error(`Tree generator produced ${created} nodes instead of ${nodeCount}.`)
  }
  return { roots, childrenByPath, expandedPaths, rootCount, expandedPathCount: expandedPaths.size }
}

async function loadAdsTreeModule() {
  const require = createRequire(path.join(frontendDir, 'package.json'))
  const ts = require('typescript')
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hmi-ads-bench-fe-'))
  const sourceDir = path.join(frontendDir, 'src')
  const entryFile = path.join(sourceDir, 'tags', 'import', 'adsTree.ts')
  const visited = new Set()

  try {
    async function transpileFile(sourceFile) {
      if (visited.has(sourceFile)) return
      visited.add(sourceFile)
      const source = await fs.readFile(sourceFile, 'utf8')
      const result = ts.transpileModule(source, {
        fileName: sourceFile,
        reportDiagnostics: true,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          sourceMap: false,
        },
      })
      if (result.diagnostics && result.diagnostics.length > 0) {
        throw new Error(`TypeScript transpile diagnostics for ${path.relative(frontendDir, sourceFile)}.`)
      }

      let output = result.outputText
      const specifiers = [...output.matchAll(/(?:from|import)\s+['"](\.[^'"]+)['"]/g)].map((match) => match[1])
      for (const specifier of new Set(specifiers)) {
        const resolvedBase = path.resolve(path.dirname(sourceFile), specifier)
        let targetSource = null
        if (resolvedBase.endsWith('.ts') && await exists(resolvedBase)) targetSource = resolvedBase
        else if (await exists(`${resolvedBase}.ts`)) targetSource = `${resolvedBase}.ts`
        else if (await exists(path.join(resolvedBase, 'index.ts'))) targetSource = path.join(resolvedBase, 'index.ts')
        if (!targetSource) continue
        await transpileFile(targetSource)
        const entryRelative = path.relative(sourceDir, sourceFile).replaceAll('\\', '/')
        const targetRelative = path.relative(sourceDir, targetSource).replace(/\.ts$/, '.mjs').replaceAll('\\', '/')
        let rewritten = path.posix.relative(path.posix.dirname(entryRelative), targetRelative)
        if (!rewritten.startsWith('.')) rewritten = `./${rewritten}`
        output = output.replaceAll(`'${specifier}'`, `'${rewritten}'`).replaceAll(`"${specifier}"`, `"${rewritten}"`)
      }

      const outFile = path.join(tempDir, 'src', path.relative(sourceDir, sourceFile)).replace(/\.ts$/, '.mjs')
      await fs.mkdir(path.dirname(outFile), { recursive: true })
      await fs.writeFile(outFile, output, 'utf8')
    }

    await transpileFile(entryFile)
    const outFile = path.join(tempDir, 'src', 'tags', 'import', 'adsTree.mjs')
    const module = await import(pathToFileURL(outFile).href)
    if (typeof module.flattenAdsTree !== 'function' || typeof module.computeVirtualWindow !== 'function') {
      throw new Error('adsTree.ts did not export flattenAdsTree/computeVirtualWindow.')
    }
    return { module, cleanup: () => fs.rm(tempDir, { recursive: true, force: true }) }
  } catch (error) {
    await fs.rm(tempDir, { recursive: true, force: true })
    throw error
  }

  async function exists(file) {
    try {
      await fs.access(file)
      return true
    } catch {
      return false
    }
  }
}

async function benchmarkTree(module, nodeCount) {
  const tree = buildTree(nodeCount)
  const emptySet = new Set()
  const emptyMap = new Map()

  const runFlatten = () => module.flattenAdsTree(
    tree.roots,
    tree.childrenByPath,
    tree.expandedPaths,
    emptySet,
    emptyMap,
    emptySet,
  )

  for (let i = 0; i < FLATTEN_WARMUPS; i++) runFlatten()
  const flattenTimings = []
  let rows = []
  for (let i = 0; i < FLATTEN_RUNS; i++) {
    const start = process.hrtime.bigint()
    rows = runFlatten()
    flattenTimings.push(elapsedMs(start))
  }
  if (rows.length !== nodeCount) {
    throw new Error(`flattenAdsTree produced ${rows.length} rows for ${nodeCount} nodes.`)
  }
  const sortedFlatten = [...flattenTimings].sort((a, b) => a - b)

  const totalHeight = rows.length * ROW_HEIGHT
  const maxScroll = Math.max(0, totalHeight - VIEWPORT_HEIGHT)
  const maxStartRow = Math.floor(maxScroll / ROW_HEIGHT)
  const prng = makePrng(PRNG_SEED ^ nodeCount)
  const scrollTimings = []
  const mountedRows = []
  const windows = []

  for (let i = 0; i < SCROLL_SAMPLES; i++) {
    const rowIndex = Math.floor(prng() * (maxStartRow + 1))
    const scrollTop = Math.min(maxScroll, rowIndex * ROW_HEIGHT)
    const start = process.hrtime.bigint()
    const window = module.computeVirtualWindow(rows.length, scrollTop, VIEWPORT_HEIGHT, ROW_HEIGHT, OVERSCAN)
    scrollTimings.push(elapsedMs(start))
    windows.push(window)
    mountedRows.push(window.endIndex - window.startIndex)
  }
  const sortedScroll = [...scrollTimings].sort((a, b) => a - b)
  const sortedMounted = [...mountedRows].sort((a, b) => a - b)
  const scrollMean = scrollTimings.reduce((sum, value) => sum + value, 0) / scrollTimings.length
  const mountedMean = mountedRows.reduce((sum, value) => sum + value, 0) / mountedRows.length

  const middle = module.computeVirtualWindow(rows.length, maxScroll / 2, VIEWPORT_HEIGHT, ROW_HEIGHT, OVERSCAN)
  const top = module.computeVirtualWindow(rows.length, 0, VIEWPORT_HEIGHT, ROW_HEIGHT, OVERSCAN)
  const bottom = module.computeVirtualWindow(rows.length, maxScroll, VIEWPORT_HEIGHT, ROW_HEIGHT, OVERSCAN)

  return {
    nodeCount,
    rootCount: tree.rootCount,
    expandedPathCount: tree.expandedPathCount,
    flattenMs: round(percentile(sortedFlatten, 0.5)),
    flattenStats: {
      runs: FLATTEN_RUNS,
      warmups: FLATTEN_WARMUPS,
      meanMs: round(flattenTimings.reduce((sum, value) => sum + value, 0) / flattenTimings.length),
      medianMs: round(percentile(sortedFlatten, 0.5)),
      minMs: round(sortedFlatten[0]),
      p95Ms: round(percentile(sortedFlatten, 0.95)),
      maxMs: round(sortedFlatten[sortedFlatten.length - 1]),
      rowCount: rows.length,
    },
    scrollWindow: {
      samples: SCROLL_SAMPLES,
      positioning: 'row-aligned random (rowIndex * rowHeight)',
      totalHeightPx: totalHeight,
      meanMs: round(scrollMean, 6),
      p50Ms: round(percentile(sortedScroll, 0.5), 6),
      p95Ms: round(percentile(sortedScroll, 0.95), 6),
      maxMs: round(sortedScroll[sortedScroll.length - 1], 6),
      maxMountedRows: sortedMounted[sortedMounted.length - 1],
      minMountedRows: sortedMounted[0],
      avgMountedRows: round(mountedMean, 2),
      mountedRowsTop: top.endIndex - top.startIndex,
      mountedRowsMiddle: middle.endIndex - middle.startIndex,
      mountedRowsBottom: bottom.endIndex - bottom.startIndex,
    },
  }
}

function assertSanitized(text) {
  const home = os.homedir()
  if (home && text.toLowerCase().includes(home.toLowerCase())) {
    throw new Error('Sanitization check failed: output contains the local user profile path.')
  }
  if (/[A-Za-z]:\\/.test(text)) {
    throw new Error('Sanitization check failed: output contains a drive-qualified path.')
  }
  if (/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/.test(text)) {
    throw new Error('Sanitization check failed: output contains an IPv4 address.')
  }
}

async function main() {
  const { module, cleanup } = await loadAdsTreeModule()
  try {
    const result5000 = await benchmarkTree(module, 5000)
    const result10000 = await benchmarkTree(module, 10000)
    const maxMountedRows = Math.max(result5000.scrollWindow.maxMountedRows, result10000.scrollWindow.maxMountedRows)
    const sameMaxMountedRows = result5000.scrollWindow.maxMountedRows === result10000.scrollWindow.maxMountedRows
    const constantWindowBounded = maxMountedRows <= 28 && sameMaxMountedRows

    const frontend = {
      layer: 'frontend-virtual-tree-microbench',
      runner: 'Node + TypeScript transpileModule of frontend/src/tags/import/adsTree.ts and its real runtime imports',
      sourceModule: 'frontend/src/tags/import/adsTree.ts',
      sourceModified: false,
      constants: {
        rowHeight: ROW_HEIGHT,
        viewportHeight: VIEWPORT_HEIGHT,
        overscan: OVERSCAN,
        scrollSamples: SCROLL_SAMPLES,
        flattenWarmups: FLATTEN_WARMUPS,
        flattenRuns: FLATTEN_RUNS,
        prngSeed: PRNG_SEED,
        scrollPositioning: 'row-aligned random (rowIndex * rowHeight)',
      },
      trees: [result5000, result10000],
      verification: {
        flattenRowCountsMatch: result5000.flattenStats.rowCount === 5000 && result10000.flattenStats.rowCount === 10000,
        maxMountedRowsSameAcrossSizes: sameMaxMountedRows,
        maxMountedRows,
        constantWindowBounded,
        rowsScaleWithNodes: false,
      },
      generatedAtUtc: new Date().toISOString(),
    }

    let metrics
    try {
      const raw = await fs.readFile(resultsPath, 'utf8')
      metrics = JSON.parse(raw)
      if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
        throw new Error('Existing bench-metrics.json is not a JSON object.')
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      metrics = {
        schemaVersion: '1.0',
        task: 'WP-8-07A',
        measurementLayers: {
          frontendVirtualTree: 'offline Node microbench of real frontend/src/tags/import/adsTree.ts (flattenAdsTree/computeVirtualWindow)',
        },
      }
    }

    metrics.frontendVirtualTreeMicrobench = frontend
    const text = `${JSON.stringify(metrics, null, 2)}\n`
    assertSanitized(text)
    JSON.parse(text)
    await fs.mkdir(path.dirname(resultsPath), { recursive: true })
    await fs.writeFile(resultsPath, text, 'utf8')

    console.log(
      `Frontend virtual tree benchmark: 5000 nodes flatten=${result5000.flattenMs}ms scrollP95=${result5000.scrollWindow.p95Ms}ms maxMountedRows=${result5000.scrollWindow.maxMountedRows}; ` +
      `10000 nodes flatten=${result10000.flattenMs}ms scrollP95=${result10000.scrollWindow.p95Ms}ms maxMountedRows=${result10000.scrollWindow.maxMountedRows}.`,
    )
    if (!constantWindowBounded) {
      throw new Error(`Frontend virtual window max mounted rows ${maxMountedRows} is not constant/bounded.`)
    }
    console.log(`Merged frontend metrics into ${path.relative(repoRoot, resultsPath).replaceAll('\\', '/')}.`)
  } finally {
    await cleanup()
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`Frontend tree benchmark failed: ${error?.message ?? error}`)
    process.exit(1)
  },
)
