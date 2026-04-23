import { el } from '../shared/dom'
import { baseName, dirOfRel, normalizeRel } from '../shared/path'
import type { FileEntry } from '../types/app'
import { thumbKey } from '../shared/thumbs'
import { renderVirtualList } from './virtualList'

export function renderFileListView(args: {
  host: HTMLElement
  rows: FileEntry[]
  selectedFilePath: string | null
  getTags: (filePath: string) => string[]
  hasThumb: (key: string) => boolean
  getRelKey: (rel: string) => string
  hasCache: (relKey: string) => boolean
  getCacheError: (relKey: string) => string | undefined
  onSelect: (row: FileEntry) => void
  onContext: (row: FileEntry) => void
}) {
  const { host, rows } = args

  if (rows.length === 0) {
    host.replaceChildren(el('div', 'empty', '没有匹配的 FBX 文件'))
    return
  }

  renderVirtualList({
    host,
    items: rows,
    rowHeight: 48,
    overscan: 10,
    renderRow: (f) => {
      const row = el('div', args.selectedFilePath === f.path ? 'fileRow active' : 'fileRow')
      row.tabIndex = 0
      const rel = normalizeRel(f.rel)
      const base = baseName(rel)
      const dir = dirOfRel(rel)
      const baseNoExt = base.replace(/\.fbx$/i, '')
      const hasPic = args.hasThumb(thumbKey(dir, baseNoExt))
      row.classList.add('isFbx')
      const left = el('div', 'fileLeft')
      const thumbDot = el('span', hasPic ? 'statusDot ok' : 'statusDot muted', '图')
      const text = el('div', 'fileText')
      const name = el('div', 'fileName', base)
      const sub = el('div', 'fileSub', dir ? dir : '根目录')
      text.append(name, sub)
      left.append(text)

      const tagsArr = args.getTags(f.path)
      row.classList.toggle('hasThumb', hasPic)

      const relKey = args.getRelKey(f.rel)
      const hasCache = args.hasCache(relKey)
      const tagsText = tagsArr.join(', ')
      const meta = el('div', 'fileMeta')
      const cacheErr = args.getCacheError(relKey)
      const cacheDot = el('span', hasCache ? 'statusDot ok' : cacheErr ? 'statusDot warn' : 'statusDot muted', '存')
      const statusDots = el('div', 'statusDots fileStatusDots')
      statusDots.append(thumbDot, cacheDot)
      meta.append(statusDots, el('div', 'fileTags', tagsText))
      row.append(left, meta)

      row.onclick = () => args.onSelect(f)
      row.oncontextmenu = (e) => {
        e.preventDefault()
        args.onContext(f)
      }
      return row
    }
  })
}
