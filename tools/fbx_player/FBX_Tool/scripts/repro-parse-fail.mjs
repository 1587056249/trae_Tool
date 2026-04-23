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

function maxAbsMatrixDiff(a, b) {
  let m = 0
  for (let i = 0; i < 16; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    if (d > m) m = d
  }
  return m
}

function fixSkinnedMeshMissingBones(root) {
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return
    const sk = o.skeleton
    const bones = Array.isArray(sk.bones) ? sk.bones : (sk.bones = [])
    let desired = bones.length
    if (desired === 0) {
      const geo = o.geometry
      const si = geo?.getAttribute?.('skinIndex')
      if (si && (si.count ?? 0) > 0) {
        const itemSizeI = Math.min(4, Math.max(1, si.itemSize ?? 4))
        const n = si.count ?? 0
        let maxI = -1
        const step = Math.max(1, Math.floor(n / 2048))
        for (let i = 0; i < n; i += step) {
          const idx = [
            itemSizeI >= 1 ? Math.round(Number(si.getX(i))) : 0,
            itemSizeI >= 2 ? Math.round(Number(si.getY(i))) : 0,
            itemSizeI >= 3 ? Math.round(Number(si.getZ(i))) : 0,
            itemSizeI >= 4 ? Math.round(Number(si.getW ? si.getW(i) : 0)) : 0
          ]
          for (const v of idx) {
            if (!Number.isFinite(v)) continue
            if (v > maxI) maxI = v
          }
        }
        if (maxI >= 0) desired = maxI + 1
      }
    }
    if (desired <= 0) return
    if (bones.length < desired) bones.length = desired
    for (let i = 0; i < desired; i++) {
      if (bones[i]) continue
      const b = new THREE.Bone()
      b.name = `__missingBone_${i}`
      bones[i] = b
    }
    sk.boneInverses = bones.map(() => new THREE.Matrix4())
    try {
      sk.calculateInverses()
    } catch {}
  })
}

