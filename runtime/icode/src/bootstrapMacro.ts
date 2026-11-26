import { LOOM_PRODUCT_NAME } from './constants/product.js'

declare const __LOOM_RUNTIME_VERSION__: string | undefined
declare const __LOOM_RUNTIME_PACKAGE_NAME__: string | undefined

type MacroConfig = {
  VERSION: string
  BUILD_TIME: string
  PACKAGE_URL: string
  NATIVE_PACKAGE_URL: string
  VERSION_CHANGELOG: string
  ISSUES_EXPLAINER: string
  FEEDBACK_CHANNEL: string
}

// LOOM PATCH: Inject version/package name via build-time define instead of
// importing ../package.json so dependency manifests are not bundled into the binary.
const runtimeVersion =
  typeof __LOOM_RUNTIME_VERSION__ === 'string'
    ? __LOOM_RUNTIME_VERSION__
    : '0.0.0-dev'
const runtimePackageName =
  typeof __LOOM_RUNTIME_PACKAGE_NAME__ === 'string'
    ? __LOOM_RUNTIME_PACKAGE_NAME__
    : '@aicoda/loom'

const defaultMacro: MacroConfig = {
  VERSION: runtimeVersion,
  BUILD_TIME: '',
  PACKAGE_URL: runtimePackageName,
  NATIVE_PACKAGE_URL: runtimePackageName,
  VERSION_CHANGELOG: '',
  ISSUES_EXPLAINER: `contact your ${LOOM_PRODUCT_NAME} support channel`,
  FEEDBACK_CHANNEL: 'github',
}

export function ensureBootstrapMacro(): void {
  if (!('MACRO' in globalThis)) {
    ;(globalThis as typeof globalThis & { MACRO: MacroConfig }).MACRO =
      defaultMacro
  }
}
