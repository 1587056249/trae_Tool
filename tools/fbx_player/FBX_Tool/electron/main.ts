import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, shell } from 'electron'
import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import * as fssync from 'node:fs'

type TagDb = Record<string, string[]>

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL)

let mainWindow: BrowserWindow | null = null
let lastRootDir: string | null = null
const EXCLUDED_SCAN_DIR_NAMES = new Set(['rig'])
const jsonWriteCache = new Map<string, string>()
let indexWriteQueue = Promise.resolve()

function isPathUnderRoot(filePath: string) {
  if (!lastRootDir) return false
  const rootAbs0 = path.resolve(lastRootDir)
  const fileAbs0 = path.resolve(filePath)
  const rootAbs = process.platform === 'win32' ? rootAbs0.toLowerCase() : rootAbs0
  const fileAbs = process.platform === 'win32' ? fileAbs0.toLowerCase() : fileAbs0
  if (fileAbs === rootAbs) return true
  const rootPrefix = rootAbs.endsWith(path.sep) ? rootAbs : rootAbs + path.sep
  return fileAbs.startsWith(rootPrefix)
}

function normalizeCaptureRect(rect: any) {
  const x = Math.round(Number(rect?.x))
  const y = Math.round(Number(rect?.y))
  const w = Math.round(Number(rect?.width))
  const h = Math.round(Number(rect?.height))
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return null
  if (w <= 2 || h <= 2) return null
  return { x: Math.max(0, x), y: Math.max(0, y), width: w, height: h }
}

function normalizeRel(rel: string) {
  const r = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
  return r
}

async function ensureUniquePngPath(nextToFile: string) {
  const dir = path.join(path.dirname(nextToFile), '_thumbs')
  const base = path.basename(nextToFile, path.extname(nextToFile))
  const tryPath = (i: number) => path.join(dir, i === 0 ? `${base}.png` : `${base}_${i}.png`)
  for (let i = 0; i < 2000; i++) {
    const p = tryPath(i)
    try {
      if (!fssync.existsSync(p)) return p
    } catch {
      return p
    }
  }
  return path.join(dir, `${base}_${Date.now()}.png`)
}

async function walkThumbPngs(rootDir: string) {
  const out: Array<{ pngPath: string; rel: string }> = []
  const rootAbs = path.resolve(rootDir)
  const stack: string[] = [rootAbs]
  while (stack.length) {
    const dir = stack.pop()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = (await fs.readdir(dir, { withFileTypes: true })) as unknown as import('node:fs').Dirent[]
    } catch {
      continue
    }
    for (const ent of entries) {
      const name = String((ent as any).name)
      const p = path.join(dir, name)
      if (ent.isDirectory()) {
        if (EXCLUDED_SCAN_DIR_NAMES.has(name.toLowerCase())) continue
        if (name.toLowerCase() === '_thumbs') {
          let sub: import('node:fs').Dirent[]
          try {
            sub = (await fs.readdir(p, { withFileTypes: true })) as unknown as import('node:fs').Dirent[]
          } catch {
            sub = []
          }
          for (const s of sub) {
            if (!s.isFile()) continue
            const n = String((s as any).name)
            if (!n.toLowerCase().endsWith('.png')) continue
            const fp = path.join(p, n)
            const rel = path.relative(rootAbs, fp)
            out.push({ pngPath: fp, rel })
          }
        } else {
          stack.push(p)
        }
      }
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel))
  return out
}

async function walkGlbCacheRels(rootDir: string) {
  const out: string[] = []
  const cacheRoot = glbCacheRootAbs(rootDir)
  if (!fssync.existsSync(cacheRoot)) return out
  const stack: string[] = [cacheRoot]
  while (stack.length) {
    const dir = stack.pop()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = (await fs.readdir(dir, { withFileTypes: true })) as unknown as import('node:fs').Dirent[]
    } catch {
      continue
    }
    for (const ent of entries) {
      const name = String((ent as any).name)
      const p = path.join(dir, name)
      if (ent.isDirectory()) stack.push(p)
      else if (ent.isFile() && name.toLowerCase().endsWith('.glb')) out.push(path.relative(rootDir, p))
    }
  }
  out.sort((a, b) => a.localeCompare(b))
  return out
}

function indexFilePath(rootDir: string) {
  return path.join(rootDir, '_fbxtool_index.json')
}

type IndexSectionName = 'glbCache' | 'motionFeatures'
const INDEX_SECTION_NAMES: IndexSectionName[] = ['glbCache', 'motionFeatures']

function legacyIndexSectionFileName(section: IndexSectionName) {
  return `_fbxtool_index.${section}.json`
}

function versionedIndexSectionFileName(section: IndexSectionName, generation: string) {
  return `_fbxtool_index.${section}.${generation}.json`
}

function indexSectionFilePath(rootDir: string, fileName: string) {
  return path.join(rootDir, fileName)
}

function resolveIndexSectionFileName(indexDoc: any, section: IndexSectionName) {
  const strategy = String(indexDoc?.sections?.strategy ?? '')
  const pointed = typeof indexDoc?.sections?.[section] === 'string' ? path.basename(String(indexDoc.sections[section])) : ''
  if (strategy === 'sidecar-v2' && pointed) return pointed
  return legacyIndexSectionFileName(section)
}

