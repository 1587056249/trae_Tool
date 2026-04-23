import './style.css'
import { LazyFbxViewer } from './viewer/lazy'
import type * as THREE from 'three'
import { getDesktopBridge } from './bridge/desktopBridge'
import { el } from './shared/dom'
import { clamp, readCssPxVar, setCssPxVar } from './shared/format'
import { baseName, dirOfRel, joinFsPath, normalizeRel, relFromRoot, splitRel } from './shared/path'
import { stripThumbsDir, thumbKey } from './shared/thumbs'
import { cacheRelKeyForFbxRel, glbCacheEntryMatches, resolveGlbCacheInfo } from './services/cachePaths'
import {
  buildAllFilesFromIndex,
  buildAllThumbsFromIndex,
  deriveFbxRelsFromIndexDoc,
  loadIndex,
  resolveCacheRootDir,
  saveIndexPartial as saveIndexPartialSvc
} from './services/libraryIndex'
import { GlbWriteQueue } from './services/glbWriteQueue'
import { ModelCache } from './services/modelCache'
import {
  extractMotionFeatureEntryFromClips,
  isPlayableMotionClip,
  resolveMotionFeatureEntry,
  type MotionFeatureClip
} from './services/motionFeatures'
import { Prefetcher } from './services/prefetcher'
import {
  bindAppHotkeys,
  bindFolderOpenActions,
  bindSearchInput,
  bindTimelineInteractions,
  bindWindowResize,
  initializeDesktopRuntime
} from './controllers/appBindings'
import {
  buildDirCounts,
  buildDirTree,
  buildDirCountsFromCacheKeys,
  buildVisibleDirPaths,
  collectAllTagsForMode,
  collectAllTagsForRoot,
  getEffectiveTagsForThumb as getEffectiveTagsForThumbModel
} from './features/libraryBrowser/model'
import { loadSelectedFile } from './features/libraryLoader/pipeline'
import {
  applyViewModeUi,
  loadStoredUiConfig,
  renderRecentFolders as renderRecentFoldersUi,
  syncViewerOnlyButton
} from './features/uiShell/preferences'
import {
  createRootSessionMeta,
  createWorkspaceResetPatch,
  persistOpenedRoot,
  resetThumbPreviewUi
} from './features/workspace/session'
import { createRuntimeState } from './state/runtimeState'
import { createStore } from './state/store'
import { createUi } from './ui/createUi'
import { renderDirTreeView } from './ui/dirTreeView'
import { renderFileListView, updateFileListSelection } from './ui/fileListView'
import { renderThumbListView } from './ui/thumbListView'
import { renderTagEditorView, renderTagFiltersView } from './ui/tagViews'
import type { FileEntry, TagDb, ThumbEntry } from './types/app'

const MAX_FBX_BYTES = 600 * 1024 * 1024
const AUTO_GLB_CACHE_BYTES = 800 * 1024 * 1024
const MOTION_WARMUP_IDLE_MS = 2400
const MOTION_WARMUP_SAVE_DELAY_MS = 1200
const MOTION_WARMUP_MAX_FILES = 80
const PREFETCH_MAX_VISIBLE = 240
const ROLE_TAG_ORDER = ['人型_男', '人型_女', '反关节类人', '四足', '动物', '怪物', '机甲', '鸟类', '爬行类', '昆虫类', '水生类'] as const
const ROLE_TAG_SET = new Set<string>(ROLE_TAG_ORDER)
const ROLE_SCOPE_HINTS = new Set([
  'anim',
  'anims',
  'animation',
  'animations',
  'motion',
  'motions',
  'take',
  'takes',
  'clip',
  'clips',
  'model',
  'models',
  'mesh',
  'meshes',
  'sk',
  'skeleton',
  'skeletons',
  '_thumbs'
])

let thumbSimilarKeys: Set<string> | null = null
let thumbHashDb: Record<string, string> = {}
let thumbSimilarToken = 0
let motionWarmupToken = 0
let glbBatchToken = 0
let motionWarmupBusy = false
let motionWarmupTimer: number | null = null
let motionWarmupCursor = 0
let pendingIndexSaveTimer: number | null = null
let browserRefreshTimer: number | null = null
let loadedMetaRaf: number | null = null
let tagEditorRaf: number | null = null
let libraryRefreshBusy = false
let lastBrowseInteractionAt = Date.now()
let openRootRequestToken = 0

type FbxKindFilter = 'all' | 'model' | 'anim'
let fbxKindFilter: FbxKindFilter = 'all'

function popcnt64(n: bigint) {
  let x = n
  let c = 0
  while (x) {
    x &= x - 1n
    c++
  }
  return c
}

async function computeDHash64FromPngPath(pngPath: string) {
  if (!api) return null
  const buf = await api.readFile(pngPath)
  if (!buf) return null
  const blob = new Blob([buf], { type: 'image/png' })
  const bmp = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = 9
  canvas.height = 8
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(bmp, 0, 0, 9, 8)
  const img = ctx.getImageData(0, 0, 9, 8).data
  let bits = 0n
  let bit = 63n
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const i0 = (y * 9 + x) * 4
      const i1 = (y * 9 + x + 1) * 4
      const g0 = (img[i0] * 3 + img[i0 + 1] * 6 + img[i0 + 2]) / 10
      const g1 = (img[i1] * 3 + img[i1 + 1] * 6 + img[i1 + 2]) / 10
      if (g0 < g1) bits |= 1n << bit
      bit--
    }
  }
  return bits.toString(16).padStart(16, '0')
}

async function getThumbHash(t: ThumbEntry) {
  const key = normalizeRel(t.rel).toLowerCase()
  const cached = thumbHashDb[key]
  if (cached) return cached
  if (!t.pngPath) return null
  const h = await computeDHash64FromPngPath(t.pngPath)
  if (!h) return null
  thumbHashDb[key] = h
  if (!browserState.indexDoc || typeof browserState.indexDoc !== 'object') browserState.indexDoc = { version: 1 }
  if (!browserState.indexDoc.thumbHash || typeof browserState.indexDoc.thumbHash !== 'object') browserState.indexDoc.thumbHash = {}
  browserState.indexDoc.thumbHash[key] = h
  return h
}

async function saveThumbHashBatch() {
  if (!browserState.indexDoc || typeof browserState.indexDoc !== 'object') return
  scheduleIndexSave()
}

function readTagDb(): TagDb {
  return {}
}

function writeTagDb(db: TagDb) {
  void db
}

const app = document.querySelector<HTMLDivElement>('#app')!

const api = getDesktopBridge()?.api
const ui = createUi(app)
const {
  layout,
  browserSplitter,
  viewerArea,
  mainSplitter,
  controlsBar,
  pickBtn,
  recentFoldersSelect,
  rootLabel,
  searchInput,
  viewFbxBtn,
  viewThumbBtn,
  tagFilterRow,
  dirTree,
  fileListTitle,
  fileList,
  fileModelOnlyBtn,
  fileAnimOnlyBtn,
  tagInput,
  tagAddBtn,
  tagPills,
  takeFilterSelect,
  takeList,
  viewerShell,
  viewport,
  overlayTop,
  overlayFile,
  overlayStatus,
  overlayMeta,
  topControls,
  thumbPreview,
  thumbPreviewImg,
  thumbPreviewTitle,
  thumbPreviewSub,
  thumbRolePills,
  thumbLocateBtn,
  thumbSameRoleBtn,
  thumbSimilarBtn,
  thumbClearSimilarBtn,
  thumbDeleteBtn,
  playBtn,
  renderModeBtn,
  clayBtn,
  shotBtn,
  alwaysTopBtn,
  viewerFullBtn,
  speedBtn,
  fpsSelect,
  upAxisSelect,
  fwdAxisSelect,
  axisResetBtn,
  axisBtn,
  axisPopover,
  layoutResetBtn,
  stepBackBtn,
  stepFwdBtn,
  clipSelect,
  timeline,
  frameLabel,
  frameHud
} = ui

fileList.onscroll = () => {
  if (uiState.fileListRaf != null) return
  uiState.fileListRaf = requestAnimationFrame(() => {
    uiState.fileListRaf = null
    markBrowseInteraction()
    renderMainList(false)
  })
}

dirTree.onscroll = () => {
  if (dirTreeRaf != null) return
  dirTreeRaf = requestAnimationFrame(() => {
    dirTreeRaf = null
    markBrowseInteraction()
    renderDirTree(false)
  })
}

const viewer = new LazyFbxViewer(viewport)
const ENGINE_LOADING_TEXT = '首次加载3D引擎…'
viewer.setRenderMode('shaded')
viewer.setOnLoadingChange((loading) => {
  if (loading) {
    setStatus(ENGINE_LOADING_TEXT)
    return
  }
  if (overlayStatus.textContent === ENGINE_LOADING_TEXT) setStatus('')
})
const DEFAULT_SIDEBAR_W = 520
const DEFAULT_DIR_W = 240
const MAX_RECENT_FOLDERS = 8
let silhouetteOn = false
let takeDockCollapsed = false
let clayOn = false
let envOn = false
const scaleSteps = [1, 0.1, 0.01, 0.001]
let scaleIdx = 0
const speedSteps = [0.25, 0.5, 1, 1.5, 2]
let speedIdx = 2
let customSpeed: number | null = null
viewer.setFpsOverride(30)
let alwaysOnTop = false
let axisUp: 'Y' | 'Z' = 'Y'
let axisFwd: 'Z' | 'X' = 'Z'
let dirCacheCounts: Map<string, number> | null = null
let dirTreeRenderVersion = 0
let fileListRenderVersion = 0
let dirTreeModelCache: ReturnType<typeof buildDirTree> | null = null
let dirTreeCountsCache: Map<string, number> | null = null
type EffectiveTags = { own: string[]; inherited: string[]; all: string[] }
const EMPTY_EFFECTIVE_TAGS: EffectiveTags = { own: [], inherited: [], all: [] }
const fileEffectiveTagsCache = new Map<string, EffectiveTags>()
const thumbEffectiveTagsCache = new Map<string, EffectiveTags>()
const roleTagsByScope = new Map<string, string[]>()

function rebuildDirCacheCounts() {
  if (!browserState.rootDir || !browserState.indexDoc?.glbCache) {
    dirCacheCounts = null
    return
  }
  dirCacheCounts = buildDirCountsFromCacheKeys(browserState.indexDoc.glbCache as Record<string, unknown>, browserState.cacheScopeRel)
}

function markBrowseInteraction() {
  lastBrowseInteractionAt = Date.now()
}

function clearEffectiveTagCaches() {
  fileEffectiveTagsCache.clear()
  thumbEffectiveTagsCache.clear()
}

function rebuildRoleTagsByScope() {
  roleTagsByScope.clear()
  if (!browserState.rootDir) return
  for (const [absPath, tags] of tagsDbLower.entries()) {
    if (!absPath.toLowerCase().endsWith('.fbx')) continue
    const rel = relFromRoot(browserState.rootDir, absPath)
    if (!rel) continue
    const roles = extractRoleTags(tags)
    if (!roles.length) continue
    const scopeKey = getRoleScopeKey(dirOfRel(rel))
    if (!scopeKey) continue
    const merged = new Set(roleTagsByScope.get(scopeKey) ?? [])
    for (const role of roles) merged.add(role)
    roleTagsByScope.set(scopeKey, Array.from(merged).sort((a, b) => ROLE_TAG_ORDER.indexOf(a as any) - ROLE_TAG_ORDER.indexOf(b as any)))
  }
}

function scheduleIndexSave(delay = MOTION_WARMUP_SAVE_DELAY_MS) {
  if (pendingIndexSaveTimer != null) window.clearTimeout(pendingIndexSaveTimer)
  pendingIndexSaveTimer = window.setTimeout(() => {
    pendingIndexSaveTimer = null
    if (shouldDeferBackgroundWrite()) {
      scheduleIndexSave(viewer.isPlaying() ? 1400 : 480)
      return
    }
    void saveIndexPartial(true)
  }, delay)
}

async function flushPendingIndexSave() {
  if (pendingIndexSaveTimer == null) return
  window.clearTimeout(pendingIndexSaveTimer)
  pendingIndexSaveTimer = null
  await saveIndexPartial(true)
}

function canRunMotionWarmup() {
  return Date.now() - lastBrowseInteractionAt >= MOTION_WARMUP_IDLE_MS
}

function canRunPrefetch() {
  return (
    !viewer.isPlaying() &&
    Date.now() - lastBrowseInteractionAt >= 1200 &&
    browserState.visibleCache.length > 0 &&
    browserState.visibleCache.length <= PREFETCH_MAX_VISIBLE
  )
}

function shouldDeferBackgroundWrite() {
  if (viewer.isPlaying()) return true
  return Date.now() - lastBrowseInteractionAt < 900
}

function bumpFileListRenderVersion() {
  fileListRenderVersion++
}

function bumpDirTreeRenderVersion() {
  dirTreeRenderVersion++
}

function scheduleBrowserRefresh(delay = viewer.isPlaying() ? 900 : 180) {
  if (browserRefreshTimer != null) window.clearTimeout(browserRefreshTimer)
  browserRefreshTimer = window.setTimeout(() => {
    browserRefreshTimer = null
    renderDirTree(false)
    renderMainList(false)
  }, delay)
}

playBtn.classList.add('primary')

function applyModelScale() {
  const v = scaleSteps[scaleIdx] ?? 1
  viewer.setUserScale(v)
}
applyModelScale()

function modelScaleCycle() {
  scaleIdx = (scaleIdx + 1) % scaleSteps.length
  applyModelScale()
  const v = scaleSteps[scaleIdx] ?? 1
  setStatus(`模型缩放: ${v}x`)
  setTimeout(() => {
    if (overlayStatus.textContent?.startsWith('模型缩放')) setStatus('')
  }, 1200)
}

function modelScaleReset() {
  scaleIdx = 0
  applyModelScale()
  setStatus('模型缩放: 1x')
  setTimeout(() => {
    if (overlayStatus.textContent?.startsWith('模型缩放')) setStatus('')
  }, 900)
}

function updateSpeedBtn() {
  const v = customSpeed ?? (speedSteps[speedIdx] ?? 1)
  speedBtn.textContent = `倍速:${v}x`
}
updateSpeedBtn()

function updateClayBtn() {
  clayBtn.textContent = clayOn ? '黏土:开' : '黏土:关'
  clayBtn.classList.toggle('toggled', clayOn)
}
updateClayBtn()

function applyEnv() {
  viewer.setEnvEnabled(envOn)
}
applyEnv()

function applyTakeDockCollapsed(on: boolean) {
  takeDockCollapsed = on
  viewerShell.classList.toggle('dockCollapsed', takeDockCollapsed)
}

