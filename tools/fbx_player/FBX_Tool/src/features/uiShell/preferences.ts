type ConfigApi = {
  configGet: (key: string) => Promise<any>
}

export function applyViewModeUi(args: {
  mode: 'fbx' | 'thumb'
  viewFbxBtn: HTMLButtonElement
  viewThumbBtn: HTMLButtonElement
  fileListTitle: HTMLElement
  fileList: HTMLElement
  thumbPreview: HTMLElement
  viewerShell: HTMLElement
  controlsBar: HTMLElement
}) {
  const { mode, viewFbxBtn, viewThumbBtn, fileListTitle, fileList, thumbPreview, viewerShell, controlsBar } = args
  viewFbxBtn.className = mode === 'fbx' ? 'chip active' : 'chip'
  viewThumbBtn.className = mode === 'thumb' ? 'chip active' : 'chip'
  const title = fileListTitle.querySelector<HTMLElement>('.panelTitleText')
  if (title) title.textContent = mode === 'thumb' ? '图集（PNG）' : 'FBX 文件'
  else fileListTitle.textContent = mode === 'thumb' ? '图集（PNG）' : 'FBX 文件'
  fileList.classList.toggle('thumbMode', mode === 'thumb')
  thumbPreview.classList.toggle('active', mode === 'thumb')
  viewerShell.classList.toggle('hidden', mode === 'thumb')
  controlsBar.classList.toggle('thumbMode', mode === 'thumb')
}

export function syncViewerOnlyButton(button: HTMLButtonElement, viewerOnly: boolean) {
  button.textContent = viewerOnly ? '退出全屏' : '进入全屏'
  button.title = viewerOnly ? '退出3D全屏（Esc）' : '进入3D全屏，按 Esc 退出'
}

export function renderRecentFolders(select: HTMLSelectElement, recentFolders: string[]) {
  const prev = select.value
  select.innerHTML = ''
  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = recentFolders.length ? '最近打开...' : '最近打开（暂无）'
  select.append(placeholder)
  for (const dir of recentFolders) {
    const opt = document.createElement('option')
    opt.value = dir
    opt.textContent = dir
    select.append(opt)
  }
  select.disabled = recentFolders.length === 0
  select.value = recentFolders.includes(prev) ? prev : ''
}

export function pushRecentFolder(recentFolders: string[], dir: string, limit: number) {
  return [dir, ...recentFolders.filter((x) => x !== dir)].slice(0, limit)
}

export function sanitizeRecentFolders(value: unknown, limit: number) {
  const arr = Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []
  return arr.slice(0, limit)
}

export async function loadStoredUiConfig(api: ConfigApi, recentFolderLimit: number) {
  const [sidebarWRaw, dirWRaw, recentFoldersRaw, lastFolderRaw] = await Promise.all([
    api.configGet('ui.sidebarW').catch(() => null),
    api.configGet('ui.dirW').catch(() => null),
    api.configGet('ui.recentFolders').catch(() => []),
    api.configGet('lastFolder').catch(() => null)
  ])

  const sidebarW = Number.isFinite(Number(sidebarWRaw)) && Number(sidebarWRaw) > 0 ? Number(sidebarWRaw) : null
  const dirW = Number.isFinite(Number(dirWRaw)) && Number(dirWRaw) > 0 ? Number(dirWRaw) : null
  const recentFolders = sanitizeRecentFolders(recentFoldersRaw, recentFolderLimit)
  const lastFolder = typeof lastFolderRaw === 'string' && lastFolderRaw ? lastFolderRaw : null

  return { sidebarW, dirW, recentFolders, lastFolder }
}
