export {}

declare global {
  interface Window {
    fbxTool: {
      pickFolder: () => Promise<string | null>
      scanFbx: (rootDir: string) => Promise<Array<{ path: string; rel: string; dirRel: string }>>
      tagsGetAll: () => Promise<Record<string, string[]>>
      tagsSetForFile: (filePath: string, tags: string[]) => Promise<string[]>
      readFile: (filePath: string) => Promise<Uint8Array | null>
      clipboardWriteText: (text: string) => Promise<boolean>
      winSetAlwaysOnTop: (on: boolean) => Promise<boolean>
      winGetAlwaysOnTop: () => Promise<boolean>
      onMenuOpenFolder: (cb: (dir: string) => void) => void
    }
  }
}

