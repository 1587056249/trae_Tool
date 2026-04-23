import { baseName, dirOfRel, joinFsPath, normalizeRel } from '../shared/path'

type GlbCacheEntryLike = {
  rel?: string
  mtimeMs?: number
  size?: number
} | null | undefined

type FileStatLike = {
  mtimeMs?: number
  size?: number
} | null | undefined

export function cacheRelKeyForFbxRel(cacheScopeRel: string, rel: string) {
  const r = normalizeRel(rel)
  const scoped = cacheScopeRel ? normalizeRel(cacheScopeRel + '/' + r) : r
  return scoped.toLowerCase()
}

export function cacheRelForFbxRel(cacheScopeRel: string, rel: string) {
  const r = normalizeRel(rel)
  return cacheScopeRel ? normalizeRel(cacheScopeRel + '/' + r) : r
}

export function glbRelForFbxRel(rel: string) {
  const r = normalizeRel(rel)
  const dir = dirOfRel(r)
  const base = baseName(r).replace(/\.fbx$/i, '')
  const out = dir ? `_fbxtool_cache_glb/${dir}/${base}.glb` : `_fbxtool_cache_glb/${base}.glb`
  return normalizeRel(out)
}

export function glbPathForFbxRel(cacheRootDir: string | null, cacheScopeRel: string, rel: string) {
  if (!cacheRootDir) return null
  const cacheRel = cacheRelForFbxRel(cacheScopeRel, rel)
  const glbRel = glbRelForFbxRel(cacheRel)
  return joinFsPath(cacheRootDir, glbRel)
}

export function resolveGlbCacheInfo(args: {
  rootDir: string | null
  cacheRootDir: string | null
  cacheScopeRel: string
  rel: string
  entry?: GlbCacheEntryLike
}) {
  const relKey = cacheRelKeyForFbxRel(args.cacheScopeRel, args.rel)
  const expectedRel = glbRelForFbxRel(cacheRelForFbxRel(args.cacheScopeRel, args.rel))
  const glbRel = args.entry?.rel ? normalizeRel(String(args.entry.rel)) : expectedRel
  const baseDir = args.cacheRootDir ?? args.rootDir
  const glbPath = baseDir ? joinFsPath(baseDir, glbRel) : null
  return { relKey, expectedRel, glbRel, glbPath }
}

export function glbCacheEntryMatches(entry: GlbCacheEntryLike, st: FileStatLike, glbRel: string) {
  if (!entry || !st) return false
  return (
    normalizeRel(String(entry.rel ?? '')) === normalizeRel(glbRel) &&
    Number(entry.mtimeMs) === Number(st.mtimeMs) &&
    Number(entry.size) === Number(st.size)
  )
}