function sanitizeSkinnedMeshSkinning(root) {
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return
    const boneCount = o.skeleton.bones?.length ?? 0
    if (boneCount <= 0) return
    const geo = o.geometry
    const si = geo?.getAttribute?.('skinIndex')
    const sw = geo?.getAttribute?.('skinWeight')
    if (!si || !sw) return
    const n = Math.min(si.count ?? 0, sw.count ?? 0)
    if (n <= 0) return
    const itemSizeI = Math.min(4, Math.max(1, si.itemSize ?? 4))
    const itemSizeW = Math.min(4, Math.max(1, sw.itemSize ?? 4))
    const max = boneCount - 1

    let need = false
    const step = Math.max(1, Math.floor(n / 1024))
    for (let i = 0; i < n; i += step) {
      const idx = [
        itemSizeI >= 1 ? Math.round(Number(si.getX(i))) : 0,
        itemSizeI >= 2 ? Math.round(Number(si.getY(i))) : 0,
        itemSizeI >= 3 ? Math.round(Number(si.getZ(i))) : 0,
        itemSizeI >= 4 ? Math.round(Number(si.getW ? si.getW(i) : 0)) : 0
      ]
      for (const ix of idx) {
        if (!Number.isFinite(ix) || ix < 0 || ix > max) {
          need = true
          break
        }
      }
      if (need) break
      const w = [
        itemSizeW >= 1 ? Number(sw.getX(i)) : 0,
        itemSizeW >= 2 ? Number(sw.getY(i)) : 0,
        itemSizeW >= 3 ? Number(sw.getZ(i)) : 0,
        itemSizeW >= 4 ? Number(sw.getW ? sw.getW(i) : 0) : 0
      ]
      for (const wx of w) {
        if (!Number.isFinite(wx)) {
          need = true
          break
        }
      }
      if (need) break
    }
    if (!need) return

    for (let i = 0; i < n; i++) {
      const idx = [
        itemSizeI >= 1 ? Math.round(Number(si.getX(i))) : 0,
        itemSizeI >= 2 ? Math.round(Number(si.getY(i))) : 0,
        itemSizeI >= 3 ? Math.round(Number(si.getZ(i))) : 0,
        itemSizeI >= 4 ? Math.round(Number(si.getW ? si.getW(i) : 0)) : 0
      ]
      for (let k = 0; k < idx.length; k++) {
        const v = idx[k]
        idx[k] = Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 0
      }
      if (itemSizeI >= 1) si.setX(i, idx[0])
      if (itemSizeI >= 2) si.setY(i, idx[1])
      if (itemSizeI >= 3) si.setZ(i, idx[2])
      if (itemSizeI >= 4 && si.setW) si.setW(i, idx[3])

      const w = [
        itemSizeW >= 1 ? Number(sw.getX(i)) : 0,
        itemSizeW >= 2 ? Number(sw.getY(i)) : 0,
        itemSizeW >= 3 ? Number(sw.getZ(i)) : 0,
        itemSizeW >= 4 ? Number(sw.getW ? sw.getW(i) : 0) : 0
      ].map((x) => (Number.isFinite(x) ? x : 0))
      const sum = w[0] + w[1] + w[2] + w[3]
      if (sum > 0) {
        if (itemSizeW >= 1) sw.setX(i, w[0] / sum)
        if (itemSizeW >= 2) sw.setY(i, w[1] / sum)
        if (itemSizeW >= 3) sw.setZ(i, w[2] / sum)
        if (itemSizeW >= 4 && sw.setW) sw.setW(i, w[3] / sum)
      } else {
        if (itemSizeW >= 1) sw.setX(i, 1)
        if (itemSizeW >= 2) sw.setY(i, 0)
        if (itemSizeW >= 3) sw.setZ(i, 0)
        if (itemSizeW >= 4 && sw.setW) sw.setW(i, 0)
      }
    }
    si.needsUpdate = true
    sw.needsUpdate = true
    try {
      o.normalizeSkinWeights?.()
    } catch {}
  })
}

function fixSkinnedMeshBindMatrices(root) {
  const tmpInv = new THREE.Matrix4()
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return
    tmpInv.copy(o.bindMatrix).invert()
    const diff = maxAbsMatrixDiff(tmpInv.elements, o.bindMatrixInverse.elements)
    if (diff <= 1e-4) return
    try {
      o.skeleton.update()
    } catch {}
    try {
      o.bind(o.skeleton, o.matrixWorld)
    } catch {}
  })
}

async function main() {
  const f = process.argv[2]
  if (!f) {
    console.log('Usage: node scripts/repro-parse-fail.mjs <fbx>')
    process.exit(2)
  }
  const abs = path.resolve(process.cwd(), f)
  const buf = await fs.readFile(abs)
  const loader = new FBXLoader()
  const root = loader.parse(toArrayBuffer(buf), '')
  fixSkinnedMeshMissingBones(root)
  sanitizeSkinnedMeshSkinning(root)
  fixSkinnedMeshBindMatrices(root)
  const clips = Array.isArray(root.animations) ? root.animations : []
  console.log('parsed, clips=', clips.length)

  try {
    console.log('box0', boxSize(root))
  } catch (e) {
    console.log('box0 error', e?.message)
    console.log(String(e?.stack ?? e))
  }

  if (clips.length) {
    const mixer = new THREE.AnimationMixer(root)
    const action = mixer.clipAction(clips[0])
    action.reset()
    action.play()
    try {
      mixer.setTime(0)
      console.log('setTime0 ok')
    } catch (e) {
      console.log('setTime0 error', e?.message)
      console.log(String(e?.stack ?? e))
    }
    try {
      console.log('boxAfter0', boxSize(root))
    } catch (e) {
      console.log('boxAfter0 error', e?.message)
      console.log(String(e?.stack ?? e))
    }
  }
}

main()
