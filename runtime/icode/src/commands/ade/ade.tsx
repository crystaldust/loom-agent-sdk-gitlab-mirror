import * as React from 'react'
import type { LocalJSXCommandCall, LocalJSXCommandOnDone } from '../../types/command.js'
import { AdePicker } from './AdePicker.js'
import {
  type AdeData,
  type Credentials,
  getAdeLabel,
  writeCredentials,
} from './credentials.js'

function makeOnComplete(onDone: LocalJSXCommandOnDone) {
  return async (selected: AdeData, creds: Credentials): Promise<void> => {
    if (creds.selectedAdeId === selected.id) {
      onDone(`当前 ADE 已是 ${getAdeLabel(selected)}，未做改动。`, {
        display: 'system',
      })
      return
    }
    try {
      await writeCredentials({
        ...creds,
        selectedAdeId: selected.id,
        updatedAt: new Date().toISOString(),
        updatedBy: 'cli',
      })
      onDone(
        `已切换到 ${getAdeLabel(selected)}（id ${selected.id}）。下次启动 loom 生效。`,
      )
    } catch (err) {
      onDone(`写凭证失败: ${err instanceof Error ? err.message : String(err)}`, {
        display: 'system',
      })
    }
  }
}

export const call: LocalJSXCommandCall = async (onDone) => (
  <AdePicker
    onComplete={makeOnComplete(onDone)}
    onCancel={() => onDone('已取消 ADE 切换', { display: 'system' })}
  />
)
