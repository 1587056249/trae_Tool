import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('fbxTool', {
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  scanFbx: (rootDir: string) => ipcRenderer.invoke('scanFbx', rootDir),
  scanThumbs: (rootDir: string) => ipcRenderer.invoke('thumbs:scan', rootDir),
  scanGlbCache: (rootDir: string) => ipcRenderer.invoke('glbCache:scan', rootDir),
  failuresAppend: (rootDir: string, item: any) => ipcRenderer.invoke('failures:append', rootDir, item),
  indexLoad: (rootDir: string) => ipcRenderer.invoke('index:load', rootDir),
  indexSave: (rootDir: string, payload: any) => ipcRenderer.invoke('index:save', rootDir, payload),
  tagsGetAll: () => ipcRenderer.invoke('tags:getAll'),
  tagsSetForFile: (filePath: string, tags: string[]) => ipcRenderer.invoke('tags:setForFile', filePath, tags),
  readFile: (filePath: string) => ipcRenderer.invoke('file:read', filePath),
  fileExists: (filePath: string) => ipcRenderer.invoke('file:exists', filePath),
  fileStat: (filePath: string) => ipcRenderer.invoke('file:stat', filePath),
  fileWriteBinary: (filePath: string, data: Uint8Array) => ipcRenderer.invoke('file:writeBinary', filePath, data),
  fileDelete: (filePath: string) => ipcRenderer.invoke('file:delete', filePath),
  cacheDeleteGlbRel: (rootDir: string, rel: string) => ipcRenderer.invoke('cache:deleteGlbRel', rootDir, rel),
  screenshotViewport: (rect: { x: number; y: number; width: number; height: number }, filePath: string) =>
    ipcRenderer.invoke('viewport:screenshot', rect, filePath),
  shellShowItemInFolder: (filePath: string) => ipcRenderer.invoke('shell:showItemInFolder', filePath),
  shellOpenPath: (targetPath: string) => ipcRenderer.invoke('shell:openPath', targetPath),
  clipboardWriteText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
  winSetAlwaysOnTop: (on: boolean) => ipcRenderer.invoke('win:setAlwaysOnTop', on),
  winGetAlwaysOnTop: () => ipcRenderer.invoke('win:getAlwaysOnTop'),
  configGet: (key: string) => ipcRenderer.invoke('config:get', key),
  configSet: (key: string, val: any) => ipcRenderer.invoke('config:set', key, val),
  onMenuOpenFolder: (cb: (dir: string) => void) => {
    ipcRenderer.on('menu:openFolder', (_evt, dir: unknown) => {
      if (typeof dir === 'string') cb(dir)
    })
  },
  onMenuBuildIndex: (cb: () => void) => {
    ipcRenderer.on('menu:buildIndex', () => cb())
  },
  onMenuModelScaleCycle: (cb: () => void) => {
    ipcRenderer.on('menu:modelScaleCycle', () => cb())
  },
  onMenuModelScaleReset: (cb: () => void) => {
    ipcRenderer.on('menu:modelScaleReset', () => cb())
  },
  onMenuBuildMotionIndex: (cb: () => void) => {
    ipcRenderer.on('menu:buildMotionIndex', () => cb())
  },
  onMenuBuildGlb: (cb: () => void) => {
    ipcRenderer.on('menu:buildGlb', () => cb())
  },
  onMenuBuildGlbCurrentDir: (cb: () => void) => {
    ipcRenderer.on('menu:buildGlbCurrentDir', () => cb())
  },
  onMenuRescanThumbs: (cb: () => void) => {
    ipcRenderer.on('menu:rescanThumbs', () => cb())
  },
  onMenuBatchCaptureThumbs: (cb: () => void) => {
    ipcRenderer.on('menu:batchCaptureThumbs', () => cb())
  },
  onMenuClearThumbsForVisible: (cb: () => void) => {
    ipcRenderer.on('menu:clearThumbsForVisible', () => cb())
  },
  onMenuCleanInvalidCache: (cb: () => void) => {
    ipcRenderer.on('menu:cleanInvalidCache', () => cb())
  },
  onMenuSetEnv: (cb: (on: boolean) => void) => {
    ipcRenderer.on('menu:setEnv', (_evt, on: unknown) => {
      cb(Boolean(on))
    })
  }
})
