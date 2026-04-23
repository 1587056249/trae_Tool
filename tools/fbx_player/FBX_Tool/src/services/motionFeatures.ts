import type * as THREE from 'three'
import type { DesktopBridgeApi } from '../bridge/desktopBridge'
import { cacheRelKeyForFbxRel, glbCacheEntryMatches, resolveGlbCacheInfo } from './cachePaths'
import type { FileEntry } from '../types/app'

const MOTION_FEATURE_VERSION = 1
const PROFILE_BINS = 16
const SAMPLE_COUNT = PROFILE_BINS + 1
const MAX_POS_TRACKS = 36
const MAX_ROT_TRACKS = 48

export type MotionFeatureClip = {
  name: string
  duration: number
  posTracks: number
  rotTracks: number
  rootDispXZ: number
  rootDispY: number
  rootPathXZ: number
  rootPathY: number
  posEnergy: number
  rotEnergy: number
  loopDelta: number
  bodyEnergy: number[]
  energyProfile: number[]
  heightProfile: number[]
}

export type MotionFeatureEntry = {
  version: number
  mtimeMs: number
  size: number
  playableClipCount: number
  clips: MotionFeatureClip[]
}

type ViewerPort = {
  parseGlb: (arrayBuffer: ArrayBuffer) => Promise<{ root: THREE.Object3D; clips: THREE.AnimationClip[] }>
  parseFbx: (arrayBuffer: ArrayBuffer) => Promise<{ root: THREE.Object3D; clips: THREE.AnimationClip[] }>
  disposeModel: (root: THREE.Object3D) => void
}

function clamp01(v: number) {
  if (!Number.isFinite(v)) return 0
  return Math.min(1, Math.max(0, v))
}

function finite(v: number, fallback = 0) {
  return Number.isFinite(v) ? v : fallback
}

function relDiff(a: number, b: number, floor = 0.001) {
  const aa = Math.max(0, finite(a))
  const bb = Math.max(0, finite(b))
  const base = Math.max(floor, aa, bb)
  return Math.abs(aa - bb) / base
}

function avgAbsDiff(a: number[], b: number[]) {
  const n = Math.max(a.length, b.length)
  if (!n) return 0
  let sum = 0
  for (let i = 0; i < n; i++) {
    const av = finite(a[i] ?? 0)
    const bv = finite(b[i] ?? 0)
    sum += Math.abs(av - bv)
  }
  return sum / n
}

function normVec(v: number[]) {
  const sum = v.reduce((acc, x) => acc + Math.max(0, finite(x)), 0)
  if (sum <= 1e-8) return v.map(() => 0)
  return v.map((x) => Math.max(0, finite(x)) / sum)
}

function trackTarget(name: string) {
  return String(name ?? '').split('.')[0]!.toLowerCase()
}

function isPositionTrack(track: THREE.KeyframeTrack) {
  return /\.position$/i.test(track.name)
}

function isQuaternionTrack(track: THREE.KeyframeTrack) {
  return /\.quaternion$/i.test(track.name)
}

function bodyBucket(name: string) {
  if (/(root|hips|pelvis|center|centre|master)/.test(name)) return 0
  if (/(spine|chest|neck|head)/.test(name)) return 1
  if (/(clavicle|shoulder|upperarm|lowerarm|forearm|hand|finger|thumb)/.test(name)) return 2
  if (/(thigh|calf|leg|foot|toe|ankle)/.test(name)) return 3
  if (/(weapon|sword|gun|shield|prop)/.test(name)) return 4
  return 5
}

function trackPriority(track: THREE.KeyframeTrack) {
  const name = trackTarget(track.name)
  let score = 0
  if (/(root|hips|pelvis|center|centre|master)/.test(name)) score += 100
  if (/(spine|chest|neck|head)/.test(name)) score += 55
  if (/(clavicle|shoulder|upperarm|lowerarm|forearm|hand)/.test(name)) score += 60
  if (/(thigh|calf|leg|foot|toe|ankle)/.test(name)) score += 65
  if (/(weapon|sword|gun|shield|prop)/.test(name)) score += 35
  if (/left|_l\b|\.l\b/.test(name)) score += 3
  if (/right|_r\b|\.r\b/.test(name)) score += 3
  if (isPositionTrack(track)) score += 8
  if (isQuaternionTrack(track)) score += 6
  return score
}