function setupVSplitter(
  splitter: HTMLElement,
  cssVar: string,
  minW: number,
  maxW: () => number,
  onSave: (w: number) => void
) {
  splitter.onpointerdown = (e) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = readCssPxVar(cssVar, minW)
    splitter.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    splitter.setPointerCapture(e.pointerId)

    const onMove = (ev: PointerEvent) => {
      const next = clamp(startW + (ev.clientX - startX), minW, Math.max(minW, maxW()))
      setCssPxVar(cssVar, next)
    }

    const onUp = () => {
      splitter.classList.remove('dragging')
      document.body.style.cursor = ''
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onSave(readCssPxVar(cssVar, minW))
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
}

if (api) {
  api
    .winGetAlwaysOnTop()
    .then((on) => {
      alwaysOnTop = Boolean(on)
      alwaysTopBtn.textContent = alwaysOnTop ? '置顶:开' : '置顶:关'
      alwaysTopBtn.classList.toggle('toggled', alwaysOnTop)
    })
    .catch(() => {})
}

let rootDir: string | null = null
let cacheRootDir: string | null = null
let cacheScopeRel = ''
let recentFolders: string[] = []
let allFiles: FileEntry[] = []
let allThumbs: ThumbEntry[] = []
let tagsDb: TagDb = {}
const tagsDbLower = new Map<string, string[]>()
let selectedFilePath: string | null = null
let selectedRel: string | null = null
let loadedFilePath: string | null = null
let loadedRel: string | null = null
let currentClips: THREE.AnimationClip[] = []
let currentClipIndex = 0
let searchText = ''
let searchTextLower = ''
const activeTagFilters = new Set<string>()
const expandedDirs = new Set<string>()
let timelineDragging = false
let takeListRenderRaf: number | null = null
let takeListSignature = ''
let clipSelectSignature = ''
let fileListRaf: number | null = null
let dirTreeRaf: number | null = null
let visibleCache: FileEntry[] = []
let thumbVisibleCache: ThumbEntry[] = []
const fileClipIndexMem = new Map<string, number>()
let thumbsLoaded = false
let fbxLoaded = false
let indexLoaded = false
let indexDoc: any | null = null
let thumbKeySet = new Set<string>()
let selectedThumbKey: string | null = null
let selectedThumbPath: string | null = null
let selectedThumbBase: string | null = null
let selectedThumbDirRel: string | null = null
let thumbPreviewBlobUrl: string | null = null
const prefetchEnabled = true

const { browserState, selectionState, playbackState, uiState } = createRuntimeState({
  browser: {
    rootDir: { get: () => rootDir, set: (v) => { rootDir = v } },
    cacheRootDir: { get: () => cacheRootDir, set: (v) => { cacheRootDir = v } },
    cacheScopeRel: { get: () => cacheScopeRel, set: (v) => { cacheScopeRel = v } },
    recentFolders: { get: () => recentFolders, set: (v) => { recentFolders = v } },
    allFiles: { get: () => allFiles, set: (v) => { allFiles = v } },
    allThumbs: { get: () => allThumbs, set: (v) => { allThumbs = v } },
    visibleCache: { get: () => visibleCache, set: (v) => { visibleCache = v } },
    thumbVisibleCache: { get: () => thumbVisibleCache, set: (v) => { thumbVisibleCache = v } },
    thumbsLoaded: { get: () => thumbsLoaded, set: (v) => { thumbsLoaded = v } },
    fbxLoaded: { get: () => fbxLoaded, set: (v) => { fbxLoaded = v } },
    indexLoaded: { get: () => indexLoaded, set: (v) => { indexLoaded = v } },
    indexDoc: { get: () => indexDoc, set: (v) => { indexDoc = v } },
    thumbKeySet: { get: () => thumbKeySet, set: (v) => { thumbKeySet = v } },
    thumbPreviewBlobUrl: { get: () => thumbPreviewBlobUrl, set: (v) => { thumbPreviewBlobUrl = v } }
  },
  selection: {
    selectedFilePath: { get: () => selectedFilePath, set: (v) => { selectedFilePath = v } },
    selectedRel: { get: () => selectedRel, set: (v) => { selectedRel = v } },
    loadedFilePath: { get: () => loadedFilePath, set: (v) => { loadedFilePath = v } },
    loadedRel: { get: () => loadedRel, set: (v) => { loadedRel = v } },
    selectedThumbKey: { get: () => selectedThumbKey, set: (v) => { selectedThumbKey = v } },
    selectedThumbPath: { get: () => selectedThumbPath, set: (v) => { selectedThumbPath = v } },
    selectedThumbBase: { get: () => selectedThumbBase, set: (v) => { selectedThumbBase = v } },
    selectedThumbDirRel: { get: () => selectedThumbDirRel, set: (v) => { selectedThumbDirRel = v } }
  },
  playback: {
    currentClips: { get: () => currentClips, set: (v) => { currentClips = v } },
    currentClipIndex: { get: () => currentClipIndex, set: (v) => { currentClipIndex = v } },
    timelineDragging: { get: () => timelineDragging, set: (v) => { timelineDragging = v } },
    fileClipIndexMem
  },
  ui: {
    searchText: { get: () => searchText, set: (v) => { searchText = v } },
    searchTextLower: { get: () => searchTextLower, set: (v) => { searchTextLower = v } },
    viewerOnly: { get: () => viewerOnly, set: (v) => { viewerOnly = v } },
    prevViewMode: { get: () => prevViewMode, set: (v) => { prevViewMode = v } },
    fileListRaf: { get: () => fileListRaf, set: (v) => { fileListRaf = v } }
  }
})

const store = createStore<{ viewMode: 'fbx' | 'thumb'; selectedDir: string | null }>({
  viewMode: 'fbx',
  selectedDir: null
})

function getViewMode() {
  return store.getState().viewMode
}

function setViewModeState(next: 'fbx' | 'thumb') {
  store.setState((s) => (s.viewMode === next ? s : { ...s, viewMode: next }))
}

function getSelectedDir() {
  return store.getState().selectedDir
}

function setSelectedDir(next: string | null) {
  store.setState((s) => (s.selectedDir === next ? s : { ...s, selectedDir: next }))
}

function expandDirTo(dirRel: string) {
  const parts = splitRel(dirRel)
  let cur = ''
  expandedDirs.add('')
  for (const seg of parts) {
    cur = cur ? `${cur}/${seg}` : seg
    expandedDirs.add(cur)
  }
}

function maybeLocateDirToFile(file: FileEntry) {
  const need = activeTagFilters.size > 0 || Boolean(uiState.searchTextLower)
  if (!need) return false
  if (getSelectedDir() === file.dirRel) return false
  setSelectedDir(file.dirRel)
  expandDirTo(file.dirRel)
  renderDirTree()
  renderMainList(true)
  return true
}

function setViewMode(next: 'fbx' | 'thumb') {
  if (uiState.viewerOnly && next === 'thumb') {
    flashStatus('全屏模式仅支持FBX视图', 900)
    return
  }
  setViewModeState(next)
  const mode = getViewMode()
  applyViewModeUi({ mode, viewFbxBtn, viewThumbBtn, fileListTitle, fileList, thumbPreview, viewerShell, controlsBar })
  if (mode === 'thumb') cancelMotionWarmup()
  else {
    motionWarmupCursor = 0
    scheduleMotionWarmup(1400)
  }
  void ensureDataForMode()
}

viewFbxBtn.onclick = () => setViewMode('fbx')
viewThumbBtn.onclick = () => setViewMode('thumb')

fileModelOnlyBtn.onclick = () => {
  if (!browserState.indexDoc?.motionFeatures) {
    flashStatus('请先构建动作特征索引，再使用模型筛选', 1600)
    return
  }
  fbxKindFilter = fbxKindFilter === 'model' ? 'all' : 'model'
  if (fbxKindFilter !== 'model') fbxKindFilter = 'all'
  syncFbxKindFilterUi()
  renderMainList(true)
}

fileAnimOnlyBtn.onclick = () => {
  if (!browserState.indexDoc?.motionFeatures) {
    flashStatus('请先构建动作特征索引，再使用动画筛选', 1600)
    return
  }
  fbxKindFilter = fbxKindFilter === 'anim' ? 'all' : 'anim'
  if (fbxKindFilter !== 'anim') fbxKindFilter = 'all'
  syncFbxKindFilterUi()
  renderMainList(true)
}

syncFbxKindFilterUi()
updateAxisBtn()

let viewerOnly = false
let prevViewMode: 'fbx' | 'thumb' = 'fbx'

async function setViewerOnly(on: boolean) {
  const nextMode = on
  const currentSelected =
    selectionState.selectedFilePath && selectionState.selectedRel
      ? { path: selectionState.selectedFilePath, rel: selectionState.selectedRel, dirRel: dirOfRel(selectionState.selectedRel) }
      : null
  if (nextMode) {
    uiState.prevViewMode = getViewMode()
    if (uiState.prevViewMode !== 'fbx') {
      let switched = false
      if (selectionState.selectedThumbKey) {
        const thumb = browserState.allThumbs.find((t) => t.key === selectionState.selectedThumbKey) ?? null
        if (thumb) {
          const full = await resolveThumbToFbxPath(thumb)
          if (full) {
            const rel = relFromRoot(browserState.rootDir, full)
            const dir = dirOfRel(rel)
            setViewMode('fbx')
            setSelectedDir(dir)
            renderDirTree()
            renderMainList(true)
            await selectFile({ path: full, rel, dirRel: dir })
            switched = true
          }
        }
      }
      if (!switched) {
        setViewMode('fbx')
        void ensureDataForMode()
      }
    } else {
      thumbPreview.classList.remove('active')
      viewerShell.classList.remove('hidden')
      controlsBar.classList.remove('thumbMode')
      void ensureDataForMode()
    }
    if (currentSelected) {
      await selectFile(currentSelected)
    }
  } else {
    setViewMode(uiState.prevViewMode)
  }
  uiState.viewerOnly = nextMode
  app.classList.toggle('viewerOnly', uiState.viewerOnly)
  viewerArea.classList.toggle('viewerOnly', uiState.viewerOnly)
  viewerShell.classList.toggle('dockCollapsed', uiState.viewerOnly || takeDockCollapsed)
  topControls.classList.toggle('viewerOnly', uiState.viewerOnly)
  syncViewerOnlyButton(viewerFullBtn, uiState.viewerOnly)
  viewer.resize()
  requestAnimationFrame(() => viewer.resize())
  window.setTimeout(() => viewer.resize(), 60)
  flashStatus(uiState.viewerOnly ? '已进入3D全屏，按 Esc 退出' : '已退出3D全屏', 1200)
}

viewerFullBtn.onclick = () => {
  void setViewerOnly(!viewerOnly)
}
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && uiState.viewerOnly) {
    void setViewerOnly(false)
  }
})
syncViewerOnlyButton(viewerFullBtn, uiState.viewerOnly)
updateLoadedMeta()
renderRecentFolders()

const modelCache = new ModelCache<string, THREE.Object3D, THREE.AnimationClip>({
  maxEntries: 128,
  budgetBytes: 4 * 1024 * 1024 * 1024,
  dispose: (m) => viewer.disposeModel(m)
})

const prefetcher = api
  ? new Prefetcher<string, THREE.Object3D, THREE.AnimationClip>({
      api,
      viewer,
      cache: modelCache,
      cacheKey: (p) => cacheKey(p),
      relKeyForFbxRel: (rel) => cacheRelKeyForFbxRel(cacheScopeRel, rel),
      ensureIndexLoaded: () => ensureIndexLoaded(),
      getIndexDoc: () => indexDoc,
      getRootDir: () => rootDir,
      getCacheRootDir: () => cacheRootDir,
      getVisibleFiles: () => visibleFiles(),
      getSelectedFilePath: () => selectedFilePath
    })
  : null

const glbWriteQueue = api
  ? new GlbWriteQueue<string, THREE.Object3D, THREE.AnimationClip>({
      api,
      viewer,
      cache: modelCache,
      cacheKey: (p) => cacheKey(p),
      getRootDir: () => rootDir,
      getCacheRootDir: () => cacheRootDir,
      getCacheScopeRel: () => cacheScopeRel,
      ensureIndexLoaded: () => ensureIndexLoaded(),
      getIndexDoc: () => indexDoc,
      setIndexDoc: (next) => {
        indexDoc = next
      },
      saveIndexPartial: (force) => saveIndexPartial(force),
      scheduleIndexSave: () => scheduleIndexSave(),
      cacheMotionFeatures: async (file, st, clips) => {
        await cacheMotionFeatureEntryForFile(file, clips, st, false)
      },
      canProcess: () => !shouldDeferBackgroundWrite(),
      rebuildDirCacheCounts: () => rebuildDirCacheCounts(),
      renderDirTree: () => scheduleBrowserRefresh(),
      renderMainList: () => scheduleBrowserRefresh(),
      flashStatus,
      getSelectedFilePath: () => selectedFilePath
    })
  : null

function setStatus(text: string) {
  overlayStatus.textContent = text
}

function flashStatus(text: string, ms: number) {
  const prev = overlayStatus.textContent ?? ''
  setStatus(text)
  window.setTimeout(() => {
    if (overlayStatus.textContent === text) setStatus(prev === text ? '' : prev)
  }, ms)
}

function cancelMotionWarmup() {
  motionWarmupToken++
  motionWarmupCursor = 0
  if (motionWarmupTimer != null) {
    window.clearTimeout(motionWarmupTimer)
    motionWarmupTimer = null
  }
}

function scheduleMotionWarmup(delay = 900) {
  if (!api || !browserState.rootDir || !browserState.allFiles.length) return
  if (getViewMode() !== 'fbx') return
  if (viewer.isPlaying()) return
  if (motionWarmupTimer != null) window.clearTimeout(motionWarmupTimer)
  const token = motionWarmupToken
  motionWarmupTimer = window.setTimeout(() => {
    motionWarmupTimer = null
    void runMotionWarmup(token)
  }, delay)
}

async function runMotionWarmup(token: number) {
  if (!api || token !== motionWarmupToken || motionWarmupBusy) return
  if (getViewMode() !== 'fbx') return
  if (viewer.isPlaying()) {
    scheduleMotionWarmup(1800)
    return
  }
  if (!canRunMotionWarmup()) {
    scheduleMotionWarmup(1600)
    return
  }
  motionWarmupBusy = true
  let dirty = false
  try {
    await ensureIndexLoaded()
    const source = browserState.visibleCache.length ? browserState.visibleCache : browserState.allFiles
    const files = source.slice(0, Math.min(MOTION_WARMUP_MAX_FILES, source.length))
    if (!files.length || motionWarmupCursor >= files.length) return
    let processed = 0
    while (motionWarmupCursor < files.length && processed < 1) {
      if (token !== motionWarmupToken) return
      if (!canRunMotionWarmup()) return
      const file = files[motionWarmupCursor++]!
      if (selectionState.selectedFilePath && file.path === selectionState.selectedFilePath) continue
      try {
        await resolveMotionFeatureEntry({
          file,
          api,
          viewer,
          rootDir: browserState.rootDir,
          cacheRootDir: browserState.cacheRootDir,
          cacheScopeRel: browserState.cacheScopeRel,
          indexDoc: browserState.indexDoc,
          setIndexDoc: (next) => {
            browserState.indexDoc = next
          },
          saveIndexPartial,
          persist: false
        })
        dirty = true
      } catch {}
      processed++
    }
    if (dirty) scheduleIndexSave()
  } finally {
    motionWarmupBusy = false
    if (token === motionWarmupToken) scheduleMotionWarmup(1200)
  }
}

