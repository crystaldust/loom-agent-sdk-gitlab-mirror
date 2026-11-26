import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  batchProjectPrompt, conflictingProjectPrompt, dialogActionCases, dialogBatchPrompt, duplicateProjectPrompt, extraActionFieldsPrompt,
  invalidBatchPrompt, projectByIdPrompt, projectByNamePrompt, projectDescriptionPrompt, projectNavigationPrompt,
  projectPrefillPrompt, staleProjectPrompt, unknownActionPrompt,
} from './project-navigation-mock'

export async function checkProjectNavigation(window: BrowserWindow, closeSession: () => Promise<void>): Promise<void> {
  const { sessionId, sessionInstanceId, batchRunId } = await window.webContents.executeJavaScript(`
    (async () => {
      const node = id => document.getElementById(id);
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 10000;
        while (!await check()) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      };
      const assert = (condition, message) => { if (!condition) throw new Error(message); };
      const state = () => window.agentChat.getState();
      const input = node('promptInput');
      const sendButton = node('sendBtn');
      const form = node('projectCreateForm');
      const name = node('projectNameInput');
      const actions = run => [...(node('ui-action-' + run.lastResult.runId)?.querySelectorAll('button') ?? [])];
      const send = async text => {
        const previousRunId = (await state()).lastResult?.runId;
        input.value = text;
        sendButton.click();
        let current;
        await waitFor(async () => {
          current = await state();
          return !sendButton.disabled && current.lastResult && current.lastResult.runId !== previousRunId;
        }, 'completed reply for ' + text);
        assert(current.lastResult.status === 'completed', 'Run failed: ' + JSON.stringify(current.lastResult.error));
        return current;
      };
      const enter = async (prompt, expected) => {
        const run = await send(prompt);
        const [button] = actions(run);
        assert(button?.textContent === '进入项目', 'Missing enter action for ' + prompt);
        button.click();
        await waitFor(() => node('projectEnterStatus').textContent.includes(expected), expected);
      };

      await waitFor(() => node('workspaceInput').value && node('modelInput').value, 'bootstrap');
      node('toggleCfgBtn').click();
      node('ephemeralCheckbox').checked = false;
      node('startFromSettingsBtn').click();
      await waitFor(() => !sendButton.disabled, 'start project navigation session');

      const first = await send(${JSON.stringify(projectNavigationPrompt)});
      assert(first.lastResult.data?.kind === 'host-action.create-project' && first.lastResult.data.payload.name === ''
        && first.lastResult.referenceFiles.some(file => file.endsWith('host-actions.md')),
        'Missing the blank-name create action or its guide read');
      const [createButton] = actions(first);
      assert(createButton?.textContent === '新建项目' && node('projectCreateView').hidden, 'Create form opened before the click');
      input.value = '对话草稿';
      createButton.click();
      assert(!node('projectCreateView').hidden && node('appShell').hidden && document.activeElement === name, 'Create form did not open');
      assert(name.value === '' && !form.checkValidity(), 'A blank project name did not require user input');
      name.value = '  ';
      form.requestSubmit();
      assert(!name.validity.valid && node('projectCreateStatus').textContent === '', 'Whitespace-only name passed validation');
      name.value = '用户填写的项目';
      name.dispatchEvent(new Event('input', { bubbles: true }));
      form.requestSubmit();
      assert(node('projectCreateStatus').textContent.includes('表单校验通过'), 'Edited name failed validation');
      node('backToChatBtn').click();
      assert(document.activeElement === createButton && input.value === '对话草稿', 'Chat state did not survive navigation');

      const context = await send(${JSON.stringify(projectDescriptionPrompt)});
      assert(context.lastResult.data === undefined && actions(context).length === 0, 'Discussion alone added an action');
      const filled = await send(${JSON.stringify(projectPrefillPrompt)});
      assert(filled.sessionInstanceId === first.sessionInstanceId && filled.lastResult.data?.kind === 'host-action.create-project',
        'Project suggestions lost the conversation context');
      actions(filled)[0].click();
      assert(name.value === '湖区多机巡检' && node('projectDescriptionInput').value.includes('人工复核')
        && form.elements.namedItem('owner').value === '张三' && form.elements.namedItem('type').value === 'local'
        && form.elements.namedItem('appName').value === '', 'Create form is missing editable prefills');
      node('backToChatBtn').click();

      await enter(${JSON.stringify(projectByIdPrompt)}, 'local-project-lake');
      assert(node('projectEnterTitle').textContent === '湖区巡检', 'Did not display the canonical project name');
      node('backFromProjectBtn').click();
      await enter(${JSON.stringify(projectByNamePrompt)}, 'local-project-lake');
      node('backFromProjectBtn').click();
      await enter(${JSON.stringify(duplicateProjectPrompt)}, '请选择');
      const choices = [...node('projectChoices').querySelectorAll('button')];
      assert(choices.length === 2 && choices.every(button => button.textContent.includes('河道巡检')), 'Missing duplicate project choices');
      choices.find(button => button.textContent.includes('西区')).click();
      await waitFor(() => node('projectEnterStatus').textContent.includes('local-project-river-west'), 'selected project');
      node('backFromProjectBtn').click();
      await enter(${JSON.stringify(conflictingProjectPrompt)}, '编号与名称不一致');
      node('backFromProjectBtn').click();
      await enter(${JSON.stringify(staleProjectPrompt)}, '未找到该项目');
      node('backFromProjectBtn').click();
      await enter('进入不存在的项目。', '未找到该项目');
      node('backFromProjectBtn').click();
      const privateLocator = { projectId: 'local-project-private' };
      assert((await window.agentChat.resolveProject(privateLocator)).status === 'missing'
        && (await window.agentChat.resolveProject(privateLocator, 'demo-project-owner')).status === 'resolved', 'Lookup ignored account visibility');

      const dialog = node('hostActionDialog');
      const confirm = node('hostActionConfirmBtn');
      const closeDialog = () => {
        dialog.querySelector('form button').click();
        return waitFor(() => !dialog.open, 'close demo action');
      };
      for (const scenario of ${JSON.stringify(dialogActionCases.map(({ action, ...test }) => test))}) {
        const run = await send(scenario.prompt);
        const [button] = actions(run);
        assert(button?.textContent === scenario.button && !dialog.open, 'Missing action or eager popup: ' + scenario.prompt);
        button.click();
        assert(dialog.matches(':modal') && node('hostActionTitle').textContent === scenario.button, 'Wrong modal: ' + scenario.prompt);
        if (scenario.choice) {
          await waitFor(() => node('hostActionChoices').querySelectorAll('button').length === 2, 'same-name skills');
          assert(confirm.hidden, 'Ambiguous skill was confirmable');
          [...node('hostActionChoices').querySelectorAll('button')].find(choice => choice.textContent.includes(scenario.detail)).click();
        }
        if (scenario.blocked) {
          await waitFor(() => node('hostActionStatus').textContent.includes(scenario.detail), 'blocked action explanation');
          assert(confirm.hidden, 'Blocked action had a confirm button');
        } else {
          await waitFor(() => node('hostActionDetails').textContent.includes(scenario.detail) && !confirm.hidden, 'action details: ' + scenario.prompt);
          if (scenario.button.startsWith('删除')) {
            assert(confirm.textContent === '确认删除（演示）', 'Missing delete confirmation');
            confirm.click();
            assert(confirm.disabled && node('hostActionStatus').textContent.includes('已确认演示流程'), 'Missing simulated confirmation');
            await closeDialog();
            button.click();
            await waitFor(() => node('hostActionDetails').textContent.includes(scenario.detail) && !confirm.disabled,
              'simulated delete preserved the catalog');
          }
        }
        await closeDialog();
      }

      const dialogBatch = await send(${JSON.stringify(dialogBatchPrompt)});
      assert(dialogBatch.lastResult.data?.actions?.[1]?.payload?.moduleName === '巡检模组', 'Missing model regression fixture');
      assert(actions(dialogBatch).map(button => button.textContent).join(',') === '导入模组,编辑技能', 'Missing mixed dialog batch');
      actions(dialogBatch)[0].click();
      await waitFor(() => node('hostActionDetails').textContent.includes('智图包文件夹或 ZIP')
        && node('hostActionDetails').textContent.includes('巡检'), 'import dialog from batch');
      await closeDialog();
      actions(dialogBatch)[1].click();
      await waitFor(() => node('hostActionDetails').textContent.includes('skill-review'), 'dialog opened from batch');
      await closeDialog();

      let submitCount = 0;
      const unsubscribe = window.agentChat.onEvent(event => {
        if (event.type === 'tool.started' && event.toolName === 'submit_result') submitCount++;
      });
      const batch = await send(${JSON.stringify(batchProjectPrompt)});
      unsubscribe();
      assert(submitCount === 1 && batch.lastResult.data?.kind === 'host-action.batch' && batch.lastResult.data.actions.length === 2,
        'Two actions did not arrive in one submit_result');
      assert(actions(batch).map(button => button.textContent).join(',') === '新建项目,进入项目', 'Missing or reordered batch action');

      for (const prompt of ${JSON.stringify([unknownActionPrompt, invalidBatchPrompt, extraActionFieldsPrompt])}) {
        const run = await send(prompt);
        assert(run.lastResult.data?.kind.startsWith('host-action.') && actions(run).length === 0, 'Invalid action reached the UI');
      }
      return { sessionId: first.sessionId, sessionInstanceId: first.sessionInstanceId, batchRunId: batch.lastResult.runId };
    })()
  `)

  await closeSession()
  await window.loadFile(join(__dirname, 'index.html'))
  await window.webContents.executeJavaScript(`
    (async () => {
      const sessionId = ${JSON.stringify(sessionId)};
      const groupId = ${JSON.stringify(`ui-action-${batchRunId}`)};
      const actions = () => [...(document.getElementById(groupId)?.querySelectorAll('button') ?? [])];
      const banner = () => document.querySelector('.preview-banner');
      const click = (container, label) => [...container.querySelectorAll('button')].find(el => el.textContent === label).click();
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 8000;
        let value;
        while (!(value = check())) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return value;
      };

      const card = await waitFor(() => [...document.querySelectorAll('.session-card')]
        .find(el => el.title.includes(sessionId) && !el.querySelector('button').disabled), 'saved project session');
      card.click();
      await waitFor(banner, 'history preview');
      if (document.querySelector('button.chat-action')) throw new Error('Invalid action appeared in history');
      click(banner(), '加载更早轮次');
      await waitFor(() => actions().length === 2, 'both batch actions in older history');
      click(banner(), '继续该会话');
      await waitFor(() => !banner() && !document.getElementById('sendBtn').disabled && actions().length === 2, 'batch after resume');
      const state = await window.agentChat.getState();
      if (state.sessionId !== sessionId || state.sessionInstanceId === ${JSON.stringify(sessionInstanceId)}
        || state.persistence.mode !== 'resume_only' || state.lastResult) {
        throw new Error('Batch did not come from a fresh resumed session');
      }
      const formView = document.getElementById('projectCreateView');
      actions()[0].click();
      if (formView.hidden || document.getElementById('projectNameInput').value !== '') throw new Error('Restored create action lost its payload');
      document.getElementById('backToChatBtn').click();
      actions()[1].click();
      await waitFor(() => document.getElementById('projectEnterStatus').textContent.includes('local-project-lake'), 'restored project lookup');
      document.getElementById('backFromProjectBtn').click();
      if (document.activeElement !== actions()[1]) throw new Error('Could not return to the restored conversation');
    })()
  `)

  // A custom guide is read from its own directory and can change between turns.
  const customDomainDir = join(app.getPath('userData'), 'host-action-domain-smoke')
  const entryPath = join(customDomainDir, 'README.md')
  const guidePath = join(customDomainDir, 'host-actions.md')
  mkdirSync(customDomainDir, { recursive: true })
  writeFileSync(entryPath, '# 自定义平台\n\n平台入口见 [宿主动作](host-actions.md)。\n')
  writeFileSync(guidePath, '# 自定义平台暂无创建入口\n')
  const customInstance = await window.webContents.executeJavaScript(`
    (async () => {
      const { defaults } = await window.agentChat.bootstrap();
      const { sessionState } = await window.agentChat.configure({
        baseUrl: defaults.baseUrl, model: defaults.model, apiKey: '', workspaceRoot: defaults.workspaceRoot,
        domainKnowledgeDir: ${JSON.stringify(customDomainDir)}, persistence: 'disabled',
      });
      const result = await window.agentChat.run(${JSON.stringify(projectNavigationPrompt)});
      if (result.status !== 'completed' || result.data !== undefined) throw new Error('Custom platform inherited the demo action rules');
      return sessionState.sessionInstanceId;
    })()
  `)
  writeFileSync(guidePath, '# 宿主动作\n\n平台提供 host-action.create-project 创建入口。\n')
  await window.webContents.executeJavaScript(`
    (async () => {
      const result = await window.agentChat.run(${JSON.stringify(projectNavigationPrompt)});
      const state = await window.agentChat.getState();
      if (result.status !== 'completed' || result.data?.kind !== 'host-action.create-project'
        || state.sessionInstanceId !== ${JSON.stringify(customInstance)}
        || !result.referenceFiles.some(file => file.endsWith('host-actions.md'))
        || !state.domainKnowledge?.entryFiles[0]?.endsWith('README.md') || state.domainKnowledge.truncated !== false) {
        throw new Error('Custom platform update was not loaded on the next turn of the same session');
      }
    })()
  `)
  console.log('ELECTRON_PROJECT_NAVIGATION_SMOKE_OK')
  console.log('ELECTRON_HOST_ACTIONS_SMOKE_OK')
}
