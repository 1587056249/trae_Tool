import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { fixSkinnedMeshBindMatrices, fixSkinnedMeshMissingBones, sanitizeSkinnedMeshSkinning } from './sanitize'

export type ClipInfo = {
  root: THREE.Object3D
  clips: THREE.AnimationClip[]
}

export async function parseFbxWith(loader: FBXLoader, arrayBuffer: ArrayBuffer): Promise<ClipInfo> {
  const proto: any = THREE.Object3D.prototype as any
  const hadBind = Object.prototype.hasOwnProperty.call(proto, 'bind')
  if (!hadBind && typeof proto.bind !== 'function') {
    proto.bind = function () {
      return this
    }
  }
  let root: THREE.Object3D
  try {
    root = loader.parse(arrayBuffer, '')
  } finally {
    if (!hadBind) {
      try {
        delete proto.bind
      } catch {}
    }
  }
  const nextClips = (root as any).animations as THREE.AnimationClip[] | undefined
  const clips = Array.isArray(nextClips) ? nextClips : []
  fixSkinnedMeshMissingBones(root)
  sanitizeSkinnedMeshSkinning(root)
  fixSkinnedMeshBindMatrices(root)
  return { root, clips }
}

export async function parseGlbWith(loader: GLTFLoader, arrayBuffer: ArrayBuffer): Promise<ClipInfo> {
  const gltf = await new Promise<any>((resolve, reject) => {
    loader.parse(
      arrayBuffer,
      '',
      (res) => resolve(res),
      (err) => reject(err)
    )
  })
  const root = gltf.scene as THREE.Object3D
  const clips = Array.isArray(gltf.animations) ? (gltf.animations as THREE.AnimationClip[]) : []
  return { root, clips }
}

export async function exportGlbWith(exporter: GLTFExporter, root: THREE.Object3D, clips: THREE.AnimationClip[]) {
  const options: any = {
    binary: true,
    animations: Array.isArray(clips) ? clips : [],
    onlyVisible: false,
    truncateDrawRange: false
  }
  const glb = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      root,
      (res: any) => {
        if (res instanceof ArrayBuffer) resolve(res)
        else reject(new Error('exporter did not return ArrayBuffer'))
      },
      (err: any) => reject(err),
      options
    )
  })
  return new Uint8Array(glb)
}
