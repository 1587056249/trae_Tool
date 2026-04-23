import { baseName, joinFsPath, normalizeRel, splitRel } from '../../shared/path'
import type { DirNode, FileEntry, TagDb, ThumbEntry } from '../../types/app'

export function buildDirTree(rootName: string, files: Array<{ rel: string }>) {
  const root: DirNode = { name: rootName, fullPath: '', children: [] }
  const index = new Map<string, DirNode>()
  index.set('', root)

  for (const f of files) {
    const parts = splitRel(f.rel)
    let cur = ''
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      const next = cur ? `${cur}/${seg}` : seg
      let node = index.get(next)
      if (!node) {
        node = { name: seg, fullPath: next, children: [] }
        index.set(next, node)
        index.get(cur)?.children.push(node)
      }
      cur = next
    }
  }

  const sortRec = (n: DirNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name))
    n.children.forEach(sortRec)
  }
  sortRec(root)
  return root
}

export function buildDirCounts(files: { rel: string }[]) {
  const counts = new Map<string, number>()
  counts.set('', 0)
  for (const f of files) {
    const parts = splitRel(normalizeRel(f.rel).toLowerCase())
    let cur = ''
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      cur = cur ? `${cur}/${seg}` : seg
      counts.set(cur, (counts.get(cur) ?? 0) + 1)
    }
    counts.set('', (counts.get('') ?? 0) + 1)
  }
  return counts
}

export function buildDirCountsFromCacheKeys(glbCache: Record<string, unknown>, cacheScopeRel: string) {
  const scope = normalizeRel(cacheScopeRel).toLowerCase()
  const prefix = scope ? scope + '/' : ''
  const rels: { rel: string }[] = []
  for (const k of Object.keys(glbCache)) {
    const key = normalizeRel(String(k ?? '')).toLowerCase()
    if (!key) continue
    if (prefix) {
      if (!key.startsWith(prefix)) continue
      rels.push({ rel: key.slice(prefix.length) })
    } else {
      rels.push({ rel: key })
    }
  }
  return buildDirCounts(rels)
}

export function collectAllTagsForRoot(db: TagDb, rootKey: string) {
  const set = new Set<string>()
  const prefix = normalizeRel(rootKey).toLowerCase().replace(/\/?$/, '/')
  for (const [k, tags] of Object.entries(db)) {
    const p = normalizeRel(k).toLowerCase()
    if (!p.startsWith(prefix)) continue
    tags.forEach((t) => set.add(t))
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b))
}

export function collectAllTagsForMode(db: TagDb, rootKey: string, mode: 'fbx' | 'thumb') {
  const set = new Set<string>()
  const prefix = normalizeRel(rootKey).toLowerCase().replace(/\/?$/, '/')
  const ext = mode === 'thumb' ? '.png' : '.fbx'
  for (const [k, tags] of Object.entries(db)) {
    const p = normalizeRel(k).toLowerCase()
    if (!p.startsWith(prefix)) continue
    if (!p.endsWith(ext)) continue
    tags.forEach((t) => set.add(t))
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b))
}

export function fbxAbsCandidatesForThumb(rootDir: string | null, thumb: ThumbEntry) {
  if (!rootDir) return []
  const dir = thumb.dirRel ? normalizeRel(thumb.dirRel) : ''
  const base0 = String(thumb.base ?? '')
  const bases: string[] = [base0]
  const m = base0.match(/^(.*)_(\d+)$/)
  if (m && m[1]) bases.push(m[1])
  const rels: string[] = []
  for (const b of bases) {
    rels.push(dir ? `${dir}/${b}.fbx` : `${b}.fbx`)
    rels.push(dir ? `${dir}/${b}.FBX` : `${b}.FBX`)
  }
  return rels.map((rel) => joinFsPath(rootDir, rel))
}

export function getEffectiveTagsForThumb(
  thumb: ThumbEntry,
  getTagsByAbsPath: (p: string | null) => string[],
  rootDir: string | null
) {
  const own = getTagsByAbsPath(thumb.pngPath ?? null)
  const inheritedSet = new Set<string>()
  for (const fp of fbxAbsCandidatesForThumb(rootDir, thumb)) {
    for (const tag of getTagsByAbsPath(fp)) inheritedSet.add(tag)
  }
  own.forEach((x) => inheritedSet.delete(x))
  const inherited = Array.from(inheritedSet)
  const all = Array.from(new Set([...own, ...inherited])).sort((a, b) => a.localeCompare(b))
  return { own, inherited, all }
}

type FilterParams = {
  selectedDir: string | null
  searchTextLower: string
  activeTagFilters: ReadonlySet<string>
}

export function fileMatchesFilters(
  file: FileEntry,
  params: FilterParams,
  getTagsByFilePath: (filePath: string) => string[]
) {
  if (params.selectedDir) {
    const prefix = normalizeRel(params.selectedDir)
    const dirRel = normalizeRel(file.dirRel)
    if (prefix && !(dirRel === prefix || dirRel.startsWith(`${prefix}/`))) return false
  }
  if (params.searchTextLower) {
    const hay = file.rel.toLowerCase()
    if (!hay.includes(params.searchTextLower)) return false
  }
  if (params.activeTagFilters.size) {
    const tags = getTagsByFilePath(file.path)
    for (const t of params.activeTagFilters) if (!tags.includes(t)) return false
  }
  return true
}

type ThumbFilterParams = FilterParams & {
  thumbSimilarKeys: ReadonlySet<string> | null
  rootDir: string | null
}

export function thumbMatchesFilters(
  thumb: ThumbEntry,
  params: ThumbFilterParams,
  getTagsByAbsPath: (p: string | null) => string[]
) {
  if (params.selectedDir) {
    const prefix = normalizeRel(params.selectedDir)
    const dirRel = normalizeRel(thumb.dirRel)
    if (prefix && !(dirRel === prefix || dirRel.startsWith(`${prefix}/`))) return false
  }
  if (params.thumbSimilarKeys && !params.thumbSimilarKeys.has(thumb.key)) return false
  if (params.searchTextLower) {
    const hay = `${thumb.base} ${thumb.dirRel}`.toLowerCase()
    if (!hay.includes(params.searchTextLower)) return false
  }
  if (params.activeTagFilters.size) {
    const tags = getEffectiveTagsForThumb(thumb, getTagsByAbsPath, params.rootDir).all
    for (const tag of params.activeTagFilters) if (!tags.includes(tag)) return false
  }
  return true
}

export function buildVisibleDirPaths(args: {
  rootDir: string | null
  viewMode: 'fbx' | 'thumb'
  allFiles: FileEntry[]
  allThumbs: ThumbEntry[]
  expandedDirs: ReadonlySet<string>
}) {
  if (!args.rootDir) return []
  const treeFiles =
    args.viewMode === 'thumb'
      ? args.allThumbs.map((t) => ({ rel: t.dirRel ? `${t.dirRel}/${t.base}.fbx` : `${t.base}.fbx` }))
      : args.allFiles
  const tree = buildDirTree(baseName(args.rootDir), treeFiles)
  const out: string[] = []
  const walk = (n: DirNode) => {
    out.push(n.fullPath)
    if (args.expandedDirs.has(n.fullPath) && n.children.length) n.children.forEach(walk)
  }
  walk(tree)
  return out
}
