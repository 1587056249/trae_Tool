import type { DesktopBridgeApi } from '../bridge/desktopBridge'
import type { FileEntry } from '../types/app'
import type { CacheEntry, ModelCache } from './modelCache'
import { cacheRelKeyForFbxRel } from './cachePaths'
import { decideGlbCache } from './glbCacheCoordinator'

export type GlbWriteViewer<TModel, TClip> = {
  exportGlb: (model: TModel, clips: TClip[]) => Promise<Uint8Array>
  parseFbx: (ab: ArrayBuffer) => Promise<{ root: TModel; clips: TClip[] }>
  disposeModel: (model: TModel) => void
}

export type GlbWriteTask = {
  file: FileEntry
  st: { mtimeMs: number; size: number }
  token: number
  queueVersion: number
  rootDir: string
  cacheRootDir: string | null
  cacheScopeRel: string
}

export class GlbWriteQueue<TKey, TModel, TClip> {
  private queue: GlbWriteTask[] = []
  private pending = new Set<string>()
  private errors = new Map<string, string>()
  private busy = false
  private queueVersion = 0

  constructor(
    private deps: {
      api: DesktopBridgeApi
      viewer: GlbWriteViewer<TModel, TClip>
      cache: ModelCache<TKey, TModel, TClip>
      cacheKey: (filePath: string) => TKey
      getRootDir: () => string | null
      getCacheRootDir: () => string | null
      getCacheScopeRel: () => string
      ensureIndexLoaded: () => Promise<void>
      getIndexDoc: () => any | null
      setIndexDoc: (next: any | null) => void
      saveIndexPartial: (forceCreate: boolean) => Promise<boolean>
      scheduleIndexSave?: () => void
      cacheMotionFeatures?: (file: FileEntry, st: { mtimeMs: number; size: number }, clips: TClip[]) => Promise<void>
      canProcess?: () => boolean
      rebuildDirCacheCounts: () => void
      renderDirTree: () => void
      renderMainList: () => void
      flashStatus: (text: string, ms: number) => void
      getSelectedFilePath: () => string | null
    }
  ) {}

  getErrors() {
    return this.errors
  }

  invalidate() {
    this.queueVersion++
    this.queue = []
    this.pending.clear()
    this.errors.clear()
  }

  enqueue(file: FileEntry, st: { mtimeMs: number; size: number }, token: number) {
    const rootDir = this.deps.getRootDir()
    if (!rootDir) return
    const cacheRootDir = this.deps.getCacheRootDir()
    const cacheScopeRel = this.deps.getCacheScopeRel()
    const queueVersion = this.queueVersion
    const relKey = cacheRelKeyForFbxRel(cacheScopeRel, file.rel)
    if (this.pending.has(relKey)) return
    this.pending.add(relKey)
    this.errors.delete(relKey)
    this.queue.push({ file, st, token, queueVersion, rootDir, cacheRootDir, cacheScopeRel })
    void this.run()
  }

  private isTaskCurrent(task: GlbWriteTask) {
    return task.queueVersion === this.queueVersion
  }

  private async run() {
    if (this.busy) return
    this.busy = true
    try {
      while (this.queue.length) {
        const t = this.queue.shift()
        if (!t) continue
        const relKey = cacheRelKeyForFbxRel(t.cacheScopeRel, t.file.rel)
        if (!this.isTaskCurrent(t)) {
          this.pending.delete(relKey)
          continue
        }
        if (this.deps.canProcess && !this.deps.canProcess()) {
          this.queue.unshift(t)
          await this.waitForForegroundIdle()
          continue
        }
        try {
          await this.process(t)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e ?? '')
          const short = msg ? msg.replace(/\s+/g, ' ').slice(0, 180) : '写入失败'
          this.errors.set(relKey, short)
        } finally {
          this.pending.delete(relKey)
          this.deps.renderMainList()
        }
      }
    } finally {
      this.busy = false
    }
  }

  private async waitForForegroundIdle() {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 420))
  }

  private async process(t: GlbWriteTask) {
    if (!this.isTaskCurrent(t)) return
    const { rootDir, cacheRootDir, cacheScopeRel } = t
    await this.deps.ensureIndexLoaded()
    if (!this.isTaskCurrent(t)) return

    let indexDoc = this.deps.getIndexDoc()
    const relKey = cacheRelKeyForFbxRel(cacheScopeRel, t.file.rel)
    const ent = indexDoc?.glbCache?.[relKey]
    const decision = await decideGlbCache({
      api: this.deps.api,
      rootDir,
      cacheRootDir,
      cacheScopeRel,
      rel: t.file.rel,
      entry: ent,
      fileStat: t.st
    })
    if (!this.isTaskCurrent(t)) return
    if (decision.kind === 'use-cache') {
      const k = this.deps.cacheKey(t.file.path)
      const cached = this.deps.cache.get(k) as CacheEntry<TModel, TClip> | null
      if (cached?.clips?.length) {
        await this.deps.cacheMotionFeatures?.(t.file, t.st, cached.clips)
        if (!this.isTaskCurrent(t)) return
        if (this.deps.scheduleIndexSave) this.deps.scheduleIndexSave()
        else await this.deps.saveIndexPartial(true)
      }
      return
    }
    if (!decision.glbPath) return
    const glbPath = decision.glbPath

    if (!indexDoc || typeof indexDoc !== 'object') indexDoc = { version: 1 }
    if (!indexDoc.glbCache || typeof indexDoc.glbCache !== 'object') indexDoc.glbCache = {}
    this.deps.setIndexDoc(indexDoc)

    const k = this.deps.cacheKey(t.file.path)
    const cached = this.deps.cache.get(k) as CacheEntry<TModel, TClip> | null

    if (this.deps.getSelectedFilePath() === t.file.path) this.deps.flashStatus('写入缓存…', 600)

    let glb: Uint8Array | null = null
    let clipsForFeature: TClip[] | null = null
    if (cached) {
      glb = await this.deps.viewer.exportGlb(cached.root, cached.clips)
      clipsForFeature = cached.clips
    } else {
      const buf = await this.deps.api.readFile(t.file.path)
      if (!buf) throw new Error('读取失败')
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      const parsed = await this.deps.viewer.parseFbx(ab)
      try {
        if (!this.isTaskCurrent(t)) return
        glb = await this.deps.viewer.exportGlb(parsed.root, parsed.clips)
        clipsForFeature = parsed.clips
      } finally {
        this.deps.viewer.disposeModel(parsed.root)
      }
    }
    if (!glb) throw new Error('写入失败')
    if (!this.isTaskCurrent(t)) return

    const ok = await this.deps.api.fileWriteBinary(glbPath, glb)
    if (!ok) throw new Error('写入失败')
    if (!this.isTaskCurrent(t)) return

    indexDoc.glbCache[relKey] = { rel: decision.glbRel, mtimeMs: t.st.mtimeMs, size: t.st.size }
    if (clipsForFeature?.length) {
      await this.deps.cacheMotionFeatures?.(t.file, t.st, clipsForFeature)
      if (!this.isTaskCurrent(t)) return
    }
    if (this.deps.scheduleIndexSave) this.deps.scheduleIndexSave()
    else await this.deps.saveIndexPartial(true)
    this.deps.rebuildDirCacheCounts()
    this.deps.renderDirTree()
    if (this.deps.getSelectedFilePath() === t.file.path) this.deps.flashStatus('缓存已写入', 900)
  }
}
