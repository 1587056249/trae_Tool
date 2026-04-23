export function formatBytes(n: number) {
  const v = Number(n)
  if (!Number.isFinite(v) || v < 0) return ''
  const kb = 1024
  const mb = kb * 1024
  const gb = mb * 1024
  if (v >= gb) return `${(v / gb).toFixed(2)}GB`
  if (v >= mb) return `${(v / mb).toFixed(1)}MB`
  if (v >= kb) return `${Math.round(v / kb)}KB`
  return `${Math.round(v)}B`
}

export function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n))
}

export function readCssPxVar(name: string, fallback: number) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const v = Number.parseFloat(raw)
  return Number.isFinite(v) ? v : fallback
}

export function setCssPxVar(name: string, px: number) {
  document.documentElement.style.setProperty(name, `${Math.round(px)}px`)
}