async function cacheMotionFeatureEntryForFile(
  file: FileEntry,
  clips: THREE.AnimationClip[],
  st: { mtimeMs: number; size: number },
  persist = true
) {
  const entry = extractMotionFeatureEntryFromClips({
    clips,
    mtimeMs: st.mtimeMs,
    size: st.size
  })
  const relKey = cacheRelKeyForFbxRel(browserState.cacheScopeRel, file.rel)
  if (!browserState.indexDoc || typeof browserState.indexDoc !== 'object') browserState.indexDoc = { version: 1 }
  if (!browserState.indexDoc.motionFeatures || typeof browserState.indexDoc.motionFeatures !== 'object') {
    browserState.indexDoc.motionFeatures = {}
  }
  browserState.indexDoc.motionFeatures[relKey] = entry
  if (persist) await saveIndexPartial(true)
  return entry
}

function setFileLabel(text: string) {
  const s = String(text || '').replaceAll('\\', '/')
  const parts = s.split('/').filter(Boolean)
  if (parts.length <= 1) {
    overlayFile.textContent = text
    return
  }
  const file = parts[parts.length - 1]!
  const parent = parts[parts.length - 2]!
  overlayFile.textContent = `.../${parent}/${file}`
}

function updateLoadedMeta() {
  if (selectionState.selectedRel && selectionState.loadedRel && selectionState.selectedRel !== selectionState.loadedRel) {
    overlayMeta.textContent = `已选中，当前3D: ${selectionState.loadedRel}`
    return
  }
  if (selectionState.selectedRel && selectionState.loadedRel === selectionState.selectedRel) {
    overlayMeta.textContent = '已加载到3D'
    return
  }
  if (selectionState.selectedRel) {
    overlayMeta.textContent = '已选中，未加载到3D'
    return
  }
  if (selectionState.loadedRel) {
    overlayMeta.textContent = `当前3D: ${selectionState.loadedRel}`
    return
  }
  overlayMeta.textContent = '未加载模型'
}

function scheduleLoadedMetaUpdate() {
  if (loadedMetaRaf != null) return
  loadedMetaRaf = requestAnimationFrame(() => {
    loadedMetaRaf = null
    updateLoadedMeta()
  })
}

function scheduleTagEditorRender() {
  if (tagEditorRaf != null) return
  tagEditorRaf = requestAnimationFrame(() => {
    tagEditorRaf = null
    renderTagEditor()
  })
}

function renderRecentFolders() {
  renderRecentFoldersUi(recentFoldersSelect, browserState.recentFolders)
}

function cacheKey(p: string) {
  return p.replaceAll('/', '\\').toLowerCase()
}

function tagDbKeyAbs(p: string) {
  return p.replaceAll('/', '\\').toLowerCase()
}

function normalizeRoleTagName(tag: string) {
  return tag === '人型' ? '反关节类人' : tag
}

function normalizeTagList(tags: string[]) {
  return Array.from(new Set(tags.map((t) => normalizeRoleTagName(String(t).trim())).filter(Boolean)))
}

function refreshTagsDbLower() {
  tagsDbLower.clear()
  for (const [k, v] of Object.entries(tagsDb)) {
    if (!k) continue
    const tags = normalizeTagList(Array.isArray(v) ? v : [])
    tagsDbLower.set(tagDbKeyAbs(k), tags)
  }
  rebuildRoleTagsByScope()
  clearEffectiveTagCaches()
}

function getTagsByAbsPath(p: string | null) {
  if (!p) return []
  return tagsDbLower.get(tagDbKeyAbs(p)) ?? []
}

function getRoleScopeKey(dirRel: string) {
  const parts = splitRel(normalizeRel(dirRel))
  if (!parts.length) return ''
  const idx = parts.findIndex((seg) => ROLE_SCOPE_HINTS.has(seg.toLowerCase()))
  if (idx > 0) return parts.slice(0, idx).join('/')
  return parts.join('/')
}

function classifyAutoTags(text: string, out: Set<string>) {
  const s = text.toLowerCase()
  const has = (w: string) => s.includes(w)

  const humanoidMale =
    has('male') || has('man') || has('boy') || has('_m') || has('-m') || has('男') || has('男人') || has('男性')
  const humanoidFemale =
    has('female') || has('woman') || has('girl') || has('_f') || has('-f') || has('女') || has('女人') || has('女性')
  const mech = has('mech') || has('robot') || has('android') || has('机甲') || has('机器人')
  const quad =
    has('quad') || has('quadruped') || has('fourleg') || has('four_leg') || has('四足') || has('四脚') || has('四腿')
  const animal =
    quad ||
    has('wolf') ||
    has('dog') ||
    has('cat') ||
    has('horse') ||
    has('lion') ||
    has('tiger') ||
    has('bear') ||
    has('deer') ||
    has('animal') ||
    has('beast') ||
    has('动物')
  const creature =
    has('monster') || has('demon') || has('dragon') || has('dino') || has('creature') || has('怪物') || has('恶魔') || has('龙')
  const avian = has('bird') || has('eagle') || has('hawk') || has('avian') || has('鸟')
  const reptile = has('snake') || has('lizard') || has('reptile') || has('serpent') || has('蛇') || has('爬行')
  const insect =
    has('insect') || has('bug') || has('spider') || has('arachnid') || has('mantis') || has('虫') || has('昆虫') || has('蛛')
  const aquatic =
    has('fish') ||
    has('shark') ||
    has('whale') ||
    has('dolphin') ||
    has('octopus') ||
    has('squid') ||
    has('jelly') ||
    has('aquatic') ||
    has('marine') ||
    has('water') ||
    has('水生') ||
    has('鱼') ||
    has('海')

  if (mech) out.add('机甲')
  if (humanoidMale) out.add('人型_男')
  if (humanoidFemale) out.add('人型_女')
  if (!humanoidMale && !humanoidFemale && (has('humanoid') || has('biped') || has('digitigrade') || has('reverse') || has('反关节') || has('反足') || has('人型') || has('双足'))) out.add('反关节类人')
  if (quad) out.add('四足')
  if (animal) out.add('动物')
  if (avian) out.add('鸟类')
  if (reptile) out.add('爬行类')
  if (insect) out.add('昆虫类')
  if (aquatic) out.add('水生类')
  if (creature) out.add('怪物')
}

function extractRoleTags(tags: Iterable<string>) {
  const out: string[] = []
  for (const tag of tags) {
    if (!ROLE_TAG_SET.has(tag)) continue
    out.push(tag)
  }
  out.sort((a, b) => ROLE_TAG_ORDER.indexOf(a as any) - ROLE_TAG_ORDER.indexOf(b as any))
  return out
}

function pickPrimaryRoleTag(tags: Iterable<string>) {
  const roles = extractRoleTags(tags)
  return roles[0] ?? null
}

function getEffectiveTagsForFile(file: FileEntry | null) {
  if (!file) return EMPTY_EFFECTIVE_TAGS
  const cacheKey = tagDbKeyAbs(file.path)
  const cached = fileEffectiveTagsCache.get(cacheKey)
  if (cached) return cached
  const own = getTagsByAbsPath(file.path)
  const inheritedSet = new Set(roleTagsByScope.get(getRoleScopeKey(file.dirRel)) ?? [])
  for (const tag of own) inheritedSet.delete(tag)
  const inherited = Array.from(inheritedSet).sort((a, b) => ROLE_TAG_ORDER.indexOf(a as any) - ROLE_TAG_ORDER.indexOf(b as any))
  const all = Array.from(new Set([...own, ...inherited])).sort((a, b) => a.localeCompare(b))
  const next = { own, inherited, all }
  fileEffectiveTagsCache.set(cacheKey, next)
  return next
}

function getEffectiveTagsForThumb(t: ThumbEntry) {
  const cached = thumbEffectiveTagsCache.get(t.key)
  if (cached) return cached
  const eff = getEffectiveTagsForThumbModel(t, getTagsByAbsPath, rootDir)
  const inheritedSet = new Set<string>(roleTagsByScope.get(getRoleScopeKey(t.dirRel)) ?? [])
  for (const tag of eff.inherited) inheritedSet.add(tag)
  for (const tag of eff.own) inheritedSet.delete(tag)
  const inherited = Array.from(inheritedSet).sort((a, b) => ROLE_TAG_ORDER.indexOf(a as any) - ROLE_TAG_ORDER.indexOf(b as any))
  const all = Array.from(new Set([...eff.own, ...inherited])).sort((a, b) => a.localeCompare(b))
  const next = { own: eff.own, inherited, all }
  thumbEffectiveTagsCache.set(t.key, next)
  return next
}

function buildAutoTagSuggestions(args: {
  file: FileEntry | null
  clips: THREE.AnimationClip[]
  currentClipIndex: number
  feature: MotionFeatureClip | null
  existing: string[]
}) {
  const detected = new Set<string>()
  const file = args.file
  if (file) {
    classifyAutoTags(file.rel, detected)
    classifyAutoTags(file.dirRel, detected)
    classifyAutoTags(baseName(file.rel).replace(/\.fbx$/i, ''), detected)
  }
  const existing = new Set(args.existing)
  const picked: string[] = []
  for (const tag of extractRoleTags(detected)) {
    if (existing.has(tag)) continue
    picked.push(tag)
  }
  for (const tag of ROLE_TAG_ORDER) {
    if (existing.has(tag)) continue
    if (picked.includes(tag)) continue
    picked.push(tag)
  }
  return picked
}

function predictHasAnimTakes(file: FileEntry): boolean | null {
  const mf = browserState.indexDoc?.motionFeatures
  const rel0 = normalizeRel(file.rel).toLowerCase()
  const rel = rel0.replaceAll('\\', '/')
  const isAnimHint =
    rel.includes('/anim/') ||
    rel.endsWith('/anim') ||
    rel.includes('/animation/') ||
    rel.includes('/animations/') ||
    rel.includes('/motion/') ||
    rel.includes('/anims/') ||
    rel.includes('_ani.') ||
    rel.includes('_anipack.')
  const isModelHint = rel.includes('/sk/') || rel.includes('_sk') || rel.includes('skeleton') || rel.includes('/mesh/')

  if (!mf) {
    if (isAnimHint) return true
    if (isModelHint) return false
    return null
  }

  const k = cacheRelKeyForFbxRel(browserState.cacheScopeRel, file.rel)
  const entry: any = (mf as any)[k]
  const clips: any[] = entry && Array.isArray(entry.clips) ? entry.clips : []
  const playableClipCount = Math.max(0, Math.floor(Number((entry as any)?.playableClipCount ?? NaN)))
  if (Number.isFinite(playableClipCount)) {
    if (playableClipCount > 0) return true
    return false
  }
  if (!clips.length) {
    return false
  }
  const hasActualAnim = clips.some((c) => isPlayableMotionClip(c))
  return hasActualAnim
}

function syncFbxKindFilterUi() {
  const setActive = (b: HTMLButtonElement, on: boolean) => {
    b.className = on ? 'chip active' : 'chip'
  }
  setActive(fileModelOnlyBtn, fbxKindFilter === 'model')
  setActive(fileAnimOnlyBtn, fbxKindFilter === 'anim')
}

function setRoleTypeFilter(roleTag: string | null) {
  for (const tag of Array.from(activeTagFilters)) {
    if (ROLE_TAG_SET.has(tag)) activeTagFilters.delete(tag)
  }
  if (roleTag) activeTagFilters.add(roleTag)
}

function renderThumbRolePreview(t: ThumbEntry | null) {
  thumbRolePills.replaceChildren()
  thumbSameRoleBtn.disabled = true
  thumbSameRoleBtn.classList.remove('toggled')
  if (!t) return
  const roleTags = extractRoleTags(getEffectiveTagsForThumb(t).all)
  if (!roleTags.length) return
  for (const tag of roleTags) {
    thumbRolePills.append(el('span', 'thumbRolePill', tag))
  }
  const primaryRole = pickPrimaryRoleTag(roleTags)
  if (!primaryRole) return
  thumbSameRoleBtn.disabled = false
  thumbSameRoleBtn.classList.toggle('toggled', activeTagFilters.has(primaryRole))
}

function fileUrlFromPath(p: string) {
  const s = p.replaceAll('\\', '/')
  return 'file:///' + encodeURI(s)
}

async function setThumbPreviewSrc(pngPath: string | null) {
  if (thumbPreviewBlobUrl) {
    try {
      URL.revokeObjectURL(thumbPreviewBlobUrl)
    } catch {}
    thumbPreviewBlobUrl = null
  }
  if (!pngPath) {
    thumbPreviewImg.src = ''
    return
  }
  const proto = (globalThis.location?.protocol ?? '').toLowerCase()
  if ((proto === 'http:' || proto === 'https:') && api) {
    const buf = await api.readFile(pngPath)
    if (buf && buf.byteLength > 0) {
      const blob = new Blob([buf], { type: 'image/png' })
      const url = URL.createObjectURL(blob)
      thumbPreviewBlobUrl = url
      thumbPreviewImg.src = url
      return
    }
  }
  thumbPreviewImg.src = fileUrlFromPath(pngPath)
}

function thumbKeyForFile(file: FileEntry) {
  const rel = normalizeRel(file.rel)
  return thumbKey(dirOfRel(rel), baseName(rel).replace(/\.fbx$/i, ''))
}

