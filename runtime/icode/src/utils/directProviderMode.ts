export function isDirectProviderMode(): boolean {
  return process.env.LOOM_DIRECT_PROVIDER === '1'
}
