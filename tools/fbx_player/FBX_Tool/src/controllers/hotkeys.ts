export type ViewMode = 'fbx' | 'thumb'

export type ViewPreset = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'free'

export type HotkeyDeps = {
  getViewMode: () => ViewMode
  setViewMode: (mode: ViewMode) => void
  playToggle: () => void
  takeScreenshot: () => void
  stepFrames: (delta: number) => void
  selectDirByDelta: (delta: number) => void | Promise<void>
  selectByDelta: (delta: number) => void | Promise<void>
  selectClipByDelta: (delta: number) => void
  selectThumbByDelta: (delta: number) => void
  onFbxEnter: () => void
  onThumbEnter: () => void
  setViewPreset: (p: ViewPreset) => void
  toggleCameraFollow: () => boolean
  flashStatus: (text: string, ms: number) => void
}

function isTypingTarget(t: EventTarget | null) {
  const el = t as HTMLElement | null
  if (!el) return false
  const tag = el.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
  return Boolean((el as any).isContentEditable)
}

export function bindGlobalHotkeys(target: Window, deps: HotkeyDeps) {
  let viewFlipF = false
  let viewFlipL = false
  let viewFlipT = false

  const onKeyDown = (e: KeyboardEvent) => {
    if (isTypingTarget(e.target)) return

    if (e.code === 'Space') {
      e.preventDefault()
      deps.playToggle()
      return
    }

    if (e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      const next = e.key === 'ArrowLeft' ? 'fbx' : 'thumb'
      deps.setViewMode(next)
      deps.flashStatus(next === 'fbx' ? '视图:FBX' : '视图:图集', 700)
      return
    }

    if (e.ctrlKey && e.shiftKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault()
      deps.takeScreenshot()
      return
    }

    const mode = deps.getViewMode()

    if (mode === 'fbx' && e.key === 'ArrowLeft') {
      e.preventDefault()
      deps.stepFrames(-1)
      return
    }
    if (mode === 'fbx' && e.key === 'ArrowRight') {
      e.preventDefault()
      deps.stepFrames(1)
      return
    }
    if (e.ctrlKey && e.shiftKey && e.key === 'ArrowUp') {
      e.preventDefault()
      void deps.selectDirByDelta(-1)
      return
    }
    if (e.ctrlKey && e.shiftKey && e.key === 'ArrowDown') {
      e.preventDefault()
      void deps.selectDirByDelta(1)
      return
    }
    if (mode === 'fbx' && e.key === 'Enter') {
      e.preventDefault()
      deps.onFbxEnter()
      return
    }
    if (mode === 'thumb' && e.key === 'Enter') {
      e.preventDefault()
      deps.onThumbEnter()
      return
    }
    if (mode === 'thumb' && e.key === 'ArrowUp') {
      e.preventDefault()
      deps.selectThumbByDelta(-1)
      return
    }
    if (mode === 'thumb' && e.key === 'ArrowDown') {
      e.preventDefault()
      deps.selectThumbByDelta(1)
      return
    }
    if (e.key === 'ArrowUp') {
      if (e.ctrlKey) {
        e.preventDefault()
        void deps.selectByDelta(-1)
        return
      }
      e.preventDefault()
      deps.selectClipByDelta(-1)
      return
    }
    if (e.key === 'ArrowDown') {
      if (e.ctrlKey) {
        e.preventDefault()
        void deps.selectByDelta(1)
        return
      }
      e.preventDefault()
      deps.selectClipByDelta(1)
      return
    }

    if (e.ctrlKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault()
      viewFlipF = !viewFlipF
      deps.setViewPreset(viewFlipF ? 'back' : 'front')
      deps.flashStatus(viewFlipF ? '锁定视角:后' : '锁定视角:前', 900)
      return
    }
    if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault()
      viewFlipL = !viewFlipL
      deps.setViewPreset(viewFlipL ? 'right' : 'left')
      deps.flashStatus(viewFlipL ? '锁定视角:右' : '锁定视角:左', 900)
      return
    }
    if (e.ctrlKey && (e.key === 't' || e.key === 'T')) {
      e.preventDefault()
      viewFlipT = !viewFlipT
      deps.setViewPreset(viewFlipT ? 'bottom' : 'top')
      deps.flashStatus(viewFlipT ? '锁定视角:底' : '锁定视角:顶', 900)
      return
    }
    if (e.ctrlKey && (e.key === 'e' || e.key === 'E')) {
      e.preventDefault()
      deps.setViewPreset('free')
      deps.flashStatus('自由视角', 900)
      return
    }
    if (e.ctrlKey && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault()
      const on = deps.toggleCameraFollow()
      deps.flashStatus(on ? '相机跟随: 开' : '相机跟随: 关', 900)
      return
    }
  }

  target.addEventListener('keydown', onKeyDown)
  return () => target.removeEventListener('keydown', onKeyDown)
}
