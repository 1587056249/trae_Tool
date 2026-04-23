import type { DesktopBridgeApi } from '../bridge/desktopBridge'
import { bindGlobalHotkeys, type HotkeyDeps } from './hotkeys'

type ViewerPort = {
  resize: () => void
  pause: () => void
  setNormalizedTime: (v: number) => void
}

type TimelineUi = {
  timeline: HTMLInputElement
  playBtn: HTMLButtonElement
}

export function bindTimelineInteractions(
  ui: TimelineUi,
  viewer: ViewerPort,
  setTimelineDragging: (on: boolean) => void
) {
  const stopDragging = () => {
    setTimelineDragging(false)
  }
  ui.timeline.addEventListener('pointerdown', () => {
    setTimelineDragging(true)
    viewer.pause()
    ui.playBtn.textContent = '播放'
  })
  ui.timeline.addEventListener('pointerup', stopDragging)
  ui.timeline.addEventListener('pointercancel', stopDragging)
  ui.timeline.addEventListener('lostpointercapture', stopDragging)
  window.addEventListener('pointerup', stopDragging)
  ui.timeline.oninput = () => {
    const v = Number(ui.timeline.value) / 1000
    viewer.setNormalizedTime(v)
  }
}

export function bindSearchInput(
  input: HTMLInputElement,
  applySearch: (value: string) => void,
  delayMs = 150
) {
  let searchDebounce: number | null = null
  input.oninput = () => {
    const value = input.value
    if (searchDebounce != null) window.clearTimeout(searchDebounce)
    searchDebounce = window.setTimeout(() => {
      searchDebounce = null
      applySearch(value)
    }, delayMs)
  }
}

export function bindFolderOpenActions(args: {
  api: DesktopBridgeApi | null
  pickBtn: HTMLButtonElement
  recentFoldersSelect: HTMLSelectElement
  openRootDir: (dir: string) => Promise<void>
  setStatus: (text: string) => void
}) {
  const { api, pickBtn, recentFoldersSelect, openRootDir, setStatus } = args

  pickBtn.onclick = async () => {
    if (!api) {
      setStatus('桌面端桥接未加载，请重启应用后再试')
      return
    }
    const dir = await api.pickFolder()
    if (!dir) return
    await openRootDir(dir)
  }

  recentFoldersSelect.onchange = () => {
    const dir = recentFoldersSelect.value
    recentFoldersSelect.value = ''
    if (!dir) return
    void openRootDir(dir)
  }
}

export function bindAppHotkeys(target: Window, deps: HotkeyDeps) {
  return bindGlobalHotkeys(target, deps)
}

export function bindWindowResize(target: Window, viewer: Pick<ViewerPort, 'resize'>) {
  target.addEventListener('resize', () => viewer.resize())
}

export function initializeDesktopRuntime(args: {
  api: DesktopBridgeApi
  applyTakeDockCollapsed: (collapsed: boolean) => void
  setupSidebarSplitter: () => void
  setupDirSplitter: () => void
  loadStoredUiConfig: () => Promise<void>
  openRootDir: (dir: string) => Promise<void>
  buildLibraryIndexOnly: () => Promise<void> | void
  onModelScaleCycle: () => Promise<void> | void
  onModelScaleReset: () => Promise<void> | void
  buildMotionFeatureIndexOnly: () => Promise<void> | void
  buildLibraryGlbCacheOnly: () => Promise<void> | void
  buildCurrentDirGlbCacheOnly: () => Promise<void> | void
  rescanThumbsAndOverwriteIndex: () => Promise<void> | void
  batchCaptureVisibleThumbs: () => Promise<void> | void
  clearThumbsForVisibleFiles: () => Promise<void> | void
  cleanInvalidCaches: () => Promise<void> | void
  setEnv: (on: boolean) => void
}) {
  const {
    api,
    applyTakeDockCollapsed,
    setupSidebarSplitter,
    setupDirSplitter,
    loadStoredUiConfig,
    openRootDir,
    buildLibraryIndexOnly,
    onModelScaleCycle,
    onModelScaleReset,
    buildMotionFeatureIndexOnly,
    buildLibraryGlbCacheOnly,
    buildCurrentDirGlbCacheOnly,
    rescanThumbsAndOverwriteIndex,
    batchCaptureVisibleThumbs,
    clearThumbsForVisibleFiles,
    cleanInvalidCaches,
    setEnv
  } = args

  api.onMenuOpenFolder(async (dir) => {
    await openRootDir(dir)
  })
  api.onMenuBuildIndex(() => {
    void buildLibraryIndexOnly()
  })
  api.onMenuModelScaleCycle(() => {
    void onModelScaleCycle()
  })
  api.onMenuModelScaleReset(() => {
    void onModelScaleReset()
  })
  api.onMenuBuildMotionIndex(() => {
    void buildMotionFeatureIndexOnly()
  })
  api.onMenuBuildGlb(() => {
    void buildLibraryGlbCacheOnly()
  })
  api.onMenuBuildGlbCurrentDir(() => {
    void buildCurrentDirGlbCacheOnly()
  })
  api.onMenuRescanThumbs(() => {
    void rescanThumbsAndOverwriteIndex()
  })
  api.onMenuBatchCaptureThumbs(() => {
    void batchCaptureVisibleThumbs()
  })
  api.onMenuClearThumbsForVisible(() => {
    void clearThumbsForVisibleFiles()
  })
  api.onMenuCleanInvalidCache(() => {
    void cleanInvalidCaches()
  })
  api.onMenuSetEnv((on) => {
    setEnv(on)
  })

  applyTakeDockCollapsed(true)
  setupSidebarSplitter()
  setupDirSplitter()
  void loadStoredUiConfig()
}
