import type { DesktopBridgeApi } from '../bridge/desktopBridge'
import type { FileEntry, ThumbEntry } from '../types/app'
import { baseName, dirOfRel, joinFsPath, normalizeRel, parentDir } from '../shared/path'
import { stripThumbsDir, thumbKey } from '../shared/thumbs'

const EXCLUDED_SCAN_DIR_NAMES = new Set(['rig'])

function isExcludedRel(rel: string) {
  const r = normalizeRel(rel).toLowerCase()
  if (!r) return false
  return r.split('/').some((seg) => EXCLUDED_SCAN_DIR_NAMES.has(seg))
}

function relFromIndexEntry(entry: unknown) {
  if (typeof entry === 'string') return normalizeRel(entry)
  if (entry && typeof entry === 'object' && typeof (entry as any).rel === 'string') {
    return normalizeRel(String((entry as any).rel))
  }
  return ''
}

function stripScopePrefix(rel: string, cacheScopeRel: string) {
  const value = normalizeRel(rel)
  const scope = normalizeRel(cacheScopeRel)
  if (!scope) return value
  const valueLower = value.toLowerCase()
  const scopeLower = scope.toLowerCase()
  if (valueLower === scopeLower) return ''
  if (valueLower.startsWith(`${scopeLower}/`)) return value.slice(scope.length + 1)
  return value
}

export async function resolveCacheRootDir(api: DesktopBridgeApi, chosenDir: string) {
  let cur = chosenDir
  for (let i = 0; i < 32; i++) {
    const idxPath = joinFsPath(cur, '_fbxtool_index.json')
    if (await api.fileExists(idxPath)) return cur
    const next = parentDir(cur)
    if (!next || next.toLowerCase() === cur.toLowerCase()) break
    cur = next
  }
  return chosenDir
}

export async function loadIndex(api: DesktopBridgeApi, idxDir: string) {
  try {
    return await api.indexLoad(idxDir)
  } catch {
    return null
  }
}

export function buildAllFilesFromIndex(rootDir: string, relFiles: Array<string | { rel: string }>) {
  const out: FileEntry[] = []
  for (const rel of relFiles) {
    const r = relFromIndexEntry(rel)
    if (!r) continue
    if (!r.toLowerCase().endsWith('.fbx')) continue
    if (isExcludedRel(r)) continue
    out.push({ path: joinFsPath(rootDir, r), rel: r, dirRel: dirOfRel(r) })
  }
  return out
}

export function buildAllThumbsFromIndex(rootDir: string, relFiles: Array<string | { rel: string }>) {
  const out: ThumbEntry[] = []
  for (const rel of relFiles) {
    const r = relFromIndexEntry(rel)
    if (!r) continue
    if (!r.toLowerCase().endsWith('.png')) continue
    if (isExcludedRel(r)) continue
    const base = baseName(r).replace(/\.png$/i, '')
    const dirRel0 = dirOfRel(r)
    const dirRel = stripThumbsDir(dirRel0)
    out.push({ pngPath: joinFsPath(rootDir, r), rel: r, base, dirRel, key: thumbKey(dirRel, base) })
  }
  return out
}

export function deriveFbxRelsFromIndexDoc(indexDoc: any, cacheScopeRel = '') {
  const out = new Set<string>()
  const addRel = (value: unknown) => {
    const rel = stripScopePrefix(normalizeRel(String(value ?? '')), cacheScopeRel)
    if (!rel || !rel.toLowerCase().endsWith('.fbx')) return
    if (isExcludedRel(rel)) return
    out.add(rel)
  }

  const glbCache = indexDoc?.glbCache
  if (glbCache && typeof glbCache === 'object') {
    for (const key of Object.keys(glbCache)) addRel(key)
  }

  const motionFeatures = indexDoc?.motionFeatures
  if (motionFeatures && typeof motionFeatures === 'object') {
    for (const key of Object.keys(motionFeatures)) addRel(key)
  }

  return Array.from(out).sort((a, b) => a.localeCompare(b))
}

export async function saveIndexPartial(args: {
  api: DesktopBridgeApi
  idxDir: string
  indexDoc: any | null
  fbxLoaded: boolean
  thumbsLoaded: boolean
  allFiles: FileEntry[]
  allThumbs: ThumbEntry[]
  forceCreate?: boolean
}) {
  const { api, idxDir, indexDoc, fbxLoaded, thumbsLoaded, allFiles, allThumbs } = args
  const forceCreate = Boolean(args.forceCreate)
  if (!forceCreate && !indexDoc) return null
  const payload: any = { version: 1 }
  if (indexDoc && typeof indexDoc === 'object') {
    payload.fbx = indexDoc.fbx
    payload.thumbs = indexDoc.thumbs
    payload.glbCache = indexDoc.glbCache
    payload.thumbHash = indexDoc.thumbHash
    payload.motionFeatures = indexDoc.motionFeatures
  }
  payload.fbx = payload.fbx ?? { files: [] }
  payload.thumbs = payload.thumbs ?? { files: [] }
  payload.glbCache = payload.glbCache ?? {}
  payload.thumbHash = payload.thumbHash ?? {}
  payload.motionFeatures = payload.motionFeatures ?? {}
  if (fbxLoaded) payload.fbx = { files: allFiles.map((f) => normalizeRel(f.rel)).filter(Boolean) }
  if (thumbsLoaded) payload.thumbs = { files: allThumbs.map((t) => normalizeRel(t.rel)).filter(Boolean) }
  const ok = await api.indexSave(idxDir, payload)
  if (!ok) return null
  return payload
}
