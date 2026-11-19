import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readSdkVersion,
  resolveNextVersion,
  syncVersionFiles,
  tarballNameForVersion,
  updateElectronLockIntegrity,
} from './version-lib.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const args = process.argv.slice(2)

if (args.length !== 1 || args[0] === '-h' || args[0] === '--help') {
  console.error(
    'Usage:\n' +
      '  npm run version:bump -- <patch|minor|major|x.y.z>\n' +
      '  npm run version:sync',
  )
  process.exit(args[0] === '-h' || args[0] === '--help' ? 0 : 1)
}

const currentVersion = readSdkVersion(ROOT)
const targetVersion = args[0] === '--sync' ? currentVersion : resolveNextVersion(currentVersion, args[0])
const { version, modified } = syncVersionFiles(ROOT, targetVersion)
const deliveredTgz = join(ROOT, 'dist', 'delivery', tarballNameForVersion(version))
if (args[0] === '--sync' && existsSync(deliveredTgz)) {
  if (updateElectronLockIntegrity(ROOT, version, deliveredTgz) && !modified.includes('examples/electron/package-lock.json')) {
    modified.push('examples/electron/package-lock.json')
  }
}

if (args[0] === '--sync') {
  console.log(`Synced project version references to ${version}.`)
} else {
  console.log(`Bumped @loom/agent-sdk version: ${currentVersion} -> ${version}`)
}

if (modified.length > 0) {
  console.log('Updated files:')
  for (const file of modified) {
    console.log(`  - ${file}`)
  }
} else {
  console.log('All version references were already up to date.')
}