function isIndexSectionFileName(fileName: string, section: IndexSectionName) {
  const lower = fileName.toLowerCase()
  const legacy = legacyIndexSectionFileName(section).toLowerCase()
  if (lower === legacy) return true
  return lower.startsWith(`_fbxtool_index.${section.toLowerCase()}.`) && lower.endsWith('.json')
}

async function prepareIndexSectionSnapshot(args: {
  rootDir: string
  currentDoc: any
  section: IndexSectionName
  nextData: unknown
}) {
  const text = JSON.stringify(args.nextData ?? {})
  const currentFileName = resolveIndexSectionFileName(args.currentDoc, args.section)
  const currentPath = indexSectionFilePath(args.rootDir, currentFileName)
  let currentText = jsonWriteCache.get(currentPath) ?? null
  if (currentText == null && fssync.existsSync(currentPath)) {
    try {
      currentText = await fs.readFile(currentPath, 'utf-8')
      jsonWriteCache.set(currentPath, currentText)
    } catch {
      currentText = null
    }
  }
  if (currentText === text) {
    return { fileName: currentFileName, writePath: null as string | null, text }
  }
  const generation = `${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`
  const fileName = versionedIndexSectionFileName(args.section, generation)
  return {
    fileName,
    writePath: indexSectionFilePath(args.rootDir, fileName),
    text
  }
}

async function pruneStaleIndexSectionFiles(rootDir: string, keepFileNames: Set<string>) {
  let entries: import('node:fs').Dirent[]
  try {
    entries = (await fs.readdir(rootDir, { withFileTypes: true })) as unknown as import('node:fs').Dirent[]
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const name = String((entry as any).name)
    const isSectionFile = INDEX_SECTION_NAMES.some((section) => isIndexSectionFileName(name, section))
    if (!isSectionFile || keepFileNames.has(name)) continue
    const filePath = indexSectionFilePath(rootDir, name)
    try {
      await fs.unlink(filePath)
      jsonWriteCache.delete(filePath)
    } catch {}
  }
}

function glbCacheRootAbs(rootDir: string) {
  return path.join(rootDir, '_fbxtool_cache_glb')
}

