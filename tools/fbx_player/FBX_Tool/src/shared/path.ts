export function normalizeRel(rel: string) {
  return rel.replaceAll('\\', '/').replace(/^\/+/, '')
}

export function splitRel(rel: string) {
  return normalizeRel(rel).split('/').filter(Boolean)
}

export function joinRel(parts: string[]) {
  return parts.filter(Boolean).join('/')
}

export function dirOfRel(rel: string) {
  const parts = splitRel(rel)
  parts.pop()
  return joinRel(parts)
}

export function joinFsPath(root: string, rel: string) {
  const r = rel.replaceAll('/', '\\').replace(/^\\+/, '')
  const base = root.replaceAll('/', '\\').replace(/\\+$/, '')
  return base + '\\' + r
}

export function parentDir(p: string) {
  const s = p.replaceAll('/', '\\').replace(/\\+$/, '')
  const i = s.lastIndexOf('\\')
  if (i < 0) return s
  const out = s.slice(0, i)
  return out || s
}

export function relFromRoot(root: string, child: string) {
  const a = root.replaceAll('/', '\\').replace(/\\+$/, '')
  const b = child.replaceAll('/', '\\').replace(/\\+$/, '')
  const al = a.toLowerCase()
  const bl = b.toLowerCase()
  if (bl === al) return ''
  const prefix = al + '\\'
  if (bl.startsWith(prefix)) return normalizeRel(b.slice(a.length + 1))
  return ''
}

export function baseName(p: string) {
  const s = p.replaceAll('/', '\\').replace(/\\+$/, '')
  const parts = s.split('\\')
  return parts[parts.length - 1] || s
}

