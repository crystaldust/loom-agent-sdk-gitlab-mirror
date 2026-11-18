import { afterEach, expect, it } from 'bun:test'
import { STATUSLINE_SETUP_AGENT } from './statuslineSetup.js'

const originalConfigDir = process.env.LOOM_CONFIG_DIR
afterEach(() => {
  if (originalConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = originalConfigDir
})

it('directs the statusline agent to the active config home', () => {
  process.env.LOOM_CONFIG_DIR = '/tmp/loom-statusline-home'

  const prompt = STATUSLINE_SETUP_AGENT.getSystemPrompt()

  expect(prompt).toContain('/tmp/loom-statusline-home/statusline-command.sh')
  expect(prompt).toContain('/tmp/loom-statusline-home/settings.json')
  expect(prompt).not.toContain('~/.loom/settings.json')
})
