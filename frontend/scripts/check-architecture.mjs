import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { resolve, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const frontendDir = resolve(scriptDir, '..')
const repoRoot = resolve(frontendDir, '..')

const violations = []

function walk(dir, filter) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, filter))
    else if (filter(full)) out.push(full)
  }
  return out
}

function rel(filePath) {
  return relative(repoRoot, filePath).replaceAll('\\', '/')
}

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '')
}

// 1. CSS rules: zero hardcoded colors, zero blur/gradient AI-slop, zero external URLs
for (const cssFile of walk(resolve(frontendDir, 'src'), (p) => p.endsWith('.css'))) {
  const raw = readFileSync(cssFile, 'utf8')
  const stripped = stripCssComments(raw)
  const colorMatch = stripped.match(/(#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\()/i)
  if (colorMatch) {
    violations.push(`${rel(cssFile)}: hardcoded color literal "${colorMatch[0]}" (use --hmi-* tokens)`)
  }
  const decoMatch = stripped.match(/\b(-webkit-)?backdrop-filter\s*:|\b(linear|radial)-gradient\s*\(/i)
  if (decoMatch) {
    violations.push(`${rel(cssFile)}: banned decorative CSS "${decoMatch[0]}"`)
  }
  const urlMatches = [...stripped.matchAll(/https?:\/\/[^\s'")]+/gi)]
  for (const m of urlMatches) {
    if (m[0] !== 'http://www.w3.org/2000/svg') {
      violations.push(`${rel(cssFile)}: external URL "${m[0]}" (offline-only policy)`)
    }
  }
}

// 2. Offline index.html (no external CDN URLs except SVG namespace)
const indexHtmlPath = resolve(frontendDir, 'index.html')
const indexHtml = readFileSync(indexHtmlPath, 'utf8')
for (const m of indexHtml.matchAll(/https?:\/\/[^\s'")]+/gi)) {
  if (m[0] !== 'http://www.w3.org/2000/svg') {
    violations.push(`${rel(indexHtmlPath)}: external URL "${m[0]}" (offline-only policy)`)
  }
}

// 3. AntV X6 v3 only: no deprecated @antv/x6-plugin-* in package.json or source imports
const pkgPath = resolve(frontendDir, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
for (const dep of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]) {
  if (dep.startsWith('@antv/x6-plugin-')) {
    violations.push(`${rel(pkgPath)}: deprecated X6 v2 plugin "${dep}" is forbidden`)
  }
}
for (const tsFile of walk(resolve(frontendDir, 'src'), (p) => p.endsWith('.ts') || p.endsWith('.tsx'))) {
  const text = readFileSync(tsFile, 'utf8')
  if (text.includes('@antv/x6-plugin-')) {
    violations.push(`${rel(tsFile)}: deprecated @antv/x6-plugin-* import is forbidden`)
  }
}

// 4. Vite production sourcemap=false & pnpm-workspace allowBuilds only esbuild
const viteConfig = readFileSync(resolve(frontendDir, 'vite.config.ts'), 'utf8')
if (!/sourcemap\s*:\s*false/.test(viteConfig)) {
  violations.push('frontend/vite.config.ts: build.sourcemap must remain false')
}
const pnpmWorkspace = readFileSync(resolve(frontendDir, 'pnpm-workspace.yaml'), 'utf8')
const allowedBuilds = [...pnpmWorkspace.matchAll(/^\s+([A-Za-z0-9@/_-]+)\s*:\s*true\s*$/gm)].map((m) => m[1])
if (allowedBuilds.length !== 1 || allowedBuilds[0] !== 'esbuild') {
  violations.push(`frontend/pnpm-workspace.yaml: allowBuilds must allow only esbuild (found: ${allowedBuilds.join(', ') || 'none'})`)
}

// 5. Widget layout & write-isolation purity
const widgetsRoot = resolve(frontendDir, 'src/widgets')
for (const entry of readdirSync(widgetsRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name === '_shared') continue
  const dir = resolve(widgetsRoot, entry.name)
  const manifestPath = resolve(dir, 'manifest.json')
  const indexPath = resolve(dir, 'index.tsx')
  if (!existsSync(manifestPath)) violations.push(`${rel(dir)}: missing manifest.json`)
  if (!existsSync(indexPath)) violations.push(`${rel(dir)}: missing index.tsx`)
  const manifestCategory = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8')).category
    : undefined
  for (const codeFile of walk(dir, (p) => (p.endsWith('.ts') || p.endsWith('.tsx')) && !p.endsWith('.test.ts') && !p.endsWith('.test.tsx'))) {
    const code = readFileSync(codeFile, 'utf8')
    const writeHit = code.match(/\b(writeCommand|setSimulator|saveScreen|saveTags|saveProject)\b|\/api\/commands\/write|\bfetch\s*\(/)
    if (writeHit) {
      violations.push(`${rel(codeFile)}: widget must not perform write/mutation/fetch directly ("${writeHit[0]}")`)
    }
    if (manifestCategory === 'display' && /\buseConnectionStatus\b/.test(code)) {
      violations.push(`${rel(codeFile)}: pure display widget must derive state from props.values, not global useConnectionStatus()`)
    }
  }
}

// 6. Zero decorative warning emoji in widgetRegistry fallback
const registryPath = resolve(frontendDir, 'src/core/widgetRegistry.ts')
if (readFileSync(registryPath, 'utf8').includes('⚠')) {
  violations.push(`${rel(registryPath)}: remove decorative warning symbol "⚠"`)
}

// 7. Product runtime AI skill prompt files must not hardcode stale widget counts
for (const skillRel of ['skills/hmi-authoring/SKILL.md', 'skills/hmi-widget-authoring/SKILL.md']) {
  const full = resolve(repoRoot, skillRel)
  if (existsSync(full) && statSync(full).isFile()) {
    const content = readFileSync(full, 'utf8')
    if (/32\s*个\s*(控件|Manifest)/i.test(content)) {
      violations.push(`${skillRel}: stale hardcoded widget count ("32")`)
    }
  }
}

if (violations.length > 0) {
  console.error(`Architecture check failed (${violations.length} violation(s)):`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log('Architecture guard check passed.')
