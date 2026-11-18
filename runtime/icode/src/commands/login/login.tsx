import * as React from 'react'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { Text } from '../../ink.js'
import type { LocalCommandCall } from '../../types/command.js'

export const call: LocalCommandCall = async () => {
  const userId = process.env.ICODE_USER_ID
  const adeId = process.env.ICODE_ADE_ID
  const adeName = process.env.LOOM_ADE_NAME

  if (!userId) {
    return {
      type: 'text',
      value: '未检测到登录信息。请退出 REPL 后执行: loom login',
    }
  }

  const lines = [
    '已登录',
    `账户: user-${userId}`,
    `ADE: ${adeName ?? `id-${adeId}`}`,
    '',
    '切换账户或注销请退出 REPL 后执行: loom login / loom logout',
  ]

  return {
    type: 'text',
    value: lines.join('\n'),
  }
}

// 兼容 stub：commands/extra-usage/extra-usage.tsx 引用了这个 React 组件来启动 Anthropic
// OAuth flow。loom 场景下 extra-usage 命令的 isEnabled() 为 false（需要 Anthropic
// stripe subscription），整条路径不会触发，stub 直接返回提示文本即可。
export function Login(_props: {
  startingMessage?: string
  onDone?: (success: boolean) => void
}): React.ReactElement {
  return <Text>该流程在 {LOOM_PRODUCT_NAME} 分发版下不可用</Text>
}