function sortTracks<T extends THREE.KeyframeTrack>(tracks: T[]) {
  return tracks
    .slice()
    .sort((a, b) => trackPriority(b) - trackPriority(a) || a.name.localeCompare(b.name))
}

function pickRootPositionTrack(tracks: THREE.KeyframeTrack[]) {
  const sorted = sortTracks(tracks)
  return sorted[0] ?? null
}

function sampleTimes(duration: number) {
  const safeDuration = Math.max(0, finite(duration))
  if (safeDuration <= 1e-6) return new Array(SAMPLE_COUNT).fill(0)
  return Array.from({ length: SAMPLE_COUNT }, (_, i) => (i / (SAMPLE_COUNT - 1)) * safeDuration)
}

function evalTrack(track: THREE.KeyframeTrack, time: number) {
  const out = (track as any).createInterpolant().evaluate(time) as ArrayLike<number>
  return Array.from(out as ArrayLike<number>).map((v) => finite(Number(v)))
}

function vec3Dist(a: number[], b: number[]) {
  const dx = finite(a[0]) - finite(b[0])
  const dy = finite(a[1]) - finite(b[1])
  const dz = finite(a[2]) - finite(b[2])
  return Math.hypot(dx, dy, dz)
}

function quatAngle(a: number[], b: number[]) {
  const ax = finite(a[0])
  const ay = finite(a[1])
  const az = finite(a[2])
  const aw = finite(a[3], 1)
  const bx = finite(b[0])
  const by = finite(b[1])
  const bz = finite(b[2])
  const bw = finite(b[3], 1)
  const al = Math.hypot(ax, ay, az, aw) || 1
  const bl = Math.hypot(bx, by, bz, bw) || 1
  const dot = Math.abs((ax / al) * (bx / bl) + (ay / al) * (by / bl) + (az / al) * (bz / bl) + (aw / al) * (bw / bl))
  return 2 * Math.acos(Math.min(1, Math.max(-1, dot)))
}

function buildRootMetrics(track: THREE.KeyframeTrack | null, times: number[]) {
  if (!track || times.length < 2) {
    return {
      rootDispXZ: 0,
      rootDispY: 0,
      rootPathXZ: 0,
      rootPathY: 0,
      heightProfile: new Array(PROFILE_BINS).fill(0),
      loopRoot: 0
    }
  }
  const samples = times.map((t) => evalTrack(track, t))
  let rootPathXZ = 0
  let rootPathY = 0
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]!
    const cur = samples[i]!
    rootPathXZ += Math.hypot(finite(cur[0]) - finite(prev[0]), finite(cur[2]) - finite(prev[2]))
    rootPathY += Math.abs(finite(cur[1]) - finite(prev[1]))
  }
  const first = samples[0]!
  const last = samples[samples.length - 1]!
  const rootDispXZ = Math.hypot(finite(last[0]) - finite(first[0]), finite(last[2]) - finite(first[2]))
  const rootDispY = Math.abs(finite(last[1]) - finite(first[1]))
  const ys = samples.map((v) => finite(v[1]))
  const yMin = Math.min(...ys)
  const yMax = Math.max(...ys)
  const yRange = Math.max(1e-6, yMax - yMin)
  const heightProfile = samples.slice(1).map((v) => clamp01((finite(v[1]) - yMin) / yRange))
  const loopRoot = Math.hypot(finite(last[0]) - finite(first[0]), finite(last[1]) - finite(first[1]), finite(last[2]) - finite(first[2])) /
    Math.max(0.05, rootPathXZ + rootPathY)
  return {
    rootDispXZ,
    rootDispY,
    rootPathXZ,
    rootPathY,
    heightProfile,
    loopRoot: clamp01(loopRoot)
  }
}

