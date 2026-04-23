import type * as THREE from 'three'
import type { FileEntry, ThumbEntry } from '../types/app'

type Getter<T> = () => T
type Setter<T> = (value: T) => void

type Accessor<T> = {
  get: Getter<T>
  set: Setter<T>
}

type BrowserStateDeps = {
  rootDir: Accessor<string | null>
  cacheRootDir: Accessor<string | null>
  cacheScopeRel: Accessor<string>
  recentFolders: Accessor<string[]>
  allFiles: Accessor<FileEntry[]>
  allThumbs: Accessor<ThumbEntry[]>
  visibleCache: Accessor<FileEntry[]>
  thumbVisibleCache: Accessor<ThumbEntry[]>
  thumbsLoaded: Accessor<boolean>
  fbxLoaded: Accessor<boolean>
  indexLoaded: Accessor<boolean>
  indexDoc: Accessor<any | null>
  thumbKeySet: Accessor<Set<string>>
  thumbPreviewBlobUrl: Accessor<string | null>
}

type SelectionStateDeps = {
  selectedFilePath: Accessor<string | null>
  selectedRel: Accessor<string | null>
  loadedFilePath: Accessor<string | null>
  loadedRel: Accessor<string | null>
  selectedThumbKey: Accessor<string | null>
  selectedThumbPath: Accessor<string | null>
  selectedThumbBase: Accessor<string | null>
  selectedThumbDirRel: Accessor<string | null>
}

type PlaybackStateDeps = {
  currentClips: Accessor<THREE.AnimationClip[]>
  currentClipIndex: Accessor<number>
  timelineDragging: Accessor<boolean>
  fileClipIndexMem: Map<string, number>
}

type UiStateDeps = {
  searchText: Accessor<string>
  searchTextLower: Accessor<string>
  viewerOnly: Accessor<boolean>
  prevViewMode: Accessor<'fbx' | 'thumb'>
  fileListRaf: Accessor<number | null>
}

export function createRuntimeState(args: {
  browser: BrowserStateDeps
  selection: SelectionStateDeps
  playback: PlaybackStateDeps
  ui: UiStateDeps
}) {
  const browserState = {
    get rootDir() { return args.browser.rootDir.get() },
    set rootDir(v: string | null) { args.browser.rootDir.set(v) },
    get cacheRootDir() { return args.browser.cacheRootDir.get() },
    set cacheRootDir(v: string | null) { args.browser.cacheRootDir.set(v) },
    get cacheScopeRel() { return args.browser.cacheScopeRel.get() },
    set cacheScopeRel(v: string) { args.browser.cacheScopeRel.set(v) },
    get recentFolders() { return args.browser.recentFolders.get() },
    set recentFolders(v: string[]) { args.browser.recentFolders.set(v) },
    get allFiles() { return args.browser.allFiles.get() },
    set allFiles(v: FileEntry[]) { args.browser.allFiles.set(v) },
    get allThumbs() { return args.browser.allThumbs.get() },
    set allThumbs(v: ThumbEntry[]) { args.browser.allThumbs.set(v) },
    get visibleCache() { return args.browser.visibleCache.get() },
    set visibleCache(v: FileEntry[]) { args.browser.visibleCache.set(v) },
    get thumbVisibleCache() { return args.browser.thumbVisibleCache.get() },
    set thumbVisibleCache(v: ThumbEntry[]) { args.browser.thumbVisibleCache.set(v) },
    get thumbsLoaded() { return args.browser.thumbsLoaded.get() },
    set thumbsLoaded(v: boolean) { args.browser.thumbsLoaded.set(v) },
    get fbxLoaded() { return args.browser.fbxLoaded.get() },
    set fbxLoaded(v: boolean) { args.browser.fbxLoaded.set(v) },
    get indexLoaded() { return args.browser.indexLoaded.get() },
    set indexLoaded(v: boolean) { args.browser.indexLoaded.set(v) },
    get indexDoc() { return args.browser.indexDoc.get() },
    set indexDoc(v: any | null) { args.browser.indexDoc.set(v) },
    get thumbKeySet() { return args.browser.thumbKeySet.get() },
    set thumbKeySet(v: Set<string>) { args.browser.thumbKeySet.set(v) },
    get thumbPreviewBlobUrl() { return args.browser.thumbPreviewBlobUrl.get() },
    set thumbPreviewBlobUrl(v: string | null) { args.browser.thumbPreviewBlobUrl.set(v) }
  }

  const selectionState = {
    get selectedFilePath() { return args.selection.selectedFilePath.get() },
    set selectedFilePath(v: string | null) { args.selection.selectedFilePath.set(v) },
    get selectedRel() { return args.selection.selectedRel.get() },
    set selectedRel(v: string | null) { args.selection.selectedRel.set(v) },
    get loadedFilePath() { return args.selection.loadedFilePath.get() },
    set loadedFilePath(v: string | null) { args.selection.loadedFilePath.set(v) },
    get loadedRel() { return args.selection.loadedRel.get() },
    set loadedRel(v: string | null) { args.selection.loadedRel.set(v) },
    get selectedThumbKey() { return args.selection.selectedThumbKey.get() },
    set selectedThumbKey(v: string | null) { args.selection.selectedThumbKey.set(v) },
    get selectedThumbPath() { return args.selection.selectedThumbPath.get() },
    set selectedThumbPath(v: string | null) { args.selection.selectedThumbPath.set(v) },
    get selectedThumbBase() { return args.selection.selectedThumbBase.get() },
    set selectedThumbBase(v: string | null) { args.selection.selectedThumbBase.set(v) },
    get selectedThumbDirRel() { return args.selection.selectedThumbDirRel.get() },
    set selectedThumbDirRel(v: string | null) { args.selection.selectedThumbDirRel.set(v) }
  }

  const playbackState = {
    get currentClips() { return args.playback.currentClips.get() },
    set currentClips(v: THREE.AnimationClip[]) { args.playback.currentClips.set(v) },
    get currentClipIndex() { return args.playback.currentClipIndex.get() },
    set currentClipIndex(v: number) { args.playback.currentClipIndex.set(v) },
    get timelineDragging() { return args.playback.timelineDragging.get() },
    set timelineDragging(v: boolean) { args.playback.timelineDragging.set(v) },
    fileClipIndexMem: args.playback.fileClipIndexMem
  }

  const uiState = {
    get searchText() { return args.ui.searchText.get() },
    set searchText(v: string) { args.ui.searchText.set(v) },
    get searchTextLower() { return args.ui.searchTextLower.get() },
    set searchTextLower(v: string) { args.ui.searchTextLower.set(v) },
    get viewerOnly() { return args.ui.viewerOnly.get() },
    set viewerOnly(v: boolean) { args.ui.viewerOnly.set(v) },
    get prevViewMode() { return args.ui.prevViewMode.get() },
    set prevViewMode(v: 'fbx' | 'thumb') { args.ui.prevViewMode.set(v) },
    get fileListRaf() { return args.ui.fileListRaf.get() },
    set fileListRaf(v: number | null) { args.ui.fileListRaf.set(v) }
  }

  return { browserState, selectionState, playbackState, uiState }
}