async function readJsonFileMaybe(filePath: string) {
  try {
    if (!fssync.existsSync(filePath)) return null
    const raw = await fs.readFile(filePath, 'utf-8')
    jsonWriteCache.set(filePath, raw)
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function writeJsonAtomicIfChanged(filePath: string, text: string) {
  const cached = jsonWriteCache.get(filePath)
  if (cached === text) return true
  if (cached == null && fssync.existsSync(filePath)) {
    try {
      const raw = await fs.readFile(filePath, 'utf-8')
      jsonWriteCache.set(filePath, raw)
      if (raw === text) return true
    } catch {}
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  await fs.writeFile(tmp, text, 'utf-8')
  await fs.rename(tmp, filePath)
  jsonWriteCache.set(filePath, text)
  return true
}

async function runSerializedIndexWrite<T>(work: () => Promise<T>) {
  const next = indexWriteQueue.then(work, work)
  indexWriteQueue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

async function pruneEmptyDirsUp(fromDir: string, stopDir: string) {
  const stopAbs = path.resolve(stopDir)
  let cur = path.resolve(fromDir)
  while (cur.length >= stopAbs.length && (cur === stopAbs || cur.startsWith(stopAbs + path.sep))) {
    if (cur === stopAbs) return
    try {
      const items = await fs.readdir(cur)
      if (items.length > 0) return
      await fs.rmdir(cur)
    } catch {
      return
    }
    cur = path.dirname(cur)
  }
}

function sanitizeIndexPayload(payload: any) {
  if (!payload || typeof payload !== 'object') return null
  const v = Number((payload as any).version)
  const fbx = (payload as any).fbx
  const thumbs = (payload as any).thumbs
  const glbCache = (payload as any).glbCache
  const thumbHash = (payload as any).thumbHash
  const motionFeatures = (payload as any).motionFeatures
  const out: any = { version: Number.isFinite(v) && v > 0 ? v : 1 }
  if (fbx && typeof fbx === 'object') {
    const files = Array.isArray((fbx as any).files) ? (fbx as any).files : []
    out.fbx = { files: files.map((x: any) => String(x?.rel ?? '')).filter(Boolean) }
  }
  if (thumbs && typeof thumbs === 'object') {
    const files = Array.isArray((thumbs as any).files) ? (thumbs as any).files : []
    out.thumbs = { files: files.map((x: any) => String(x?.rel ?? '')).filter(Boolean) }
  }
  if (glbCache && typeof glbCache === 'object') {
    const outMap: Record<string, { rel: string; mtimeMs: number; size: number }> = {}
    for (const [k0, v0] of Object.entries(glbCache)) {
      const k = String(k0 ?? '')
      if (!k) continue
      const rel = String((v0 as any)?.rel ?? '')
      const mtimeMs = Number((v0 as any)?.mtimeMs)
      const size = Number((v0 as any)?.size)
      if (!rel) continue
      if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) continue
      if (!Number.isFinite(size) || size < 0) continue
      outMap[k] = { rel, mtimeMs, size }
    }
    out.glbCache = outMap
  }
  if (thumbHash && typeof thumbHash === 'object') {
    const outMap: Record<string, string> = {}
    for (const [k0, v0] of Object.entries(thumbHash)) {
      const k = String(k0 ?? '')
      const v = String(v0 ?? '')
      if (!k || !v) continue
      if (v.length > 64) continue
      outMap[k] = v
    }
    out.thumbHash = outMap
  }
  if (motionFeatures && typeof motionFeatures === 'object') {
    const outMap: Record<string, { version: number; mtimeMs: number; size: number; playableClipCount: number; clips: any[] }> = {}
    for (const [k0, v0] of Object.entries(motionFeatures)) {
      const k = String(k0 ?? '')
      if (!k || !v0 || typeof v0 !== 'object') continue
      const version = Number((v0 as any).version)
      const mtimeMs = Number((v0 as any).mtimeMs)
      const size = Number((v0 as any).size)
      const playableClipCount = Number((v0 as any).playableClipCount)
      const clips0 = Array.isArray((v0 as any).clips) ? (v0 as any).clips : []
      if (!Number.isFinite(version) || version <= 0) continue
      if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) continue
      if (!Number.isFinite(size) || size < 0) continue
      const clips = clips0
        .filter((clip: any) => clip && typeof clip === 'object')
        .map((clip: any) => ({
          name: String(clip?.name ?? ''),
          duration: Number(clip?.duration ?? 0),
          posTracks: Number(clip?.posTracks ?? 0),
          rotTracks: Number(clip?.rotTracks ?? 0),
          rootDispXZ: Number(clip?.rootDispXZ ?? 0),
          rootDispY: Number(clip?.rootDispY ?? 0),
          rootPathXZ: Number(clip?.rootPathXZ ?? 0),
          rootPathY: Number(clip?.rootPathY ?? 0),
          posEnergy: Number(clip?.posEnergy ?? 0),
          rotEnergy: Number(clip?.rotEnergy ?? 0),
          loopDelta: Number(clip?.loopDelta ?? 0),
          bodyEnergy: Array.isArray(clip?.bodyEnergy) ? clip.bodyEnergy.map((x: any) => Number(x ?? 0)).slice(0, 6) : [],
          energyProfile: Array.isArray(clip?.energyProfile) ? clip.energyProfile.map((x: any) => Number(x ?? 0)).slice(0, 16) : [],
          heightProfile: Array.isArray(clip?.heightProfile) ? clip.heightProfile.map((x: any) => Number(x ?? 0)).slice(0, 16) : []
        }))
      const fallbackPlayableClipCount = clips.filter((clip: any) => {
        const duration = Number(clip?.duration ?? 0)
        const motionEnergy = Math.max(
          Math.abs(Number(clip?.posEnergy ?? 0)),
          Math.abs(Number(clip?.rotEnergy ?? 0)),
          Math.abs(Number(clip?.rootPathXZ ?? 0)),
          Math.abs(Number(clip?.rootPathY ?? 0)),
          Math.abs(Number(clip?.rootDispXZ ?? 0)),
          Math.abs(Number(clip?.rootDispY ?? 0))
        )
        return duration > 0.001 && motionEnergy > 0.0001
      }).length
      outMap[k] = {
        version,
        mtimeMs,
        size,
        playableClipCount: Number.isFinite(playableClipCount) ? Math.max(0, Math.floor(playableClipCount)) : fallbackPlayableClipCount,
        clips
      }
    }
    out.motionFeatures = outMap
  }
  return out
}

async function openFolderDialog() {
  const res = await dialog.showOpenDialog({
    title: '选择包含 FBX 的文件夹',
    properties: ['openDirectory']
  })
  if (res.canceled || res.filePaths.length === 0) return null
  return res.filePaths[0]
}

function normDirKey(p: string) {
  const n = path.normalize(String(p ?? ''))
  return process.platform === 'win32' ? n.toLowerCase() : n
}

async function pushRecentDir(dir: string) {
  const d = path.normalize(String(dir ?? ''))
  if (!d) return
  const conf = await readConfig()
  const list0 = Array.isArray((conf as any).recentFolders) ? (conf as any).recentFolders : []
  const list = list0.map((x: any) => path.normalize(String(x ?? ''))).filter(Boolean)
  const key = normDirKey(d)
  const next = [d, ...list.filter((x: string) => normDirKey(x) !== key)].slice(0, 12)
  ;(conf as any).recentFolders = next
  ;(conf as any).lastFolder = d
  await writeConfig(conf)
}

async function toggleFavoriteDir(dir: string) {
  const d = path.normalize(String(dir ?? ''))
  if (!d) return
  const conf = await readConfig()
  const list0 = Array.isArray((conf as any).favoriteFolders) ? (conf as any).favoriteFolders : []
  const list = list0.map((x: any) => path.normalize(String(x ?? ''))).filter(Boolean)
  const key = normDirKey(d)
  const exists = list.some((x: string) => normDirKey(x) === key)
  ;(conf as any).favoriteFolders = exists ? list.filter((x: string) => normDirKey(x) !== key) : [d, ...list]
  await writeConfig(conf)
}

async function setupMenu() {
  const conf = await readConfig()
  const recent: string[] = Array.isArray((conf as any).recentFolders)
    ? (conf as any).recentFolders.map((x: any) => String(x ?? '')).filter(Boolean)
    : []
  const fav: string[] = Array.isArray((conf as any).favoriteFolders)
    ? (conf as any).favoriteFolders.map((x: any) => String(x ?? '')).filter(Boolean)
    : []
  const last = typeof (conf as any).lastFolder === 'string' ? (conf as any).lastFolder : lastRootDir
  const lastKey = last ? normDirKey(last) : ''
  const favSet = new Set(fav.map((x) => normDirKey(x)))
  const isFav = lastKey ? favSet.has(lastKey) : false

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开文件夹…',
          accelerator: 'Ctrl+O',
          click: async () => {
            const dir = await openFolderDialog()
            if (!dir || !mainWindow) return
            mainWindow.webContents.send('menu:openFolder', dir)
          }
        },
        {
          label: '收藏',
          submenu: [
            {
              label: isFav ? '取消收藏当前目录' : '收藏当前目录',
              enabled: Boolean(last && String(last).length),
              click: async () => {
                if (!last) return
                await toggleFavoriteDir(last)
                void setupMenu()
              }
            },
            { type: 'separator' },
            {
              label: '最近',
              submenu: recent.length
                ? recent.map((dir) => ({
                    label: dir,
                    click: () => {
                      if (!mainWindow) return
                      mainWindow.webContents.send('menu:openFolder', dir)
                    }
                  }))
                : [{ label: '（空）', enabled: false }]
            },
            { type: 'separator' },
            ...(fav.length
              ? fav.map((dir) => ({
                  label: dir,
                  click: () => {
                    if (!mainWindow) return
                    mainWindow.webContents.send('menu:openFolder', dir)
                  }
                }))
              : [{ label: '（空）', enabled: false }])
          ]
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    },
    {
      label: '工具',
      submenu: [
        {
          label: '刷新库索引（FBX+缩略图）…',
          click: async () => {
            if (!mainWindow) return
            const res = await dialog.showMessageBox(mainWindow, {
              type: 'question',
              title: '刷新库索引',
              message: '开始刷新当前动作库索引？',
              detail: '会轻量重扫当前根目录下的 FBX 和缩略图，并更新 _fbxtool_index.json；不会批量生成 GLB 预览缓存。',
              buttons: ['开始', '取消'],
              defaultId: 0,
              cancelId: 1
            })
            if (res.response !== 0) return
            mainWindow.webContents.send('menu:buildIndex')
          }
        },
        {
          label: '批量补图（当前筛选，补无图）…',
          click: async () => {
            if (!mainWindow) return
            const res = await dialog.showMessageBox(mainWindow, {
              type: 'question',
              title: '批量补图',
              message: '开始批量补当前筛选结果的缩略图？',
              detail:
                '会按当前窗口里的 FBX 筛选结果逐个加载并截图到各自同级 _thumbs；默认只补没有缩略图的文件。\n' +
                '建议先点“模型”过滤后再执行，适合批量给模型补图。可直接删除各目录下 _thumbs 回滚。',
              buttons: ['开始', '取消'],
              defaultId: 0,
              cancelId: 1
            })
            if (res.response !== 0) return
            mainWindow.webContents.send('menu:batchCaptureThumbs')
          }
        },
        {
          label: '清空缩略图（当前筛选）…',
          click: async () => {
            if (!mainWindow) return
            const res = await dialog.showMessageBox(mainWindow, {
              type: 'warning',
              title: '清空当前筛选结果的缩略图',
              message: '开始清空当前筛选结果的缩略图？',
              detail:
                '会按当前窗口里的 FBX 筛选结果，删除对应同级 _thumbs 下的截图图片；同名重复图也会一起删除。\n' +
                '建议先点“动画”或“模型”过滤后再执行。回滚方式：重新批量截图，或从备份恢复 _thumbs。',
              buttons: ['删除', '取消'],
              defaultId: 1,
              cancelId: 1
            })
            if (res.response !== 0) return
            mainWindow.webContents.send('menu:clearThumbsForVisible')
          }
        },
        {
          label: '仅当前目录预热 GLB 预览缓存…',
          click: async () => {
            if (!mainWindow) return
            const res = await dialog.showMessageBox(mainWindow, {
              type: 'question',
              title: '仅当前目录预热 GLB 预览缓存',
              message: '开始仅预热当前目录的 GLB 预览缓存？',
              detail: '会只处理左侧目录树当前选中的目录（含子目录）下的 FBX，并统一写入动作库根目录下的 _fbxtool_cache_glb。\n适合大库分批预热，避免一次预热上万条导致卡顿。',
              buttons: ['开始', '取消'],
              defaultId: 0,
              cancelId: 1
            })
            if (res.response !== 0) return
            mainWindow.webContents.send('menu:buildGlbCurrentDir')
          }
        },
        {
          label: '高级',
          submenu: [
            {
              label: '仅重扫缩略图…',
              click: async () => {
                if (!mainWindow) return
                const res = await dialog.showMessageBox(mainWindow, {
                  type: 'question',
                  title: '仅重扫缩略图',
                  message: '开始仅重扫缩略图？',
                  detail: '只遍历当前根目录下所有 _thumbs 并覆盖写入缩略图索引；常规情况优先使用“刷新库索引（FBX+缩略图）”。',
                  buttons: ['开始', '取消'],
                  defaultId: 0,
                  cancelId: 1
                })
                if (res.response !== 0) return
                mainWindow.webContents.send('menu:rescanThumbs')
              }
            },
            {
              label: '构建动作特征索引…',
              click: async () => {
                if (!mainWindow) return
                const res = await dialog.showMessageBox(mainWindow, {
                  type: 'question',
                  title: '构建动作特征索引',
                  message: '开始构建当前动作库的动作特征索引？',
                  detail: '会遍历当前根目录下的 FBX，提取模型/动画筛选与预览分析所需特征并写入 _fbxtool_index.json；日常使用也会随热缓存逐步补齐。',
                  buttons: ['开始', '取消'],
                  defaultId: 0,
                  cancelId: 1
                })
                if (res.response !== 0) return
                mainWindow.webContents.send('menu:buildMotionIndex')
              }
            },
            {
              label: '定位索引文件',
              enabled: Boolean(last && String(last).length),
              click: async () => {
                if (!last) return
                const fp = path.join(String(last), '_fbxtool_index.json')
                try {
                  if (!fssync.existsSync(fp)) {
                    if (mainWindow)
                      await dialog.showMessageBox(mainWindow, {
                        type: 'info',
                        title: '索引文件',
                        message: '索引文件不存在',
                        detail: '请先执行“刷新库索引（FBX+缩略图）”。'
                      })
                    return
                  }
                  shell.showItemInFolder(fp)
                } catch {}
              }
            },
            {
              label: '打开 GLB 缓存目录',
              enabled: Boolean(last && String(last).length),
              click: async () => {
                if (!last) return
                const dir = path.join(String(last), '_fbxtool_cache_glb')
                try {
                  if (!fssync.existsSync(dir)) {
                    if (mainWindow)
                      await dialog.showMessageBox(mainWindow, {
                        type: 'info',
                        title: '缓存目录',
                        message: '缓存目录不存在',
                        detail: '点开任意 FBX 并完成一次“写入缓存”后会自动创建。'
                      })
                    return
                  }
                  await shell.openPath(dir)
                } catch {}
              }
            },
            {
              label: '清理失效缓存…',
              click: async () => {
                if (!mainWindow) return
                const res = await dialog.showMessageBox(mainWindow, {
                  type: 'warning',
                  title: '清理失效缓存',
                  message: '开始清理当前动作库的失效缓存？',
                  detail:
                    '会安全清理无主或失效的 GLB 缓存、动作特征索引项和缩略图哈希项；不会删除仍然可用的缓存，也不会批量删除你的缩略图 PNG。\n' +
                    '适合在整理动作库、改名或删文件之后收尾使用。',
                  buttons: ['开始清理', '取消'],
                  defaultId: 1,
                  cancelId: 1
                })
                if (res.response !== 0) return
                mainWindow.webContents.send('menu:cleanInvalidCache')
              }
            }
          ]
        },
        {
          label: '视口',
          submenu: [
            {
              label: '环境',
              type: 'checkbox',
              checked: false,
              click: (item) => {
                if (!mainWindow) return
                mainWindow.webContents.send('menu:setEnv', Boolean((item as any).checked))
              }
            },
            { type: 'separator' },
            {
              label: '模型缩放（循环）',
              click: () => {
                if (!mainWindow) return
                mainWindow.webContents.send('menu:modelScaleCycle')
              }
            },
            {
              label: '模型缩放（重置 1x）',
              click: () => {
                if (!mainWindow) return
                mainWindow.webContents.send('menu:modelScaleReset')
              }
            }
          ]
        }
      ]
    },
    {
      label: '视图',
      submenu: [
        { 
          label: '重新加载',
          click: () => { if (mainWindow) mainWindow.reload() }
        },
        { 
          label: '强制重新加载',
          click: () => { if (mainWindow) mainWindow.webContents.reloadIgnoringCache() }
        },
        { 
          label: '开发者工具',
          click: () => { if (mainWindow) mainWindow.webContents.toggleDevTools() }
        },
        { type: 'separator' },
        { 
          label: '重置缩放', 
          click: () => { if (mainWindow) mainWindow.webContents.setZoomLevel(0) } 
        },
        { 
          label: '放大', 
          click: () => { if (mainWindow) mainWindow.webContents.setZoomLevel(mainWindow.webContents.getZoomLevel() + 0.5) } 
        },
        { 
          label: '缩小', 
          click: () => { if (mainWindow) mainWindow.webContents.setZoomLevel(mainWindow.webContents.getZoomLevel() - 0.5) } 
        },
        { type: 'separator' },
        {
          label: '全屏',
          role: 'togglefullscreen',
          accelerator: 'F11'
        }
      ]
    },
    {
      label: '窗口',
      submenu: [
        {
          label: '窗口置顶',
          type: 'checkbox',
          checked: false,
          click: (item) => {
            if (!mainWindow) return
            mainWindow.setAlwaysOnTop(Boolean(item.checked))
          }
        },
        { type: 'separator' },
        { 
          label: '最小化', 
          click: () => { if (mainWindow) mainWindow.minimize() } 
        },
        { 
          label: '关闭', 
          click: () => { if (mainWindow) mainWindow.close() } 
        }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '操作说明',
          click: () => {
            if (!mainWindow) return
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '操作说明',
              message: '快捷键与基础操作',
              detail:
                '快捷键：\n' +
                '  空格：播放 / 暂停\n' +
                '  ↑ / ↓：切换上 / 下一个 Take\n' +
                '  Ctrl+↑ / Ctrl+↓：切换上 / 下一个 FBX 文件\n' +
                '  Ctrl+Shift+↑ / Ctrl+Shift+↓：切换上 / 下一个文件夹\n' +
                '  ← / →：后退 / 前进一帧\n' +
                '  Ctrl+← / Ctrl+→：FBX视图 ↔ 图集视图\n' +
                '  Ctrl+Shift+S：截图\n' +
                '  Ctrl+F：前视图 ↔ 后视图（锁定视图）\n' +
                '  Ctrl+R：左视图 ↔ 右视图（锁定视图）\n' +
                '  Ctrl+T：顶视图 ↔ 底视图（锁定视图）\n' +
                '  Ctrl+E：回到自由视角\n' +
                '  Ctrl+D：相机跟随 开 / 关\n' +
                '  Ctrl+O：打开文件夹\n' +
                '  F11：全屏 开 / 关\n' +
                '\n' +
                '首次使用大库：\n' +
                '  工具 → 刷新库索引（FBX+缩略图）\n' +
                '  模型补图：先点“模型”筛选，再用 工具 → 批量补图（当前筛选，补无图）\n' +
                '  动画重拍：先点“动画”筛选，再用 工具 → 清空缩略图（当前筛选）\n' +
                '  然后按需点开 FBX，程序会自动热缓存（写入 GLB + 动作特征）\n' +
                '  整理收尾：用 工具 → 高级 → 清理失效缓存 清掉无主/失效缓存\n' +
                '\n' +
                '视图操作（自由视角）：\n' +
                '  鼠标左键拖拽：旋转视角\n' +
                '  鼠标中键拖拽：平移视角\n' +
                '  鼠标滚轮：缩放\n' +
                '\n' +
                '视图操作（锁定视图：前/后/左/右/顶/底）：\n' +
                '  禁止旋转，仅允许平移与缩放\n' +
                '\n' +
                '文件列表：\n' +
                '  右键点击 FBX：复制本地路径\n' +
                '\n' +
                '窗口：\n' +
                '  拖动窗口标题栏：移动窗口\n'
            })
          }
        },
        {
          label: '关于',
          click: () => {
            if (!mainWindow) return
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于',
              message: 'FBX 动画快速预览工具',
              detail: '用于快速预览 FBX 模型与动画'
            })
          }
        }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#0b0f16',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })

  if (isDev) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL!)
    win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'))
  }

  mainWindow = win
}

