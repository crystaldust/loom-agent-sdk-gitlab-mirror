import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SEMVER_BODY = '(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*))?'
const SEMVER_NON_CAPTURING = '(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-(?:(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*))?'
export const SEMVER_RE = new RegExp(`^${SEMVER_BODY}$`)
const TARBALL_NAME_RE = new RegExp(`loom-agent-sdk-(${SEMVER_NON_CAPTURING})\\.tgz`, 'g')
const INTEGRATION_HEADING_RE = new RegExp(`^(# Loom Agent SDK )(${SEMVER_NON_CAPTURING})( 开发与对接文档)$`, 'm')

const DOC_TARBALL_FILES = [
  'README.md',
  'docs/integration.md',
  'docs/integration/01-overview-and-architecture.md',
  'examples/electron/README.md',
]

export function parseSemver(version) {
  if (typeof version !== 'string') {
    throw new Error(`Invalid version: expected string, received ${typeof version}. Example: 0.2.0`)
  }
  const trimmed = version.trim()
  const match = SEMVER_RE.exec(trimmed)
  if (!match) {
    throw new Error(`Invalid semver "${version}". Expected format like 0.2.0 or 0.2.1-beta.1.`)
  }
  return {
    raw: trimmed,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

export function compareSemver(a, b) {
  const left = typeof a === 'string' ? parseSemver(a) : a
  const right = typeof b === 'string' ? parseSemver(b) : b

  for (const field of ['major', 'minor', 'patch']) {
    if (left[field] !== right[field]) {
      return left[field] > right[field] ? 1 : -1
    }
  }

  const lp = left.prerelease
  const rp = right.prerelease
  if (lp.length === 0 && rp.length === 0) return 0
  if (lp.length === 0) return 1
  if (rp.length === 0) return -1

  const len = Math.max(lp.length, rp.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= lp.length) return -1
    if (i >= rp.length) return 1
    const lSeg = lp[i]
    const rSeg = rp[i]
    if (lSeg === rSeg) continue
    const lNum = /^\d+$/.test(lSeg)
    const rNum = /^\d+$/.test(rSeg)
    if (lNum && rNum) {
      const diff = Number(lSeg) - Number(rSeg)
      if (diff !== 0) return diff > 0 ? 1 : -1
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1
    } else {
      return lSeg > rSeg ? 1 : -1
    }
  }
  return 0
}

export function resolveNextVersion(currentVersion, spec) {
  const cur = parseSemver(currentVersion)
  if (typeof spec !== 'string' || spec.trim().length === 0) {
    throw new Error('Missing version bump target. Use patch, minor, major, or an explicit semver such as 0.2.0.')
  }
  const trimmed = spec.trim()
  if (trimmed === 'patch') {
    return cur.prerelease.length > 0
      ? `${cur.major}.${cur.minor}.${cur.patch}`
      : `${cur.major}.${cur.minor}.${cur.patch + 1}`
  }
  if (trimmed === 'minor') {
    return cur.prerelease.length > 0 && cur.patch === 0
      ? `${cur.major}.${cur.minor}.0`
      : `${cur.major}.${cur.minor + 1}.0`
  }
  if (trimmed === 'major') {
    return cur.prerelease.length > 0 && cur.minor === 0 && cur.patch === 0
      ? `${cur.major}.0.0`
      : `${cur.major + 1}.0.0`
  }

  const explicit = parseSemver(trimmed)
  if (compareSemver(explicit, cur) <= 0) {
    throw new Error(`Target version ${explicit.raw} must be greater than current version ${cur.raw}.`)
  }
  return explicit.raw
}

export function tarballNameForVersion(version) {
  const parsed = parseSemver(version)
  return `loom-agent-sdk-${parsed.raw}.tgz`
}

export function readSdkVersion(rootDir) {
  const pkgPath = join(rootDir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  return parseSemver(pkg.version).raw
}

function writeIfChanged(filePath, nextContent, relativePath, modified) {
  const currentContent = readFileSync(filePath, 'utf8')
  if (currentContent !== nextContent) {
    writeFileSync(filePath, nextContent, 'utf8')
    modified.push(relativePath)
  }
}

export function syncVersionFiles(rootDir, targetVersion, options = {}) {
  const version = parseSemver(targetVersion).raw
  const tgzName = tarballNameForVersion(version)
  const expectedElectronDep = `file:../../dist/delivery/${tgzName}`
  const modified = []

  const pkgRel = 'package.json'
  const pkgPath = join(rootDir, pkgRel)
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  pkg.version = version
  writeIfChanged(pkgPath, JSON.stringify(pkg, null, 2) + '\n', pkgRel, modified)

  const lockRel = 'package-lock.json'
  const lockPath = join(rootDir, lockRel)
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    lock.version = version
    if (lock.packages && typeof lock.packages === 'object' && lock.packages['']) {
      lock.packages[''].version = version
    }
    writeIfChanged(lockPath, JSON.stringify(lock, null, 2) + '\n', lockRel, modified)
  }

  for (const rel of DOC_TARBALL_FILES) {
    const full = join(rootDir, rel)
    let text = readFileSync(full, 'utf8')
    let tarballMatches = 0
    text = text.replace(TARBALL_NAME_RE, () => {
      tarballMatches += 1
      return tgzName
    })
    if (tarballMatches === 0) {
      throw new Error(`Version sync expected at least one loom-agent-sdk-<version>.tgz reference in ${rel}`)
    }
    if (rel === 'docs/integration.md') {
      let headingMatches = 0
      text = text.replace(INTEGRATION_HEADING_RE, (_full, prefix, _ver, suffix) => {
        headingMatches += 1
        return `${prefix}${version}${suffix}`
      })
      if (headingMatches === 0) {
        throw new Error('Version sync expected "# Loom Agent SDK <version> 开发与对接文档" heading in docs/integration.md')
      }
    }
    writeIfChanged(full, text, rel, modified)
  }

  const electronPkgRel = 'examples/electron/package.json'
  const electronPkgPath = join(rootDir, electronPkgRel)
  if (existsSync(electronPkgPath)) {
    const electronPkg = JSON.parse(readFileSync(electronPkgPath, 'utf8'))
    if (!electronPkg.dependencies || typeof electronPkg.dependencies !== 'object') {
      throw new Error(`Missing dependencies object in ${electronPkgRel}`)
    }
    electronPkg.dependencies['@loom/agent-sdk'] = expectedElectronDep
    writeIfChanged(electronPkgPath, JSON.stringify(electronPkg, null, 2) + '\n', electronPkgRel, modified)
  }

  const electronLockRel = 'examples/electron/package-lock.json'
  const electronLockPath = join(rootDir, electronLockRel)
  if (existsSync(electronLockPath)) {
    const electronLock = JSON.parse(readFileSync(electronLockPath, 'utf8'))
    const rootEntry = electronLock.packages?.['']
    if (rootEntry?.dependencies && Object.hasOwn(rootEntry.dependencies, '@loom/agent-sdk')) {
      rootEntry.dependencies['@loom/agent-sdk'] = expectedElectronDep
    }
    const sdkEntry = electronLock.packages?.['node_modules/@loom/agent-sdk']
    if (sdkEntry && typeof sdkEntry === 'object') {
      const versionChanged = sdkEntry.version !== version || sdkEntry.resolved !== expectedElectronDep
      sdkEntry.version = version
      sdkEntry.resolved = expectedElectronDep
      if (typeof options.tarballIntegrity === 'string' && options.tarballIntegrity.length > 0) {
        sdkEntry.integrity = options.tarballIntegrity
      } else if (versionChanged) {
        delete sdkEntry.integrity
      }
    }
    writeIfChanged(electronLockPath, JSON.stringify(electronLock, null, 2) + '\n', electronLockRel, modified)
  }

  return { version, modified }
}

export function updateElectronLockIntegrity(rootDir, targetVersion, tgzPath, options = {}) {
  const version = parseSemver(targetVersion).raw
  const expectedResolved = `file:../../dist/delivery/${tarballNameForVersion(version)}`
  const electronLockRel = 'examples/electron/package-lock.json'
  const electronLockPath = join(rootDir, electronLockRel)
  if (!existsSync(electronLockPath)) return false

  const electronLock = JSON.parse(readFileSync(electronLockPath, 'utf8'))
  const sdkEntry = electronLock.packages?.['node_modules/@loom/agent-sdk']
  if (!sdkEntry || sdkEntry.version !== version || sdkEntry.resolved !== expectedResolved) {
    throw new Error(
      `Cannot update integrity in ${electronLockRel}: expected @loom/agent-sdk@${version} (${expectedResolved}), found ${sdkEntry?.version ?? 'missing'} (${sdkEntry?.resolved ?? 'missing'}).`,
    )
  }
  if (options.onlyIfMissing && typeof sdkEntry.integrity === 'string' && sdkEntry.integrity.length > 0) {
    return false
  }
  const integrity = `sha512-${createHash('sha512').update(readFileSync(tgzPath)).digest('base64')}`
  const modified = []
  sdkEntry.integrity = integrity
  writeIfChanged(electronLockPath, JSON.stringify(electronLock, null, 2) + '\n', electronLockRel, modified)
  return modified.length > 0
}

export function verifyVersionSync(rootDir) {
  const version = readSdkVersion(rootDir)
  const expectedTgz = tarballNameForVersion(version)
  const expectedElectronDep = `file:../../dist/delivery/${expectedTgz}`
  const issues = []

  const lockPath = join(rootDir, 'package-lock.json')
  if (existsSync(lockPath)) {
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (lock.version !== version) {
      issues.push(`package-lock.json: top-level version is "${lock.version}", expected "${version}"`)
    }
    if (lock.packages?.['']?.version !== version) {
      issues.push(`package-lock.json: packages[""].version is "${lock.packages?.['']?.version}", expected "${version}"`)
    }
  }

  for (const rel of DOC_TARBALL_FILES) {
    const full = join(rootDir, rel)
    if (!existsSync(full)) {
      issues.push(`${rel}: file is missing`)
      continue
    }
    const text = readFileSync(full, 'utf8')
    const foundVersions = new Set()
    for (const m of text.matchAll(TARBALL_NAME_RE)) {
      foundVersions.add(m[1])
    }
    if (!foundVersions.has(version)) {
      issues.push(`${rel}: missing reference to ${expectedTgz}`)
    }
    for (const found of foundVersions) {
      if (found !== version) {
        issues.push(`${rel}: stale reference loom-agent-sdk-${found}.tgz (expected ${expectedTgz})`)
      }
    }
    if (rel === 'docs/integration.md') {
      const heading = INTEGRATION_HEADING_RE.exec(text)
      if (!heading) {
        issues.push('docs/integration.md: missing "# Loom Agent SDK <version> 开发与对接文档" heading')
      } else if (heading[2] !== version) {
        issues.push(`docs/integration.md: heading version is "${heading[2]}", expected "${version}"`)
      }
    }
  }

  const electronPkgPath = join(rootDir, 'examples/electron/package.json')
  if (existsSync(electronPkgPath)) {
    const electronPkg = JSON.parse(readFileSync(electronPkgPath, 'utf8'))
    const dep = electronPkg.dependencies?.['@loom/agent-sdk']
    if (dep !== expectedElectronDep) {
      issues.push(`examples/electron/package.json: @loom/agent-sdk is "${dep}", expected "${expectedElectronDep}"`)
    }
  }

  const electronLockPath = join(rootDir, 'examples/electron/package-lock.json')
  if (existsSync(electronLockPath)) {
    const electronLock = JSON.parse(readFileSync(electronLockPath, 'utf8'))
    const rootDep = electronLock.packages?.['']?.dependencies?.['@loom/agent-sdk']
    if (rootDep !== expectedElectronDep) {
      issues.push(`examples/electron/package-lock.json: root @loom/agent-sdk is "${rootDep}", expected "${expectedElectronDep}"`)
    }
    const sdkEntry = electronLock.packages?.['node_modules/@loom/agent-sdk']
    if (sdkEntry?.version !== version) {
      issues.push(`examples/electron/package-lock.json: node_modules/@loom/agent-sdk version is "${sdkEntry?.version}", expected "${version}"`)
    }
    if (sdkEntry?.resolved !== expectedElectronDep) {
      issues.push(`examples/electron/package-lock.json: node_modules/@loom/agent-sdk resolved is "${sdkEntry?.resolved}", expected "${expectedElectronDep}"`)
    }
  }

  return { version, issues }
}

export function assertVersionSync(rootDir) {
  const { version, issues } = verifyVersionSync(rootDir)
  if (issues.length > 0) {
    throw new Error(
      `SDK version (${version}) is out of sync across project files:\n` +
        issues.map((issue) => `  - ${issue}`).join('\n') +
        '\nRun `npm run version:sync` to align them with package.json, or `npm run version:bump -- <patch|minor|major|x.y.z>` to upgrade.',
    )
  }
  return version
}

function readGitOutput(rootDir, args) {
  try {
    return execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

export function assertDeliveryVersionUpgradeReady(rootDir, currentVersion, options = {}) {
  const version = parseSemver(currentVersion).raw
  const deliveryDir = join(rootDir, 'dist', 'delivery')
  const hint = `Bump the version before re-packing: \`npm run pack:delivery -- --bump patch\` (or minor | major | <x.y.z>), or pass \`--allow-same-version\` to rebuild ${version} in place.`

  if (existsSync(deliveryDir)) {
    for (const entry of readdirSync(deliveryDir)) {
      const m = /^loom-agent-sdk-(.+)\.tgz$/.exec(entry)
      if (!m) continue
      const existingVersion = parseSemver(m[1])
      if (compareSemver(existingVersion, version) >= 0) {
        throw new Error(`Delivery archive already exists for version ${existingVersion.raw} (dist/delivery/${entry}), which is >= current version ${version}. ${hint}`)
      }
    }

    const checksumPath = join(deliveryDir, 'SHA256SUMS')
    if (existsSync(checksumPath)) {
      const checksumText = readFileSync(checksumPath, 'utf8')
      for (const m of checksumText.matchAll(TARBALL_NAME_RE)) {
        const listedVersion = parseSemver(m[1])
        if (compareSemver(listedVersion, version) >= 0) {
          throw new Error(`dist/delivery/SHA256SUMS already records version ${listedVersion.raw}, which is >= current version ${version}. ${hint}`)
        }
      }
    }
  }

  if (!options.skipGitCheck) {
    const tagRef = `refs/tags/v${version}`
    const tagCommit = readGitOutput(rootDir, ['rev-parse', '-q', '--verify', `${tagRef}^{commit}`])
    if (tagCommit) {
      const headCommit = readGitOutput(rootDir, ['rev-parse', 'HEAD'])
      const status = readGitOutput(rootDir, ['status', '--porcelain'])
      if (headCommit !== tagCommit || (status && status.length > 0)) {
        throw new Error(`Git tag v${version} already exists at ${tagCommit.slice(0, 7)} and the repository has newer or uncommitted changes. ${hint}`)
      }
    }
  }
}

export function parsePackDeliveryArgs(argv) {
  let bump = null
  let allowSameVersion = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--allow-same-version') {
      allowSameVersion = true
      continue
    }
    if (arg === '--bump') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Option --bump requires a value: patch, minor, major, or an explicit semver (e.g. 0.2.0).')
      }
      if (bump !== null) {
        throw new Error('Option --bump may only be specified once.')
      }
      bump = next
      i += 1
      continue
    }
    if (arg.startsWith('--bump=')) {
      const value = arg.slice('--bump='.length)
      if (!value) {
        throw new Error('Option --bump= requires a value: patch, minor, major, or an explicit semver (e.g. 0.2.0).')
      }
      if (bump !== null) {
        throw new Error('Option --bump may only be specified once.')
      }
      bump = value
      continue
    }
    throw new Error(
      `Unknown option "${arg}". Supported options: --bump <patch|minor|major|x.y.z>, --allow-same-version.`,
    )
  }

  if (bump !== null && allowSameVersion) {
    throw new Error('Options --bump and --allow-same-version cannot be used together.')
  }

  return { bump, allowSameVersion }
}
