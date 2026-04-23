import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import {
  computeAutoScaleForHugeModel,
  computeGroundPlacement,
  computeModelRadius,
  computeRobustBox,
  fitToView,
  getFitDistance
} from './viewer/fit'
import { exportGlbWith, parseFbxWith, parseGlbWith, type ClipInfo } from './viewer/io'
import { patchSkinnedMeshApplyBoneTransform } from './viewer/sanitize'

type FrameInfo = {
  fps: number
  currentFrame: number
  totalFrames: number
  time: number
  duration: number
}

export type RenderMode = 'shaded' | 'silhouette'
export type AxisUp = 'Y' | 'Z'
export type AxisForward = 'Z' | 'X'

function disposeMaterial(mat: THREE.Material | THREE.Material[] | undefined) {
  if (!mat) return
  if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
  else mat.dispose()
}

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
  })
}

patchSkinnedMeshApplyBoneTransform()

function makeContactShadowTexture(size = 256) {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return new THREE.CanvasTexture(canvas)

  ctx.clearRect(0, 0, size, size)
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.045, size / 2, size / 2, size * 0.46)
  g.addColorStop(0, 'rgba(0,0,0,0.55)')
  g.addColorStop(1, 'rgba(0,0,0,0.0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, size, size)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}

export class FbxViewer {
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private fbxLoader = new FBXLoader()
  private gltfLoader = new GLTFLoader()
  private gltfExporter = new GLTFExporter()
  private lights: THREE.Light[] = []
  private envTex: THREE.Texture | null = null
  private grid: THREE.GridHelper
  private axisLines: THREE.Group
  private shadowTex: THREE.Texture
  private shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  private bgTexShaded: THREE.Texture | null = null
  private bgTexDark: THREE.Texture | null = null
  private mode: RenderMode = 'shaded'
  private shadedMat: THREE.MeshStandardMaterial
  private shadedMatSkinned: THREE.MeshStandardMaterial
  private silhouetteMat: THREE.MeshBasicMaterial
  private silhouetteMatSkinned: THREE.MeshBasicMaterial
  private baseShadedColor = 0x9ba2a8
  private clayShadedColor = 0xb14e4e
  private envEnabled = false
  private inputRafId: number | null = null
  private inputActive = false
  private inputSettle = 0
  private fpsOverride: number | null = null
  private lastFreeCam: { pos: THREE.Vector3; target: THREE.Vector3; up: THREE.Vector3 } | null = null
  private lastPreset: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | null = null
  private clock = new THREE.Clock()
  private displayGroup: THREE.Group | null = null
  private rawModel: THREE.Object3D | null = null
  private mixer: THREE.AnimationMixer | null = null
  private action: THREE.AnimationAction | null = null
  private clips: THREE.AnimationClip[] = []
  private rafId: number | null = null
  private lastSize: { w: number; h: number } | null = null
  private onFrame?: (info: FrameInfo) => void
  private lastFrameEmitAt = 0
  private fps = 30
  private axisUp: AxisUp = 'Y'
  private axisForward: AxisForward = 'Z'
  private cameraFollowMode = false
  private trackTarget: THREE.Object3D | null = null
  private lastRootPos: THREE.Vector3 | null = null
  private ro: ResizeObserver
  private modelRadius = 1
  private modelScale = 1
  private userScale = 1
  private playRate = 1
  private windowClip: THREE.AnimationClip | null = null
  private clipWindowStart = 0
  private clipWindowEnd = 0
  private clipWindowDuration = 0

  constructor(private container: HTMLElement) {
    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(0x3a3f46)

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1_000_000_000)

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance'
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
    this.renderer.shadowMap.enabled = false
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05

    this.envTex = null

    container.appendChild(this.renderer.domElement)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.05
    this.controls.minDistance = 0.001
    this.controls.maxDistance = 1_000_000_000_000
    this.controls.addEventListener('start', () => {
      this.inputActive = true
      this.inputSettle = 0
      if (this.cameraFollowMode) {
        this.cameraFollowMode = false
        this.lastRootPos = null
      }
      this.startInputLoop()
    })
    this.controls.addEventListener('end', () => {
      this.inputActive = false
      this.inputSettle = 12
      this.startInputLoop()
    })

    const amb = new THREE.AmbientLight(0xffffff, 0.4)
    const hemi = new THREE.HemisphereLight(0xe7eefc, 0x232a36, 0.5)
    const key = new THREE.DirectionalLight(0xffffff, 1.2)
    key.position.set(4, 8, 6)
    const fill = new THREE.DirectionalLight(0xffffff, 0.2)
    fill.position.set(-6, 4, -2)
    const rim = new THREE.DirectionalLight(0xffffff, 0.4)
    rim.position.set(-2, 10, 2)
    this.lights = [amb, hemi, key, fill, rim]
    this.lights.forEach((l) => this.scene.add(l))

    this.shadowTex = makeContactShadowTexture(256)
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: this.shadowTex,
        transparent: true,
        opacity: 0.45,
        depthWrite: false
      })
    )
    this.shadow.rotation.x = -Math.PI / 2
    this.shadow.renderOrder = 0
    this.shadow.visible = false
    this.scene.add(this.shadow)

    this.grid = new THREE.GridHelper(10, 10, 0x3a4250, 0x2d3440)
    this.grid.position.y = -0.001
    this.grid.renderOrder = 1
    {
      const mats = Array.isArray((this.grid as any).material) ? ((this.grid as any).material as THREE.Material[]) : []
      mats.forEach((m) => {
        const anyM = m as any
        anyM.transparent = true
        anyM.opacity = 0.35
        anyM.depthWrite = false
      })
    }
    this.scene.add(this.grid)

    this.bgTexShaded = this.makeGradientBg('#5b6673', '#1a2230')
    this.bgTexDark = this.makeGradientBg('#0b0f16', '#0b0f16')

    this.axisLines = new THREE.Group()
    const mkAxis = (a: THREE.Vector3, b: THREE.Vector3, color: number) => {
      const geo = new THREE.BufferGeometry().setFromPoints([a, b])
      const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75, depthWrite: false })
      const line = new THREE.Line(geo, mat)
      line.renderOrder = 2
      return line
    }
    const len = 5
    this.axisLines.add(mkAxis(new THREE.Vector3(-len, 0, 0), new THREE.Vector3(len, 0, 0), 0xd45858))
    this.axisLines.add(mkAxis(new THREE.Vector3(0, 0, -len), new THREE.Vector3(0, 0, len), 0x4aa3ff))
    this.scene.add(this.axisLines)

    this.shadedMat = new THREE.MeshStandardMaterial({
      color: this.baseShadedColor,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
      side: THREE.DoubleSide
    })
    this.shadedMatSkinned = this.shadedMat.clone() as THREE.MeshStandardMaterial
    ;(this.shadedMatSkinned as any).skinning = true

    this.silhouetteMat = new THREE.MeshBasicMaterial({ color: 0x0f1115, side: THREE.DoubleSide })
    this.silhouetteMatSkinned = this.silhouetteMat.clone() as THREE.MeshBasicMaterial
    ;(this.silhouetteMatSkinned as any).skinning = true

    this.applyRenderMode('shaded', false)

    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(this.container)

    this.resize()
  }

  private makeGradientBg(top: string, bottom: string) {
    const c = document.createElement('canvas')
    c.width = 64
    c.height = 64
    const ctx = c.getContext('2d')
    if (!ctx) return null
    const g = ctx.createLinearGradient(0, 0, 0, c.height)
    g.addColorStop(0, top)
    g.addColorStop(1, bottom)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, c.width, c.height)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.needsUpdate = true
    return tex
  }

  setOnFrame(cb?: (info: FrameInfo) => void) {
    this.onFrame = cb
    this.emitFrameInfo(true)
  }

  setFpsOverride(fps: number | null) {
    this.fpsOverride = fps
    this.emitFrameInfo(true)
    this.renderOnce()
  }

  setRenderMode(mode: RenderMode) {
    this.applyRenderMode(mode, true)
    this.renderOnce()
  }

  setEnvEnabled(on: boolean) {
    this.envEnabled = Boolean(on)
    if (this.envEnabled && !this.envTex) {
      const pmrem = new THREE.PMREMGenerator(this.renderer)
      const envScene = new RoomEnvironment()
      this.envTex = pmrem.fromScene(envScene, 0.04).texture
      envScene.dispose()
      pmrem.dispose()
    }
    const k = this.envEnabled ? 0.5 : 0.0
    this.shadedMat.envMapIntensity = k
    this.shadedMatSkinned.envMapIntensity = k
    this.applyRenderMode(this.mode, false)
    this.renderOnce()
  }

  isEnvEnabled() {
    return this.envEnabled
  }

  setClayMode(on: boolean) {
    const hex = on ? this.clayShadedColor : this.baseShadedColor
    this.shadedMat.color.setHex(hex)
    this.shadedMatSkinned.color.setHex(hex)
    if (this.rawModel && this.mode === 'shaded') this.renderOnce()
  }

  getRenderMode() {
    return this.mode
  }

  setViewPreset(mode: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'free') {
    if (mode === 'free') {
      this.controls.enableRotate = true
      if (this.lastFreeCam) {
        this.camera.position.copy(this.lastFreeCam.pos)
        this.camera.up.copy(this.lastFreeCam.up)
        this.controls.target.copy(this.lastFreeCam.target)
        this.controls.update()
        this.lastPreset = null
        this.renderOnce()
      }
      return
    }

    if (this.displayGroup && !this.lastFreeCam) {
      this.lastFreeCam = {
        pos: this.camera.position.clone(),
        target: this.controls.target.clone(),
        up: this.camera.up.clone()
      }
    }

    const box = this.displayGroup
      ? computeRobustBox(this.displayGroup)
      : new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
    const sphere = new THREE.Sphere()
    box.getBoundingSphere(sphere)
    const radius = Math.max(0.001, sphere.radius || 1)
    const center = sphere.center
    const fovV = (this.camera.fov * Math.PI) / 180
    const fovH = 2 * Math.atan(Math.tan(fovV / 2) * Math.max(0.001, this.camera.aspect))
    const fov = Math.min(fovV, fovH)
    const dist = radius / Math.sin(fov / 2)
    const d = dist * 1.15

    this.controls.enableRotate = false
    const set = (dir: THREE.Vector3, up: THREE.Vector3) => {
      this.camera.up.copy(up)
      this.camera.position.copy(center.clone().add(dir.normalize().multiplyScalar(d)))
      this.camera.lookAt(center)
      this.controls.target.copy(center)
      this.controls.update()
      this.renderOnce()
    }

    if (mode === 'front') set(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0))
    if (mode === 'back') set(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0))
    if (mode === 'left') set(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0))
    if (mode === 'right') set(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0))
    if (mode === 'top') set(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1))
    if (mode === 'bottom') set(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1))

    this.lastPreset = mode
  }

  isPresetViewLocked() {
    return this.lastPreset != null
  }

  setAxisCorrection(up: AxisUp, forward: AxisForward) {
    this.axisUp = up
    this.axisForward = forward
    this.applyAxisToDisplay()
    if (this.displayGroup) fitToView(this.displayGroup, this.camera, this.controls)
    this.renderOnce()
  }

  resetAxisCorrection() {
    this.axisUp = 'Y'
    this.axisForward = 'Z'
    this.applyAxisToDisplay()
    if (this.displayGroup) fitToView(this.displayGroup, this.camera, this.controls)
    this.renderOnce()
  }

  resize = () => {
    const w = Math.max(1, this.container.clientWidth)
    const h = Math.max(1, this.container.clientHeight)
    if (this.lastSize && this.lastSize.w === w && this.lastSize.h === h) return
    this.lastSize = { w, h }
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    const pr = Math.min(window.devicePixelRatio, 2)
    this.renderer.setPixelRatio(pr)
    this.renderer.setSize(w, h, false)
    const canvas = this.renderer.domElement
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    this.renderOnce()
  }

  async parseFbx(arrayBuffer: ArrayBuffer): Promise<ClipInfo> {
    return parseFbxWith(this.fbxLoader, arrayBuffer)
  }

  async loadFbx(arrayBuffer: ArrayBuffer, disposePrev = true): Promise<ClipInfo> {
    const { root, clips } = await this.parseFbx(arrayBuffer)
    this.setModel(root, clips, disposePrev)
    return { root, clips }
  }

  async parseGlb(arrayBuffer: ArrayBuffer): Promise<ClipInfo> {
    return parseGlbWith(this.gltfLoader, arrayBuffer)
  }

  async loadGlb(arrayBuffer: ArrayBuffer, disposePrev = true): Promise<ClipInfo> {
    const { root, clips } = await this.parseGlb(arrayBuffer)
    this.setModel(root, clips, disposePrev)
    return { root, clips }
  }

  async exportGlb(root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    return exportGlbWith(this.gltfExporter, root, clips)
  }

  showCachedModel(root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    this.setModel(root, clips, false)
  }

  disposeModel(root: THREE.Object3D) {
    disposeObject(root)
  }

  private setModel(root: THREE.Object3D, clips: THREE.AnimationClip[], disposePrev: boolean) {
    this.stop()
    if (this.displayGroup) {
      this.scene.remove(this.displayGroup)
    }
    if (this.rawModel && disposePrev) disposeObject(this.rawModel)

    this.applyDefaultMaterial(root)

    const group = new THREE.Group()
    group.add(root)
    this.displayGroup = group
    this.rawModel = root
    this.scene.add(group)
    this.applyAxisToDisplay()

    this.modelScale = computeAutoScaleForHugeModel(group)
    this.applyDisplayScale()
    group.updateMatrixWorld(true)
    this.updateGround(group)

    this.trackTarget = null
    this.lastRootPos = null
    let hipsOrPelvis: THREE.Object3D | null = null
    let firstBone: THREE.Object3D | null = null
    root.traverse((o) => {
      if (o.type === 'Bone') {
        if (!firstBone) firstBone = o
        const name = o.name.toLowerCase()
        if (name.includes('hips') || name.includes('pelvis')) {
          if (!hipsOrPelvis) hipsOrPelvis = o
        }
      }
    })
    this.trackTarget = hipsOrPelvis || firstBone
    this.updateModelRadius()

    this.clips = clips
    this.mixer = clips.length ? new THREE.AnimationMixer(root) : null
    this.action = null

    if (clips.length && this.mixer) {
      this.setClip(0)
    }

    fitToView(group, this.camera, this.controls)
    this.renderOnce()
  }

  setUserScale(scale: number) {
    const s = Number.isFinite(scale) && scale > 0 ? scale : 1
    this.userScale = s
    this.applyDisplayScale()
    if (this.displayGroup) {
      this.displayGroup.updateMatrixWorld(true)
      this.updateGround(this.displayGroup)
      this.updateModelRadius()
      fitToView(this.displayGroup, this.camera, this.controls)
      this.renderOnce()
    }
  }

  private applyDisplayScale() {
    if (!this.displayGroup) return
    const s = this.modelScale * this.userScale
    this.displayGroup.scale.setScalar(s)
  }

  private updateModelRadius() {
    const g = this.displayGroup
    if (!g) return
    const r = computeModelRadius(g)
    this.modelRadius = r
    this.controls.minDistance = Math.max(0.001, r * 0.02)
    this.controls.maxDistance = Math.max(this.controls.minDistance * 10, r * 20000)
  }

  private applyDefaultMaterial(root: THREE.Object3D) {
    if (!(root as any).userData?.__fbxToolMaterialOverride) {
      root.traverse((o) => {
        const anyObj = o as any
        if (!anyObj?.isMesh) return
        const mesh = o as THREE.Mesh
        ;(mesh as any).frustumCulled = false
        const geo = (mesh as any).geometry as THREE.BufferGeometry | undefined
        if (geo && (geo as any).attributes && !(geo as any).attributes.normal) {
          try {
            geo.computeVertexNormals()
          } catch {}
        }
        const prev = (mesh as any).material as THREE.Material | THREE.Material[] | undefined
        disposeMaterial(prev)
      })

      ;(root as any).userData = (root as any).userData ?? {}
      ;(root as any).userData.__fbxToolMaterialOverride = true
    }
    this.applyMaterialsToModel(root)
  }

  private applyRenderMode(mode: RenderMode, applyToModel: boolean) {
    this.mode = mode

    if (mode === 'shaded') {
      this.scene.background = this.bgTexShaded || new THREE.Color(0x3a3f46)
      this.scene.environment = this.envEnabled ? this.envTex : null
      this.renderer.toneMappingExposure = 1.0
      this.lights.forEach((l) => (l.visible = true))
      this.grid.visible = true
      this.axisLines.visible = true
    } else {
      this.scene.background = new THREE.Color(0xf3f5f7)
      this.scene.environment = null
      this.renderer.toneMappingExposure = 1.0
      this.lights.forEach((l) => (l.visible = false))
      this.grid.visible = false
      this.axisLines.visible = false
    }

    this.shadow.visible = false
    if (applyToModel && this.rawModel) this.applyMaterialsToModel(this.rawModel)
  }

  private applyMaterialsToModel(root: THREE.Object3D) {
    const mat = this.mode === 'shaded' ? this.shadedMat : this.silhouetteMat
    const matSkinned = this.mode === 'shaded' ? this.shadedMatSkinned : this.silhouetteMatSkinned
    root.traverse((o) => {
      const anyObj = o as any
      if (!anyObj?.isMesh) return
      const next = anyObj.isSkinnedMesh ? matSkinned : mat
      ;(o as any).material = next
    })
  }

  private updateGround(root: THREE.Object3D) {
    const placement = computeGroundPlacement(root)
    this.grid.position.y = placement.y - 0.001
    this.grid.position.x = placement.center.x
    this.grid.position.z = placement.center.z
    this.grid.scale.setScalar(placement.scale)
    this.axisLines.position.y = placement.y + 0.0008
    this.axisLines.position.x = placement.center.x
    this.axisLines.position.z = placement.center.z
    this.axisLines.scale.setScalar(placement.scale)
  }

  private applyAxisToDisplay() {
    if (!this.displayGroup) return
    this.displayGroup.rotation.set(0, 0, 0)
    if (this.axisUp === 'Z') this.displayGroup.rotation.x = -Math.PI / 2
    if (this.axisForward === 'X') this.displayGroup.rotation.y = Math.PI / 2
    this.displayGroup.updateMatrixWorld(true)
    this.updateGround(this.displayGroup)
  }

  toggleCameraFollow() {
    if (this.cameraFollowMode) {
      this.cameraFollowMode = false
      this.lastRootPos = null
      return false
    }

    if (!this.trackTarget) return false
    const pos = new THREE.Vector3()
    this.trackTarget.getWorldPosition(pos)
    const dir = this.camera.position.clone().sub(this.controls.target)
    if (dir.lengthSq() < 1e-8) dir.set(1, 0.7, 1)
    dir.normalize()
    const dist = getFitDistance(this.camera, this.modelRadius)
    this.controls.target.copy(pos)
    this.camera.position.copy(pos.clone().add(dir.multiplyScalar(dist)))
    this.lastRootPos = pos.clone()
    this.controls.update()
    this.renderOnce()
    this.cameraFollowMode = true
    return true
  }

  private updateCameraFollow() {
    if (this.cameraFollowMode && this.trackTarget) {
      const pos = new THREE.Vector3()
      this.trackTarget.getWorldPosition(pos)
      if (this.lastRootPos) {
        const dp = pos.clone().sub(this.lastRootPos)
        this.camera.position.add(dp)
        this.controls.target.add(dp)
      }
      this.lastRootPos = pos.clone()
    }
  }

  getClips() {
    return this.clips.slice()
  }

  private getEffectiveFps() {
    return this.fpsOverride ?? this.fps
  }

  private getTotalFramesForDuration(duration: number, fps = this.getEffectiveFps()) {
    return Math.max(1, Math.floor(Math.max(0, duration) * fps) + 1)
  }

  private getFrameIndexForTime(time: number, fps = this.getEffectiveFps()) {
    if (fps <= 0) return 0
    return Math.max(0, Math.round(Math.max(0, time) * fps))
  }

  private getTimeForFrameIndex(frameIndex: number, fps = this.getEffectiveFps()) {
    if (fps <= 0) return 0
    return Math.max(0, frameIndex) / fps
  }

  private updateClipWindow(clip: THREE.AnimationClip) {
    let start = Number.POSITIVE_INFINITY
    let end = Number.NEGATIVE_INFINITY
    for (const tr of clip.tracks) {
      const times = (tr as any)?.times as ArrayLike<number> | undefined
      if (!times || (times as any).length === 0) continue
      const n = (times as any).length as number
      for (let i = 0; i < n; i++) {
        const t = Number((times as any)[i])
        if (!Number.isFinite(t)) continue
        if (t < start) start = t
        if (t > end) end = t
      }
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      start = 0
      end = Math.max(0, clip.duration || 0)
    }
    this.clipWindowStart = start
    this.clipWindowEnd = end
    this.clipWindowDuration = Math.max(0, end - start)
    this.windowClip = clip
  }

  private ensureClipWindow(clip: THREE.AnimationClip) {
    if (this.windowClip !== clip) this.updateClipWindow(clip)
  }

  setClip(index: number) {
    if (!this.mixer) return
    const clip = this.clips[index]
    if (!clip) return
    this.action?.stop()
    this.updateClipWindow(clip)
    const a = this.mixer.clipAction(clip)
    a.reset()
    a.play()
    a.paused = true
    a.setEffectiveTimeScale(this.playRate)
    a.time = this.clipWindowStart
    this.action = a
    const fr = typeof (clip as any).frameRate === 'number' && (clip as any).frameRate > 1 ? (clip as any).frameRate : 30
    this.fps = fr
    this.mixer.update(0)
    this.emitFrameInfo(true)
    this.renderOnce()
  }

  play() {
    if (!this.action) return
    if (this.clipWindowDuration > 0) {
      if (this.action.time < this.clipWindowStart || this.action.time > this.clipWindowEnd) {
        this.action.time = this.clipWindowStart
        this.mixer?.update(0)
      }
    }
    this.action.setEffectiveTimeScale(this.playRate)
    this.action.paused = false
    this.startLoop()
  }

  pause() {
    if (!this.action) return
    this.action.paused = true
    this.emitFrameInfo(true)
  }

  setPlayRate(rate: number) {
    const r = Number.isFinite(rate) && rate > 0 ? rate : 1
    this.playRate = r
    if (this.action) this.action.setEffectiveTimeScale(r)
  }

  isPlaying() {
    return Boolean(this.action && !this.action.paused)
  }

  stepFrames(deltaFrames: number) {
    if (!this.action) return
    const clip = this.action.getClip()
    this.ensureClipWindow(clip)
    const fps = this.getEffectiveFps()
    const totalFrames = this.getTotalFramesForDuration(this.clipWindowDuration, fps)
    const currentIndex = this.getFrameIndexForTime(this.action.time - this.clipWindowStart, fps)
    const nextIndex = THREE.MathUtils.clamp(currentIndex + deltaFrames, 0, totalFrames - 1)
    const next = this.clipWindowStart + this.getTimeForFrameIndex(nextIndex, fps)
    this.action.time = THREE.MathUtils.clamp(next, this.clipWindowStart, this.clipWindowEnd)
    this.action.paused = true
    this.mixer?.update(0)
    this.updateCameraFollow()
    this.emitFrameInfo(true)
    this.renderOnce()
  }

  setNormalizedTime(t: number) {
    if (!this.action) return
    const clip = this.action.getClip()
    this.ensureClipWindow(clip)
    const fps = this.getEffectiveFps()
    const totalFrames = this.getTotalFramesForDuration(this.clipWindowDuration, fps)
    const frameIndex = Math.round(THREE.MathUtils.clamp(t, 0, 1) * (totalFrames - 1))
    const next = this.clipWindowStart + this.getTimeForFrameIndex(frameIndex, fps)
    this.action.time = THREE.MathUtils.clamp(next, this.clipWindowStart, this.clipWindowEnd)
    this.mixer?.update(0)
    this.updateCameraFollow()
    this.emitFrameInfo(true)
    this.renderOnce()
  }

  stop() {
    this.action?.stop()
    this.action = null
    this.mixer = null
    this.clips = []
    this.clock.stop()
    if (this.rafId != null) cancelAnimationFrame(this.rafId)
    this.rafId = null
    if (this.inputRafId != null) cancelAnimationFrame(this.inputRafId)
    this.inputRafId = null
  }

  private startLoop() {
    if (this.rafId != null) return
    this.clock.start()
    const tick = () => {
      this.rafId = requestAnimationFrame(tick)
      const delta = Math.min(this.clock.getDelta(), 0.05)
      this.controls.update()
      if (this.mixer && this.action && !this.action.paused) {
        this.mixer.update(delta)
        if (this.clipWindowDuration > 0) {
          if (this.action.time > this.clipWindowEnd) {
            const over = this.action.time - this.clipWindowStart
            const t = this.clipWindowStart + (over % this.clipWindowDuration)
            this.action.time = t
            this.mixer.update(0)
          } else if (this.action.time < this.clipWindowStart) {
            this.action.time = this.clipWindowStart
            this.mixer.update(0)
          }
        }
        this.updateCameraFollow()
      }
      this.renderer.render(this.scene, this.camera)
      this.emitFrameInfo()
    }
    tick()
  }

  private renderOnce() {
    this.controls.update()
    this.renderer.render(this.scene, this.camera)
  }

  private startInputLoop() {
    if (this.rafId != null) return
    if (this.inputRafId != null) return
    const tick = () => {
      this.controls.update()
      this.renderer.render(this.scene, this.camera)
      if (this.rafId != null) {
        this.inputRafId = null
        return
      }
      if (!this.inputActive) {
        this.inputSettle -= 1
        if (this.inputSettle < 0) {
          this.inputRafId = null
          return
        }
      }
      this.inputRafId = requestAnimationFrame(tick)
    }
    this.inputRafId = requestAnimationFrame(tick)
  }

  private emitFrameInfo(force = false) {
    if (!this.onFrame) return
    this.lastFrameEmitAt = performance.now()
    const fps = this.getEffectiveFps()
    if (!this.action) {
      this.onFrame({
        fps,
        currentFrame: 0,
        totalFrames: 0,
        time: 0,
        duration: 0
      })
      return
    }
    const clip = this.action.getClip()
    this.ensureClipWindow(clip)
    const duration = Math.max(0, this.clipWindowDuration)
    const rawTime = THREE.MathUtils.clamp(this.action.time - this.clipWindowStart, 0, duration || 0)
    const totalFrames = this.getTotalFramesForDuration(duration, fps)
    const frameIndex = THREE.MathUtils.clamp(this.getFrameIndexForTime(rawTime, fps), 0, totalFrames - 1)
    const currentFrame = frameIndex + 1
    const time = Math.min(duration, this.getTimeForFrameIndex(frameIndex, fps))
    this.onFrame({
      fps,
      currentFrame,
      totalFrames,
      time,
      duration
    })
  }
}
