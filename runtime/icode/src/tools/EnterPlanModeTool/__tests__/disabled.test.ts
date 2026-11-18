import { describe, expect, test } from 'bun:test'
import { EnterPlanModeTool } from '../EnterPlanModeTool.js'

// LOOM PATCH 守护（2026-06-11 产品决策）：plan 模式只能由用户显式切换
// （宿主 set_permission_mode / TUI shift+tab / /plan 命令），AI 不得通过
// EnterPlanMode 工具自行进入。isEnabled() 必须保持 false——若未来重构把它
// "修复"回 true，全宿主（VSCode/IntelliJ/VS/loomx/loom-cli）都会恢复
// "AI 自动进入规划模式"的旧行为。
describe('EnterPlanModeTool (LOOM PATCH: disabled)', () => {
  test('isEnabled() is false — AI must not self-enter plan mode', () => {
    expect(EnterPlanModeTool.isEnabled()).toBe(false)
  })
})
