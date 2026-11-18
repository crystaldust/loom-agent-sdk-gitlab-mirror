export interface CompactSuccessDisplayTextOptions {
  expandShortcut: string
  verbose: boolean
  userDisplayMessage?: string
  upgradeMessage?: string
}

export function formatCompactSuccessDisplayText({
  expandShortcut,
  verbose,
  userDisplayMessage,
  upgradeMessage,
}: CompactSuccessDisplayTextOptions): string {
  const lines = [
    '压缩成功了。之前的对话已压缩成摘要，当前会话可继续使用。',
    ...(verbose ? [] : [`(${expandShortcut} 查看完整摘要)`]),
    ...(userDisplayMessage ? [userDisplayMessage] : []),
    ...(upgradeMessage ? [upgradeMessage] : []),
  ]
  return lines.join('\n')
}
