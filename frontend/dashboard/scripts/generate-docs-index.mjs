#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

// The dashboard has no docs tree of its own: documentation lives in the
// repository root's `docs/` directory. Resolve paths relative to this file
// (`<repo root>/frontend/dashboard/scripts/`) rather than the working directory.
const DASHBOARD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(DASHBOARD_DIR, '..', '..')
const DOCS_DIR = path.join(REPO_ROOT, 'docs')
const OUT_DIR = path.join(DASHBOARD_DIR, 'src/data/generated')
const OUT_FILE = path.join(OUT_DIR, 'docs-index.json')

function slugFromPath(filePath) {
  const rel = path.relative(DOCS_DIR, filePath)
  const parts = rel.split(path.sep)
  return '/docs/' + parts.join('/').replace(/\.mdx?$/i, '').replace(/README$/i, '')
}

function titleFromFilename(name) {
  // Remove extension and replace dashes/underscores with spaces and titlecase
  const base = name.replace(/\.mdx?$/i, '')
  const clean = base.replace(/[\-_]/g, ' ')
  return clean.split(' ').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ')
}

function walkDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  let files = []
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) files = files.concat(walkDir(p))
    else if (/\.mdx?$/i.test(e.name)) files.push(p)
  }
  return files
}

function classify(filePath) {
  const rel = path.relative(DOCS_DIR, filePath)
  const parts = rel.split(path.sep)
  if (parts.includes('archive') || parts.includes('archived') || parts.includes('deprecated')) return 'archived'
  if (parts.includes('adr')) return 'adr'
  if (parts.includes('external')) return 'external'
  return 'active'
}

function main() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true })
  // A missing docs tree must not fail the build; emit an empty index instead.
  const mdFiles = fs.existsSync(DOCS_DIR) ? walkDir(DOCS_DIR) : []
  if (mdFiles.length === 0) {
    console.warn(`No markdown docs found under ${DOCS_DIR}; writing an empty docs index.`)
  }
  const docs = mdFiles.map(fp => {
    const rel = path.relative(DOCS_DIR, fp)
    const parts = rel.split(path.sep)
    const name = path.basename(fp)
    const title = titleFromFilename(name === 'README.md' ? parts[parts.length-2] || 'Docs' : name)
    return {
      title,
      href: slugFromPath(fp),
      filepath: path.relative(REPO_ROOT, fp).split(path.sep).join('/'),
      category: classify(fp),
      order: 0
    }
  })

  // Sort by category then title
  docs.sort((a,b) => (a.category + a.title).localeCompare(b.category + b.title))

  fs.writeFileSync(OUT_FILE, JSON.stringify({ generatedAt: new Date().toISOString(), docs }, null, 2))
  console.log('Wrote', OUT_FILE)
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  // invoked directly: `node scripts/generate-docs-index.mjs`
  main()
}
