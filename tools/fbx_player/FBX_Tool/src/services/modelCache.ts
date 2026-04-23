export type CacheEntry<TModel, TClip> = {
  root: TModel
  clips: TClip[]
  bytes: number
}

export class ModelCache<TKey, TModel, TClip> {
  private map = new Map<TKey, CacheEntry<TModel, TClip>>()
  private bytes = 0

  constructor(
    private opts: {
      maxEntries: number
      budgetBytes: number
      dispose: (model: TModel) => void
    }
  ) {}

  clear() {
    for (const ent of this.map.values()) {
      this.opts.dispose(ent.root)
    }
    this.map.clear()
    this.bytes = 0
  }

  has(key: TKey) {
    return this.map.has(key)
  }

  get(key: TKey) {
    const ent = this.map.get(key)
    if (!ent) return null
    this.map.delete(key)
    this.map.set(key, ent)
    return ent
  }

  delete(key: TKey) {
    const ent = this.map.get(key)
    if (!ent) return false
    this.map.delete(key)
    this.bytes = Math.max(0, this.bytes - Math.max(0, Number(ent.bytes) || 0))
    this.opts.dispose(ent.root)
    return true
  }

  set(key: TKey, ent: CacheEntry<TModel, TClip>, protectKey?: TKey) {
    const prev = this.map.get(key)
    if (prev) {
      this.bytes = Math.max(0, this.bytes - Math.max(0, Number(prev.bytes) || 0))
      this.opts.dispose(prev.root)
      this.map.delete(key)
    }
    this.map.set(key, ent)
    this.bytes += Math.max(0, Number(ent.bytes) || 0)
    this.enforceLimit(protectKey ?? key)
  }

  private enforceLimit(protectKey: TKey) {
    let guard = 0
    while ((this.map.size > this.opts.maxEntries || this.bytes > this.opts.budgetBytes) && guard++ < 10000) {
      const firstKey = this.map.keys().next().value as TKey | undefined
      if (firstKey == null) return
      if (firstKey === protectKey && this.map.size > 1) {
        const ent = this.map.get(firstKey)
        this.map.delete(firstKey)
        if (ent) this.map.set(firstKey, ent)
        continue
      }
      const ent = this.map.get(firstKey)
      this.map.delete(firstKey)
      if (ent) {
        this.bytes = Math.max(0, this.bytes - Math.max(0, Number(ent.bytes) || 0))
        this.opts.dispose(ent.root)
      }
      if (this.map.size === 0) return
    }
  }
}
