import * as THREE from 'three'

export function patchSkinnedMeshApplyBoneTransform() {
  const proto = THREE.SkinnedMesh.prototype as any
  if (proto.__fbxToolSafeApplyBoneTransform) return
  const original = proto.applyBoneTransform
  if (typeof original !== 'function') return
  proto.applyBoneTransform = function (index: number, target: THREE.Vector3) {
    const fallback = target.clone()
    try {
      return original.call(this, index, target)
    } catch {
      return target.copy(fallback)
    }
  }
  proto.__fbxToolSafeApplyBoneTransform = true
}

function maxAbsMatrixDiff(a: number[], b: number[]) {
  let m = 0
  for (let i = 0; i < 16; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    if (d > m) m = d
  }
  return m
}

function isIdentityMatrix(m: THREE.Matrix4, eps = 1e-6) {
  const e = m.elements
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  for (let i = 0; i < 16; i++) {
    if (Math.abs(e[i] - id[i]!) > eps) return false
  }
  return true
}

export function fixSkinnedMeshBindMatrices(root: THREE.Object3D) {
  const tmpInv = new THREE.Matrix4()
  root.updateMatrixWorld(true)
  root.traverse((o) => {
    const anyObj = o as any
    if (!anyObj?.isSkinnedMesh) return
    const mesh = anyObj as THREE.SkinnedMesh
    if (!mesh.skeleton) return
    const bind = mesh.bindMatrix
    const bindInv = mesh.bindMatrixInverse
    if (!bind || !bindInv) return

    tmpInv.copy(bind).invert()
    const diff = maxAbsMatrixDiff(tmpInv.elements, bindInv.elements)
    if (diff <= 1e-4) return

    if (isIdentityMatrix(bind) && isIdentityMatrix(bindInv)) return

    mesh.updateMatrixWorld(true)
    try {
      mesh.skeleton.update()
    } catch {}
    try {
      mesh.bind(mesh.skeleton, mesh.matrixWorld)
    } catch {}
  })
}

export function fixSkinnedMeshMissingBones(root: THREE.Object3D) {
  root.traverse((o) => {
    const anyObj = o as any
    if (!anyObj?.isSkinnedMesh) return
    const mesh = anyObj as THREE.SkinnedMesh
    const sk = mesh.skeleton
    if (!sk) return
    const rawBones: any = (sk as any).bones
    let bones: any[] = []
    if (Array.isArray(rawBones)) bones = rawBones
    else if (rawBones && typeof rawBones === 'object' && Number.isFinite(Number(rawBones.length))) {
      const n = Math.max(0, Math.floor(Number(rawBones.length)))
      bones = Array.from({ length: n }, (_v, i) => rawBones[i])
    } else if (rawBones && typeof rawBones === 'object' && Symbol.iterator in rawBones) {
      try {
        bones = Array.from(rawBones as Iterable<any>)
      } catch {
        bones = []
      }
    }
    ;(sk as any).bones = bones

    const desired = bones.length
    if (desired <= 0) return

    let changed = false
    for (let i = 0; i < desired; i++) {
      const b0 = bones[i]
      const ok = !!b0 && typeof b0 === 'object' && (b0 as any).isBone
      if (ok) continue
      const b = new THREE.Bone()
      b.name = `__missingBone_${i}`
      bones[i] = b
      changed = true
    }

    if (!Array.isArray(sk.boneInverses) || sk.boneInverses.length !== desired) {
      sk.boneInverses = bones.map(() => new THREE.Matrix4())
      changed = true
    } else {
      for (let i = 0; i < sk.boneInverses.length; i++) {
        if (sk.boneInverses[i]) continue
        sk.boneInverses[i] = new THREE.Matrix4()
        changed = true
      }
    }

    if (!changed) return

    try {
      sk.calculateInverses()
    } catch {}
  })
}

export function sanitizeSkinnedMeshSkinning(root: THREE.Object3D) {
  root.traverse((o) => {
    const anyObj = o as any
    if (!anyObj?.isSkinnedMesh) return
    const mesh = anyObj as THREE.SkinnedMesh
    const sk = mesh.skeleton
    if (!sk) return
    const boneCount = sk.bones?.length ?? 0
    if (boneCount <= 0) return

    const geo = mesh.geometry as THREE.BufferGeometry
    const si = geo.getAttribute('skinIndex') as any
    const sw = geo.getAttribute('skinWeight') as any
    if (!si || !sw) return

    const n = Math.min(si.count ?? 0, sw.count ?? 0)
    if (n <= 0) return
    const itemSizeI = Math.min(4, Math.max(1, si.itemSize ?? 4))
    const itemSizeW = Math.min(4, Math.max(1, sw.itemSize ?? 4))
    for (let i = 0; i < n; i++) {
      const idx = [
        itemSizeI >= 1 ? Math.round(Number(si.getX(i))) : 0,
        itemSizeI >= 2 ? Math.round(Number(si.getY(i))) : 0,
        itemSizeI >= 3 ? Math.round(Number(si.getZ(i))) : 0,
        itemSizeI >= 4 ? Math.round(Number(si.getW ? si.getW(i) : 0)) : 0
      ]
      const w = [
        itemSizeW >= 1 ? Number(sw.getX(i)) : 0,
        itemSizeW >= 2 ? Number(sw.getY(i)) : 0,
        itemSizeW >= 3 ? Number(sw.getZ(i)) : 0,
        itemSizeW >= 4 ? Number(sw.getW ? sw.getW(i) : 0) : 0
      ].map((x) => (Number.isFinite(x) && x > 0 ? x : 0))

      for (let k = 0; k < 4; k++) {
        const rawIx = idx[k]!
        const ix = Number.isFinite(rawIx) ? rawIx : 0
        const b = ix >= 0 && ix < boneCount ? sk.bones[ix] : null
        const inv = ix >= 0 && ix < (sk.boneInverses?.length ?? 0) ? sk.boneInverses[ix] : null
        const ok = !!b && !!inv && !b.name.startsWith('__missingBone_')
        if (!ok) {
          idx[k] = 0
          w[k] = 0
        } else {
          idx[k] = ix
        }
      }
      const sum = w[0]! + w[1]! + w[2]! + w[3]!
      if (sum > 0) {
        if (itemSizeI >= 1) si.setX(i, idx[0]!)
        if (itemSizeI >= 2) si.setY(i, idx[1]!)
        if (itemSizeI >= 3) si.setZ(i, idx[2]!)
        if (itemSizeI >= 4 && si.setW) si.setW(i, idx[3]!)

        if (itemSizeW >= 1) sw.setX(i, w[0]! / sum)
        if (itemSizeW >= 2) sw.setY(i, w[1]! / sum)
        if (itemSizeW >= 3) sw.setZ(i, w[2]! / sum)
        if (itemSizeW >= 4 && sw.setW) sw.setW(i, w[3]! / sum)
      } else {
        if (itemSizeI >= 1) si.setX(i, 0)
        if (itemSizeI >= 2) si.setY(i, 0)
        if (itemSizeI >= 3) si.setZ(i, 0)
        if (itemSizeI >= 4 && si.setW) si.setW(i, 0)

        if (itemSizeW >= 1) sw.setX(i, 1)
        if (itemSizeW >= 2) sw.setY(i, 0)
        if (itemSizeW >= 3) sw.setZ(i, 0)
        if (itemSizeW >= 4 && sw.setW) sw.setW(i, 0)
      }
    }
    si.needsUpdate = true
    sw.needsUpdate = true
    try {
      ;(mesh as any).normalizeSkinWeights?.()
    } catch {}
  })
}
