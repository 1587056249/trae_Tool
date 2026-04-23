import { el } from '../shared/dom'
import { clamp } from '../shared/format'

type VirtualListState = {
  topSpacer: HTMLDivElement
  itemsHost: HTMLDivElement
  bottomSpacer: HTMLDivElement
}

const virtualListState = new WeakMap<HTMLElement, VirtualListState>()

function ensureVirtualListState(host: HTMLElement) {
  let state = virtualListState.get(host)
  if (state) return state
  const topSpacer = el('div', '') as HTMLDivElement
  const itemsHost = el('div', 'virtualListItems') as HTMLDivElement
  const bottomSpacer = el('div', '') as HTMLDivElement
  host.replaceChildren(topSpacer, itemsHost, bottomSpacer)
  state = { topSpacer, itemsHost, bottomSpacer }
  virtualListState.set(host, state)
  return state
}

export function renderVirtualList<T>(args: {
  host: HTMLElement
  items: T[]
  rowHeight: number
  overscan?: number
  renderRow: (item: T, index: number) => HTMLElement
}) {
  const { host, items, rowHeight, renderRow } = args
  const overscan = Math.max(0, Number(args.overscan ?? 10) || 0)
  const topBefore = host.scrollTop

  if (items.length === 0) return

  const viewH = Math.max(1, host.clientHeight)
  const totalH = items.length * rowHeight
  const maxScroll = Math.max(0, totalH - viewH)
  const top = clamp(topBefore, 0, maxScroll)
  const start = Math.max(0, Math.floor(top / rowHeight) - overscan)
  const end = Math.min(items.length, Math.ceil((top + viewH) / rowHeight) + overscan)
  const state = ensureVirtualListState(host)
  state.topSpacer.style.height = `${start * rowHeight}px`
  state.bottomSpacer.style.height = `${(items.length - end) * rowHeight}px`
  state.itemsHost.replaceChildren()

  for (let i = start; i < end; i++) {
    state.itemsHost.append(renderRow(items[i]!, i))
  }

  if (host.scrollTop !== top) host.scrollTop = top
}
