import { el } from '../shared/dom'

export function renderTagFiltersView(args: {
  host: HTMLElement
  tags: string[]
  active: Set<string>
  onToggle: (tag: string) => void
}) {
  args.host.replaceChildren()
  if (!args.tags.length) return
  for (const t of args.tags) {
    const b = el('button', args.active.has(t) ? 'chip active' : 'chip', t) as HTMLButtonElement
    b.onclick = () => args.onToggle(t)
    args.host.append(b)
  }
}

export function renderTagEditorView(args: {
  pillsHost: HTMLElement
  input: HTMLInputElement
  selected: boolean
  tags: string[]
  suggestedTags?: string[]
  readonlyTags?: Set<string>
  placeholder?: string
  emptySelectedText?: string
  emptyUnselectedText?: string
  onRemove: (tag: string) => void | Promise<void>
  onAdd: (tag: string) => void | Promise<void>
  onEnterEmpty?: () => void
}) {
  args.pillsHost.replaceChildren()
  args.input.value = ''
  args.input.placeholder = args.placeholder ?? '给当前文件添加标签（回车）'
  args.input.disabled = !args.selected

  if (!args.selected) {
    args.pillsHost.append(el('div', 'empty', args.emptyUnselectedText ?? '选择一个 FBX 后可编辑标签'))
    args.input.onkeydown = null
    return
  }

  if (!args.tags.length) args.pillsHost.append(el('div', 'empty', args.emptySelectedText ?? '当前文件暂无标签'))
  for (const t of args.tags) {
    const ro = args.readonlyTags?.has(t) ?? false
    const pill = el('button', ro ? 'pill readonly' : 'pill', t) as HTMLButtonElement
    if (ro) {
      pill.disabled = true
      pill.title = '继承标签（请在源文件修改）'
    } else {
      pill.onclick = () => void args.onRemove(t)
    }
    args.pillsHost.append(pill)
  }

  const suggested = (args.suggestedTags ?? []).filter((t) => !args.tags.includes(t))
  if (suggested.length) {
    args.pillsHost.append(el('div', 'empty', '建议标签'))
    for (const t of suggested) {
      const pill = el('button', 'pill suggested', `+ ${t}`) as HTMLButtonElement
      pill.onclick = () => void args.onAdd(t)
      args.pillsHost.append(pill)
    }
  }

  args.input.onkeydown = (e) => {
    if (e.key !== 'Enter') return
    const v = args.input.value.trim()
    if (!v) {
      args.onEnterEmpty?.()
      return
    }
    void args.onAdd(v)
  }
}
