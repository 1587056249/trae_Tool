import { el } from '../shared/dom'
import type { ThumbEntry } from '../types/app'
import { renderVirtualList } from './virtualList'

export function renderThumbListView(args: {
  host: HTMLElement
  rows: ThumbEntry[]
  selectedThumbKey: string | null
  onSelect: (row: ThumbEntry) => void
  onContext: (row: ThumbEntry) => void
  onDblClick: (row: ThumbEntry) => void
}) {
  const { host, rows } = args

  if (rows.length === 0) {
    host.replaceChildren(el('div', 'empty', '没有找到截图（先点“截图”生成 PNG）'))
    return
  }

  renderVirtualList({
    host,
    items: rows,
    rowHeight: 48,
    overscan: 10,
    renderRow: (t) => {
      const row = el('div', args.selectedThumbKey === t.key ? 'fileRow active' : 'fileRow')
      row.tabIndex = 0
      const text = el('div', 'fileText')
      const name = el('div', 'fileName', t.base)
      const sub = el('div', 'fileSub', t.dirRel ? t.dirRel : '根目录')
      text.append(name, sub)
      const tags = el('div', 'fileTags', '')
      row.append(text, tags)
      row.onclick = () => args.onSelect(t)
      row.oncontextmenu = (e) => {
        e.preventDefault()
        args.onContext(t)
      }
      row.ondblclick = () => args.onDblClick(t)
      return row
    }
  })
}
