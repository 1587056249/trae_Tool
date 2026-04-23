const fs = require('node:fs/promises')
const fssync = require('node:fs')
const path = require('node:path')

module.exports = async function afterPack(context) {
  const localesDir = path.join(context.appOutDir, 'locales')
  if (!fssync.existsSync(localesDir)) return

  const keep = new Set(['zh-CN.pak'])
  const items = await fs.readdir(localesDir)
  if (!items.includes('zh-CN.pak')) return

  await Promise.all(
    items.map(async (name) => {
      if (keep.has(name)) return
      await fs.rm(path.join(localesDir, name), { force: true })
    })
  )
}