function buildTrackMetrics(tracks: THREE.KeyframeTrack[], times: number[], limit: number) {
  const picked = sortTracks(tracks).slice(0, limit)
  let energy = 0
  let loop = 0
  const bodyEnergy = [0, 0, 0, 0, 0, 0]
  const energyProfile = new Array(PROFILE_BINS).fill(0)
  for (const track of picked) {
    const samples = times.map((t) => evalTrack(track, t))
    const bucket = bodyBucket(trackTarget(track.name))
    let trackPath = 0
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]!
      const cur = samples[i]!
      const delta = isQuaternionTrack(track) ? quatAngle(prev, cur) : vec3Dist(prev, cur)
      trackPath += delta
      energyProfile[i - 1] += delta
    }
    const first = samples[0]!
    const last = samples[samples.length - 1]!
    const endGap = isQuaternionTrack(track) ? quatAngle(first, last) : vec3Dist(first, last)
    energy += trackPath
    loop += endGap / Math.max(0.05, trackPath)
    bodyEnergy[bucket] += trackPath
  }
  const count = picked.length || 1
  const profileMax = Math.max(0, ...energyProfile)
  return {
    count: picked.length,
    energy: energy / count,
    loop: clamp01(loop / count),
    bodyEnergy,
    energyProfile: profileMax > 1e-8 ? energyProfile.map((v) => clamp01(v / profileMax)) : energyProfile.map(() => 0)
  }
}

function clipName(clip: THREE.AnimationClip, index: number) {
  const name = String(clip.name ?? '').trim()
  return name || `动画 ${index + 1}`
}

export function extractMotionFeatureEntryFromClips(args: {
  clips: THREE.AnimationClip[]
  mtimeMs: number
  size: number
}) {
  const clips = Array.isArray(args.clips)
    ? args.clips.map((clip, index) => {
        const duration = Math.max(0, finite(Number(clip.duration)))
        const tracks = Array.isArray(clip.tracks) ? clip.tracks : []
        const posTracks = tracks.filter(isPositionTrack)
        const rotTracks = tracks.filter(isQuaternionTrack)
        const times = sampleTimes(duration)
        const rootMetrics = buildRootMetrics(pickRootPositionTrack(posTracks), times)
        const posMetrics = buildTrackMetrics(posTracks, times, MAX_POS_TRACKS)
        const rotMetrics = buildTrackMetrics(rotTracks, times, MAX_ROT_TRACKS)
        const bodyEnergy = rootMetrics.rootPathXZ || rootMetrics.rootPathY
          ? [
              rootMetrics.rootPathXZ + rootMetrics.rootPathY,
              ...posMetrics.bodyEnergy.slice(1).map((v, i) => v + rotMetrics.bodyEnergy[i + 1])
            ]
          : [
              posMetrics.bodyEnergy[0] + rotMetrics.bodyEnergy[0],
              ...posMetrics.bodyEnergy.slice(1).map((v, i) => v + rotMetrics.bodyEnergy[i + 1])
            ]
        const energyProfile = posMetrics.energyProfile.map((v, i) => {
          const rv = rotMetrics.energyProfile[i] ?? 0
          return finite(v) + finite(rv) * 0.35
        })
        const energyMax = Math.max(0, ...energyProfile)
        return {
          name: clipName(clip, index),
          duration,
          posTracks: posTracks.length,
          rotTracks: rotTracks.length,
          rootDispXZ: rootMetrics.rootDispXZ,
          rootDispY: rootMetrics.rootDispY,
          rootPathXZ: rootMetrics.rootPathXZ,
          rootPathY: rootMetrics.rootPathY,
          posEnergy: posMetrics.energy,
          rotEnergy: rotMetrics.energy,
          loopDelta: clamp01(rootMetrics.loopRoot * 0.45 + posMetrics.loop * 0.35 + rotMetrics.loop * 0.2),
          bodyEnergy: normVec(bodyEnergy),
          energyProfile: energyMax > 1e-8 ? energyProfile.map((v) => clamp01(v / energyMax)) : energyProfile.map(() => 0),
          heightProfile: rootMetrics.heightProfile
        } satisfies MotionFeatureClip
      })
    : []

  return {
    version: MOTION_FEATURE_VERSION,
    mtimeMs: Math.max(0, finite(args.mtimeMs)),
    size: Math.max(0, finite(args.size)),
    playableClipCount: clips.filter(isPlayableMotionClip).length,
    clips
  } satisfies MotionFeatureEntry
}

