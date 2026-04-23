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

function safeNum(x) {
  return Number.isFinite(x) ? x : null
}

function statsInit() {
  return {
    bones: 0,
    nonUniformScaleBones: 0,
    negativeDetBones: 0,
    nanBones: 0,
    maxPosMag: 0,
    maxScale: 0,
    minScale: null,
    maxMatrixAbs: 0
  }
}

function analyzeObject(root) {
  const out = {
    bbox: null,
    spheres: null,
    meshes: 0,
    skinnedMeshes: 0,
    bones: 0,
    skinSamples: [],
    meshBoxesTop: [],
    rest: statsInit(),
    t0: statsInit(),
    t10: statsInit()
  }

  const box = new THREE.Box3().setFromObject(root)
  const size = box.getSize(new THREE.Vector3())
  const sphere = new THREE.Sphere()
  box.getBoundingSphere(sphere)
  out.bbox = { x: size.x, y: size.y, z: size.z }
  out.spheres = { r: sphere.radius, cx: sphere.center.x, cy: sphere.center.y, cz: sphere.center.z }

  const tmpBox = new THREE.Box3()
  const tmpSize = new THREE.Vector3()
  const tmpPos = new THREE.Vector3()
  const tmpQuat = new THREE.Quaternion()
  const tmpScale = new THREE.Vector3()
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    if (o.type === 'Bone') out.bones++
    const anyObj = o
    if (anyObj.isMesh) {
      out.meshes++
      const geo = anyObj.geometry
      if (geo) {
        if (!geo.boundingBox) geo.computeBoundingBox()
        tmpBox.copy(geo.boundingBox)
        tmpBox.applyMatrix4(anyObj.matrixWorld)
        tmpBox.getSize(tmpSize)
        anyObj.matrixWorld.decompose(tmpPos, tmpQuat, tmpScale)
        const det = anyObj.matrixWorld.determinant()
        const maxDim = Math.max(tmpSize.x, tmpSize.y, tmpSize.z)
        out.meshBoxesTop.push({
          name: anyObj.name || null,
          isSkinnedMesh: Boolean(anyObj.isSkinnedMesh),
          maxDim,
          size: { x: tmpSize.x, y: tmpSize.y, z: tmpSize.z },
          mwScale: { x: tmpScale.x, y: tmpScale.y, z: tmpScale.z },
          mwDet: det
        })
      }
    }
    if (o.isSkinnedMesh) out.skinnedMeshes++
  })
  out.meshBoxesTop.sort((a, b) => b.maxDim - a.maxDim)
  out.meshBoxesTop = out.meshBoxesTop.slice(0, 8)
  return out
}

function sampleSkin(mesh, samples = 800) {
  const geo = mesh.geometry
  const posAttr = geo.getAttribute('position')
  const si = geo.getAttribute('skinIndex')
  const sw = geo.getAttribute('skinWeight')
  if (!posAttr || !si || !sw || !mesh.skeleton) return null

  mesh.updateMatrixWorld(true)
  mesh.skeleton.update()

  const boneCount = mesh.skeleton.bones.length
  const boneMats = mesh.skeleton.boneMatrices
  const bind = mesh.bindMatrix
  const bindInv = mesh.bindMatrixInverse

  const tmp4 = new THREE.Vector4()
  const skinned = new THREE.Vector4()
  const mat = new THREE.Matrix4()
  const out = {
    vertices: posAttr.count,
    boneCount,
    maxSkinIndex: -1,
    outOfRange: 0,
    badWeight: 0,
    maxSkinnedPosMag: 0,
    maxSkinnedPosMagAfterBindInv: 0,
    maxPosAttrMag: 0,
    exactMaxSkinnedPosMagAfterBindInv: null
  }

  const step = Math.max(1, Math.floor(posAttr.count / samples))
  for (let i = 0; i < posAttr.count; i += step) {
    const x = posAttr.getX(i)
    const y = posAttr.getY(i)
    const z = posAttr.getZ(i)
    const pm = Math.hypot(x, y, z)
    if (pm > out.maxPosAttrMag) out.maxPosAttrMag = pm
    tmp4.set(x, y, z, 1).applyMatrix4(bind)

    const idx = [si.getX(i), si.getY(i), si.getZ(i), si.getW ? si.getW(i) : 0].map((v) => Math.round(v))
    const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW ? sw.getW(i) : 0].map((v) => (Number.isFinite(v) ? v : 0))
    const sum = w[0] + w[1] + w[2] + w[3]
    if (Math.abs(sum - 1) > 0.05) out.badWeight++

    for (const id of idx) out.maxSkinIndex = Math.max(out.maxSkinIndex, id)
    for (const id of idx) if (id < 0 || id >= boneCount) out.outOfRange++

    skinned.set(0, 0, 0, 0)
    for (let k = 0; k < 4; k++) {
      const id = idx[k]
      const wk = w[k]
      if (wk === 0) continue
      if (id < 0 || id >= boneCount) continue
      mat.fromArray(boneMats, id * 16)
      const v4 = tmp4.clone().applyMatrix4(mat).multiplyScalar(wk)
      skinned.add(v4)
    }

    const mag = Math.hypot(skinned.x, skinned.y, skinned.z)
    if (mag > out.maxSkinnedPosMag) out.maxSkinnedPosMag = mag

    const vOut = skinned.clone().applyMatrix4(bindInv)
    const mag2 = Math.hypot(vOut.x, vOut.y, vOut.z)
    if (mag2 > out.maxSkinnedPosMagAfterBindInv) out.maxSkinnedPosMagAfterBindInv = mag2
  }

  if (posAttr.count <= 400000) {
    const b = bind.elements
    const bi = bindInv.elements
    const bone = boneMats
    const v = new Float32Array(4)
    let best = 0
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i)
      const y = posAttr.getY(i)
      const z = posAttr.getZ(i)

      v[0] = b[0] * x + b[4] * y + b[8] * z + b[12]
      v[1] = b[1] * x + b[5] * y + b[9] * z + b[13]
      v[2] = b[2] * x + b[6] * y + b[10] * z + b[14]
      v[3] = b[3] * x + b[7] * y + b[11] * z + b[15]

      const idx0 = Math.round(si.getX(i))
      const idx1 = Math.round(si.getY(i))
      const idx2 = Math.round(si.getZ(i))
      const idx3 = si.getW ? Math.round(si.getW(i)) : 0

      const w0 = Number.isFinite(sw.getX(i)) ? sw.getX(i) : 0
      const w1 = Number.isFinite(sw.getY(i)) ? sw.getY(i) : 0
      const w2 = Number.isFinite(sw.getZ(i)) ? sw.getZ(i) : 0
      const w3 = sw.getW && Number.isFinite(sw.getW(i)) ? sw.getW(i) : 0

      let sx = 0
      let sy = 0
      let sz = 0
      let swsum = 0

      const add = (id, w) => {
        if (w === 0) return
        if (id < 0 || id >= boneCount) return
        const o = id * 16
        const x2 = bone[o + 0] * v[0] + bone[o + 4] * v[1] + bone[o + 8] * v[2] + bone[o + 12] * v[3]
        const y2 = bone[o + 1] * v[0] + bone[o + 5] * v[1] + bone[o + 9] * v[2] + bone[o + 13] * v[3]
        const z2 = bone[o + 2] * v[0] + bone[o + 6] * v[1] + bone[o + 10] * v[2] + bone[o + 14] * v[3]
        sx += x2 * w
        sy += y2 * w
        sz += z2 * w
        swsum += w
      }

      add(idx0, w0)
      add(idx1, w1)
      add(idx2, w2)
      add(idx3, w3)
      if (swsum === 0) continue

      const x3 = bi[0] * sx + bi[4] * sy + bi[8] * sz + bi[12]
      const y3 = bi[1] * sx + bi[5] * sy + bi[9] * sz + bi[13]
      const z3 = bi[2] * sx + bi[6] * sy + bi[10] * sz + bi[14]

      const m = Math.hypot(x3, y3, z3)
      if (m > best) best = m
    }
    out.exactMaxSkinnedPosMagAfterBindInv = best
  }

  return out
}

