import { logEvent } from 'src/services/analytics/index.js'
import { isProSubscriber } from '../utils/auth.js'
import { getGlobalConfig, saveGlobalConfig } from '../utils/config.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { getSettings_DEPRECATED } from '../utils/settings/settings.js'

export function resetProToOpusDefault(): void {
  const config = getGlobalConfig()

  if (config.opusProMigrationComplete) {
    return
  }

  const apiProvider = getAPIProvider()

  // LOOM PATCH: isProSubscriber → isAnthropicAuthEnabled → getAnthropicApiKeyWithSource
  // 在 CI=true / NODE_ENV=test 且无 LOOM_API_API_KEY / OAuth token 时直接 throw
  // （auth.ts 的 CI 分支强制 env 认证）。迁移跑在启动关键路径（runMigrations），
  // 抛出去会被顶层 unhandledRejection 兜底吞掉 → 进程静默僵死（stdin 捕获保活）。
  // 判定不了订阅状态就按非 Pro 保守处理（跳过 Opus 默认迁移并标记完成）。
  const isPro = (() => {
    try {
      return isProSubscriber()
    } catch {
      return false
    }
  })()

  // Pro users on firstParty get auto-migrated to Opus 4.5 default
  if (apiProvider !== 'firstParty' || !isPro) {
    saveGlobalConfig(current => ({
      ...current,
      opusProMigrationComplete: true,
    }))
    logEvent('tengu_reset_pro_to_opus_default', { skipped: true })
    return
  }

  const settings = getSettings_DEPRECATED()

  // Only show notification if user was on default (no custom model setting)
  if (settings?.model === undefined) {
    const opusProMigrationTimestamp = Date.now()
    saveGlobalConfig(current => ({
      ...current,
      opusProMigrationComplete: true,
      opusProMigrationTimestamp,
    }))
    logEvent('tengu_reset_pro_to_opus_default', {
      skipped: false,
      had_custom_model: false,
    })
  } else {
    // User has a custom model setting, just mark migration complete
    saveGlobalConfig(current => ({
      ...current,
      opusProMigrationComplete: true,
    }))
    logEvent('tengu_reset_pro_to_opus_default', {
      skipped: false,
      had_custom_model: true,
    })
  }
}
