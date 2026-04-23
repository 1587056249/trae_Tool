export type TagDb = Record<string, string[]>

export type DirNode = {
  name: string
  fullPath: string
  children: DirNode[]
}

export type FileEntry = { path: string; rel: string; dirRel: string }

export type ThumbEntry = { pngPath: string; rel: string; key: string; base: string; dirRel: string }

