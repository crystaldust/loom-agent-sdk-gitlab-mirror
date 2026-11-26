export const RUNTIME_TARGETS = {
  'linux-x64': {
    bunTarget: 'bun-linux-x64-baseline',
    vendorDir: 'x64-linux',
    runtime: 'loom-runtime',
    ripgrep: 'rg',
    bridge: 'loom-bridge',
  },
  'linux-arm64': {
    bunTarget: 'bun-linux-arm64',
    vendorDir: 'arm64-linux',
    runtime: 'loom-runtime',
    ripgrep: 'rg',
    bridge: 'loom-bridge',
  },
  'darwin-arm64': {
    bunTarget: 'bun-darwin-arm64',
    vendorDir: 'arm64-darwin',
    runtime: 'loom-runtime',
    ripgrep: 'rg',
  },
  'win32-x64': {
    bunTarget: 'bun-windows-x64-baseline',
    vendorDir: 'x64-win32',
    runtime: 'loom-runtime.exe',
    ripgrep: 'rg.exe',
  },
}

export const CONTAINER_BRIDGE_TARGETS = ['linux-x64']

export const DELIVERY_TARGETS = ['linux-x64', 'win32-x64', 'darwin-arm64']

// Staging, internal-only, and upstream first-party domains that must never appear in delivered customer binaries or bundles.
export const FORBIDDEN_INTERNAL_DOMAINS = [
  'loom-staging.aicoda.tech',
  'downloads.loom.aicoda.tech',
  'ant.dev',
  'fedstart.com',
  'anthropic.com',
]

export const REQUIRED_INTEGRATION_DOCS = [
  '01-overview-and-architecture.md',
  '02-initialization-and-configuration.md',
  '03-lifecycle-and-state-machine.md',
  '04-inputs-outputs-and-results.md',
  '05-events-and-message-formats.md',
  '06-tools-and-permissions.md',
  '07-interactions-and-human-in-the-loop.md',
  '08-domain-knowledge.md',
  '09-errors-and-troubleshooting.md',
  '10-electron-ipc-and-deployment.md',
  '11-session-history-and-isolation.md',
  '12-docker-workspaces.md',
]
