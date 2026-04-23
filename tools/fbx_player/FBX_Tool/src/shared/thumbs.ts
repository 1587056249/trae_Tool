import { normalizeRel } from './path'

export function stripThumbsDir(dirRel: string) {
  const d = normalizeRel(dirRel)
  if (!d) return ''
  return d.replace(/(^|\/)_thumbs$/i, '').replace(/\/+$/, '')
}

export function thumbKey(dirRel: string, base: string) {
  const d = normalizeRel(dirRel)
  return (d ? d + '/' : '') + base.toLowerCase()
}

