import type * as THREE from 'three'
import { formatBytes } from '../../shared/format'
import { resolveGlbCacheInfo } from '../../services/cachePaths'
import { decideGlbCache } from '../../services/glbCacheCoordinator'
import type { ModelCache } from '../../services/modelCache'
import type { FileEntry } from '../../types/app'

type FileStat = { mtimeMs: number; size: number } | null

type LoaderApi = {
  readFile: (filePath: string) => Promise<Uint8Array | null>
  fileExists: (filePath: string) => Promise<boolean>
  fileStat: (filePath: string) => Promise<FileStat>
  failuresAppend?: (rootDir: string, item: any) => Promise<boolean>
}

type ViewerPort = {
  showCachedModel: (root: THREE.Object3D, clips: THREE.AnimationClip[]) => void | Promise<void>
  parseGlb: (arrayBuffer: ArrayBuffer) => Promise<{ root: THREE.Object3D; clips: THREE.AnimationClip[] }>
  parseFbx: (arrayBuffer: ArrayBuffer) => Promise<{ root: THREE.Object3D; clips: THREE.AnimationClip[] }>
  disposeModel?: (root: THREE.Object3D) => void
}

export async function loadSelectedFile(args: {
  file: FileEntry
  token: number
  api: LoaderApi | null
  viewer: ViewerPort
  modelCache: ModelCache<string, THREE.Object3D, THREE.AnimationClip>
  cacheKey: (p: string) => string
  rootDir: string | null
  cacheRootDir: string | null
  cacheScopeRel: string
  maxFbxBytes: number
  autoGlbCacheBytes: number
  prefetchEnabled: boolean
  ensureIndexLoaded: () => Promise<void>
  getIndexDoc: () => any | null
  setIndexDoc: (next: any) => void
  saveIndexPartial: (force: boolean) => Promise<void>
  rebuildDirCacheCounts: () => void
  refreshClipSelect: (clips: THREE.AnimationClip[]) => void
  onLoaded: (file: FileEntry) => void
  isCurrentSelection?: () => boolean
  setStatus: (text: string) => void
  flashStatus: (text: string, ms: number) => void
  schedulePrefetch?: (token: number) => void
  enqueueGlbWrite?: (file: FileEntry, st: { mtimeMs: number; size: number }, token: number) => void
  cacheMotionFeatures?: (file: FileEntry, st: { mtimeMs: number; size: number }, clips: THREE.AnimationClip[]) => Promise<void>
}) {
  const {
    file,
    token,
    api,
    viewer,
    modelCache,
    cacheKey,
    rootDir,
    cacheRootDir,
    cacheScopeRel,
    maxFbxBytes,
    autoGlbCacheBytes,
    prefetchEnabled,
    ensureIndexLoaded,
    getIndexDoc,
    setIndexDoc,
    saveIndexPartial,
    rebuildDirCacheCounts,
    refreshClipSelect,
    onLoaded,
    isCurrentSelection,
    setStatus,
    flashStatus,
    schedulePrefetch,
    enqueueGlbWrite,
    cacheMotionFeatures
  } = args

  const deferNonCritical = (work: () => void) => {
    window.setTimeout(work, 0)
  }
  const stillCurrent = () => (isCurrentSelection ? isCurrentSelection() : true)
  const setStatusCurrent = (text: string) => {
    if (!stillCurrent()) return
    setStatus(text)
  }
  const flashStatusCurrent = (text: string, ms: number) => {
    if (!stillCurrent()) return
    flashStatus(text, ms)
  }

  const k = cacheKey(file.path)
  const cached = modelCache.get(k)
  if (cached) {
    await Promise.resolve(viewer.showCachedModel(cached.root, cached.clips))
    if (!stillCurrent()) return
    onLoaded(file)
    setStatusCurrent('')
    deferNonCritical(() => {
      if (!stillCurrent()) return
      refreshClipSelect(cached.clips)
      flashStatusCurrent('缓存:内存', 450)
      if (prefetchEnabled) schedulePrefetch?.(token)
    })
    return
  }

  if (!api) return

  try {
    await ensureIndexLoaded()
  } catch {}

  const fileStat = await api.fileStat(file.path)
  if (fileStat && Number(fileStat.size) > maxFbxBytes) {
    const sizeText = formatBytes(fileStat.size)
    setStatusCurrent(sizeText ? `文件过大(${sizeText})，建议导出骨骼Only/拆分后再预览` : '文件过大，建议导出骨骼Only/拆分后再预览')
    return
  }

  let cacheReason = ''
  try {
    const indexDoc = getIndexDoc()
    const { relKey } = resolveGlbCacheInfo({ rootDir, cacheRootDir, cacheScopeRel, rel: file.rel, entry: null })
    const cachedGlb = indexDoc?.glbCache?.[relKey]
    const decision = await decideGlbCache({
      api,
      rootDir,
      cacheRootDir,
      cacheScopeRel,
      rel: file.rel,
      entry: cachedGlb,
      fileStat
    })

    if (decision.kind === 'use-cache') {
      const gb = await api.readFile(decision.glbPath)
      if (gb) {
        const ab = gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength)
        const { root, clips } = await viewer.parseGlb(ab)
        if (!stillCurrent()) {
          viewer.disposeModel?.(root)
          return
        }
        await Promise.resolve(viewer.showCachedModel(root, clips))
        const bytes = Math.max(0, gb.byteLength | 0)
        modelCache.set(k, { root, clips, bytes }, k)
        onLoaded(file)
        setStatusCurrent('')
        deferNonCritical(() => {
          if (!stillCurrent()) return
          refreshClipSelect(clips)
          flashStatusCurrent('缓存:磁盘', 450)
          if (fileStat) void cacheMotionFeatures?.(file, fileStat, clips)
          if (!clips.length) flashStatusCurrent('无动画', 900)
          if (prefetchEnabled) schedulePrefetch?.(token)
        })
        return
      }
    }

    if (decision.kind === 'rebuild') {
      if (decision.reason === 'missing-index') cacheReason = '索引缺失'
      else if (decision.reason === 'no-fbx-stat') cacheReason = '无法读取FBX信息'
      else if (decision.reason === 'unexpected-rel') cacheReason = '缓存路径异常'
      else if (decision.reason === 'outdated') cacheReason = '缓存过期'
      else if (decision.reason === 'missing-file') cacheReason = '缓存文件缺失'
      else cacheReason = '无缓存'
    }
  } catch {}

  setStatusCurrent(cacheReason ? `解析FBX（${cacheReason}）…` : '解析FBX…')
  const buf = await api.readFile(file.path)
  if (!buf) {
    setStatusCurrent('读取失败')
    return
  }

  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  try {
    const { root, clips } = await viewer.parseFbx(ab)
    if (!stillCurrent()) {
      viewer.disposeModel?.(root)
      return
    }
    await Promise.resolve(viewer.showCachedModel(root, clips))
    const bytes = Math.max(0, buf.byteLength | 0)
    modelCache.set(k, { root, clips, bytes }, k)
    onLoaded(file)
    setStatusCurrent('')
    deferNonCritical(() => {
      if (!stillCurrent()) return
      refreshClipSelect(clips)
      if (fileStat) void cacheMotionFeatures?.(file, fileStat, clips)
      if (!clips.length) flashStatusCurrent('无动画', 900)
      if (prefetchEnabled) schedulePrefetch?.(token)
      if (fileStat && Number(fileStat.size) <= autoGlbCacheBytes) enqueueGlbWrite?.(file, fileStat, token)
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e ?? '')
    const short = msg ? msg.replace(/\s+/g, ' ').slice(0, 140) : ''
    const stackLine =
      e instanceof Error && e.stack
        ? (e.stack.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('at '))[0] ?? '')
        : ''
    const tail = stackLine ? ` ${stackLine.replace(/\s+/g, ' ').slice(0, 140)}` : ''
    setStatusCurrent(short ? `解析失败: ${short}${tail}` : `解析失败${tail}`)
    if (rootDir && typeof api.failuresAppend === 'function') {
      void api.failuresAppend(rootDir, {
        at: new Date().toISOString(),
        rel: file.rel,
        stage: 'parseFbx',
        error: short || msg || 'unknown',
        stack: stackLine
      })
    }
  }
}
