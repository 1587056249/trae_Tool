import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

export function computeRobustBox(target: THREE.Object3D) {
  target.updateMatrixWorld(true)
  const meshes: THREE.Object3D[] = []
  target.traverse((o) => {
    if ((o as any)?.isMesh) meshes.push(o)
  })

  if (!meshes.length) return new THREE.Box3().setFromObject(target)

  const tmpSize = new THREE.Vector3()
  const items: { box: THREE.Box3; maxDim: number }[] = []
  for (const m of meshes) {
    try {
      const b = new THREE.Box3().setFromObject(m)
      if (b.isEmpty()) continue
      b.getSize(tmpSize)
      const maxDim = Math.max(tmpSize.x, tmpSize.y, tmpSize.z)
      if (!Number.isFinite(maxDim) || maxDim <= 0) continue
      items.push({ box: b, maxDim })
    } catch {}
  }

  if (!items.length) return new THREE.Box3().setFromObject(target)

  const dims = items.map((x) => x.maxDim).sort((a, b) => a - b)
  const median = dims[Math.floor(dims.length / 2)] ?? 0
  const limit = median > 0 ? median * 20 : Number.POSITIVE_INFINITY
  const kept = items.filter((x) => x.maxDim <= limit)
  const use = kept.length ? kept : items

  const out = new THREE.Box3()
  for (const it of use) out.union(it.box)
  if (out.isEmpty()) return new THREE.Box3().setFromObject(target)
  return out
}

export function getFitDistance(camera: THREE.PerspectiveCamera, radius: number) {
  const r = Math.max(0.001, radius || 1)
  const fovV = (camera.fov * Math.PI) / 180
  const fovH = 2 * Math.atan(Math.tan(fovV / 2) * Math.max(0.001, camera.aspect))
  const fov = Math.min(fovV, fovH)
  return r / Math.sin(fov / 2) * 1.15
}

export function fitToView(target: THREE.Object3D, camera: THREE.PerspectiveCamera, controls: OrbitControls) {
  const box = computeRobustBox(target)
  const sphere = new THREE.Sphere()
  box.getBoundingSphere(sphere)
  const radius = Math.max(0.001, sphere.radius || 1)
  const dist = getFitDistance(camera, radius) / 1.15

  camera.near = 0.001
  camera.far = 1_000_000_000
  camera.updateProjectionMatrix()

  const dir = new THREE.Vector3(1, 0.7, 1).normalize()
  camera.position.copy(sphere.center.clone().add(dir.multiplyScalar(dist * 1.15)))
  camera.lookAt(sphere.center)
  controls.target.copy(sphere.center)
  controls.update()
}

export function computeAutoScaleForHugeModel(root: THREE.Object3D) {
  const box = computeRobustBox(root)
  const size = box.getSize(new THREE.Vector3())
  const maxDim = Math.max(size.x, size.y, size.z)
  if (!Number.isFinite(maxDim) || maxDim <= 0) return 1
  if (maxDim <= 20000) return 1
  const targetMax = 1000
  const s = targetMax / maxDim
  return Number.isFinite(s) && s > 0 ? s : 1
}

export function computeModelRadius(root: THREE.Object3D) {
  const box = computeRobustBox(root)
  const sphere = new THREE.Sphere()
  box.getBoundingSphere(sphere)
  return Math.max(0.001, sphere.radius || 1)
}

export function computeGroundPlacement(root: THREE.Object3D) {
  const box = computeRobustBox(root)
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const maxDim = Math.max(0.001, size.x, size.y, size.z)
  return {
    center,
    y: box.min.y,
    scale: maxDim / 5
  }
}
