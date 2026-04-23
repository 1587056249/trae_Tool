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

function countMissingBones(root) {
  const out = []
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return
    const bones = o.skeleton.bones
    let missing = 0
    for (let i = 0; i < bones.length; i++) if (!bones[i]) missing++
    if (missing) out.push({ mesh: o.name || null, bones: bones.length, missing })
  })
  return out
}

function fixSkinnedMeshMissingBones(root) {
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return
    const bones = o.skeleton.bones
    let changed = false
    for (let i = 0; i < bones.length; i++) {
      if (bones[i]) continue
      const b = new THREE.Bone()
      b.name = `__missingBone_${i}`
      bones[i] = b
      changed = true
    }
    if (!changed) return
    o.skeleton.boneInverses = bones.map(() => new THREE.Matrix4())
    o.skeleton.calculateInverses()
  })
}

async function main() {
  const f = process.argv[2]
  if (!f) {
    console.log('Usage: node scripts/check-missing-bones.mjs <fbx>')
    process.exit(2)
  }
  const abs = path.resolve(process.cwd(), f)
  const buf = await fs.readFile(abs)
  const loader = new FBXLoader()
  const root = loader.parse(toArrayBuffer(buf), '')
  const before = countMissingBones(root)
  fixSkinnedMeshMissingBones(root)
  const after = countMissingBones(root)
  console.log(JSON.stringify({ file: f, before, after }, null, 2))
}

main()

