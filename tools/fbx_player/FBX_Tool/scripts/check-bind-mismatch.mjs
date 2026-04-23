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

function maxAbsMatrixDiff(a, b) {
  let m = 0
  for (let i = 0; i < 16; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    if (d > m) m = d
  }
  return m
}

function isIdentityMatrix(m, eps = 1e-6) {
  const e = m.elements
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  for (let i = 0; i < 16; i++) if (Math.abs(e[i] - id[i]) > eps) return false
  return true
}

function fixSkinnedMeshBindMatrices(root) {
  const tmpInv = new THREE.Matrix4()
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return
    const mesh = o
    if (!mesh.skeleton) return
    tmpInv.copy(mesh.bindMatrix).invert()
    const diff = maxAbsMatrixDiff(tmpInv.elements, mesh.bindMatrixInverse.elements)
    if (diff <= 1e-4) return
    if (isIdentityMatrix(mesh.bindMatrix) && isIdentityMatrix(mesh.bindMatrixInverse)) return
    mesh.updateMatrixWorld(true)
    mesh.skeleton.update()
    mesh.bind(mesh.skeleton, mesh.matrixWorld)
  })
}

function collectMismatches(root) {
  const tmpInv = new THREE.Matrix4()
  const out = []
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return
    tmpInv.copy(o.bindMatrix).invert()
    const diff = maxAbsMatrixDiff(tmpInv.elements, o.bindMatrixInverse.elements)
    if (diff > 1e-4) {
      out.push({ name: o.name || null, diff })
    }
  })
  return out
}

async function main() {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.log('Usage: node scripts/check-bind-mismatch.mjs <fbx1> ...')
    process.exit(2)
  }
  for (const f of files) {
    const abs = path.resolve(process.cwd(), f)
    const buf = await fs.readFile(abs)
    const loader = new FBXLoader()
    const root = loader.parse(toArrayBuffer(buf), '')
    const before = collectMismatches(root)
    fixSkinnedMeshBindMatrices(root)
    const after = collectMismatches(root)
    console.log(JSON.stringify({ file: f, before, after }, null, 2))
  }
}

main()