export function isPlayableMotionClip(clip: Pick<MotionFeatureClip, 'duration' | 'posEnergy' | 'rotEnergy' | 'rootPathXZ' | 'rootPathY' | 'rootDispXZ' | 'rootDispY'> | null | undefined) {
  const duration = Number(clip?.duration ?? 0)
  const motionEnergy = Math.max(
    Math.abs(Number(clip?.posEnergy ?? 0)),
    Math.abs(Number(clip?.rotEnergy ?? 0)),
    Math.abs(Number(clip?.rootPathXZ ?? 0)),
    Math.abs(Number(clip?.rootPathY ?? 0)),
    Math.abs(Number(clip?.rootDispXZ ?? 0)),
    Math.abs(Number(clip?.rootDispY ?? 0))
  )
  return duration > 0.001 && motionEnergy > 0.0001
}

export function scoreMotionClips(a: MotionFeatureClip, b: MotionFeatureClip) {
  const duration = relDiff(a.duration, b.duration, 0.15)
  const rootDisp = relDiff(a.rootDispXZ, b.rootDispXZ, 0.05)
  const rootPath = relDiff(a.rootPathXZ + a.rootPathY * 0.5, b.rootPathXZ + b.rootPathY * 0.5, 0.05)
  const posEnergy = relDiff(a.posEnergy, b.posEnergy, 0.02)
  const rotEnergy = relDiff(a.rotEnergy, b.rotEnergy, 0.02)
  const loopDelta = Math.abs(clamp01(a.loopDelta) - clamp01(b.loopDelta))
  const body = avgAbsDiff(normVec(a.bodyEnergy), normVec(b.bodyEnergy))
  const energyProfile = avgAbsDiff(a.energyProfile, b.energyProfile)
  const heightProfile = avgAbsDiff(a.heightProfile, b.heightProfile)
  const trackMix = Math.abs((a.posTracks + 1) / (a.rotTracks + 1) - (b.posTracks + 1) / (b.rotTracks + 1)) / 4
  return (
    duration * 0.14 +
    rootDisp * 0.17 +
    rootPath * 0.11 +
    posEnergy * 0.12 +
    rotEnergy * 0.12 +
    loopDelta * 0.06 +
    body * 0.1 +
    energyProfile * 0.13 +
    heightProfile * 0.03 +
    trackMix * 0.02
  )
}

function readMotionFeatureEntry(raw: any, st: { mtimeMs: number; size: number }) {
  if (!raw || typeof raw !== 'object') return null
  const version = Number((raw as any).version)
  const mtimeMs = Number((raw as any).mtimeMs)
  const size = Number((raw as any).size)
  const clips0 = Array.isArray((raw as any).clips) ? (raw as any).clips : []
  if (version !== MOTION_FEATURE_VERSION) return null
  if (mtimeMs !== Number(st.mtimeMs) || size !== Number(st.size)) return null
  const clips: MotionFeatureClip[] = []
  for (const clip of clips0) {
    if (!clip || typeof clip !== 'object') continue
    const entry: MotionFeatureClip = {
      name: String((clip as any).name ?? '').trim() || '动画',
      duration: Math.max(0, finite(Number((clip as any).duration))),
      posTracks: Math.max(0, Math.floor(finite(Number((clip as any).posTracks)))),
      rotTracks: Math.max(0, Math.floor(finite(Number((clip as any).rotTracks)))),
      rootDispXZ: Math.max(0, finite(Number((clip as any).rootDispXZ))),
      rootDispY: Math.max(0, finite(Number((clip as any).rootDispY))),
      rootPathXZ: Math.max(0, finite(Number((clip as any).rootPathXZ))),
      rootPathY: Math.max(0, finite(Number((clip as any).rootPathY))),
      posEnergy: Math.max(0, finite(Number((clip as any).posEnergy))),
      rotEnergy: Math.max(0, finite(Number((clip as any).rotEnergy))),
      loopDelta: clamp01(Number((clip as any).loopDelta)),
      bodyEnergy: normVec(Array.isArray((clip as any).bodyEnergy) ? (clip as any).bodyEnergy.map(Number).slice(0, 6) : new Array(6).fill(0)),
      energyProfile: (Array.isArray((clip as any).energyProfile) ? (clip as any).energyProfile : new Array(PROFILE_BINS).fill(0))
        .map((v: unknown) => clamp01(Number(v)))
        .slice(0, PROFILE_BINS),
      heightProfile: (Array.isArray((clip as any).heightProfile) ? (clip as any).heightProfile : new Array(PROFILE_BINS).fill(0))
        .map((v: unknown) => clamp01(Number(v)))
        .slice(0, PROFILE_BINS)
    }
    while (entry.energyProfile.length < PROFILE_BINS) entry.energyProfile.push(0)
    while (entry.heightProfile.length < PROFILE_BINS) entry.heightProfile.push(0)
    clips.push(entry)
  }
  return {
    version: MOTION_FEATURE_VERSION,
    mtimeMs: Number(st.mtimeMs),
    size: Number(st.size),
    playableClipCount: Math.max(0, Math.floor(finite(Number((raw as any).playableClipCount), clips.filter(isPlayableMotionClip).length))),
    clips
  } satisfies MotionFeatureEntry
}

