import * as fs from 'node:fs/promises'
import * as path from 'node:path'

globalThis.window = globalThis.window ?? globalThis
globalThis.URL =
  globalThis.URL ??
  ({
    createObjectURL: () => 'blob:stub',
    revokeObjectURL: () => {}
  })

const fakeEl = () => ({
  style: {},
  addEventListener: () => {},
  removeEventListener: () => {},
  setAttribute: () => {},
  getContext: () => null
})

globalThis.document =
  globalThis.document ??
  ({
    createElementNS: () => fakeEl(),
    createElement: () => fakeEl(),
    addEventListener: () => {},
    removeEventListener: () => {}
  })

const THREE = await import('three')
const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
}

async function main() {
  const f = process.argv[2]
  if (!f) {
    console.log('Usage: node scripts/find-skeleton-crash.mjs <fbx>')
    process.exit(2)
  }
  const abs = path.resolve(process.cwd(), f)
  const buf = await fs.readFile(abs)
  const loader = new FBXLoader()
  const root = loader.parse(toArrayBuffer(buf), '')
  root.updateMatrixWorld(true)

  const crashes = []
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return
    try {
      o.skeleton.update()
    } catch (e) {
      crashes.push({ mesh: o.name || null, error: String(e?.message ?? e), stack: String(e?.stack ?? '') })
    }
  })

  console.log(JSON.stringify({ file: f, skinned: crashes.length, crashes }, null, 2))
}

main()

