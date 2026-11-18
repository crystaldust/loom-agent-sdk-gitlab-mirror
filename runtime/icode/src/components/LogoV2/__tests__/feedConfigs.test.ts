import { describe, expect, it } from 'bun:test'
import { homedir } from 'os'
import { LOOM_PRODUCT_NAME } from '../../../constants/product.js'
import { runWithCwdOverride } from '../../../utils/cwd.js'
import { createProjectOnboardingFeed } from '../feedConfigs.js'

describe('createProjectOnboardingFeed', () => {
  it('uses the Loom product name in the home-directory launch warning', () => {
    const feed = runWithCwdOverride(homedir(), () =>
      createProjectOnboardingFeed([]),
    )

    const warning = feed.lines.at(-1)?.text ?? ''
    expect(warning).toContain(`launched ${LOOM_PRODUCT_NAME}`)
    expect(warning.toLowerCase()).not.toContain('claude')
  })
})
