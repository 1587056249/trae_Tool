import type * as THREE from 'three'
import type { ClipInfo } from './io'

type RealViewer = import('../viewer').FbxViewer
type FrameInfo = {
  currentFrame: number
  totalFrames: number
  time: number
  duration: number
}
type RenderMode = 'shaded' | 'silhouette'
type AxisUp = 'Y' | 'Z'
type AxisForward = 'Z' | 'X'

export class LazyFbxViewer {
  private instance: RealViewer | null = null
  private loading: Promise<RealViewer> | null = null
  private onLoadingChange?: (loading: boolean) => void
  private renderMode: RenderMode = 'shaded'
  private fpsOverride: number | null = null
  private envEnabled = false
  private clayMode = false
  private userScale = 1
  private playRate = 1
  private axisUp: AxisUp = 'Y'
  private axisForward: AxisForward = 'Z'
  private onFrame?: (info: FrameInfo) => void

  constructor(private readonly container: HTMLElement) {}

  private async ensureLoaded() {
    if (this.instance) return this.instance
    if (this.loading) return this.loading
    this.onLoadingChange?.(true)
    this.loading = (async () => {
      try {
        const mod = await import('../viewer')
        const viewer = new mod.FbxViewer(this.container)
        this.instance = viewer
        viewer.setOnFrame(this.onFrame)
        viewer.setRenderMode(this.renderMode)
        viewer.setFpsOverride(this.fpsOverride)
        viewer.setEnvEnabled(this.envEnabled)
        viewer.setClayMode(this.clayMode)
        viewer.setUserScale(this.userScale)
        viewer.setPlayRate(this.playRate)
        if (this.axisUp !== 'Y' || this.axisForward !== 'Z') {
          viewer.setAxisCorrection(this.axisUp, this.axisForward)
        }
        viewer.resize()
        return viewer
      } finally {
        this.onLoadingChange?.(false)
        if (!this.instance) this.loading = null
      }
    })()
    return this.loading
  }

  setOnFrame(cb?: (info: FrameInfo) => void) {
    this.onFrame = cb
    this.instance?.setOnFrame(cb)
  }

  setOnLoadingChange(cb?: (loading: boolean) => void) {
    this.onLoadingChange = cb
  }

  setFpsOverride(fps: number | null) {
    this.fpsOverride = fps
    this.instance?.setFpsOverride(fps)
  }

  setRenderMode(mode: RenderMode) {
    this.renderMode = mode
    this.instance?.setRenderMode(mode)
  }

  setEnvEnabled(on: boolean) {
    this.envEnabled = Boolean(on)
    this.instance?.setEnvEnabled(this.envEnabled)
  }

  setClayMode(on: boolean) {
    this.clayMode = Boolean(on)
    this.instance?.setClayMode(this.clayMode)
  }

  setViewPreset(mode: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'free') {
    this.instance?.setViewPreset(mode)
  }

  toggleCameraFollow() {
    return this.instance?.toggleCameraFollow() ?? false
  }

  setAxisCorrection(up: AxisUp, forward: AxisForward) {
    this.axisUp = up
    this.axisForward = forward
    this.instance?.setAxisCorrection(up, forward)
  }

  resetAxisCorrection() {
    this.axisUp = 'Y'
    this.axisForward = 'Z'
    this.instance?.resetAxisCorrection()
  }

  resize = () => {
    this.instance?.resize()
  }

  async parseFbx(arrayBuffer: ArrayBuffer): Promise<ClipInfo> {
    return (await this.ensureLoaded()).parseFbx(arrayBuffer)
  }

  async loadFbx(arrayBuffer: ArrayBuffer, disposePrev = true): Promise<ClipInfo> {
    return (await this.ensureLoaded()).loadFbx(arrayBuffer, disposePrev)
  }

  async loadGlb(arrayBuffer: ArrayBuffer, disposePrev = true): Promise<ClipInfo> {
    return (await this.ensureLoaded()).loadGlb(arrayBuffer, disposePrev)
  }

  async exportGlb(root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    return (await this.ensureLoaded()).exportGlb(root, clips)
  }

  async showCachedModel(root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    ;(await this.ensureLoaded()).showCachedModel(root, clips)
  }

  disposeModel(root: THREE.Object3D) {
    this.instance?.disposeModel(root)
  }

  setUserScale(scale: number) {
    this.userScale = scale
    this.instance?.setUserScale(scale)
  }

  setClip(index: number) {
    this.instance?.setClip(index)
  }

  play() {
    this.instance?.play()
  }

  pause() {
    this.instance?.pause()
  }

  setPlayRate(rate: number) {
    this.playRate = rate
    this.instance?.setPlayRate(rate)
  }

  isPlaying() {
    return this.instance?.isPlaying() ?? false
  }

  stepFrames(deltaFrames: number) {
    this.instance?.stepFrames(deltaFrames)
  }

  setNormalizedTime(t: number) {
    this.instance?.setNormalizedTime(t)
  }
}
