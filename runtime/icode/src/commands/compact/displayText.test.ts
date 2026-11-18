import { describe, expect, it } from 'bun:test'

import { formatCompactSuccessDisplayText } from './displayText.js'

describe('formatCompactSuccessDisplayText', () => {
  it('returns a clear Chinese success message for non-verbose compact', () => {
    const text = formatCompactSuccessDisplayText({
      expandShortcut: 'ctrl+o',
      verbose: false,
    })

    expect(text).toContain('压缩成功')
    expect(text).toContain('当前会话可继续使用')
    expect(text).toContain('ctrl+o 查看完整摘要')
  })

  it('appends user display message without dropping the success message', () => {
    const text = formatCompactSuccessDisplayText({
      expandShortcut: 'ctrl+o',
      verbose: true,
      userDisplayMessage: 'Some compact detail.',
      upgradeMessage: 'Upgrade tip.',
    })

    expect(text).toContain('压缩成功')
    expect(text).toContain('Some compact detail.')
    expect(text).toContain('Upgrade tip.')
    expect(text).not.toContain('查看完整摘要')
  })
})
