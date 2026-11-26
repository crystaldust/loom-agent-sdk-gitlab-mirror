import type { BrowserWindow } from 'electron'
import { once } from 'node:events'

export async function checkSkillsDemo(window: BrowserWindow): Promise<void> {
  const expectedBypass = process.getuid?.() === 0 && process.env.IS_SANDBOX !== '1'
    ? 'default' : 'bypassPermissions'
  await window.webContents.executeJavaScript(`
    (async () => {
      const node = (id) => {
        const element = document.getElementById(id);
        if (!element) throw new Error('Missing skill demo control: ' + id);
        return element;
      };
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 5000;
        while (!await check()) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      };
      const state = () => window.agentChat.getState();
      const chatIncludes = (text) => node('messages').textContent.includes(text);
      const send = (text) => {
        node('promptInput').value = text;
        node('sendBtn').click();
      };

      await waitFor(() => !node('connectBtn').disabled, 'initial configuration');
      const drawer = node('settingsDrawer');
      const toggle = node('toggleCfgBtn');
      const chat = node('messages');
      const originalChatBounds = chat.getBoundingClientRect().toJSON();
      if (drawer.open) throw new Error('Configuration is already open in a configured session');
      toggle.focus();
      toggle.click();
      if (!drawer.matches(':modal')) throw new Error('Configuration did not open as a modal drawer');
      await waitFor(() => {
        const bounds = drawer.getBoundingClientRect();
        return Math.abs(bounds.right - innerWidth) < 1 && bounds.top === 0
          && Math.abs(bounds.bottom - innerHeight) < 1 && bounds.width < innerWidth;
      }, 'right-edge settings drawer');
      if (JSON.stringify(chat.getBoundingClientRect().toJSON()) !== JSON.stringify(originalChatBounds)) {
        throw new Error('Opening the drawer shifted the chat layout');
      }
      node('closeCfgBtn').click();
      await waitFor(() => !drawer.open && document.activeElement === toggle, 'close settings and restore focus');
      toggle.click();
      await waitFor(() => drawer.getBoundingClientRect().right <= innerWidth + 1, 'drawer animation');
      drawer.dispatchEvent(new MouseEvent('click', { clientX: 1, clientY: 1 }));
      if (drawer.open) throw new Error('Backdrop click did not close configuration');
      toggle.click();
      if (node('permissionModeInput').value !== 'default') throw new Error('New sessions must default to approval');
      node('saveCfgBtn').click();
      await waitFor(() => drawer.open && node('settingsFeedback').textContent.includes('配置已保存'), 'save feedback in drawer');
      node('demoSkillsBtn').click();
      node('scanSkillsBtn').click();
      await waitFor(() => node('skillsScanStatus').textContent.includes('demo-checklist'), 'standalone catalog');
      if (await state()) throw new Error('Catalog scanning opened a Runtime session');

      const skillDirs = node('skillsDirsInput').value;
      node('skillsDirsInput').value = skillDirs + '/missing';
      node('scanSkillsBtn').click();
      await waitFor(() => node('skillsScanStatus').textContent.includes('扫描失败'), 'invalid root feedback');
      node('demoSkillsBtn').click();
      node('ephemeralCheckbox').checked = true;
      const model = node('modelInput');
      const modelName = model.value;
      model.value = '';
      node('startFromSettingsBtn').click();
      await waitFor(() => drawer.open && node('settingsFeedback').textContent.includes('启动失败')
        && !node('startFromSettingsBtn').disabled, 'configuration error remains visible');
      model.value = modelName;
      node('startFromSettingsBtn').click();
      await waitFor(() => !drawer.open && !node('sendBtn').disabled, 'session ready with configuration closed');
      if ((await state()).permissionMode !== 'default' || !node('permissionModeBadge').textContent.includes('按需审批')) {
        throw new Error('Default permission mode missing from the Runtime or UI');
      }
      const defaultInstance = (await state()).sessionInstanceId;
      const rejectedMode = await window.agentChat.configure({
        model: modelName, workspaceRoot: node('workspaceInput').value, permissionMode: 'alwaysAllow',
      }).then(() => '', error => error.message);
      if (!rejectedMode.includes('permissionMode') || (await state()).sessionInstanceId !== defaultInstance) {
        throw new Error('Invalid permission mode was not rejected before switching sessions');
      }
      const select = node('skillSelect');
      if (!Array.from(select.options).some(option => option.value === 'demo-checklist')) {
        throw new Error('First turn has no explicit skill choice');
      }
      select.value = 'demo-checklist';
      select.dispatchEvent(new Event('change'));
      node('skillArgsInput').value = 'Linux x64 交付包';
      send('生成交付检查清单');
      const completedWith = async (name, trigger) => {
        const result = (await state())?.lastResult;
        return result?.status === 'completed' && result.invokedSkills.some(skill => skill.name === name && skill.trigger === trigger);
      };
      await waitFor(() => completedWith('demo-checklist', 'explicit'), 'explicit skill invocation');
      await waitFor(() => chatIncludes('demo-checklist（显式）') && chatIncludes('检查对象：Linux x64 交付包'), 'explicit result and arguments');
      await waitFor(() => !node('sendBtn').disabled && !select.value && !node('skillArgsInput').value, 'one-turn selection reset');
      send('用 demo-outline 技能生成交付检查提纲');
      await waitFor(() => completedWith('demo-outline', 'model'), 'model-triggered skill invocation');
      await waitFor(() => chatIncludes('demo-outline（模型调用）'), 'model-skill result');
    })()
  `)
  const reloaded = once(window.webContents, 'did-finish-load')
  window.webContents.reload()
  await reloaded
  await window.webContents.executeJavaScript(`
    (async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (Array.from(document.getElementById('skillSelect')?.options ?? [])
          .some(option => option.value === 'demo-outline')
          && !document.getElementById('sendBtn')?.disabled
          && document.getElementById('messages')?.textContent.includes('demo-outline（模型调用）')) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (Date.now() >= deadline) throw new Error('Skill catalog or last invocation missing after reload');
      const previous = (await window.agentChat.getState()).sessionInstanceId;
      document.getElementById('skillsDirsInput').value = '';
      document.getElementById('ephemeralCheckbox').checked = true;
      document.getElementById('toggleCfgBtn').click();
      const modeInput = document.getElementById('permissionModeInput');
      const badge = document.getElementById('permissionModeBadge');
      modeInput.value = 'bypassPermissions';
      modeInput.dispatchEvent(new Event('change'));
      if (document.getElementById('permissionModeWarning').hidden) throw new Error('Missing bypass scope hint');
      if ((await window.agentChat.getState()).permissionMode !== 'default' || !badge.textContent.includes('按需审批')) {
        throw new Error('Editing the next permission mode changed the current session');
      }
      document.getElementById('startFromSettingsBtn').click();
      const replacementDeadline = Date.now() + 5000;
      let replacement;
      while (Date.now() < replacementDeadline) {
        const state = await window.agentChat.getState();
        if (state && state.sessionInstanceId !== previous
          && !document.getElementById('sendBtn').disabled
          && document.getElementById('skillControls').hidden) {
          replacement = state;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (!replacement) throw new Error('Skill selection survived a replacement session without skills');
      if (replacement.permissionMode !== '${expectedBypass}' ||
        !badge.textContent.includes(replacement.permissionMode === 'bypassPermissions' ? '免审批' : '按需审批')) {
        throw new Error('Requested permission mode did not reach the Runtime or effective UI badge');
      }
      if (modeInput.value !== 'default' || !document.getElementById('permissionModeWarning').hidden) {
        throw new Error('One-time permission choice leaked into the next session');
      }
    })()
  `)
  console.log('ELECTRON_SKILLS_SMOKE_OK')
}