async function walkFbxFiles(rootDir: string) {
  const out: Array<{ path: string; rel: string; dirRel: string }> = []
  const stack: string[] = [rootDir]
  while (stack.length) {
    const dir = stack.pop()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = (await fs.readdir(dir, { withFileTypes: true })) as unknown as import('node:fs').Dirent[]
    } catch {
      continue
    }
    for (const ent of entries) {
      const name = String((ent as any).name)
      const p = path.join(dir, name)
      if (ent.isDirectory()) {
        if (EXCLUDED_SCAN_DIR_NAMES.has(name.toLowerCase())) continue
        stack.push(p)
      }
      else if (ent.isFile() && name.toLowerCase().endsWith('.fbx')) {
        const rel = path.relative(rootDir, p)
        const dirRel = path.dirname(rel) === '.' ? '' : path.dirname(rel)
        out.push({ path: p, rel, dirRel })
      }
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel))
  return out
}

function tagDbPath() {
  return path.join(app.getPath('userData'), 'tags.json')
}

async function readTagDb(): Promise<TagDb> {
  try {
    const raw = await fs.readFile(tagDbPath(), 'utf-8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as TagDb
  } catch {
    return {}
  }
}

async function writeTagDb(db: TagDb) {
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(tagDbPath(), JSON.stringify(db, null, 2), 'utf-8')
}

function configPath() {
  return path.join(app.getPath('userData'), 'config.json')
}

async function readConfig() {
  try {
    const raw = await fs.readFile(configPath(), 'utf-8')
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

async function writeConfig(conf: any) {
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(configPath(), JSON.stringify(conf, null, 2), 'utf-8')
}

app.whenReady().then(() => {
  ipcMain.handle('config:get', async (_evt, key: string) => {
    const c = await readConfig()
    return c[key]
  })
  
  ipcMain.handle('config:set', async (_evt, key: string, val: any) => {
    const c = await readConfig()
    c[key] = val
    await writeConfig(c)
  })

  ipcMain.handle('clipboard:writeText', async (_evt, text: string) => {
    try {
      clipboard.writeText(String(text ?? ''))
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('win:setAlwaysOnTop', async (_evt, on: boolean) => {
    if (!mainWindow) return false
    mainWindow.setAlwaysOnTop(Boolean(on))
    return mainWindow.isAlwaysOnTop()
  })

  ipcMain.handle('win:getAlwaysOnTop', async () => {
    if (!mainWindow) return false
    return mainWindow.isAlwaysOnTop()
  })

  ipcMain.handle('pickFolder', async () => {
    const dir = await openFolderDialog()
    if (typeof dir === 'string' && dir.length > 0) {
      lastRootDir = path.normalize(dir)
      await pushRecentDir(lastRootDir)
      void setupMenu()
    }
    return dir
  })

  ipcMain.handle('scanFbx', async (_evt, rootDir: string) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return []
    lastRootDir = path.normalize(rootDir)
    await pushRecentDir(lastRootDir)
    void setupMenu()
    return walkFbxFiles(rootDir)
  })

  ipcMain.handle('file:read', async (_evt, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return null
    const p = path.normalize(filePath)
    try {
      if (!isPathUnderRoot(p)) return null
      if (!fssync.existsSync(p)) return null
      const buf = await fs.readFile(p)
      return buf
    } catch {
      return null
    }
  })

  ipcMain.handle('file:exists', async (_evt, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return false
    const p = path.normalize(filePath)
    try {
      if (!isPathUnderRoot(p)) return false
      return fssync.existsSync(p)
    } catch {
      return false
    }
  })

  ipcMain.handle('file:stat', async (_evt, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return null
    const p = path.normalize(filePath)
    try {
      if (!isPathUnderRoot(p)) return null
      const st = await fs.stat(p)
      return { mtimeMs: Number(st.mtimeMs), size: Number(st.size) }
    } catch {
      return null
    }
  })

  ipcMain.handle('file:writeBinary', async (_evt, filePath: string, data: Uint8Array) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return false
    const p = path.normalize(filePath)
    try {
      if (!isPathUnderRoot(p)) return false
      if (!(data instanceof Uint8Array)) return false
      await fs.mkdir(path.dirname(p), { recursive: true })
      await fs.writeFile(p, data)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('file:delete', async (_evt, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return false
    const p = path.normalize(filePath)
    const pAbs0 = path.resolve(p)
    const pAbs = process.platform === 'win32' ? pAbs0.toLowerCase() : pAbs0
    const thumbsSeg = process.platform === 'win32' ? `${path.sep}_thumbs${path.sep}`.toLowerCase() : `${path.sep}_thumbs${path.sep}`
    try {
      if (!isPathUnderRoot(p)) return false
      if (!pAbs.endsWith('.png')) return false
      if (!pAbs.includes(thumbsSeg)) return false
      if (!fssync.existsSync(p)) return false
      await fs.unlink(p)
      await pruneEmptyDirsUp(path.dirname(p), path.resolve(lastRootDir ?? ''))
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('cache:deleteGlbRel', async (_evt, rootDir: string, rel: string) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return false
    if (typeof rel !== 'string' || rel.length === 0) return false
    const r = path.normalize(rootDir)
    lastRootDir = r
    const p = path.normalize(path.join(r, rel))
    const cacheRoot = glbCacheRootAbs(r)
    const cacheRootAbs = path.resolve(cacheRoot)
    const pAbs = path.resolve(p)
    if (!isPathUnderRoot(pAbs)) return false
    if (!(pAbs === cacheRootAbs || pAbs.startsWith(cacheRootAbs + path.sep))) return false
    try {
      await fs.rm(pAbs, { force: true })
      await pruneEmptyDirsUp(path.dirname(pAbs), cacheRootAbs)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('viewport:screenshot', async (_evt, rect: any, filePath: string) => {
    if (!mainWindow) return null
    if (typeof filePath !== 'string' || filePath.length === 0) return null
    const p = path.normalize(filePath)
    if (!isPathUnderRoot(p)) return null
    if (!fssync.existsSync(p)) return null
    const r = normalizeCaptureRect(rect)
    if (!r) return null
    try {
      const outPath = await ensureUniquePngPath(p)
      if (!isPathUnderRoot(outPath)) return null
      await fs.mkdir(path.dirname(outPath), { recursive: true })
      const img = await mainWindow.webContents.capturePage(r)
      await fs.writeFile(outPath, img.toPNG())
      return outPath
    } catch {
      return null
    }
  })

  ipcMain.handle('thumbs:scan', async (_evt, rootDir: string) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return []
    const r = path.normalize(rootDir)
    lastRootDir = r
    if (!fssync.existsSync(r)) return []
    return walkThumbPngs(r)
  })

  ipcMain.handle('glbCache:scan', async (_evt, rootDir: string) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return []
    const r = path.normalize(rootDir)
    lastRootDir = r
    if (!fssync.existsSync(r)) return []
    return walkGlbCacheRels(r)
  })

  ipcMain.handle('failures:append', async (_evt, rootDir: string, item: any) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return false
    const r = path.normalize(rootDir)
    lastRootDir = r
    if (!fssync.existsSync(r)) return false
    const outPath = path.join(r, '_fbxtool_failed_parse.ndjson')
    if (!isPathUnderRoot(outPath)) return false

    const rel = typeof item?.rel === 'string' ? normalizeRel(item.rel) : ''
    const stage = typeof item?.stage === 'string' ? String(item.stage).slice(0, 60) : 'parseFbx'
    const error = typeof item?.error === 'string' ? String(item.error).slice(0, 2000) : String(item?.error ?? '').slice(0, 2000)
    const stack = typeof item?.stack === 'string' ? String(item.stack).slice(0, 2000) : ''
    const at = typeof item?.at === 'string' && item.at ? String(item.at) : new Date().toISOString()

    let mtimeMs: number | null = null
    let size: number | null = null
    if (rel) {
      const abs = path.join(r, rel)
      if (isPathUnderRoot(abs) && fssync.existsSync(abs)) {
        try {
          const st = await fs.stat(abs)
          mtimeMs = Number(st.mtimeMs)
          size = Number(st.size)
        } catch {}
      }
    }

    const record = { at, rel, stage, error, stack, mtimeMs, size }
    try {
      await fs.appendFile(outPath, JSON.stringify(record) + '\n', 'utf-8')
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('index:load', async (_evt, rootDir: string) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return null
    const r = path.normalize(rootDir)
    lastRootDir = r
    if (!fssync.existsSync(r)) return null
    const p = indexFilePath(r)
    if (!isPathUnderRoot(p)) return null
    try {
      const parsed = await readJsonFileMaybe(p)
      if (!parsed) return null
      const glbSidecar = await readJsonFileMaybe(indexSectionFilePath(r, resolveIndexSectionFileName(parsed, 'glbCache')))
      const motionSidecar = await readJsonFileMaybe(indexSectionFilePath(r, resolveIndexSectionFileName(parsed, 'motionFeatures')))
      if (glbSidecar && typeof glbSidecar === 'object') parsed.glbCache = glbSidecar
      if (motionSidecar && typeof motionSidecar === 'object') parsed.motionFeatures = motionSidecar
      return parsed
    } catch {
      return null
    }
  })

  ipcMain.handle('index:save', async (_evt, rootDir: string, payload: any) => {
    if (typeof rootDir !== 'string' || rootDir.length === 0) return false
    const r = path.normalize(rootDir)
    lastRootDir = r
    if (!fssync.existsSync(r)) return false
    const p = indexFilePath(r)
    if (!isPathUnderRoot(p)) return false
    const safe = sanitizeIndexPayload(payload)
    if (!safe) return false
    const currentDoc = await readJsonFileMaybe(p)
    const glbSnapshot = await prepareIndexSectionSnapshot({
      rootDir: r,
      currentDoc,
      section: 'glbCache',
      nextData: safe.glbCache ?? {}
    })
    const motionSnapshot = await prepareIndexSectionSnapshot({
      rootDir: r,
      currentDoc,
      section: 'motionFeatures',
      nextData: safe.motionFeatures ?? {}
    })
    const glbSectionPath = indexSectionFilePath(r, glbSnapshot.fileName)
    const motionSectionPath = indexSectionFilePath(r, motionSnapshot.fileName)
    if (!isPathUnderRoot(glbSectionPath) || !isPathUnderRoot(motionSectionPath)) return false
    const doc = {
      version: safe.version ?? 1,
      note: 'FBXTool 动作库索引缓存（FBX/图集/GLB 缓存索引），请勿删除。删除后下次打开会重新扫描/重建。',
      root: r,
      updatedAt: new Date().toISOString(),
      fbx: safe.fbx ?? { files: [] },
      thumbs: safe.thumbs ?? { files: [] },
      thumbHash: safe.thumbHash ?? {},
      sections: {
        strategy: 'sidecar-v2',
        glbCache: glbSnapshot.fileName,
        motionFeatures: motionSnapshot.fileName,
        glbCacheCount: Object.keys(safe.glbCache ?? {}).length,
        motionFeatureCount: Object.keys(safe.motionFeatures ?? {}).length
      }
    }
    return runSerializedIndexWrite(async () => {
      try {
        if (glbSnapshot.writePath) await writeJsonAtomicIfChanged(glbSnapshot.writePath, glbSnapshot.text)
        if (motionSnapshot.writePath) await writeJsonAtomicIfChanged(motionSnapshot.writePath, motionSnapshot.text)
        await writeJsonAtomicIfChanged(p, JSON.stringify(doc, null, 2))
        await pruneStaleIndexSectionFiles(r, new Set([glbSnapshot.fileName, motionSnapshot.fileName]))
        return true
      } catch {
        return false
      }
    })
  })

  ipcMain.handle('shell:showItemInFolder', async (_evt, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) return false
    const p = path.normalize(filePath)
    if (!isPathUnderRoot(p)) return false
    try {
      shell.showItemInFolder(p)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('shell:openPath', async (_evt, targetPath: string) => {
    if (typeof targetPath !== 'string' || targetPath.length === 0) return false
    const p = path.normalize(targetPath)
    if (!isPathUnderRoot(p)) return false
    try {
      const res = await shell.openPath(p)
      return !res
    } catch {
      return false
    }
  })

  ipcMain.handle('tags:getAll', async () => readTagDb())

  ipcMain.handle('tags:setForFile', async (_evt, filePath: string, tags: string[]) => {
    const db = await readTagDb()
    const normPath = path.normalize(filePath)
    db[normPath] = Array.from(new Set(tags.map((t) => String(t).trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b)
    )
    await writeTagDb(db)
    return db[normPath]
  })

  createWindow()
  void setupMenu()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
