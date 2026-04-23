import { glbCacheEntryMatches, resolveGlbCacheInfo } from './cachePaths'

type FileStatLike = { mtimeMs: number; size: number } | null

export type GlbCacheDecision =
  | {
      kind: 'use-cache'
      relKey: string
      glbRel: string
      glbPath: string
    }
  | {
      kind: 'rebuild'
      relKey: string
      glbRel: string
      glbPath: string | null
      reason: 'no-glb-path' | 'missing-index' | 'no-fbx-stat' | 'unexpected-rel' | 'outdated' | 'missing-file'
    }

export async function decideGlbCache(args: {
  api: { fileExists: (filePath: string) => Promise<boolean> } | null
  rootDir: string | null
  cacheRootDir: string | null
  cacheScopeRel: string
  rel: string
  entry: any
  fileStat: FileStatLike
}): Promise<GlbCacheDecision> {
  const { relKey, expectedRel, glbRel, glbPath } = resolveGlbCacheInfo({
    rootDir: args.rootDir,
    cacheRootDir: args.cacheRootDir,
    cacheScopeRel: args.cacheScopeRel,
    rel: args.rel,
    entry: args.entry
  })

  if (!glbPath) return { kind: 'rebuild', relKey, glbRel, glbPath: null, reason: 'no-glb-path' }

  if (!args.entry) return { kind: 'rebuild', relKey, glbRel, glbPath, reason: 'missing-index' }
  if (!args.fileStat) return { kind: 'rebuild', relKey, glbRel, glbPath, reason: 'no-fbx-stat' }
  if (glbRel !== expectedRel) return { kind: 'rebuild', relKey, glbRel, glbPath, reason: 'unexpected-rel' }
  if (!glbCacheEntryMatches(args.entry, args.fileStat, glbRel)) return { kind: 'rebuild', relKey, glbRel, glbPath, reason: 'outdated' }

  const exists = args.api ? await args.api.fileExists(glbPath) : false
  if (!exists) return { kind: 'rebuild', relKey, glbRel, glbPath, reason: 'missing-file' }
  return { kind: 'use-cache', relKey, glbRel, glbPath }
}