function ensureMotionFeatureStore(indexDoc: any) {
  if (!indexDoc || typeof indexDoc !== 'object') return null
  if (!indexDoc.motionFeatures || typeof indexDoc.motionFeatures !== 'object') indexDoc.motionFeatures = {}
  return indexDoc.motionFeatures as Record<string, MotionFeatureEntry>
}

export async function resolveMotionFeatureEntry(args: {
  file: FileEntry
  api: Pick<DesktopBridgeApi, 'readFile' | 'fileExists' | 'fileStat'>
  viewer: ViewerPort
  rootDir: string | null
  cacheRootDir: string | null
  cacheScopeRel: string
  indexDoc: any | null
  setIndexDoc: (next: any) => void
  saveIndexPartial: (forceCreate: boolean) => Promise<boolean>
  persist?: boolean
}) {
  const st = await args.api.fileStat(args.file.path)
  if (!st) return null
  const relKey = cacheRelKeyForFbxRel(args.cacheScopeRel, args.file.rel)
  const cachedEntry = readMotionFeatureEntry(args.indexDoc?.motionFeatures?.[relKey], st)
  if (cachedEntry) return cachedEntry

  let nextIndexDoc = args.indexDoc
  if (!nextIndexDoc || typeof nextIndexDoc !== 'object') nextIndexDoc = { version: 1 }
  args.setIndexDoc(nextIndexDoc)
  const store = ensureMotionFeatureStore(nextIndexDoc)
  if (!store) return null

  const glbEntry = nextIndexDoc?.glbCache?.[relKey]
  const { glbRel, glbPath } = resolveGlbCacheInfo({
    rootDir: args.rootDir,
    cacheRootDir: args.cacheRootDir,
    cacheScopeRel: args.cacheScopeRel,
    rel: args.file.rel,
    entry: glbEntry
  })

  let clips: THREE.AnimationClip[] = []
  let parsedRoot: THREE.Object3D | null = null
  try {
    const canUseGlb = !!glbPath && !!glbEntry && glbCacheEntryMatches(glbEntry, st, glbRel) && (await args.api.fileExists(glbPath))
    if (canUseGlb && glbPath) {
      const buf = await args.api.readFile(glbPath)
      if (buf) {
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        const parsed = await args.viewer.parseGlb(ab)
        parsedRoot = parsed.root
        clips = parsed.clips
      }
    }
    if (!clips.length) {
      if (parsedRoot) {
        args.viewer.disposeModel(parsedRoot)
        parsedRoot = null
      }
      const buf = await args.api.readFile(args.file.path)
      if (!buf) return null
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      const parsed = await args.viewer.parseFbx(ab)
      parsedRoot = parsed.root
      clips = parsed.clips
    }
    const entry = extractMotionFeatureEntryFromClips({ clips, mtimeMs: st.mtimeMs, size: st.size })
    store[relKey] = entry
    args.setIndexDoc(nextIndexDoc)
    if (args.persist !== false) await args.saveIndexPartial(true)
    return entry
  } finally {
    if (parsedRoot) args.viewer.disposeModel(parsedRoot)
  }
}
