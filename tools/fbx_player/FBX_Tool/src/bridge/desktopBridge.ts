export type DesktopBridgeApi = {
  pickFolder: () => Promise<string | null>
  scanFbx: (rootDir: string) => Promise<Array<{ path: string; rel: string; dirRel: string }>>
  scanThumbs: (rootDir: string) => Promise<Array<{ pngPath: string; rel: string }>>
  scanGlbCache: (rootDir: string) => Promise<string[]>
  failuresAppend: (rootDir: string, item: any) => Promise<boolean>
  indexLoad: (rootDir: string) => Promise<any>
  indexSave: (rootDir: string, payload: any) => Promise<boolean>
  tagsGetAll: () => Promise<Record<string, string[]>>
  tagsSetForFile: (filePath: string, tags: string[]) => Promise<string[]>
  readFile: (filePath: string) => Promise<Uint8Array | null>
  fileExists: (filePath: string) => Promise<boolean>
  fileStat: (filePath: string) => Promise<{ mtimeMs: number; size: number } | null>
  fileWriteBinary: (filePath: string, data: Uint8Array) => Promise<boolean>
  fileDelete: (filePath: string) => Promise<boolean>
  cacheDeleteGlbRel: (rootDir: string, rel: string) => Promise<boolean>
  screenshotViewport: (
    rect: { x: number; y: number; width: number; height: number },
    filePath: string
  ) => Promise<string | null>
  shellShowItemInFolder: (filePath: string) => Promise<boolean>
  shellOpenPath: (targetPath: string) => Promise<boolean>
  clipboardWriteText: (text: string) => Promise<boolean>
  winSetAlwaysOnTop: (on: boolean) => Promise<boolean>
  winGetAlwaysOnTop: () => Promise<boolean>
  onMenuOpenFolder: (cb: (dir: string) => void) => void
  onMenuBuildIndex: (cb: () => void) => void
  onMenuModelScaleCycle: (cb: () => void) => void
  onMenuModelScaleReset: (cb: () => void) => void
  onMenuBuildMotionIndex: (cb: () => void) => void
  onMenuBuildGlb: (cb: () => void) => void
  onMenuBuildGlbCurrentDir: (cb: () => void) => void
  onMenuRescanThumbs: (cb: () => void) => void
  onMenuBatchCaptureThumbs: (cb: () => void) => void
  onMenuClearThumbsForVisible: (cb: () => void) => void
  onMenuCleanInvalidCache: (cb: () => void) => void
  onMenuSetEnv: (cb: (on: boolean) => void) => void
  configGet: (key: string) => Promise<any>
  configSet: (key: string, val: any) => Promise<void>
}

export class DesktopBridge {
  constructor(public readonly api: DesktopBridgeApi) {}
}

export function getDesktopBridge() {
  const api = (window as any).fbxTool as DesktopBridgeApi | undefined
  if (!api) return null
  return new DesktopBridge(api)
}
