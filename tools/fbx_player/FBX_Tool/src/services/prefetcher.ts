import type { DesktopBridgeApi } from '../bridge/desktopBridge'
import type { FileEntry } from '../types/app'
import type { CacheEntry, ModelCache } from './modelCache'
import { glbCacheEntryMatches, resolveGlbCacheInfo } from './cachePaths'

export type PrefetchViewer<TModel, TClip> = {
  isPlaying: () => boolean
  parseGlb: (ab: ArrayBuffer) => Promise<{ root: TModel; clips: TClip[] }>
  disposeModel: (model: TModel) => void
}

export class Prefetcher<TKey, TModel, TClip> {
  private token = 0
  private busy = false
  private schedule: { type: 'ric' | 'timeout'; id: number } | null = null

  constructor(
    private deps: {
      api: DesktopBridgeApi
      viewer: PrefetchViewer<TModel, TClip>
      cache: ModelCache<TKey, TModel, TClip>
      cacheKey: (filePath: string) => TKey
      relKeyForFbxRel: (rel: string) => string
      ensureIndexLoaded: () => Promise<void>
      getIndexDoc: () => any | null
      getRootDir: () => string | null
      getCacheRootDir: () => string | null
      getVisibleFiles: () => FileEntry[]
      getSelectedFilePath: () => string | null
    }
  ) {}

  bumpToken() {
    this.token++
    return this.token
  }

  cancelScheduled() {
    const cur = this.schedule
    if (!cur) return
    this.schedule = null
    if (cur.type === 'timeout') {
      clearTimeout(cur.id)
      return
    }
    const cic = (window as any).cancelIdleCallback as ((id: number) => void) | undefined
    if (cic) cic(cur.id)
  }

  scheduleAround(token: number) {
    this.cancelScheduled()
    if (this.deps.viewer.isPlaying()) return
    const visible = this.deps.getVisibleFiles()
    const selected = this.deps.getSelectedFilePath()
    if (!selected || visible.length <= 1) return
    const idx = visible.findIndex((f) => f.path === selected)
    if (idx < 0) return
    const targets: FileEntry[] = []
    if (idx + 1 < visible.length) targets.push(visible[idx + 1]!)
    if (idx - 1 >= 0) targets.push(visible[idx - 1]!)

    const run = () => {
      if (token !== this.token) return
      void (async () => {
        for (const t of targets) {
          if (token !== this.token) return
          await this.prefetchFile(t, token)
        }
      })()
    }

    const ric = (window as any).requestIdleCallback as ((cb: () => void, opts?: { timeout?: number }) => number) | undefined
    if (ric) {
      const id = ric(run, { timeout: 1200 })
      this.schedule = { type: 'ric', id }
    } else {
      const id = window.setTimeout(run, 400)
      this.schedule = { type: 'timeout', id }
    }
  }

  private async prefetchFile(file: FileEntry, token: number) {
    if (this.busy) return
    const k = this.deps.cacheKey(file.path)
    if (this.deps.cache.has(k)) return
    this.busy = true
    try {
      if (token !== this.token) return
      await this.deps.ensureIndexLoaded()
      const st = await this.deps.api.fileStat(file.path)
      if (!st) return
      if (Number(st.size) > 600 * 1024 * 1024) return

      const indexDoc = this.deps.getIndexDoc()
      const relKey = this.deps.relKeyForFbxRel(file.rel)
      const cachedGlb = indexDoc?.glbCache?.[relKey]
      if (!cachedGlb) return
      const { glbRel, glbPath } = resolveGlbCacheInfo({
        rootDir: this.deps.getRootDir(),
        cacheRootDir: this.deps.getCacheRootDir(),
        cacheScopeRel: '',
        rel: file.rel,
        entry: cachedGlb
      })
      if (!glbPath) return
      if (!glbCacheEntryMatches(cachedGlb, st, glbRel)) return
      if (!(await this.deps.api.fileExists(glbPath))) return
      const gb = await this.deps.api.readFile(glbPath)
      if (!gb) return
      if (gb.byteLength > 80 * 1024 * 1024) return
      if (token !== this.token) return
      if (this.deps.viewer.isPlaying()) return
      const ab = gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength)
      const { root, clips } = await this.deps.viewer.parseGlb(ab)
      if (token !== this.token) {
        this.deps.viewer.disposeModel(root)
        return
      }
      const bytes = Math.max(0, gb.byteLength | 0)
      const ent: CacheEntry<TModel, TClip> = { root, clips, bytes }
      this.deps.cache.set(k, ent)
    } catch {
    } finally {
      this.busy = false
    }
  }
}