function analyzeBones(root, targetStats) {
  root.updateMatrixWorld(true)
  const v = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const s = new THREE.Vector3()
  const m = new THREE.Matrix4()
  const e = m.elements

  root.traverse((o) => {
    if (o.type !== 'Bone') return
    targetStats.bones++
    m.copy(o.matrixWorld)
    let localMaxAbs = 0
    for (let i = 0; i < 16; i++) {
      const abs = Math.abs(e[i])
      if (abs > localMaxAbs) localMaxAbs = abs
      if (!Number.isFinite(e[i])) targetStats.nanBones++
    }
    if (localMaxAbs > targetStats.maxMatrixAbs) targetStats.maxMatrixAbs = localMaxAbs

    const det = m.determinant()
    if (Number.isFinite(det) && det < 0) targetStats.negativeDetBones++

    m.decompose(v, q, s)
    const sx = Math.abs(s.x)
    const sy = Math.abs(s.y)
    const sz = Math.abs(s.z)
    const maxS = Math.max(sx, sy, sz)
    const minS = Math.min(sx, sy, sz)
    if (targetStats.minScale == null || minS < targetStats.minScale) targetStats.minScale = minS
    if (maxS > targetStats.maxScale) targetStats.maxScale = maxS
    if (minS > 0 && maxS / minS > 1.02) targetStats.nonUniformScaleBones++

    const posMag = v.length()
    if (posMag > targetStats.maxPosMag) targetStats.maxPosMag = posMag
  })
}

async function testFile(filePath) {
  const abs = path.resolve(process.cwd(), filePath)
  const buf = await fs.readFile(abs)
  const loader = new FBXLoader()
  const root = loader.parse(toArrayBuffer(buf), '')
  const clips = Array.isArray(root.animations) ? root.animations : []

  const out = {
    file: filePath,
    clips: clips.length,
    clip0: clips[0]?.name ?? null,
    duration: clips[0]?.duration ?? null,
    analysis: analyzeObject(root)
  }

  analyzeBones(root, out.analysis.rest)
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return
    const s = sampleSkin(o)
    if (s) out.analysis.skinSamples.push(s)
  })
  if (clips.length) {
    const mixer = new THREE.AnimationMixer(root)
    const action = mixer.clipAction(clips[0])
    action.reset()
    action.play()

    mixer.setTime(0)
    analyzeBones(root, out.analysis.t0)
    out.analysis.skinSamples_t0 = []
    root.traverse((o) => {
      if (!o.isSkinnedMesh) return
      const s = sampleSkin(o)
      if (s) out.analysis.skinSamples_t0.push(s)
    })

    const t = Math.min(10 / 30, clips[0].duration || 0)
    mixer.setTime(t)
    analyzeBones(root, out.analysis.t10)
    out.analysis.skinSamples_t10 = []
    root.traverse((o) => {
      if (!o.isSkinnedMesh) return
      const s = sampleSkin(o)
      if (s) out.analysis.skinSamples_t10.push(s)
    })
  }

  return out
}

async function main() {
  const files = process.argv.slice(2)
  if (files.length === 0) {
    console.log('Usage: node scripts/analyze-fbx-skin.mjs <fbx1> <fbx2> ...')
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
