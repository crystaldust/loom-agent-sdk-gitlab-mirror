import * as React from 'react'
import { useEffect, useState } from 'react'
import { Box, Text } from '../../ink.js'
import type { OptionWithDescription } from '../../components/CustomSelect/select.js'
import { Select } from '../../components/CustomSelect/select.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import {
  type AdeData,
  type Credentials,
  getAdeLabel,
  getAdeModelName,
  readCredentials,
} from './credentials.js'

export type AdePickerProps = {
  onComplete: (selected: AdeData, creds: Credentials) => void
  onCancel: () => void
}

function mapAdesToOptions(
  adeList: AdeData[],
  selectedAdeId: number | undefined,
): OptionWithDescription<number>[] {
  return adeList.map((ade) => {
    const model = getAdeModelName(ade)
    const isCurrent = ade.id === selectedAdeId
    const desc = model ?? `id #${ade.id}`
    return {
      label: getAdeLabel(ade),
      value: ade.id,
      description: isCurrent ? `${desc} · 当前` : desc,
    }
  })
}

function renderBody(
  creds: Credentials | null,
  error: string | null,
  isLoading: boolean,
  onSelect: (adeId: number) => void,
  onCancel: () => void,
): React.ReactNode {
  if (isLoading) return <Text dimColor>读取凭证中…</Text>
  if (error || !creds) return <Text>{error ?? '凭证不可用'}</Text>
  if (creds.adeList.length === 0) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text>当前账户下没有可用 ADE。</Text>
        <Text dimColor>请退出 REPL 后执行: loom ade list --refresh</Text>
      </Box>
    )
  }
  return (
    <Box flexDirection="column" gap={1}>
      <Text dimColor>
        ↑/↓ 切换 · Enter 选中 · Esc 取消（切换后下次启动 loom 生效）
      </Text>
      <Select
        options={mapAdesToOptions(creds.adeList, creds.selectedAdeId)}
        defaultValue={creds.selectedAdeId ?? creds.adeList[0].id}
        onChange={onSelect}
        onCancel={onCancel}
        visibleOptionCount={10}
      />
    </Box>
  )
}

export function AdePicker({
  onComplete,
  onCancel,
}: AdePickerProps): React.ReactNode {
  const [creds, setCreds] = useState<Credentials | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    readCredentials()
      .then((c) => {
        if (!c) {
          setError('未检测到登录凭证。请退出 REPL 后执行: loom login')
        } else {
          setCreds(c)
        }
        setIsLoading(false)
      })
      .catch((err) => {
        setError(`读凭证失败: ${err instanceof Error ? err.message : String(err)}`)
        setIsLoading(false)
      })
  }, [])

  const handleSelect = (adeId: number): void => {
    if (!creds) return
    const found = creds.adeList.find((a) => a.id === adeId)
    if (found) onComplete(found, creds)
  }

  return (
    <Dialog title="选择 ADE" onCancel={onCancel}>
      {renderBody(creds, error, isLoading, handleSelect, onCancel)}
    </Dialog>
  )
}
