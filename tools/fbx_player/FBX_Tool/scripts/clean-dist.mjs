import fs from 'node:fs/promises'
import path from 'node:path'

const root = process.cwd()
const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
const dynamicTargets = entries
  .filter((e) => e.isDirectory() && (/^dist-installer(\d+)?$/.test(e.name) || e.name === 'dist_takepanel' || e.name === 'dist'))
  .map((e) => path.join(root, e.name))

const targets = [
  ...dynamicTargets,
  path.join(root, 'dist-installer', 'win-unpacked'),
  path.join(root, 'dist-installer', 'builder-effective-config.yaml'),
  path.join(root, 'dist-installer', 'builder-debug.yml'),
  path.join(root, 'dist-installer', 'FBXTool Setup 0.1.0.exe'),
  path.join(root, 'dist-installer', 'FBXTool Setup 0.1.0.exe.blockmap')
]

for (const p of targets) {
  try {
    await fs.rm(p, { recursive: true, force: true })
  } catch {}
}
