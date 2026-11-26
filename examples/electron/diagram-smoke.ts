import { app, dialog, nativeImage, type BaseWindow, type BrowserWindow, type SaveDialogOptions } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { APP_DESIGN_SKILL, skillLevels } from './app-design'
import { mockAppDesign } from './diagram-mock'

export async function checkDiagramDemo(window: BrowserWindow, closeSession: () => Promise<void>): Promise<void> {
  const catalogDirectory = join(app.getPath('userData'), 'diagram-smoke-catalog')
  mkdirSync(catalogDirectory, { recursive: true })
  writeFileSync(join(catalogDirectory, 'README.md'), '# Diagram smoke catalog\n')
  const skillsByLevel = Object.fromEntries(skillLevels.map(level => [level, mockAppDesign.systemDesign.skills
    .filter(skill => skill.level === level)
    .map(skill => ({
      id: skill.id, availability: skill.id === 'find-team' ? 'unavailable' : 'available',
      composition: { componentSkillIds: skill.componentSkillIds },
    }))]))
  writeFileSync(join(catalogDirectory, 'cethik_skills_cascade.json'), JSON.stringify({
    deviceModels: [], exampleDevices: [], platform: { skillsByLevel },
  }))
  const savedPngs: string[] = []
  const getPath = app.getPath
  app.getPath = (name) => {
    if (name === 'documents' && savedPngs.length === 1) throw new Error('Documents path unavailable')
    return getPath.call(app, name)
  }
  const showSaveDialog = dialog.showSaveDialog
  dialog.showSaveDialog = async (_window: BaseWindow | SaveDialogOptions, options?: SaveDialogOptions) => {
    const fileName = ['流程图.png', '流程图.png', '系统概要设计图.png'][savedPngs.length]
    if (!fileName || !options?.defaultPath || basename(options.defaultPath) !== fileName) {
      throw new Error(`Wrong default filename for PNG export ${savedPngs.length + 1}: expected ${fileName}, got ${options?.defaultPath}`)
    }
    if (savedPngs.length === 1 && options.defaultPath !== fileName) {
      throw new Error('PNG export must work when the Documents path is unavailable')
    }
    const filePath = join(catalogDirectory, `${savedPngs.length}-${fileName}`)
    savedPngs.push(filePath)
    return { canceled: false, filePath }
  }
  const { sessionId, runId } = await window.webContents.executeJavaScript(`
    (async () => {
      const workflow = ${JSON.stringify(mockAppDesign.workflow)};
      const skillName = ${JSON.stringify(APP_DESIGN_SKILL)};
      const node = id => document.getElementById(id);
      const findButton = (parent, text) => Array.from(parent.querySelectorAll('button')).find(button => button.textContent === text);
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 10000;
        while (!await check()) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label + ' ' + (node('diagramPanel').textContent || ''));
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      };

      await waitFor(() => node('workspaceInput').value && node('modelInput').value, 'bootstrap');
      node('toggleCfgBtn').click();
      node('demoSkillsBtn').click();
      node('dkInput').value = ${JSON.stringify(catalogDirectory)};
      node('ephemeralCheckbox').checked = false;
      node('startFromSettingsBtn').click();
      const select = node('skillSelect');
      await waitFor(() => !node('sendBtn').disabled && Array.from(select.options).some(option => option.value === skillName), 'diagram skill');
      select.value = skillName;
      select.dispatchEvent(new Event('change'));
      node('promptInput').value = '生成报修派单应用设计。信息不足时补充材料，完整后派单。';
      node('sendBtn').click();

      await waitFor(() => findButton(node('messages'), '查看流程图'), 'design result');
      const toolCard = node('messages').querySelector('[data-tool-status="succeeded"]');
      if (toolCard?.querySelector('.tool-name')?.textContent !== 'submit_result'
        || !toolCard.querySelector('.tool-summary')?.textContent.includes('提交成果')
        || !toolCard.querySelector('time.tool-start[datetime]') || !toolCard.querySelector('time.tool-end[datetime]')
        || !/[0-9]/.test(toolCard.querySelector('.tool-duration')?.textContent)) {
        throw new Error('Missing operation summary or timestamps on the completed tool card');
      }
      const state = await window.agentChat.getState();
      if (!state.lastResult?.invokedSkills.some(skill => skill.name === skillName && skill.trigger === 'explicit')
        || state.lastResult.data?.kind !== 'app-design') throw new Error('Missing structured result from explicit design skill');

      const modal = node('diagramDialog');
      findButton(node('messages'), '查看流程图').click();
      const graphNodes = () => Array.from(modal.querySelectorAll('.react-flow__node'));
      const graphEdges = () => Array.from(modal.querySelectorAll('.react-flow__edge-path'));
      const diagramNode = id => graphNodes().find(node => node.dataset.id === id)?.querySelector('.diagram-node');
      const exportPng = async () => {
        const button = modal.querySelector('.react-flow__controls button[aria-label="导出 PNG"]');
        const feedback = modal.querySelector('.diagram-export-feedback');
        if (!button || !feedback) throw new Error('Missing PNG export control or feedback');
        await waitFor(() => !button.disabled, 'PNG export ready');
        let exportChanged = false;
        const changes = new MutationObserver(() => { exportChanged = true; });
        changes.observe(button, { attributes: true, attributeFilter: ['disabled'] });
        changes.observe(feedback, { childList: true, characterData: true, subtree: true });
        try {
          button.click();
          await waitFor(() => {
            if (!exportChanged || button.disabled) return false;
            const status = feedback.textContent;
            if (status.startsWith('导出失败')) throw new Error(status);
            return status === 'PNG 已保存';
          }, 'PNG saved');
        } finally {
          changes.disconnect();
        }
      };
      const assertRestriction = (id, status, borderStyle) => {
        const element = diagramNode(id);
        if (element?.dataset.status !== status || getComputedStyle(element).borderTopStyle !== borderStyle
          || getComputedStyle(element).borderTopColor !== 'rgb(220, 38, 38)') {
          throw new Error('Missing ' + status + ' marking for ' + id);
        }
      };
      const validateGeometry = () => {
        const rectangles = new Map(graphNodes().map(element => [element.dataset.id, element.getBoundingClientRect()]));
        const all = [...rectangles.values()];
        if (all.some(rect => rect.width <= 0 || rect.height <= 0)) throw new Error('Workflow contains invisible nodes');
        all.forEach((first, index) => all.slice(index + 1).forEach(second => {
          if (first.left < second.right && first.right > second.left && first.top < second.bottom && first.bottom > second.top) {
            throw new Error('Workflow contains overlapping nodes');
          }
        }));
        for (const path of graphEdges()) {
          const edge = workflow.edges.find(candidate => candidate.id === path.id);
          if (!edge) throw new Error('Missing routed edge identity');
          const transform = path.getScreenCTM();
          const length = path.getTotalLength();
          for (let offset = 0; offset <= length; offset += 3) {
            const point = path.getPointAtLength(offset).matrixTransform(transform);
            for (const [id, rect] of rectangles) {
              if (id !== edge.source && id !== edge.target && point.x > rect.left + 1 && point.x < rect.right - 1
                && point.y > rect.top + 1 && point.y < rect.bottom - 1) {
                throw new Error('Workflow route ' + edge.id + ' crosses ' + id);
              }
            }
          }
        }
      };
      const workflowReady = () => graphNodes().length === workflow.nodes.length && graphEdges().length === workflow.edges.length;
      await waitFor(workflowReady, 'vertical workflow layout');
      assertRestriction('dispatch', 'blocked', 'dashed');
      if (graphNodes().filter(node => node.querySelector('[data-status]')).length !== 1) {
        throw new Error('Skill restrictions leaked into unrelated workflow nodes');
      }
      if (modal.querySelectorAll('[data-kind="start"]').length !== 1 || modal.querySelectorAll('[data-kind="end"]').length !== 1) {
        throw new Error('Expected one start and one shared end');
      }
      const zoomIcon = modal.querySelector('.react-flow__controls-button svg');
      if (!zoomIcon || zoomIcon.getBoundingClientRect().width <= 0) throw new Error('Missing zoom control icon');
      if (!modal.textContent.includes('需要补充') || !graphEdges().every(path => /^M.* L/.test(path.getAttribute('d')))) {
        throw new Error('Missing decision label or routed path');
      }
      validateGeometry();
      const verticalPath = graphEdges()[0].getAttribute('d');
      findButton(modal, '横向布局').click();
      await waitFor(() => workflowReady() && graphEdges()[0].getAttribute('d') !== verticalPath, 'horizontal workflow layout');
      validateGeometry();
      await exportPng();
      const viewport = modal.querySelector('.react-flow__viewport');
      const transform = viewport.style.transform;
      viewport.style.transform = 'translate(10000px, 10000px) scale(2)';
      try {
        await exportPng();
      } finally {
        viewport.style.transform = transform;
      }

      const routedPaths = new Map(graphEdges().map(path => [path.id, path.getAttribute('d')]));
      const readDiagramData = async label => {
        const field = () => modal.querySelector('textarea[aria-label="' + label + '"]');
        await waitFor(() => field()?.value && field().readOnly, label);
        return field().value;
      };
      findButton(modal, '查看绘图数据').click();
      const workflowExport = JSON.parse(await readDiagramData('React Flow JSON'));
      const exportedTask = workflowExport.nodes.find(node => node.id === 'dispatch');
      if (exportedTask?.data.restriction !== 'blocked' || !exportedTask.style.border.includes('dashed')) {
        throw new Error('Workflow export lost the restricted skill marking');
      }
      if (workflowExport.nodes.length !== workflow.nodes.length || workflowExport.edges.length !== workflow.edges.length
        || workflowExport.viewport.zoom !== 1 || !workflowExport.nodes.every(node => node.type === 'default'
          && node.sourcePosition === 'right' && node.targetPosition === 'left'
          && Number.isFinite(node.position.x) && Number.isFinite(node.position.y))
        || !workflowExport.edges.every(edge => edge.type === 'smoothstep' && edge.data.path === routedPaths.get(edge.id)
          && edge.sourceHandle === null && edge.targetHandle === null)) {
        throw new Error('Horizontal workflow export lost positions, ports or routes');
      }
      findButton(modal, 'Agent 原始 JSON').click();
      if (JSON.stringify(JSON.parse(await readDiagramData('Agent 原始 JSON'))) !== JSON.stringify(state.lastResult.data)) {
        throw new Error('Agent result was changed before export');
      }
      findButton(modal, 'Playground JSX').click();
      const workflowJsx = await readDiagramData('Playground JSX');
      if (!workflowJsx.includes('export default function App') || !workflowJsx.includes('path={data.path}')) {
        throw new Error('Missing standalone renderer for the workflow export');
      }
      findButton(modal, 'Mermaid').click();
      const workflowMermaid = await readDiagramData('Mermaid');
      if (!workflowMermaid.startsWith('flowchart LR\\n') || !workflowMermaid.includes('n3 -->|"需要补充"| n5')
        || !workflowMermaid.includes('n4["分派维修工单"]:::blocked') || !workflowMermaid.includes('stroke-dasharray:5 3')) {
        throw new Error('Mermaid workflow lost its direction, branch condition or restriction');
      }
      findButton(modal, '返回绘图').click();
      await waitFor(workflowReady, 'workflow restored after data view');

      findButton(modal, '系统概要设计').click();
      findButton(modal, '纵向布局').click();
      await waitFor(() => modal.querySelector('[data-kind="business"]') && modal.querySelector('[data-kind="basic"]')
        && graphNodes().length === ${mockAppDesign.systemDesign.skills.length}
        && graphEdges().length === ${mockAppDesign.systemDesign.skills.reduce((count, skill) => count + (skill.componentSkillIds?.length ?? 0), 0)},
      'skill hierarchy');
      assertRestriction('find-team', 'unavailable', 'solid');
      for (const id of ['pick-team', 'dispatch']) {
        assertRestriction(id, 'blocked', 'dashed');
      }
      await exportPng();
      if (diagramNode('read-record').hasAttribute('data-status') || diagramNode('repair-intake').hasAttribute('data-status')) {
        throw new Error('Restriction leaked into the unrelated branch');
      }
      const boot = await window.agentChat.bootstrap();
      if (boot.skillRestrictions?.['find-team'] !== 'unavailable' || boot.skillRestrictions?.dispatch !== 'blocked') {
        throw new Error('Missing skill restrictions in the window reload snapshot');
      }
      findButton(modal, '查看绘图数据').click();
      const overviewExport = JSON.parse(await readDiagramData('React Flow JSON'));
      const exportedSkills = new Map(overviewExport.nodes.map(node => [node.id, node]));
      if (overviewExport.nodes.length !== ${mockAppDesign.systemDesign.skills.length}
        || exportedSkills.get('find-team')?.data.restriction !== 'unavailable'
        || !exportedSkills.get('pick-team')?.style.border.includes('dashed')
        || exportedSkills.get('repair-intake')?.data.restriction) {
        throw new Error('Overview export lost skill restrictions or applied them to unrelated nodes');
      }
      findButton(modal, 'Mermaid').click();
      const overviewMermaid = await readDiagramData('Mermaid');
      if (!overviewMermaid.startsWith('flowchart TB\\n') || !overviewMermaid.includes('n4 --> n7')
        || !overviewMermaid.includes('n7["基础能力 · 查询团队名录"]:::unavailable')) {
        throw new Error('Mermaid overview lost a skill level, dependency or restriction');
      }
      findButton(modal, '返回绘图').click();
      const workflowWithUnavailableSkill = structuredClone(state.lastResult.data);
      workflowWithUnavailableSkill.workflow.nodes.find(node => node.id === 'collect').skillIds = ['dispatch', 'find-team'];
      findButton(window.appDiagram.resultCard(workflowWithUnavailableSkill, boot.skillRestrictions), '查看流程图').click();
      await waitFor(workflowReady, 'workflow with an unavailable skill');
      assertRestriction('collect', 'unavailable', 'solid');
      assertRestriction('dispatch', 'blocked', 'dashed');

      const validDesign = structuredClone(state.lastResult.data);
      validDesign.workflow.edges[0].target = 'missing';
      const errorCard = window.appDiagram.resultCard(validDesign);
      if (errorCard.getAttribute('role') !== 'alert' || errorCard.querySelector('button')) {
        throw new Error('Invalid semantic graph was accepted for rendering');
      }

      const branchEnds = ['crowd', 'injury', 'water'];
      const historicalDesign = { ...state.lastResult.data, workflow: {
        nodes: [
          { id: 'start', kind: 'start', label: '开始巡检' },
          { id: 'incident', kind: 'decision', label: '判断告警类型' },
          ...branchEnds.map(id => ({ id, kind: 'end', label: '完成处置-' + id })),
        ],
        edges: [
          { id: 'alarm', source: 'start', target: 'incident' },
          ...branchEnds.map(id => ({ id: 'branch-' + id, source: 'incident', target: id, condition: id })),
        ],
      } };
      findButton(window.appDiagram.resultCard(historicalDesign), '查看流程图').click();
      await waitFor(() => graphNodes().length === 6 && graphEdges().length === 7, 'legacy branches converge on the shared end');
      const ends = graphNodes().filter(node => node.querySelector('[data-kind="end"]'));
      if (ends.length !== 1 || !branchEnds.every(id => graphNodes().some(node => node.dataset.id === id
        && node.querySelector('[data-kind="task"]') && node.textContent.includes('完成处置-' + id)))) {
        throw new Error('Shared end lost a branch closing step');
      }
      node('closeDiagramBtn').click();
      if (modal.open) throw new Error('Design dialog did not close');
      await window.agentChat.run('第一条普通续聊消息');
      await window.agentChat.run('第二条普通续聊消息');
      return { sessionId: state.sessionId, runId: state.lastResult.runId };
    })()
  `).finally(() => {
    app.getPath = getPath
    dialog.showSaveDialog = showSaveDialog
  })
  const [workflowPng, pannedPng, overviewPng] = savedPngs.map(path => nativeImage.createFromPath(path))
  if (savedPngs.length !== 3 || workflowPng.isEmpty() || overviewPng.isEmpty()
    || !workflowPng.toBitmap().equals(pannedPng.toBitmap())) {
    throw new Error('PNG export must contain the full graph regardless of viewport position')
  }
  for (const [view, image] of [['workflow', workflowPng], ['overview', overviewPng]] as const) {
    const bitmap = image.toBitmap()
    let hasStatusBorder = false
    let hasEdge = false
    for (let offset = 0; offset < bitmap.length && !(hasStatusBorder && hasEdge); offset += 4) {
      const blue = bitmap[offset]
      const green = bitmap[offset + 1]
      const red = bitmap[offset + 2]
      if (red > 175 && green < 90 && blue < 90) hasStatusBorder = true
      if (Math.abs(red - 0x60) < 8 && Math.abs(green - 0x7a) < 8 && Math.abs(blue - 0x99) < 8) hasEdge = true
    }
    if (!hasStatusBorder || !hasEdge) {
      throw new Error(`${view} PNG export is missing visible content (status border: ${hasStatusBorder}, edge: ${hasEdge})`)
    }
  }

  await closeSession()
  await window.loadFile(join(__dirname, 'index.html'))
  await window.webContents.executeJavaScript(`
    (async () => {
      const sessionId = ${JSON.stringify(sessionId)};
      const designId = ${JSON.stringify(`design-${runId}`)};
      const design = () => document.getElementById(designId);
      const click = (parent, text) => [...parent.querySelectorAll('button')].find(button => button.textContent === text).click();
      const waitFor = async check => {
        const deadline = Date.now() + 8000;
        let value;
        while (!(value = check())) {
          if (Date.now() > deadline) throw new Error('Timed out restoring saved diagram');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return value;
      };

      const card = await waitFor(() => [...document.querySelectorAll('.session-card')]
        .find(card => card.title.includes(sessionId) && !card.querySelector('button').disabled));
      card.click();
      const banner = await waitFor(() => document.querySelector('.preview-banner'));
      if (design()) throw new Error('Earlier design appeared before its history page loaded');
      click(banner, '加载更早轮次');
      await waitFor(design);
      click(document.querySelector('.preview-banner'), '继续该会话');
      await waitFor(() => !document.querySelector('.preview-banner') && !document.getElementById('sendBtn').disabled && design());
      const state = await window.agentChat.getState();
      if (state.sessionId !== sessionId || state.persistence.mode !== 'resume_only' || state.lastResult) {
        throw new Error('Diagram history check did not use a fresh resumed session');
      }
      click(design(), '查看流程图');
      await waitFor(() => document.querySelector('#diagramPanel [data-id="dispatch"] [data-status="blocked"]'));
      const panel = document.getElementById('diagramPanel');
      click(panel, '查看绘图数据');
      await waitFor(() => [...panel.querySelectorAll('button')].some(button => button.textContent === 'Mermaid'));
      click(panel, 'Mermaid');
      await waitFor(() => panel.querySelector('textarea[aria-label="Mermaid"]')?.value.includes(':::blocked'));
      document.getElementById('closeDiagramBtn').click();
      click(design(), '查看系统概要设计');
      await waitFor(() => document.querySelector('#diagramPanel [data-status="unavailable"]'));
      document.getElementById('closeDiagramBtn').click();
    })()
  `)
  console.log('ELECTRON_DIAGRAM_SMOKE_OK')
}
