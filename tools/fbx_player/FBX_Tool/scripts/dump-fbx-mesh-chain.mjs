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

function round3(n) {
  return Math.round(n * 1000) / 1000
}

function decompose(m) {
  const p = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const s = new THREE.Vector3()
  m.decompose(p, q, s)
  return { p: { x: round3(p.x), y: round3(p.y), z: round3(p.z) }, s: { x: round3(s.x), y: round3(s.y), z: round3(s.z) }, det: round3(m.determinant()) }
}

function decomposeMat4(m) {
  return decompose(m)
}

async function dump(filePath) {
  const abs = path.resolve(process.cwd(), filePath)
  const buf = await fs.readFile(abs)
  const loader = new FBXLoader()
  const root = loader.parse(toArrayBuffer(buf), '')
  root.updateMatrixWorld(true)

  const out = { file: filePath, meshes: [] }
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return
    const chain = []
    let cur = o
    let depth = 0
    while (cur && depth < 12) {
      chain.push({
        name: cur.name || cur.type,
        type: cur.type,
        local: { p: { x: round3(cur.position.x), y: round3(cur.position.y), z: round3(cur.position.z) }, s: { x: round3(cur.scale.x), y: round3(cur.scale.y), z: round3(cur.scale.z) } },
        world: decompose(cur.matrixWorld)
      })
      cur = cur.parent
      depth++
    }
    out.meshes.push({
      name: o.name || null,
      boneCount: o.skeleton?.bones?.length ?? null,
      bind: o.bindMatrix ? decomposeMat4(o.bindMatrix) : null,
      bindInv: o.bindMatrixInverse ? decomposeMat4(o.bindMatrixInverse) : null,
      chain
    })
  })

  console.log(JSON.stringify(out, null, 2))
}

async function main() {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.log('Usage: node scripts/dump-fbx-mesh-chain.mjs <fbx1> ...')
    process.exit(2)
  }
  for (const f of files) await dump(f)
}

main()
