import type { DirNode } from '../types/app'
import { el } from '../shared/dom'
import { normalizeRel } from '../shared/path'

export function renderDirTreeView(args: {
  host: HTMLElement
  tree: DirNode
  selectedDir: string | null
  expandedDirs: Set<string>
  dirCounts: Map<string, number>
  dirCacheCounts: Map<string, number> | null
  onClick: (node: DirNode) => void
}) {
  const { host, tree } = args
  host.replaceChildren()

  const renderNode = (node: DirNode, depth: number) => {
    const row = el('div', args.selectedDir === node.fullPath ? 'dirRow active' : 'dirRow')
    row.style.paddingLeft = `${depth * 12 + 8}px`
    row.tabIndex = 0

    const isExpanded = args.expandedDirs.has(node.fullPath)
    row.classList.toggle('leaf', node.children.length === 0)
    row.classList.toggle('expanded', node.children.length > 0 && isExpanded)
    const icon = el('span', 'dirIcon', node.children.length ? (isExpanded ? '▾' : '▸') : '•')
    const text = el('span', 'dirText')
    const name = el('span', args.selectedDir === node.fullPath ? 'dirName active' : 'dirName', node.name)
    const meta = el('span', 'dirMeta')
    const key = node.fullPath ? normalizeRel(node.fullPath).toLowerCase() : ''
    const cnt = args.dirCounts.get(key) ?? 0
    const c = args.dirCacheCounts?.get(key) ?? 0
    if (c > 0 && cnt > 0) {
      meta.textContent = `(${c}/${cnt})`
      meta.className = c >= cnt ? 'dirMeta ok' : 'dirMeta warn'
    } else if (cnt > 0) {
      meta.textContent = `(${cnt})`
      meta.className = 'dirMeta muted'
    } else if (c > 0) {
      meta.textContent = `(${c})`
      meta.className = 'dirMeta ok'
    } else {
      meta.textContent = ''
    }
    text.append(name, meta)
    row.append(icon, text)

    row.onclick = () => args.onClick(node)

    host.append(row)
    if (node.children.length && isExpanded) node.children.forEach((c) => renderNode(c, depth + 1))
  }

  renderNode(tree, 0)
}
