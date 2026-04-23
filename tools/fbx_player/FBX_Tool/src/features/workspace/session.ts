import type * as THREE from 'three'
import type { DesktopBridgeApi } from '../../bridge/desktopBridge'
import { relFromRoot } from '../../shared/path'
import { pushRecentFolder } from '../uiShell/preferences'

export function createRootSessionMeta(dir: string, cacheRootDir: string | null) {
  return {
    rootDir: dir,
    cacheRootDir,
    cacheScopeRel: cacheRootDir ? relFromRoot(cacheRootDir, dir) : ''
  }
}

export function createWorkspaceResetPatch() {
  return {
    selectedFilePath: null as string | null,
    selectedRel: null as string | null,
    loadedFilePath: null as string | null,
    loadedRel: null as string | null,
    selectedThumbKey: null as string | null,
    selectedThumbPath: null as string | null,
    selectedThumbBase: null as string | null,
    selectedThumbDirRel: null as string | null,
    currentClips: [] as THREE.AnimationClip[],
    currentClipIndex: 0,
    allFiles: [] as any[],
    allThumbs: [] as any[],
    visibleCache: [] as any[],
    thumbVisibleCache: [] as any[],
    thumbsLoaded: false,
    fbxLoaded: false,
    indexLoaded: false,
    indexDoc: null as any | null
  }
}

export function resetThumbPreviewUi(args: {
  thumbPreviewImg: HTMLImageElement
  thumbPreviewTitle: HTMLElement
  thumbPreviewSub: HTMLElement
  thumbRolePills?: HTMLElement
}) {
  args.thumbPreviewImg.src = ''
  args.thumbPreviewTitle.textContent = ''
  args.thumbPreviewSub.textContent = ''
  args.thumbRolePills?.replaceChildren()
}

export async function persistOpenedRoot(args: {
  api: Pick<DesktopBridgeApi, 'configSet'>
  dir: string
  recentFolders: string[]
  maxRecentFolders: number
}) {
  await args.api.configSet('lastFolder', args.dir)
  const nextRecentFolders = pushRecentFolder(args.recentFolders, args.dir, args.maxRecentFolders)
  await args.api.configSet('ui.recentFolders', nextRecentFolders)
  return nextRecentFolders
}