function thumbEntriesForFile(file: FileEntry) {
  const rel = normalizeRel(file.rel)
  const dirRel = normalizeRel(dirOfRel(rel))
  const base = baseName(rel).replace(/\.fbx$/i, '').toLowerCase()
  const dupRe = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:_\\d+)?$`, 'i')
  return browserState.allThumbs.filter((t) => normalizeRel(t.dirRel) === dirRel && dupRe.test(String(t.base || '').toLowerCase()))
}

async function captureViewportShotForFile(filePath: string, persistIndex = true, showStatus = true) {
  if (!api) return
  if (!filePath) {
    if (showStatus) setStatus('未选择 FBX')
    return { ok: false, changed: false }
  }
  try {
    overlayTop.style.visibility = 'hidden'
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
    const rect = viewport.getBoundingClientRect()
    const out = await api.screenshotViewport(
      { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      filePath
    )
    if (!out) {
      if (showStatus) setStatus('截图失败')
      return { ok: false, changed: false }
    } else {
      let changed = false
      if (rootDir) {
        const rootNorm = rootDir.replaceAll('/', '\\').replace(/\\+$/, '') + '\\'
        const outNorm = String(out).replaceAll('/', '\\')
        if (outNorm.toLowerCase().startsWith(rootNorm.toLowerCase())) {
          const rel = normalizeRel(outNorm.slice(rootNorm.length))
          if (rel) {
            const base = baseName(rel).replace(/\.png$/i, '')
            const dirRel = stripThumbsDir(dirOfRel(rel))
            const key = thumbKey(dirRel, base)
            const exists = allThumbs.some((t) => t.rel.toLowerCase() === rel.toLowerCase())
            if (!exists) {
              allThumbs.unshift({ pngPath: outNorm, rel, base, dirRel, key })
              thumbKeySet.add(key)
              thumbsLoaded = true
              changed = true
              if (getViewMode() === 'thumb') {
                renderDirTree()
                renderMainList(true)
              }
              if (persistIndex) await saveIndexPartial(false)
            }
          }
        }
      }
      if (showStatus) setStatus('已截图到 _thumbs')
      return { ok: true, changed }
    }
  } catch {
    if (showStatus) setStatus('截图失败')
    return { ok: false, changed: false }
  } finally {
    overlayTop.style.visibility = ''
    if (showStatus) {
      setTimeout(() => {
        if (overlayStatus.textContent?.startsWith('已截图') || overlayStatus.textContent === '截图失败') setStatus('')
      }, 1500)
    }
  }
}

async function takeViewportShot() {
  if (!selectedFilePath) {
    setStatus('未选择 FBX')
    return
  }
  await captureViewportShotForFile(selectedFilePath, true, true)
}

async function batchCaptureVisibleThumbs() {
  if (!api || !browserState.rootDir) {
    flashStatus('请先打开动作库', 1200)
    return
  }
  await ensureFbxLoaded()
  const currentVisible = browserState.allFiles.filter(fileMatchesFilters)
  if (!currentVisible.length) {
    flashStatus('当前筛选结果没有 FBX', 1200)
    return
  }
  const targets = currentVisible.filter((file) => !browserState.thumbKeySet.has(thumbKeyForFile(file)))
  if (!targets.length) {
    flashStatus('当前筛选结果已经都有图了', 1200)
    return
  }
  const prevMode = getViewMode()
  if (prevMode !== 'fbx') setViewMode('fbx')
  let okCount = 0
  let failCount = 0
  let changed = false
  setStatus(`批量截图 0/${targets.length}`)
  try {
    for (let i = 0; i < targets.length; i++) {
      const file = targets[i]!
      setStatus(`批量截图 ${i + 1}/${targets.length}`)
      await selectFile(file)
      if (selectionState.loadedFilePath?.toLowerCase() !== file.path.toLowerCase()) {
        failCount++
        continue
      }
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
      const res = await captureViewportShotForFile(file.path, false, false)
      if (res?.ok) {
        okCount++
        changed = changed || Boolean(res.changed)
      } else {
        failCount++
      }
    }
    if (changed) await saveIndexPartial(true)
    renderDirTree()
    renderMainList(true)
    if (prevMode === 'thumb') setViewMode('thumb')
    flashStatus(`批量截图完成: 新增${okCount} 失败${failCount}`, 1800)
  } catch {
    if (prevMode === 'thumb') setViewMode('thumb')
    setStatus('批量截图失败')
    return
  }
  window.setTimeout(() => {
    if (overlayStatus.textContent?.startsWith('批量截图')) setStatus('')
  }, 1800)
}

async function clearThumbsForVisibleFiles() {
  if (!api || !browserState.rootDir) {
    flashStatus('请先打开动作库', 1200)
    return
  }
  await ensureFbxLoaded()
  await ensureThumbsLoaded()
  const currentVisible = browserState.allFiles.filter(fileMatchesFilters)
  if (!currentVisible.length) {
    flashStatus('当前筛选结果没有 FBX', 1200)
    return
  }
  const targets = currentVisible.flatMap((file) => thumbEntriesForFile(file))
  const byRel = new Map<string, ThumbEntry>()
  for (const t of targets) byRel.set(normalizeRel(t.rel).toLowerCase(), t)
  const uniqueTargets = Array.from(byRel.values())
  if (!uniqueTargets.length) {
    flashStatus('当前筛选结果没有可清空的缩略图', 1200)
    return
  }
  let okCount = 0
  let failCount = 0
  setStatus(`清空缩略图 0/${uniqueTargets.length}`)
  for (let i = 0; i < uniqueTargets.length; i++) {
    const t = uniqueTargets[i]!
    setStatus(`清空缩略图 ${i + 1}/${uniqueTargets.length}`)
    const deleted = t.pngPath ? await api.fileDelete(t.pngPath) : false
    if (!deleted) {
      failCount++
      continue
    }
    okCount++
    removeThumbEntryAndState(t)
  }
  await saveIndexPartial(true)
  normalizeSelectedDirForCurrentMode()
  renderDirTree()
  renderMainList(true)
  setStatus('')
  flashStatus(`清空缩略图完成: 删除${okCount} 失败${failCount}`, 1800)
}

async function ensureIndexLoaded() {
  if (!api) return
  const idxDir = browserState.cacheRootDir ?? browserState.rootDir
  if (!idxDir) return
  if (browserState.indexLoaded) return
  browserState.indexLoaded = true
  browserState.indexDoc = await loadIndex(api, idxDir)
  thumbHashDb = typeof (browserState.indexDoc as any)?.thumbHash === 'object' && (browserState.indexDoc as any).thumbHash ? (browserState.indexDoc as any).thumbHash : {}
  rebuildDirCacheCounts()
  browserState.thumbKeySet = new Set<string>()
  const cached = Array.isArray(browserState.indexDoc?.thumbs?.files) ? browserState.indexDoc.thumbs.files : null
  if (cached && cached.length) {
    for (const rel of cached) {
      const r = normalizeRel(String(rel ?? ''))
      if (!r.toLowerCase().endsWith('.png')) continue
      const base = baseName(r).replace(/\.png$/i, '')
      const dirRel = stripThumbsDir(dirOfRel(r))
      browserState.thumbKeySet.add(thumbKey(dirRel, base))
    }
  }
}

async function saveIndexPartial(forceCreate = false) {
  if (!api) return false
  const idxDir = browserState.cacheRootDir ?? browserState.rootDir
  if (!idxDir) return false
  const next = await saveIndexPartialSvc({
    api,
    idxDir,
    indexDoc: browserState.indexDoc,
    fbxLoaded: browserState.fbxLoaded,
    thumbsLoaded: browserState.thumbsLoaded,
    allFiles: browserState.allFiles,
    allThumbs: browserState.allThumbs,
    forceCreate
  })
  if (!next) return false
  browserState.indexDoc = next
  return true
}

async function ensureThumbsLoaded(forceRescan = false) {
  if (!api) return
  if (!browserState.rootDir) return
  if (browserState.thumbsLoaded && !forceRescan) return
  await ensureIndexLoaded()
  const sameRoot = !browserState.cacheRootDir || browserState.cacheRootDir.toLowerCase() === browserState.rootDir.toLowerCase()
  const cached = !forceRescan && sameRoot && Array.isArray(browserState.indexDoc?.thumbs?.files) ? browserState.indexDoc.thumbs.files : null
  if (cached && cached.length) {
    browserState.allThumbs = buildAllThumbsFromIndex(browserState.rootDir, cached)
    browserState.thumbKeySet = new Set(browserState.allThumbs.map((t) => t.key))
    browserState.thumbsLoaded = true
    return
  }
  const thumbs = await api.scanThumbs(browserState.rootDir)
  const rels = (Array.isArray(thumbs) ? thumbs : []).map((t) => normalizeRel(String((t as any).rel ?? ''))).filter(Boolean)
  browserState.allThumbs = buildAllThumbsFromIndex(browserState.rootDir, rels)
  browserState.thumbKeySet = new Set(browserState.allThumbs.map((t) => t.key))
  browserState.thumbsLoaded = true
  if (!forceRescan) scheduleIndexSave()
}

async function rescanThumbsAndOverwriteIndex() {
  if (!api) return
  if (!browserState.rootDir) return
  setStatus('重新扫描缩略图…')
  try {
    const thumbs = await api.scanThumbs(browserState.rootDir)
    const rels = (Array.isArray(thumbs) ? thumbs : []).map((t) => normalizeRel(String((t as any).rel ?? ''))).filter(Boolean)
    browserState.allThumbs = buildAllThumbsFromIndex(browserState.rootDir, rels)
    browserState.thumbKeySet = new Set(browserState.allThumbs.map((t) => t.key))
    browserState.thumbsLoaded = true
    thumbSimilarKeys = null
    await saveIndexPartial(true)
    renderDirTree()
    renderMainList(true)
    flashStatus('缩略图已重扫', 900)
  } catch {
    setStatus('缩略图重扫失败')
  } finally {
    setTimeout(() => {
      if (overlayStatus.textContent?.startsWith('重新扫描缩略图')) setStatus('')
    }, 1200)
  }
}

async function ensureFbxLoaded(forceRescan = false) {
  if (!api) return
  if (!browserState.rootDir) return
  if (browserState.fbxLoaded && !forceRescan) return
  await ensureIndexLoaded()
  const sameRoot = !browserState.cacheRootDir || browserState.cacheRootDir.toLowerCase() === browserState.rootDir.toLowerCase()
  const cached = !forceRescan && sameRoot && Array.isArray(browserState.indexDoc?.fbx?.files) ? browserState.indexDoc.fbx.files : null
  if (cached && cached.length) {
    browserState.allFiles = buildAllFilesFromIndex(browserState.rootDir, cached)
    browserState.fbxLoaded = true
    return
  }
  const derived = !forceRescan ? deriveFbxRelsFromIndexDoc(browserState.indexDoc, browserState.cacheScopeRel) : []
  if (derived.length) {
    browserState.allFiles = buildAllFilesFromIndex(browserState.rootDir, derived)
    browserState.fbxLoaded = true
    scheduleIndexSave()
    return
  }
  const files = await api.scanFbx(browserState.rootDir)
  const rels = (Array.isArray(files) ? files : []).map((f) => normalizeRel(String((f as any).rel ?? ''))).filter(Boolean)
  browserState.allFiles = buildAllFilesFromIndex(browserState.rootDir, rels)
  browserState.fbxLoaded = true
  if (!forceRescan) scheduleIndexSave()
}

async function ensureDataForMode() {
  if (!browserState.rootDir) {
    renderDirTree()
    renderMainList(true)
    return
  }
  if (getViewMode() === 'thumb') {
    setStatus('扫描缩略图…')
    try {
      await ensureThumbsLoaded()
    } finally {
      if (overlayStatus.textContent === '扫描缩略图…') setStatus('')
    }
  } else {
    setStatus('扫描FBX…')
    try {
      await ensureFbxLoaded()
    } finally {
      if (overlayStatus.textContent === '扫描FBX…') setStatus('')
    }
  }
  normalizeSelectedDirForCurrentMode()
  renderDirTree()
  renderMainList(true)
  renderTagEditor()
  renderTakeList()
}

function upsertSortedFileEntry(file: FileEntry) {
  const idx = browserState.allFiles.findIndex((x) => x.rel.toLowerCase() === file.rel.toLowerCase())
  if (idx >= 0) browserState.allFiles[idx] = file
  else browserState.allFiles.push(file)
  browserState.allFiles.sort((a, b) => a.rel.localeCompare(b.rel))
}

function upsertSortedThumbEntry(thumb: ThumbEntry) {
  const idx = browserState.allThumbs.findIndex((x) => x.rel.toLowerCase() === thumb.rel.toLowerCase())
  if (idx >= 0) browserState.allThumbs[idx] = thumb
  else browserState.allThumbs.push(thumb)
  browserState.allThumbs.sort((a, b) => a.rel.localeCompare(b.rel))
}

function removeFileEntryByRel(rel: string) {
  const relLower = rel.toLowerCase()
  const idx = browserState.allFiles.findIndex((x) => x.rel.toLowerCase() === relLower)
  if (idx < 0) return null
  const [removed] = browserState.allFiles.splice(idx, 1)
  return removed ?? null
}

function removeThumbEntryByRel(rel: string) {
  const relLower = rel.toLowerCase()
  const idx = browserState.allThumbs.findIndex((x) => x.rel.toLowerCase() === relLower)
  if (idx < 0) return null
  const [removed] = browserState.allThumbs.splice(idx, 1)
  return removed ?? null
}

function clearSelectedThumbPreview() {
  selectionState.selectedThumbKey = null
  selectionState.selectedThumbPath = null
  selectionState.selectedThumbBase = null
  selectionState.selectedThumbDirRel = null
  thumbPreviewImg.src = ''
  thumbPreviewTitle.textContent = ''
  thumbPreviewSub.textContent = ''
  renderThumbRolePreview(null)
}

function removeThumbEntryAndState(t: ThumbEntry) {
  removeThumbEntryByRel(t.rel)
  browserState.thumbKeySet.delete(t.key)
  const relKey = normalizeRel(t.rel).toLowerCase()
  delete thumbHashDb[relKey]
  if (browserState.indexDoc && typeof browserState.indexDoc === 'object') {
    if (browserState.indexDoc.thumbHash && typeof browserState.indexDoc.thumbHash === 'object') {
      delete browserState.indexDoc.thumbHash[relKey]
    }
  }
  if (thumbSimilarKeys) {
    thumbSimilarKeys.delete(t.key)
    if (thumbSimilarKeys.size === 0) {
      thumbSimilarKeys = null
      thumbClearSimilarBtn.style.display = 'none'
    }
  }
  if (selectionState.selectedThumbKey === t.key) clearSelectedThumbPreview()
}

async function buildLibraryIndexOnly() {
  if (!api) return
  if (!browserState.rootDir) return
  if (libraryRefreshBusy) return
  libraryRefreshBusy = true
  setStatus('刷新清单: 扫描FBX/缩略图…')
  try {
    await ensureIndexLoaded()
    browserState.thumbsLoaded = false
    browserState.fbxLoaded = false
    browserState.allFiles = []
    browserState.allThumbs = []
    browserState.visibleCache = []
    browserState.thumbVisibleCache = []
    browserState.thumbKeySet = new Set<string>()

    await ensureFbxLoaded(true)
    await ensureThumbsLoaded(true)
    await saveIndexPartial(true)
    rebuildDirCacheCounts()
    renderDirTree()
    renderMainList(true)
    flashStatus('动作库清单已更新', 900)
  } catch {
    setStatus('刷新清单失败')
  } finally {
    libraryRefreshBusy = false
    setTimeout(() => {
      if (overlayStatus.textContent?.startsWith('刷新清单')) setStatus('')
    }, 1500)
  }
}

async function buildMotionFeatureIndexOnly() {
  if (!api) return
  if (!browserState.rootDir) return
  cancelMotionWarmup()
  setStatus('动作特征: 准备…')
  try {
    await ensureIndexLoaded()
    await ensureFbxLoaded()
    if (!browserState.indexDoc || typeof browserState.indexDoc !== 'object') browserState.indexDoc = { version: 1 }
    if (!browserState.indexDoc.motionFeatures || typeof browserState.indexDoc.motionFeatures !== 'object') {
      browserState.indexDoc.motionFeatures = {}
    }

    const keepRelKeys = new Set<string>()
    const total = browserState.allFiles.length
    let built = 0
    let failed = 0
    let firstFailed = ''
    for (let i = 0; i < total; i++) {
      const file = browserState.allFiles[i]!
      const relKey = cacheRelKeyForFbxRel(browserState.cacheScopeRel, file.rel)
      keepRelKeys.add(relKey)
      setStatus(`动作特征: ${i + 1}/${total} ${baseName(file.rel)}`)
      try {
        const entry = await resolveMotionFeatureEntry({
          file,
          api,
          viewer,
          rootDir: browserState.rootDir,
          cacheRootDir: browserState.cacheRootDir,
          cacheScopeRel: browserState.cacheScopeRel,
          indexDoc: browserState.indexDoc,
          setIndexDoc: (next) => {
            browserState.indexDoc = next
          },
          saveIndexPartial,
          persist: false
        })
        if (entry?.clips.length) built++
      } catch (e) {
        failed++
        if (!firstFailed) {
          const msg = e instanceof Error ? e.message : String(e ?? '')
          firstFailed = `${baseName(file.rel)}${msg ? `: ${msg.replace(/\s+/g, ' ').slice(0, 120)}` : ''}`
        }
      }
      if (i % 2 === 0) await new Promise<void>((r) => setTimeout(() => r(), 0))
    }

    const motionMap = browserState.indexDoc.motionFeatures as Record<string, unknown>
    for (const key of Object.keys(motionMap)) {
      if (!keepRelKeys.has(key)) delete motionMap[key]
    }

    await saveIndexPartial(true)
    motionWarmupCursor = Math.min(Math.max(0, total), 200)
    flashStatus(failed ? `动作特征已更新: ${built}/${total} 失败${failed}` : `动作特征已更新: ${built}/${total}`, 1600)
    if (failed) setStatus(`动作特征跳过 ${failed} 个文件，首个: ${firstFailed || '未知'}`)
  } catch {
    setStatus('动作特征构建失败')
  } finally {
    setTimeout(() => {
      if (overlayStatus.textContent?.startsWith('动作特征:')) setStatus('')
    }, 1500)
    scheduleMotionWarmup(1800)
  }
}

async function buildLibraryGlbCacheOnly() {
  return buildGlbCacheForFiles(() => browserState.allFiles, 'GLB缓存')
}

async function buildCurrentDirGlbCacheOnly() {
  const selected = getSelectedDir()
  const dir = selected ? normalizeRel(selected) : ''
  if (!dir) {
    flashStatus('请先在左侧选择一个目录后再预热', 1400)
    return
  }
  const prefix = dir.toLowerCase()
  return buildGlbCacheForFiles(
    () => browserState.allFiles.filter((f) => (f.dirRel || '').toLowerCase() === prefix || (f.dirRel || '').toLowerCase().startsWith(prefix + '/')),
    `GLB缓存(${dir})`
  )
}

async function buildGlbCacheForFiles(getFiles: () => FileEntry[], title: string) {
  if (!api) return
  if (!browserState.rootDir) return
  const token = ++glbBatchToken
  setStatus(`${title}: 准备…`)
  try {
    await ensureIndexLoaded()
    await ensureFbxLoaded()

    const files = getFiles()
    if (!files.length) {
      flashStatus('当前范围没有可预热的文件', 1200)
      setStatus('')
      return
    }

    if (!browserState.indexDoc || typeof browserState.indexDoc !== 'object') browserState.indexDoc = { version: 1 }
    if (!browserState.indexDoc.glbCache || typeof browserState.indexDoc.glbCache !== 'object') browserState.indexDoc.glbCache = {}

    const total = files.length
    const yieldEvery = total > 800 ? 1 : 2
    for (let i = 0; i < total; i++) {
      if (token !== glbBatchToken) return
      const f = files[i]!
      const st = await api.fileStat(f.path)
      if (!st) continue
      if (Number(st.size) > MAX_FBX_BYTES) continue

      const relKey = cacheRelKeyForFbxRel(browserState.cacheScopeRel, f.rel)
      const ent = browserState.indexDoc.glbCache?.[relKey]
      const { expectedRel, glbRel, glbPath } = resolveGlbCacheInfo({
        rootDir: browserState.rootDir,
        cacheRootDir: browserState.cacheRootDir,
        cacheScopeRel: browserState.cacheScopeRel,
        rel: f.rel,
        entry: ent
      })
      if (!glbPath) continue

      const exists = await api.fileExists(glbPath)
      const relMatchesExpected = glbRel === expectedRel
      const upToDate = !!ent && relMatchesExpected && glbCacheEntryMatches(ent, st, glbRel) && exists

      if (!exists || !upToDate) {
        setStatus(`${title}: ${i + 1}/${total} ${baseName(f.rel)}`)
        const buf = await api.readFile(f.path)
        if (!buf) continue
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        try {
          const { root, clips } = await viewer.parseFbx(ab)
          const glb = await viewer.exportGlb(root, clips)
          viewer.disposeModel(root)
          const ok = await api.fileWriteBinary(glbPath, glb)
          if (ok) browserState.indexDoc.glbCache[relKey] = { rel: glbRel, mtimeMs: st.mtimeMs, size: st.size }
        } catch {}
      }

      if (i > 0 && i % 40 === 0) {
        if (token !== glbBatchToken) return
        await saveIndexPartial(true)
      }
      if (i % yieldEvery === 0) await new Promise<void>((r) => setTimeout(() => r(), 0))
    }

    if (token !== glbBatchToken) return
    await saveIndexPartial(true)
    rebuildDirCacheCounts()
    renderDirTree()
    renderMainList(true)
    flashStatus(`${title}已更新`, 900)
  } catch {
    setStatus(`${title}失败`)
  } finally {
    setTimeout(() => {
      if (overlayStatus.textContent?.startsWith(title)) setStatus('')
    }, 1500)
  }
}

async function cleanInvalidCaches() {
  if (!api) return
  if (!browserState.rootDir) return
  cancelMotionWarmup()
  setStatus('清理失效缓存: 准备…')
  try {
    await ensureIndexLoaded()
    await ensureFbxLoaded(true)
    await ensureThumbsLoaded(true)

    if (!browserState.indexDoc || typeof browserState.indexDoc !== 'object') browserState.indexDoc = { version: 1 }
    if (!browserState.indexDoc.glbCache || typeof browserState.indexDoc.glbCache !== 'object') browserState.indexDoc.glbCache = {}
    if (!browserState.indexDoc.motionFeatures || typeof browserState.indexDoc.motionFeatures !== 'object') browserState.indexDoc.motionFeatures = {}
    if (!browserState.indexDoc.thumbHash || typeof browserState.indexDoc.thumbHash !== 'object') browserState.indexDoc.thumbHash = {}

    const fileByRelKey = new Map<string, FileEntry>()
    const fileStatByRelKey = new Map<string, { mtimeMs: number; size: number } | null>()
    const relKeyScopePrefix = browserState.cacheScopeRel ? `${normalizeRel(browserState.cacheScopeRel).toLowerCase()}/` : ''
    const glbScopePrefix = normalizeRel(browserState.cacheScopeRel ? `_fbxtool_cache_glb/${browserState.cacheScopeRel}` : '_fbxtool_cache_glb').toLowerCase()
    const isCurrentScopeRelKey = (relKey: string) => !relKeyScopePrefix || relKey.startsWith(relKeyScopePrefix)
    const isCurrentScopeGlbRel = (rel: string) => {
      const r = normalizeRel(rel).toLowerCase()
      return r === glbScopePrefix || r.startsWith(`${glbScopePrefix}/`)
    }
    for (const file of browserState.allFiles) {
      const relKey = cacheRelKeyForFbxRel(browserState.cacheScopeRel, file.rel)
      fileByRelKey.set(relKey, file)
    }

    const getFileStat = async (relKey: string) => {
      if (fileStatByRelKey.has(relKey)) return fileStatByRelKey.get(relKey) ?? null
      const file = fileByRelKey.get(relKey)
      const st = file ? await api.fileStat(file.path) : null
      fileStatByRelKey.set(relKey, st ?? null)
      return st ?? null
    }

    let removedGlbIndex = 0
    let removedGlbFiles = 0
    let removedMotion = 0
    let removedThumbHash = 0

    const referencedGlbRels = new Set<string>()
    const glbMap = browserState.indexDoc.glbCache as Record<string, { rel?: string; mtimeMs?: number; size?: number }>
    for (const [relKey, ent] of Object.entries(glbMap)) {
      if (!isCurrentScopeRelKey(relKey)) continue
      setStatus(`清理失效缓存: GLB ${removedGlbIndex + removedGlbFiles + 1}`)
      const file = fileByRelKey.get(relKey)
      const deleteRels = new Set<string>()
      let keep = false

      if (file) {
        const st = await getFileStat(relKey)
        const { expectedRel, glbRel, glbPath } = resolveGlbCacheInfo({
          rootDir: browserState.rootDir,
          cacheRootDir: browserState.cacheRootDir,
          cacheScopeRel: browserState.cacheScopeRel,
          rel: file.rel,
          entry: ent
        })
        const exists = !!glbPath && (await api.fileExists(glbPath))
        const relMatchesExpected = normalizeRel(glbRel) === normalizeRel(expectedRel)
        keep = !!st && !!glbPath && relMatchesExpected && glbCacheEntryMatches(ent, st, glbRel) && exists
        if (keep) referencedGlbRels.add(normalizeRel(glbRel).toLowerCase())
        else {
          if (glbRel) deleteRels.add(normalizeRel(glbRel))
          if (expectedRel) deleteRels.add(normalizeRel(expectedRel))
        }
      } else {
        const rel = normalizeRel(String(ent?.rel ?? ''))
        if (rel) deleteRels.add(rel)
      }

      if (!keep) {
        delete glbMap[relKey]
        removedGlbIndex++
        for (const rel of deleteRels) {
          const deleted = await api.cacheDeleteGlbRel(browserState.cacheRootDir ?? browserState.rootDir, rel)
          if (deleted) removedGlbFiles++
        }
      }
    }

    const scannedGlbRels = await api.scanGlbCache(browserState.cacheRootDir ?? browserState.rootDir)
    for (const rel0 of scannedGlbRels) {
      const rel = normalizeRel(rel0)
      if (!rel || !isCurrentScopeGlbRel(rel) || referencedGlbRels.has(rel.toLowerCase())) continue
      const glbRelLower = rel.toLowerCase()
      let keep = false
      const glbPrefix = '_fbxtool_cache_glb/'
      if (glbRelLower.startsWith(glbPrefix) && glbRelLower.endsWith('.glb')) {
        let cacheRel = rel.slice(glbPrefix.length)
        cacheRel = cacheRel.replace(/\.glb$/i, '.fbx')
        const scope = normalizeRel(browserState.cacheScopeRel)
        let fbxRel = cacheRel
        if (scope) {
          const scopePrefix = `${normalizeRel(scope)}/`
          if (fbxRel.toLowerCase().startsWith(scopePrefix.toLowerCase())) fbxRel = fbxRel.slice(scopePrefix.length)
          else fbxRel = ''
        }
        if (fbxRel) {
          const fbxPath = joinFsPath(browserState.rootDir, fbxRel)
          keep = await api.fileExists(fbxPath)
        }
      }
      if (keep) continue
      setStatus(`清理失效缓存: 孤儿GLB ${removedGlbFiles + 1}`)
      const deleted = await api.cacheDeleteGlbRel(browserState.cacheRootDir ?? browserState.rootDir, rel)
      if (deleted) removedGlbFiles++
    }

    const motionMap = browserState.indexDoc.motionFeatures as Record<string, { version?: number; mtimeMs?: number; size?: number }>
    for (const relKey of Object.keys(motionMap)) {
      if (!isCurrentScopeRelKey(relKey)) continue
      const st = await getFileStat(relKey)
      const raw = motionMap[relKey]
      if (!st || Number(raw?.mtimeMs) !== Number(st.mtimeMs) || Number(raw?.size) !== Number(st.size) || !Number.isFinite(Number(raw?.version))) {
        delete motionMap[relKey]
        removedMotion++
      }
    }

    const validThumbRelKeys = new Set(browserState.allThumbs.map((t) => normalizeRel(t.rel).toLowerCase()))
    const thumbHash = browserState.indexDoc.thumbHash as Record<string, string>
    for (const relKey of Object.keys(thumbHash)) {
      const key = normalizeRel(relKey).toLowerCase()
      if (validThumbRelKeys.has(key)) continue
      delete thumbHash[relKey]
      delete thumbHashDb[key]
      removedThumbHash++
    }

    await saveIndexPartial(true)
    rebuildDirCacheCounts()
    renderDirTree()
    renderMainList(true)
    renderTagEditor()
    flashStatus(`失效缓存已清理: GLB文件${removedGlbFiles} 索引${removedGlbIndex + removedMotion + removedThumbHash}`, 2200)
  } catch {
    setStatus('清理失效缓存失败')
    return
  } finally {
    setTimeout(() => {
      if (overlayStatus.textContent?.startsWith('清理失效缓存')) setStatus('')
    }, 1800)
    scheduleMotionWarmup(1800)
  }
}

async function refreshIndexForMode() {
  if (!api) return
  if (!browserState.rootDir) return
  if (getViewMode() === 'thumb') {
    cancelMotionWarmup()
    setStatus('更新缩略图索引…')
    browserState.thumbsLoaded = false
    browserState.allThumbs = []
    browserState.thumbVisibleCache = []
    browserState.indexLoaded = false
    browserState.indexDoc = null
    await ensureThumbsLoaded(true)
    await saveIndexPartial(true)
    renderDirTree()
    renderMainList(true)
    setStatus('缩略图索引已更新')
  } else {
    cancelMotionWarmup()
    setStatus('更新FBX索引…')
    browserState.fbxLoaded = false
    browserState.allFiles = []
    browserState.visibleCache = []
    browserState.indexLoaded = false
    browserState.indexDoc = null
    await ensureFbxLoaded(true)
    await saveIndexPartial(true)
    renderDirTree()
    renderMainList(true)
    scheduleMotionWarmup(1600)
    setStatus('FBX索引已更新')
  }
  setTimeout(() => {
    if (overlayStatus.textContent?.includes('索引已更新')) setStatus('')
  }, 1500)
}

function renderTagFilters() {
  if (!browserState.rootDir) return
  const mode = getViewMode()
  const tags =
    mode === 'thumb'
      ? collectAllTagsForRoot(tagsDb, browserState.rootDir)
      : collectAllTagsForMode(tagsDb, browserState.rootDir, mode)
  renderTagFiltersView({
    host: tagFilterRow,
    tags,
    active: activeTagFilters,
    onToggle: (t) => {
      if (activeTagFilters.has(t)) activeTagFilters.delete(t)
      else activeTagFilters.add(t)
      renderTagFilters()
      renderMainList(true)
    }
  })
  const currentThumb =
    mode === 'thumb' && selectionState.selectedThumbKey
      ? browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey) ?? null
      : null
  renderThumbRolePreview(currentThumb)
}

function renderDirTree(recompute = true) {
  if (!browserState.rootDir) return
  if (recompute || !dirTreeModelCache || !dirTreeCountsCache) {
    const treeFiles = getViewMode() === 'thumb'
      ? browserState.allThumbs.map((t) => ({ rel: (t.dirRel ? `${t.dirRel}/${t.base}.fbx` : `${t.base}.fbx`) }))
      : browserState.allFiles
    dirTreeCountsCache = buildDirCounts(treeFiles)
    dirTreeModelCache = buildDirTree(baseName(browserState.rootDir), treeFiles)
    bumpDirTreeRenderVersion()
  }
  const dirCounts = dirTreeCountsCache ?? new Map<string, number>()
  const tree = dirTreeModelCache ?? buildDirTree(baseName(browserState.rootDir), [])

  expandedDirs.add(tree.fullPath)
  renderDirTreeView({
    host: dirTree,
    tree,
    selectedDir: getSelectedDir(),
    expandedDirs,
    dirCounts,
    dirCacheCounts,
    renderVersion: `${dirTreeRenderVersion}:${getSelectedDir() ?? ''}:${expandedDirs.size}`,
    onClick: (node) => {
      markBrowseInteraction()
      setSelectedDir(node.fullPath)
      if (node.children.length) {
        if (expandedDirs.has(node.fullPath)) expandedDirs.delete(node.fullPath)
        else expandedDirs.add(node.fullPath)
      }
      bumpDirTreeRenderVersion()
      renderDirTree(false)
      renderMainList(true)
    }
  })
}

function tagKeyForRel(rel: string) {
  return normalizeRel(rel)
}

function fileMatchesFilters(file: FileEntry) {
  if (getSelectedDir()) {
    const prefix = normalizeRel(getSelectedDir() || '')
    const dirRel = normalizeRel(file.dirRel)
    if (prefix && !(dirRel === prefix || dirRel.startsWith(`${prefix}/`))) return false
  }
  if (searchTextLower) {
    const hay = file.rel.toLowerCase()
    if (!hay.includes(searchTextLower)) return false
  }
  if (activeTagFilters.size) {
    const tags = getEffectiveTagsForFile(file).all
    for (const t of activeTagFilters) if (!tags.includes(t)) return false
  }
  if (fbxKindFilter !== 'all') {
    const has = predictHasAnimTakes(file)
    if (has == null) return false
    if (fbxKindFilter === 'anim' && has !== true) return false
    if (fbxKindFilter === 'model' && has !== false) return false
  }
  return true
}

function thumbMatchesFilters(t: ThumbEntry) {
  if (getSelectedDir()) {
    const prefix = normalizeRel(getSelectedDir() || '')
    const dirRel = normalizeRel(t.dirRel)
    if (prefix && !(dirRel === prefix || dirRel.startsWith(`${prefix}/`))) return false
  }
  if (thumbSimilarKeys && !thumbSimilarKeys.has(t.key)) return false
  if (searchTextLower) {
    const hay = `${t.base} ${t.dirRel}`.toLowerCase()
    if (!hay.includes(searchTextLower)) return false
  }
  if (activeTagFilters.size) {
    const tags = getEffectiveTagsForThumb(t).all
    for (const tag of activeTagFilters) if (!tags.includes(tag)) return false
  }
  return true
}

function renderMainList(recompute = true) {
  if (getViewMode() === 'thumb') return renderThumbList(recompute)
  return renderFileList(recompute)
}

function renderFileList(recompute = true) {
  if (!browserState.rootDir) return
  if (recompute) {
    browserState.visibleCache = browserState.allFiles.filter(fileMatchesFilters)
    motionWarmupCursor = 0
    bumpFileListRenderVersion()
  }
  const visibleFileByPath = new Map(browserState.visibleCache.map((file) => [file.path, file] as const))
  renderFileListView({
    host: fileList,
    rows: browserState.visibleCache,
    selectedFilePath: selectionState.selectedFilePath,
    renderVersion: `${fileListRenderVersion}:${selectionState.selectedFilePath ?? ''}`,
    getTags: (filePath) => {
      const file = visibleFileByPath.get(filePath) ?? browserState.allFiles.find((x) => x.path === filePath) ?? null
      return getEffectiveTagsForFile(file).all
    },
    hasThumb: (key) => browserState.thumbKeySet.has(key),
    getRelKey: (rel) => cacheRelKeyForFbxRel(browserState.cacheScopeRel, rel),
    hasCache: (relKey) => Boolean(browserState.indexDoc?.glbCache?.[relKey]),
    getCacheError: (relKey) => glbWriteQueue?.getErrors().get(relKey),
    onSelect: (f) => {
      void selectFile(f)
    },
    onContext: (f) => {
      selectFileMeta(f)
      void (async () => {
        await copySelectedPath()
        if (api) await api.shellShowItemInFolder(f.path)
      })()
    }
  })
  if (recompute) scheduleMotionWarmup(1400)
}

function selectThumbMeta(t: ThumbEntry) {
  selectionState.selectedThumbKey = t.key
  selectionState.selectedThumbPath = t.pngPath
  selectionState.selectedThumbBase = t.base
  selectionState.selectedThumbDirRel = t.dirRel
  void setThumbPreviewSrc(t.pngPath || null)
  thumbPreviewTitle.textContent = t.base || ''
  thumbPreviewSub.textContent = t.dirRel || '根目录'
  renderThumbRolePreview(t)
}

function ensureThumbVisible(key: string) {
  const idx = browserState.thumbVisibleCache.findIndex((t) => t.key === key)
  if (idx < 0) return
  const rowH = 48
  const viewH = Math.max(1, fileList.clientHeight)
  const totalH = browserState.thumbVisibleCache.length * rowH
  const maxScroll = Math.max(0, totalH - viewH)
  const top = Math.min(Math.max(0, fileList.scrollTop), maxScroll)
  const rowTop = idx * rowH
  const rowBottom = rowTop + rowH
  let nextTop = top
  if (rowTop < top) nextTop = rowTop
  else if (rowBottom > top + viewH) nextTop = rowBottom - viewH
  nextTop = Math.min(Math.max(0, nextTop), maxScroll)
  if (nextTop !== top) fileList.scrollTop = nextTop
}

async function locateThumbToFbx(t: ThumbEntry) {
  if (!api) return
  if (!browserState.rootDir) return
  const full = await resolveThumbToFbxPath(t)
  if (!full) {
    setStatus('未找到对应 FBX')
    setTimeout(() => {
      if (overlayStatus.textContent === '未找到对应 FBX') setStatus('')
    }, 1500)
    return
  }

  const rel = relFromRoot(browserState.rootDir, full)
  const dir = dirOfRel(rel)
  setViewMode('fbx')
  setSelectedDir(dir)
  renderDirTree()
  renderMainList(true)
  await selectFile({ path: full, rel, dirRel: dir })
}

async function resolveThumbToFbxPath(t: ThumbEntry) {
  if (!api) return null
  if (!browserState.rootDir) return null
  await ensureFbxLoaded()
  const relThumb = normalizeRel(String(t.rel || ''))
  const relFromPng = t.pngPath ? relFromRoot(browserState.rootDir, t.pngPath) : ''
  const fromRel = relThumb.replace(/(^|\/)_thumbs\//i, '$1').replace(/\.png$/i, '')
  const fromPng = normalizeRel(relFromPng).replace(/(^|\/)_thumbs\//i, '$1').replace(/\.png$/i, '')
  const dir = t.dirRel ? t.dirRel : ''
  const base = String(t.base || '').replace(/\.fbx$/i, '')
  const candidates: string[] = []
  const pushCandidate = (rel: string) => {
    const r = normalizeRel(rel)
    if (!r) return
    candidates.push(r)
    const noExt = r.replace(/\.fbx$/i, '')
    candidates.push(`${noExt}.fbx`)
    candidates.push(`${noExt}.FBX`)
    const m = noExt.match(/^(.*)_(\d+)$/)
    if (m && m[1]) {
      candidates.push(`${m[1]}.fbx`)
      candidates.push(`${m[1]}.FBX`)
      if (dir) {
        candidates.push(`${dir}/${m[1]}.fbx`)
        candidates.push(`${dir}/${m[1]}.FBX`)
      }
    }
  }

  if (fromRel) pushCandidate(fromRel)
  if (fromPng) pushCandidate(fromPng)
  pushCandidate(dir ? `${dir}/${base}` : base)

  const seen = new Set<string>()
  const deduped = candidates.filter((rel) => {
    const k = normalizeRel(rel).toLowerCase()
    if (!k || seen.has(k)) return false
    seen.add(k)
    return true
  })

  if (browserState.allFiles.length) {
    const byRel = new Map<string, string>()
    for (const f of browserState.allFiles) {
      byRel.set(normalizeRel(f.rel).toLowerCase(), f.path)
    }
    for (const rel of deduped) {
      const hit = byRel.get(normalizeRel(rel).toLowerCase())
      if (hit) return hit
    }
  }

  for (const rel of deduped) {
    const full = joinFsPath(browserState.rootDir, rel)
    const ok = await api.fileExists(full)
    if (!ok) continue
    return full
  }
  return null
}

function renderThumbList(recompute = true) {
  if (!browserState.rootDir) return
  if (recompute) browserState.thumbVisibleCache = browserState.allThumbs.filter(thumbMatchesFilters)
  const selectedThumb =
    selectionState.selectedThumbKey ? browserState.allThumbs.find((t) => t.key === selectionState.selectedThumbKey) ?? null : null
  if (selectionState.selectedThumbKey && !selectedThumb) clearSelectedThumbPreview()
  if (!selectionState.selectedThumbKey || !browserState.thumbVisibleCache.some((t) => t.key === selectionState.selectedThumbKey)) {
    if (browserState.thumbVisibleCache.length) selectThumbMeta(browserState.thumbVisibleCache[0]!)
    else clearSelectedThumbPreview()
  }

  renderThumbListView({
    host: fileList,
    rows: browserState.thumbVisibleCache,
    selectedThumbKey: selectionState.selectedThumbKey,
    onSelect: (t) => {
      selectThumbMeta(t)
      ensureThumbVisible(t.key)
      renderMainList(false)
      scheduleTagEditorRender()
    },
    onContext: (t) => {
      selectThumbMeta(t)
      if (!api) return
      void (async () => {
        const okCopy = await api.clipboardWriteText(t.pngPath || '')
        const okOpen = t.pngPath ? await api.shellShowItemInFolder(t.pngPath) : false
        setStatus(okCopy && okOpen ? '已复制图片路径并打开目录' : okCopy ? '已复制图片路径' : okOpen ? '已打开图片目录' : '操作失败')
        setTimeout(() => {
          if (overlayStatus.textContent) setStatus('')
        }, 1200)
      })()
      scheduleTagEditorRender()
    },
    onDblClick: (t) => {
      void locateThumbToFbx(t)
    }
  })
}

function ensureFileVisible(filePath: string) {
  const idx = browserState.visibleCache.findIndex((f) => f.path === filePath)
  if (idx < 0) return
  const rowH = 48
  const viewH = Math.max(1, fileList.clientHeight)
  const totalH = browserState.visibleCache.length * rowH
  const maxScroll = Math.max(0, totalH - viewH)
  const top = Math.min(Math.max(0, fileList.scrollTop), maxScroll)
  const rowTop = idx * rowH
  const rowBottom = rowTop + rowH
  let nextTop = top
  if (rowTop < top) nextTop = rowTop
  else if (rowBottom > top + viewH) nextTop = rowBottom - viewH
  nextTop = Math.min(Math.max(0, nextTop), maxScroll)
  if (nextTop !== top) fileList.scrollTop = nextTop
}

function renderTagEditor() {
  const mode = getViewMode()
  const isThumb = mode === 'thumb'
  const selectedPath = isThumb ? selectionState.selectedThumbPath : selectionState.selectedFilePath
  const selected = Boolean(selectedPath && (isThumb || selectionState.selectedRel))
  const thumbEntry = isThumb && selectionState.selectedThumbKey ? browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey) ?? null : null
  const selectedFile =
    !isThumb && selectionState.selectedFilePath && selectionState.selectedRel
      ? { path: selectionState.selectedFilePath, rel: selectionState.selectedRel, dirRel: dirOfRel(selectionState.selectedRel) }
      : null
  const eff = isThumb ? (thumbEntry ? getEffectiveTagsForThumb(thumbEntry) : null) : getEffectiveTagsForFile(selectedFile)
  const tags = selected && selectedPath ? eff.all : []
  const readonlyTags = eff.inherited.length ? new Set(eff.inherited) : undefined
  const motionRelKey = selectedFile ? cacheRelKeyForFbxRel(browserState.cacheScopeRel, selectedFile.rel) : ''
  const liveMotionFeature =
    !isThumb && playbackState.currentClips.length
      ? extractMotionFeatureEntryFromClips({
          clips: playbackState.currentClips,
          mtimeMs: 0,
          size: 0
        }).clips[playbackState.currentClipIndex] ?? null
      : null
  const motionFeature =
    !isThumb && motionRelKey
      ? (browserState.indexDoc?.motionFeatures?.[motionRelKey]?.clips?.[playbackState.currentClipIndex] ??
        browserState.indexDoc?.motionFeatures?.[motionRelKey]?.clips?.[0] ??
        liveMotionFeature)
      : liveMotionFeature
  const suggestedTags = !isThumb
    ? buildAutoTagSuggestions({
        file: selectedFile,
        clips: playbackState.currentClips,
        currentClipIndex: playbackState.currentClipIndex,
        feature: motionFeature,
        existing: tags
      })
    : []
  const addTag = async (t: string) => {
    if (!selectedPath) return
    if (!api) return
    const cur = getTagsByAbsPath(selectedPath)
    const saved = normalizeTagList(await api.tagsSetForFile(selectedPath, [...cur, t]))
    tagsDb[selectedPath] = saved
    tagsDbLower.set(tagDbKeyAbs(selectedPath), saved)
    rebuildRoleTagsByScope()
    clearEffectiveTagCaches()
    renderTagFilters()
    renderMainList(true)
    renderTagEditor()
  }

  tagAddBtn.disabled = !selected
  tagAddBtn.onclick = () => {
    const v = tagInput.value.trim()
    if (!v) return
    void addTag(v)
  }

  renderTagEditorView({
    pillsHost: tagPills,
    input: tagInput,
    selected,
    tags,
    suggestedTags,
    readonlyTags,
    placeholder: isThumb ? '给当前图片添加标签（回车）' : '给当前文件添加标签（回车）',
    emptyUnselectedText: isThumb ? '选择一个 PNG 后可编辑标签' : '选择一个 FBX 后可编辑标签',
    emptySelectedText: isThumb ? '当前图片暂无标签' : '当前文件暂无标签',
    onEnterEmpty: () => {
      if (!isThumb) return
      if (!selectionState.selectedThumbKey) return
      const t = browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey)
      if (!t) return
      void locateThumbToFbx(t)
    },
    onRemove: async (t) => {
      if (!selectedPath) return
      if (!api) return
      if (readonlyTags?.has(t)) {
        flashStatus('该标签为继承标签，请在源文件修改', 1200)
        return
      }
      const cur = getTagsByAbsPath(selectedPath)
      const next = cur.filter((x) => x !== t)
      const saved = normalizeTagList(await api.tagsSetForFile(selectedPath, next))
      tagsDb[selectedPath] = saved
      tagsDbLower.set(tagDbKeyAbs(selectedPath), saved)
      rebuildRoleTagsByScope()
      clearEffectiveTagCaches()
      renderTagFilters()
      renderMainList(true)
      renderTagEditor()
      if (thumbEntry) renderThumbRolePreview(thumbEntry)
    },
    onAdd: addTag
  })
}

function renderTakeList() {
  const mode = takeFilterSelect.value || 'all'
  const selectedRel = selectionState.selectedRel ?? ''
  const signature = selectionState.selectedFilePath
    ? `${selectionState.selectedFilePath}|${selectedRel}|${mode}|${playbackState.currentClips.map((clip, index) => `${index}:${clip.name ?? ''}:${Number(clip.duration || 0).toFixed(3)}`).join('|')}`
    : 'empty'
  if (signature === takeListSignature) {
    updateTakeListSelection()
    return
  }
  takeListSignature = signature
  takeList.replaceChildren()
  if (!selectionState.selectedFilePath) {
    takeList.append(el('div', 'empty', '选择一个 FBX 后可查看动画列表'))
    return
  }
  if (!playbackState.currentClips.length) {
    takeList.append(el('div', 'empty', '当前文件没有可切换的动画'))
    return
  }
  const baseNameTokens = selectedRel ? baseName(selectedRel).replace(/\.fbx$/i, '').toLowerCase() : ''
  const frag = document.createDocumentFragment()

  const classify = (name: string) => {
    const s = (name + ' ' + baseNameTokens).toLowerCase()
    const has = (w: string) => s.includes(w)
    const locomotion = has('walk') || has('run') || has('jog') || has('strafe') || has('turn') || has('trun') || has('move')
    const combat = has('attack') || has('atk') || has('skill') || has('cast') || has('spell') || has('combo') || has('shoot')
    const hit = has('hit') || has('hurt') || has('dmg') || has('damage') || has('stun') || has('knock') || has('down') || has('fall')
    const idle = has('idle') || has('breath') || has('stand') || has('wait')
    if (locomotion) return 'locomotion'
    if (combat) return 'combat'
    if (hit) return 'hit'
    if (idle) return 'idle'
    return 'other'
  }

  playbackState.currentClips.forEach((clip, index) => {
    const clipName = clip.name?.trim() ? clip.name : `动画 ${index + 1}`
    const cls = classify(clipName)
    if (mode !== 'all' && cls !== mode) return
    const row = el('div', index === playbackState.currentClipIndex ? 'takeRow active' : 'takeRow')
    ;(row as HTMLDivElement).tabIndex = 0
    ;(row as HTMLDivElement).dataset.clipIndex = String(index)
    const name = el('div', 'takeName', clipName)
    const fps = Number(fpsSelect.value) || 30
    const dur = Number(clip.duration || 0)
    const frames = Math.max(1, Math.floor(Math.max(0, dur) * fps) + 1)
    const meta = el('div', 'takeMeta', `时长 ${dur.toFixed(2)}s · ${frames}帧`)
    row.append(name, meta)
    row.onclick = () => selectClip(index)
    frag.append(row)
  })
  takeList.append(frag)
}

function scheduleTakeListRender(force = false) {
  if (force) takeListSignature = ''
  if (takeListRenderRaf != null) cancelAnimationFrame(takeListRenderRaf)
  takeListRenderRaf = requestAnimationFrame(() => {
    takeListRenderRaf = null
    renderTakeList()
  })
}

function updateTakeListSelection() {
  const rows = takeList.querySelectorAll<HTMLDivElement>('.takeRow')
  rows.forEach((row) => {
    row.classList.toggle('active', Number(row.dataset.clipIndex) === playbackState.currentClipIndex)
  })
}

function selectClip(index: number) {
  if (!playbackState.currentClips.length) return
  const next = Math.max(0, Math.min(playbackState.currentClips.length - 1, index))
  playbackState.currentClipIndex = next
  clipSelect.value = String(next)
  viewer.setClip(next)
  if (selectionState.selectedFilePath) playbackState.fileClipIndexMem.set(selectionState.selectedFilePath, next)
  playBtn.textContent = viewer.isPlaying() ? '暂停' : '播放'
  updateTakeListSelection()
}

function selectClipByDelta(delta: number) {
  if (!playbackState.currentClips.length) return
  const next = Math.max(0, Math.min(playbackState.currentClips.length - 1, playbackState.currentClipIndex + delta))
  if (next === playbackState.currentClipIndex) return
  selectClip(next)
}

async function resetLayout() {
  if (uiState.viewerOnly) await setViewerOnly(false)
  setCssPxVar('--sidebarW', DEFAULT_SIDEBAR_W)
  setCssPxVar('--dirW', DEFAULT_DIR_W)
  applyTakeDockCollapsed(true)
  viewer.resize()
  if (api) {
    void api.configSet('ui.sidebarW', DEFAULT_SIDEBAR_W)
    void api.configSet('ui.dirW', DEFAULT_DIR_W)
  }
  flashStatus('已恢复默认布局', 1200)
}

layoutResetBtn.onclick = () => {
  void resetLayout()
}

async function selectFile(file: FileEntry) {
  if (!browserState.rootDir) return
  markBrowseInteraction()
  const token = prefetcher ? prefetcher.bumpToken() : 0
  prefetcher?.cancelScheduled()
  scaleIdx = 0
  applyModelScale()
  selectionState.selectedFilePath = file.path
  selectionState.selectedRel = file.rel
  if (getViewMode() === 'fbx') ensureFileVisible(file.path)
  if (getViewMode() === 'fbx') updateFileListSelection(fileList, file.path)
  else renderMainList(false)
  scheduleTagEditorRender()
  scheduleLoadedMetaUpdate()

  setFileLabel(file.rel)
  setStatus('加载中…')
  await loadSelectedFile({
    file,
    token,
    api,
    viewer,
    modelCache,
    cacheKey,
    rootDir: browserState.rootDir,
    cacheRootDir: browserState.cacheRootDir,
    cacheScopeRel: browserState.cacheScopeRel,
    maxFbxBytes: MAX_FBX_BYTES,
    autoGlbCacheBytes: AUTO_GLB_CACHE_BYTES,
    prefetchEnabled,
    ensureIndexLoaded,
    getIndexDoc: () => browserState.indexDoc,
    setIndexDoc: (next) => {
      browserState.indexDoc = next
    },
    saveIndexPartial,
    rebuildDirCacheCounts,
    refreshClipSelect,
    onLoaded: (loadedFile) => {
      selectionState.loadedFilePath = loadedFile.path
      selectionState.loadedRel = loadedFile.rel
      scheduleLoadedMetaUpdate()
      scheduleTagEditorRender()
    },
    isCurrentSelection: () => selectionState.selectedFilePath === file.path,
    setStatus,
    flashStatus,
    schedulePrefetch: (nextToken) => {
      if (!canRunPrefetch()) return
      prefetcher?.scheduleAround(nextToken)
    },
    enqueueGlbWrite: (nextFile, st, nextToken) => glbWriteQueue?.enqueue(nextFile, st, nextToken),
    cacheMotionFeatures: async (file, st, clips) => {
      await cacheMotionFeatureEntryForFile(file, clips, st, false)
      scheduleIndexSave()
    }
  })
}

function selectFileMeta(file: FileEntry) {
  markBrowseInteraction()
  selectionState.selectedFilePath = file.path
  selectionState.selectedRel = file.rel
  setFileLabel(file.rel)
  scheduleLoadedMetaUpdate()
  if (getViewMode() === 'fbx') ensureFileVisible(file.path)
  if (getViewMode() === 'fbx') updateFileListSelection(fileList, file.path)
  else renderMainList(false)
  scheduleTagEditorRender()
}

function dirPathFromFilePath(p: string) {
  const a = p.lastIndexOf('/')
  const b = p.lastIndexOf('\\')
  const i = Math.max(a, b)
  if (i < 0) return ''
  const sep = b >= a ? '\\' : '/'
  const dir = p.slice(0, i + 1)
  return dir.endsWith(sep) ? dir : dir + sep
}

async function copySelectedPath() {
  if (!selectionState.selectedFilePath) return
  if (!api) return
  const prev = overlayStatus.textContent ?? ''
  const dir = dirPathFromFilePath(selectionState.selectedFilePath)
  const ok = await api.clipboardWriteText(dir || selectionState.selectedFilePath)
  const msg = ok ? '已复制路径' : '复制失败'
  setStatus(msg)
  window.setTimeout(() => {
    if (overlayStatus.textContent === msg) setStatus(prev)
  }, 1200)
}

function refreshClipSelect(clips: any[]) {
  playbackState.currentClips = Array.isArray(clips) ? clips.slice() : []
  const nextClipSignature = playbackState.currentClips
    .map((clip: any, index: number) => `${index}:${clip?.name?.trim?.() ? clip.name.trim() : `动画 ${index + 1}`}`)
    .join('|')
  const clipOptionsNeedRebuild = clipSelectSignature !== nextClipSignature || clipSelect.options.length !== playbackState.currentClips.length
  clipSelectSignature = nextClipSignature
  if (!clips || clips.length === 0) {
    playbackState.currentClipIndex = 0
    if (clipSelect.options.length !== 1 || clipSelect.options[0]?.text !== '无动画') {
      const opt = el('option', '', '无动画') as HTMLOptionElement
      opt.value = '0'
      clipSelect.replaceChildren(opt)
    }
    clipSelect.disabled = true
    playBtn.disabled = true
    stepBackBtn.disabled = true
    stepFwdBtn.disabled = true
    timeline.disabled = true
    frameLabel.textContent = '帧: -/-'
    playBtn.textContent = '播放'
    scheduleTakeListRender(true)
    applyTakeDockCollapsed(true)
    return
  }
  applyTakeDockCollapsed(false)
  if (clipOptionsNeedRebuild) {
    clipSelect.replaceChildren()
    clips.forEach((c: any, i: number) => {
      const opt = el('option', '', c.name?.trim() ? c.name : `动画 ${i + 1}`) as HTMLOptionElement
      opt.value = String(i)
      clipSelect.append(opt)
    })
  } else {
    clips.forEach((c: any, i: number) => {
      const label = c.name?.trim() ? c.name : `动画 ${i + 1}`
      const opt = clipSelect.options[i]
      if (!opt) return
      if (opt.text !== label) opt.text = label
      if (opt.value !== String(i)) opt.value = String(i)
    })
  }
  clipSelect.disabled = false
  playBtn.disabled = false
  stepBackBtn.disabled = false
  stepFwdBtn.disabled = false
  timeline.disabled = false
  playBtn.textContent = '播放'
  timeline.value = '0'
  const remembered = selectionState.selectedFilePath ? playbackState.fileClipIndexMem.get(selectionState.selectedFilePath) ?? 0 : 0
  playbackState.currentClipIndex = Math.max(0, Math.min(clips.length - 1, remembered))
  clipSelect.value = String(playbackState.currentClipIndex)
  viewer.setClip(playbackState.currentClipIndex)
  scheduleTakeListRender(true)
}

let lastUiFrame = -1
let lastUiTotal = 0
let lastUiAt = 0

viewer.setOnFrame((info) => {
  const now = performance.now()
  const playing = viewer.isPlaying()
  if (info.totalFrames <= 0) {
    frameLabel.textContent = '帧: -/-'
    frameHud.textContent = '-'
    lastUiFrame = -1
    return
  }
  const frameChanged = info.currentFrame !== lastUiFrame || info.totalFrames !== lastUiTotal
  if (playing && !frameChanged) return
  if (!playing && !frameChanged && now - lastUiAt < 80) return
  lastUiAt = now
  lastUiFrame = info.currentFrame
  lastUiTotal = info.totalFrames
  frameLabel.textContent = `帧: ${info.currentFrame}/${info.totalFrames}`
  frameHud.textContent = String(info.currentFrame)
  if (playbackState.timelineDragging) return
  const t = info.duration > 0 ? info.time / info.duration : 0
  const nextTimeline = String(Math.round(t * 1000))
  if (timeline.value !== nextTimeline) timeline.value = nextTimeline
})

clipSelect.onchange = () => {
  const idx = Number(clipSelect.value) || 0
  selectClip(idx)
}

takeFilterSelect.onchange = () => {
  scheduleTakeListRender(true)
}

playBtn.onclick = () => {
  prefetcher?.cancelScheduled()
  if (viewer.isPlaying()) viewer.pause()
  else viewer.play()
  playBtn.textContent = viewer.isPlaying() ? '暂停' : '播放'
}

renderModeBtn.onclick = () => {
  silhouetteOn = !silhouetteOn
  viewer.setRenderMode(silhouetteOn ? 'silhouette' : 'shaded')
  renderModeBtn.textContent = silhouetteOn ? '剪影:开' : '剪影:关'
  renderModeBtn.classList.toggle('toggled', silhouetteOn)
}

clayBtn.onclick = () => {
  clayOn = !clayOn
  viewer.setClayMode(clayOn)
  updateClayBtn()
  const msg = clayOn ? '黏土模式: 开' : '黏土模式: 关'
  setStatus(msg)
  setTimeout(() => {
    if (overlayStatus.textContent === msg) setStatus('')
  }, 1200)
}

function setEnv(on: boolean) {
  envOn = Boolean(on)
  applyEnv()
  const msg = envOn ? '环境贴图: 开' : '环境贴图: 关'
  setStatus(msg)
  setTimeout(() => {
    if (overlayStatus.textContent === msg) setStatus('')
  }, 1200)
}
speedBtn.onclick = (e) => {
  if (e.shiftKey) {
    const raw = window.prompt('输入倍速（例如 1.5）：', String(customSpeed ?? (speedSteps[speedIdx] ?? 1)))
    if (raw == null) return
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) {
      setStatus('倍速无效')
      setTimeout(() => {
        if (overlayStatus.textContent === '倍速无效') setStatus('')
      }, 1200)
      return
    }
    customSpeed = Math.max(0.01, Math.min(8, n))
    viewer.setPlayRate(customSpeed)
    updateSpeedBtn()
    return
  }
  customSpeed = null
  speedIdx = (speedIdx + 1) % speedSteps.length
  viewer.setPlayRate(speedSteps[speedIdx] ?? 1)
  updateSpeedBtn()
}

speedBtn.oncontextmenu = (e) => {
  e.preventDefault()
  const raw = window.prompt('输入倍速（例如 1.5）：', String(customSpeed ?? (speedSteps[speedIdx] ?? 1)))
  if (raw == null) return
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    setStatus('倍速无效')
    setTimeout(() => {
      if (overlayStatus.textContent === '倍速无效') setStatus('')
    }, 1200)
    return
  }
  customSpeed = Math.max(0.01, Math.min(8, n))
  viewer.setPlayRate(customSpeed)
  updateSpeedBtn()
}

alwaysTopBtn.onclick = async () => {
  if (!api) return
  try {
    alwaysOnTop = await api.winSetAlwaysOnTop(!alwaysOnTop)
    alwaysTopBtn.textContent = alwaysOnTop ? '置顶:开' : '置顶:关'
    alwaysTopBtn.classList.toggle('toggled', alwaysOnTop)
  } catch {}
}

shotBtn.onclick = () => {
  void takeViewportShot()
}

thumbLocateBtn.onclick = () => {
  if (getViewMode() !== 'thumb') return
  if (!selectionState.selectedThumbKey) return
  const t = browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey)
  if (!t) return
  void locateThumbToFbx(t)
}

thumbSameRoleBtn.onclick = () => {
  if (getViewMode() !== 'thumb') return
  if (!selectionState.selectedThumbKey) return
  const t = browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey)
  if (!t) return
  const primaryRole = pickPrimaryRoleTag(getEffectiveTagsForThumb(t).all)
  if (!primaryRole) {
    flashStatus('当前图片未识别到角色类型', 1200)
    return
  }
  const nextRole = activeTagFilters.has(primaryRole) ? null : primaryRole
  setRoleTypeFilter(nextRole)
  renderTagFilters()
  renderMainList(true)
  renderThumbRolePreview(t)
  flashStatus(nextRole ? `只看同类: ${nextRole}` : '已清除同类筛选', 900)
}

thumbClearSimilarBtn.onclick = () => {
  thumbSimilarKeys = null
  thumbClearSimilarBtn.style.display = 'none'
  renderMainList(true)
  flashStatus('已清除相似', 700)
}

thumbSimilarBtn.onclick = () => {
  if (getViewMode() !== 'thumb') return
  if (!selectionState.selectedThumbKey) return
  const t = browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey)
  if (!t) return
  void (async () => {
    const myToken = ++thumbSimilarToken
    setStatus('相似检索…')
    const baseHash = await getThumbHash(t)
    if (!baseHash) {
      setStatus('相似检索失败')
      return
    }
    if (myToken !== thumbSimilarToken) return

    const selectedDir = getSelectedDir()
    const scope = selectedDir ? normalizeRel(selectedDir) : ''
    const candidates = browserState.allThumbs.filter((x) => {
      if (!scope) return true
      const d = normalizeRel(x.dirRel)
      return d === scope || d.startsWith(`${scope}/`)
    })

    const baseBits = BigInt('0x' + baseHash)
    const scored: { key: string; dist: number }[] = []
    let changed = 0
    for (let i = 0; i < candidates.length; i++) {
      if (myToken !== thumbSimilarToken) return
      const c = candidates[i]!
      const h = await getThumbHash(c)
      if (!h) continue
      const bits = BigInt('0x' + h)
      const dist = popcnt64(baseBits ^ bits)
      scored.push({ key: c.key, dist })
      changed++
      if (changed % 40 === 0) {
        setStatus(`相似检索: ${i + 1}/${candidates.length}`)
        await new Promise<void>((r) => setTimeout(() => r(), 0))
      }
      if (changed % 300 === 0) saveThumbHashBatch()
    }

    scored.sort((a, b) => a.dist - b.dist)
    const top = scored.slice(0, 80)
    thumbSimilarKeys = new Set(top.map((x) => x.key))
    thumbClearSimilarBtn.style.display = ''
    await saveThumbHashBatch()
    setStatus('')
    flashStatus(`相似结果: ${thumbSimilarKeys.size}`, 900)
    renderMainList(true)
  })()
}

thumbDeleteBtn.onclick = () => {
  if (getViewMode() !== 'thumb') return
  if (!api) return
  if (!selectionState.selectedThumbKey) return
  const t = browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey)
  if (!t || !t.pngPath) return
  const ok = window.confirm(`删除截图？\n${t.rel}`)
  if (!ok) return
  void (async () => {
    setStatus('删除中…')
    const deleted = await api.fileDelete(t.pngPath!)
    if (!deleted) {
      setStatus('删除失败')
      return
    }
    removeThumbEntryAndState(t)
    await saveIndexPartial(true)
    renderMainList(true)
    setStatus('')
    flashStatus('已删除截图', 900)
  })()
}

fpsSelect.onchange = () => {
  const v = Number(fpsSelect.value)
  viewer.setFpsOverride(v === 24 || v === 30 || v === 60 ? v : 30)
}

function applyAxis() {
  viewer.setAxisCorrection(axisUp, axisFwd)
}

function updateAxisBtn() {
  axisBtn.textContent = `轴向: ${axisUp}/+${axisFwd}`
}

upAxisSelect.onchange = () => {
  axisUp = upAxisSelect.value === 'Z' ? 'Z' : 'Y'
  applyAxis()
  updateAxisBtn()
}

fwdAxisSelect.onchange = () => {
  axisFwd = fwdAxisSelect.value === 'X' ? 'X' : 'Z'
  applyAxis()
  updateAxisBtn()
}

axisResetBtn.onclick = () => {
  axisUp = 'Y'
  axisFwd = 'Z'
  upAxisSelect.value = 'Y'
  fwdAxisSelect.value = 'Z'
  viewer.resetAxisCorrection()
  updateAxisBtn()
}

axisBtn.onclick = (e) => {
  e.preventDefault()
  e.stopPropagation()
  axisPopover.classList.toggle('open')
}

window.addEventListener('pointerdown', (e) => {
  const t = e.target as Node | null
  if (!t) return
  if (axisPopover.contains(t)) return
  if (axisBtn.contains(t)) return
  axisPopover.classList.remove('open')
})

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') axisPopover.classList.remove('open')
})

stepBackBtn.onclick = () => viewer.stepFrames(-1)
stepFwdBtn.onclick = () => viewer.stepFrames(1)

function visibleFiles() {
  return browserState.allFiles.filter(fileMatchesFilters)
}

function visibleThumbs() {
  return browserState.allThumbs.filter(thumbMatchesFilters)
}

function visibleDirs() {
  if (browserState.rootDir) expandedDirs.add('')
  return buildVisibleDirPaths({
    rootDir: browserState.rootDir,
    viewMode: getViewMode(),
    allFiles: browserState.allFiles,
    allThumbs: browserState.allThumbs,
    expandedDirs
  })
}

function normalizeSelectedDirForCurrentMode() {
  const dirs = visibleDirs()
  const current = getSelectedDir() ?? ''
  if (!current) return false
  if (dirs.includes(current)) return false
  const fallback = dirs.includes('') ? '' : dirs[0] ?? ''
  setSelectedDir(fallback)
  return true
}

function ensureSelectedDirVisible() {
  const row = dirTree.querySelector<HTMLElement>('.dirRow.active')
  if (!row) return
  try {
    row.scrollIntoView({ block: 'nearest' })
  } catch {}
}

async function selectDirByDelta(delta: number) {
  const dirs = visibleDirs()
  if (dirs.length === 0) return
  const cur = getSelectedDir() ?? ''
  const idx = dirs.indexOf(cur)
  const nextIdx = idx < 0 ? 0 : clamp(idx + delta, 0, dirs.length - 1)
  const next = dirs[nextIdx] ?? ''
  if (next === cur) return
  setSelectedDir(next)
  renderDirTree()
  renderMainList(true)
  window.setTimeout(ensureSelectedDirVisible, 0)
}

async function selectByDelta(delta: number) {
  const visible = visibleFiles()
  if (visible.length === 0) return
  browserState.visibleCache = visible
  const idx = selectionState.selectedFilePath ? visible.findIndex((f) => f.path === selectionState.selectedFilePath) : -1
  const next = idx < 0 ? (delta > 0 ? 0 : visible.length - 1) : Math.max(0, Math.min(visible.length - 1, idx + delta))
  const file = visible[next]
  if (!file) return
  await selectFile(file)
}

function ensureSelectedThumbVisible() {
  if (!selectionState.selectedThumbKey) return
  ensureThumbVisible(selectionState.selectedThumbKey)
}

function selectThumbByDelta(delta: number) {
  const visible = visibleThumbs()
  if (visible.length === 0) return
  browserState.thumbVisibleCache = visible
  const idx = selectionState.selectedThumbKey ? visible.findIndex((t) => t.key === selectionState.selectedThumbKey) : -1
  const next = idx < 0 ? (delta > 0 ? 0 : visible.length - 1) : Math.max(0, Math.min(visible.length - 1, idx + delta))
  const t = visible[next]
  if (!t) return
  selectThumbMeta(t)
  renderMainList(false)
  window.setTimeout(ensureSelectedThumbVisible, 0)
}

bindAppHotkeys(window, {
  getViewMode: () => getViewMode(),
  setViewMode: (mode) => setViewMode(mode),
  playToggle: () => playBtn.click(),
  takeScreenshot: () => {
    if (getViewMode() !== 'fbx') {
      flashStatus('仅FBX视图可截图', 900)
      return
    }
    void takeViewportShot()
  },
  stepFrames: (delta) => viewer.stepFrames(delta),
  selectDirByDelta: (delta) => selectDirByDelta(delta),
  selectByDelta: (delta) => selectByDelta(delta),
  selectClipByDelta: (delta) => selectClipByDelta(delta),
  selectThumbByDelta: (delta) => selectThumbByDelta(delta),
  onFbxEnter: () => {
    if (!selectionState.selectedRel) return
    const dirRel = dirOfRel(selectionState.selectedRel)
    if (!dirRel) return
    if (getSelectedDir() === dirRel) {
      window.setTimeout(ensureSelectedDirVisible, 0)
      return
    }
    setSelectedDir(dirRel)
    expandDirTo(dirRel)
    renderDirTree()
    renderMainList(true)
    window.setTimeout(ensureSelectedDirVisible, 0)
  },
  onThumbEnter: () => {
    if (!selectionState.selectedThumbKey) return
    const t = browserState.allThumbs.find((x) => x.key === selectionState.selectedThumbKey)
    if (!t) return
    void locateThumbToFbx(t)
  },
  setViewPreset: (p) => viewer.setViewPreset(p),
  toggleCameraFollow: () => viewer.toggleCameraFollow(),
  flashStatus
})

bindTimelineInteractions(
  { timeline, playBtn },
  viewer,
  (on) => {
    playbackState.timelineDragging = on
  }
)

bindSearchInput(searchInput, (value) => {
  markBrowseInteraction()
  uiState.searchText = value.trim()
  uiState.searchTextLower = uiState.searchText.toLowerCase()
  renderMainList(true)
})

async function openRootDir(dir: string) {
  if (!api) {
    setStatus('桌面端桥接未加载，请重启应用后再试')
    return
  }
  const requestToken = ++openRootRequestToken
  await flushPendingIndexSave()
  if (requestToken !== openRootRequestToken) return
  markBrowseInteraction()
  glbWriteQueue?.invalidate()
  prefetcher?.cancelScheduled()
  const prevRootDir = browserState.rootDir
  const reopenSameRoot =
    !!prevRootDir && prevRootDir.toLowerCase() === dir.toLowerCase()
  const nextCacheRootDir = await resolveCacheRootDir(api, dir)
  if (requestToken !== openRootRequestToken) return
  const rootMeta = createRootSessionMeta(dir, nextCacheRootDir)
  browserState.rootDir = rootMeta.rootDir
  rootLabel.textContent = dir
  browserState.cacheRootDir = rootMeta.cacheRootDir
  browserState.cacheScopeRel = rootMeta.cacheScopeRel
  setFileLabel('')
  setStatus('扫描中…')
  setSelectedDir('')
  const resetPatch = createWorkspaceResetPatch()
  selectionState.selectedFilePath = resetPatch.selectedFilePath
  selectionState.selectedRel = resetPatch.selectedRel
  selectionState.loadedFilePath = resetPatch.loadedFilePath
  selectionState.loadedRel = resetPatch.loadedRel
  updateLoadedMeta()
  selectionState.selectedThumbKey = resetPatch.selectedThumbKey
  selectionState.selectedThumbPath = resetPatch.selectedThumbPath
  selectionState.selectedThumbBase = resetPatch.selectedThumbBase
  selectionState.selectedThumbDirRel = resetPatch.selectedThumbDirRel
  resetThumbPreviewUi({ thumbPreviewImg, thumbPreviewTitle, thumbPreviewSub, thumbRolePills })
  renderThumbRolePreview(null)
  playbackState.currentClips = resetPatch.currentClips
  playbackState.currentClipIndex = resetPatch.currentClipIndex
  refreshClipSelect([])
  playbackState.fileClipIndexMem.clear()
  activeTagFilters.clear()
  cancelMotionWarmup()
  thumbSimilarKeys = null
  expandedDirs.clear()
  modelCache.clear()
  clearEffectiveTagCaches()
  roleTagsByScope.clear()
  browserState.allFiles = resetPatch.allFiles
  browserState.allThumbs = resetPatch.allThumbs
  browserState.visibleCache = resetPatch.visibleCache
  browserState.thumbVisibleCache = resetPatch.thumbVisibleCache
  browserState.thumbsLoaded = resetPatch.thumbsLoaded
  browserState.fbxLoaded = resetPatch.fbxLoaded
  try {
    tagsDb = await api.tagsGetAll()
    if (requestToken !== openRootRequestToken) return
    refreshTagsDbLower()
    renderTagFilters()
    browserState.indexLoaded = resetPatch.indexLoaded
    browserState.indexDoc = resetPatch.indexDoc
    if (reopenSameRoot) {
      setStatus('刷新清单: 扫描FBX/缩略图…')
      await ensureFbxLoaded(true)
      if (requestToken !== openRootRequestToken) return
      await ensureThumbsLoaded(true)
      if (requestToken !== openRootRequestToken) return
      await saveIndexPartial(true)
      if (requestToken !== openRootRequestToken) return
      rebuildDirCacheCounts()
    }
    await ensureDataForMode()
    if (requestToken !== openRootRequestToken) return
    scheduleMotionWarmup(1800)
  } catch (e) {
    if (requestToken !== openRootRequestToken) return
    const msg = e instanceof Error ? e.message : String(e ?? '')
    const short = msg ? msg.replace(/\s+/g, ' ').slice(0, 120) : ''
    setStatus(short ? `扫描失败: ${short}` : '扫描失败（权限/路径/桥接异常）')
    return
  }

  try {
    browserState.recentFolders = await persistOpenedRoot({
      api,
      dir,
      recentFolders: browserState.recentFolders,
      maxRecentFolders: MAX_RECENT_FOLDERS
    })
    if (requestToken !== openRootRequestToken) return
    renderRecentFolders()
  } catch {
    if (requestToken !== openRootRequestToken) return
    flashStatus('目录已打开，但最近目录写入失败', 1500)
  }
}

bindFolderOpenActions({ api, pickBtn, recentFoldersSelect, openRootDir, setStatus })

if (api) {
  initializeDesktopRuntime({
    api,
    applyTakeDockCollapsed,
    setupSidebarSplitter: () => {
      setupVSplitter(
        mainSplitter,
        '--sidebarW',
        420,
        () => Math.max(420, window.innerWidth - 520),
        (w) => {
          void api.configSet('ui.sidebarW', w)
        }
      )
    },
    setupDirSplitter: () => {
      setupVSplitter(
        browserSplitter,
        '--dirW',
        180,
        () => Math.max(180, Math.min(520, readCssPxVar('--sidebarW', 620) - 240)),
        (w) => {
          void api.configSet('ui.dirW', w)
        }
      )
    },
    loadStoredUiConfig: async () => {
      const { sidebarW, dirW, recentFolders: storedRecentFolders, lastFolder } = await loadStoredUiConfig(api, MAX_RECENT_FOLDERS)
      if (sidebarW) setCssPxVar('--sidebarW', sidebarW)
      if (dirW) setCssPxVar('--dirW', dirW)
      browserState.recentFolders = storedRecentFolders
      renderRecentFolders()
      if (lastFolder) await openRootDir(lastFolder)
    },
    openRootDir,
    buildLibraryIndexOnly,
    onModelScaleCycle: () => modelScaleCycle(),
    onModelScaleReset: () => modelScaleReset(),
    buildMotionFeatureIndexOnly,
    buildLibraryGlbCacheOnly,
    buildCurrentDirGlbCacheOnly,
    rescanThumbsAndOverwriteIndex,
    batchCaptureVisibleThumbs,
    clearThumbsForVisibleFiles,
    cleanInvalidCaches,
    setEnv
  })
} else {
  setStatus('桌面端桥接未加载，请使用安装包 EXE 运行')
  pickBtn.disabled = true
  recentFoldersSelect.disabled = true
}

bindWindowResize(window, viewer)
