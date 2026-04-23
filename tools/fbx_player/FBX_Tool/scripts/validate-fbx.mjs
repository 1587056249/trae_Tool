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

function boxSize(root) {
  const box = new THREE.Box3().setFromObject(root)
  const size = box.getSize(new THREE.Vector3())
  return { x: size.x, y: size.y, z: size.z }
}

function isBadSize(s) {
  return !Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z) || s.x > 1e6 || s.y > 1e6 || s.z > 1e6
}

async function testFile(filePath) {
  const abs = path.resolve(process.cwd(), filePath)
  const buf = await fs.readFile(abs)
  const loader = new FBXLoader()
  const root = loader.parse(toArrayBuffer(buf), '')
  const clips = Array.isArray(root.animations) ? root.animations : []

  const s0 = boxSize(root)
  const out = { file: filePath, clips: clips.length, t0: s0, t1: null, t10: null, bad: false }

  if (clips.length === 0) {
    out.bad = isBadSize(s0)
    return out
  }

  const mixer = new THREE.AnimationMixer(root)
  const action = mixer.clipAction(clips[0])
  action.reset()
  action.play()

  mixer.setTime(0)
  const s1 = boxSize(root)
  out.t1 = s1

  mixer.setTime(Math.min(10 / 30, clips[0].duration || 0))
  const s10 = boxSize(root)
  out.t10 = s10

  out.bad = isBadSize(s0) || isBadSize(s1) || isBadSize(s10)
  return out
}

async function main() {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.log('Usage: node scripts/validate-fbx.mjs <fbx1> <fbx2> ...')
    process.exit(2)
  }
  const results = []
  for (const f of files) {
    try {
      results.push(await testFile(f))
    } catch (e) {
      results.push({ file: f, error: String(e?.message ?? e) })
    }
  }
  console.log(JSON.stringify(results, null, 2))
}

main()
