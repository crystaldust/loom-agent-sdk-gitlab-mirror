import { app, clipboard, dialog, nativeImage, type BaseWindow, type BrowserWindow, type SaveDialogOptions } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { createAgentSession } from '@loom/agent-sdk'
import { APP_DESIGN_SKILL, skillLevels, type AppDesign, type DiagramView } from './app-design'
import { projectDesignStorageRoot } from './project-design'
import { accountDirectoryName, ResultHistory } from './result-history'
import {
  mockAppDesign, mockAppDesignRevisionPrompt, mockAssistantDrawingPrompt, mockCatalogDesignPrompt, mockDrawingClarificationAnswer,
  mockDrawingClarificationPrompt, mockDrawingEditLabel, mockDrawingEditPrompt, mockDrawingGoalChoice, mockDrawingCancelChoice,
  mockDrawingFollowupLabel, mockDrawingFollowupPrompt,
  mockDrawingGoalPrompt, mockDrawingGoalQuestion, mockInvalidAppDesignPrompt,
} from './diagram-mock'
import { mockDrawingToolProbePrompt, mockDrawingToolProbeResult } from './drawing-tool-probe-mock'

const legacyAppDesign = {
  kind: 'app-design',
  schemaVersion: 1,
  title: mockAppDesign.title,
  workflow: {
    nodes: mockAppDesign.workflow.nodes.map(({ id, data }) => ({ id, ...data })),
    edges: mockAppDesign.workflow.edges.map(({ label, ...edge }) => ({ ...edge, condition: label })),
  },
  systemDesign: {
    skills: mockAppDesign.systemDesign.nodes.map(({ id, data }) => ({
      id, ...data, componentSkillIds: mockAppDesign.systemDesign.edges.filter(edge => edge.source === id).map(edge => edge.target),
    })),
  },
}

function accountBaselinePath(userId?: string): string {
  return join(projectDesignStorageRoot(homedir(), app.getPath('userData')), 'accounts', accountDirectoryName(userId), 'app-design.json')
}

export async function checkDiagramDemo(window: BrowserWindow, closeSession: () => Promise<void>): Promise<void> {
  await checkModuleGrouping(window)
  const catalogDirectory = join(app.getPath('userData'), 'diagram-smoke-catalog')
  mkdirSync(catalogDirectory, { recursive: true })
  writeFileSync(join(catalogDirectory, 'README.md'), '# Diagram smoke catalog\n')
  const skillsByLevel = Object.fromEntries(skillLevels.map(level => [level, legacyAppDesign.systemDesign.skills
    .filter(skill => skill.level === level)
    .map(skill => ({
      id: skill.id, availability: skill.id === 'find-team' ? 'unavailable' : 'available',
      composition: { componentSkillIds: skill.componentSkillIds },
    }))]))
  const filename = 'cethik_skills_cascade.json'
  writeFileSync(join(catalogDirectory, filename), JSON.stringify({
    deviceModels: [{ id: 'UAV-OBSERVE', skillsByLevel: { basic: [], composite: [], business: [] } }],
    exampleDevices: [{ id: 'example-observation', modelId: 'UAV-OBSERVE' }],
    platform: { skillsByLevel },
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
  const { sessionId, userId, runId, revisedRunId } = await window.webContents.executeJavaScript(`
    (async () => {
      const workflow = ${JSON.stringify(mockAppDesign.workflow)};
      const skillName = ${JSON.stringify(APP_DESIGN_SKILL)};
      const node = id => document.getElementById(id);
      const findButton = (parent, text) => Array.from(parent.querySelectorAll('button')).find(button => button.textContent === text);
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 20000;
        while (!await check()) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label + ' ' + node('messages').textContent.slice(-500));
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
      const toolCard = [...node('messages').querySelectorAll('[data-tool-status="succeeded"]')]
        .find(card => card.querySelector('.tool-name')?.textContent === 'submit_result');
      if (toolCard?.querySelector('.tool-name')?.textContent !== 'submit_result'
        || !toolCard.querySelector('.tool-summary')?.textContent.includes('提交成果')
        || !toolCard.querySelector('time.tool-start[datetime]') || !toolCard.querySelector('time.tool-end[datetime]')
        || !/[0-9]/.test(toolCard.querySelector('.tool-duration')?.textContent)) {
        throw new Error('Missing operation summary or timestamps on the completed tool card');
      }
      const state = await window.agentChat.getState();
      const firstDesign = (await window.agentChat.bootstrap()).history
        .find(item => item.runId === state.lastResult.runId && item.diagram)?.diagram.data;
      if (!state.lastResult?.invokedSkills.some(skill => skill.name === skillName && skill.trigger === 'explicit')
        || state.lastResult.data?.kind !== 'app-design-result' || state.lastResult.files.length !== 0
        || firstDesign?.schemaVersion !== 2 || 'reactFlow' in firstDesign) {
        throw new Error('The first design must deliver structured v2 data consumed by Electron');
      }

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
      const assertMissing = id => {
        const element = diagramNode(id);
        if (element?.dataset.status !== 'missing' || !element.textContent.includes('能力缺失')
          || getComputedStyle(element).borderTopStyle !== 'solid'
          || getComputedStyle(element).borderTopColor !== 'rgb(220, 38, 38)') {
          throw new Error('Missing capability marking for ' + id);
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
        const startRect = rectangles.get('start');
        const endRect = rectangles.get('end');
        const isVertical = findButton(modal, '纵向布局')?.getAttribute('aria-pressed') === 'true';
        if (!startRect || !endRect) throw new Error('Workflow is missing start or end node');
        for (const [id, rect] of rectangles) {
          if (id === 'start' || id === 'end') continue;
          const startFirst = isVertical ? startRect.bottom < rect.top : startRect.right < rect.left;
          const endLast = isVertical ? endRect.top > rect.bottom : endRect.left > rect.right;
          if (!startFirst || !endLast) {
            throw new Error('Workflow start/end extremal position violated for ' + id + ' (vertical=' + isVertical + ')');
          }
        }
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
      assertMissing('dispatch');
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
      const exportedStart = workflowExport.nodes.find(node => node.id === 'start');
      const hasOpaqueBg = style => Boolean(
        (style?.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent')
        || (style?.backgroundImage && style.backgroundImage !== 'none'),
      );
      if (!hasOpaqueBg(exportedTask?.style) || !hasOpaqueBg(exportedStart?.style)) {
        throw new Error('Workflow export lost node background styling');
      }
      if (exportedTask?.data.restriction !== 'missing' || !exportedTask.data.label.includes('能力缺失')
        || exportedTask.data.skillIds?.[0] !== 'dispatch') {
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
      findButton(modal, '设计 JSON').click();
      if (JSON.stringify(JSON.parse(await readDiagramData('设计 JSON'))) !== JSON.stringify(firstDesign)) {
        throw new Error('The saved design did not retain the native graphs and the original coordinates');
      }
      findButton(modal, 'Playground JSX').click();
      const workflowJsx = await readDiagramData('Playground JSX');
      if (!workflowJsx.includes('export default function App') || !workflowJsx.includes('path={data.path}')) {
        throw new Error('Missing standalone renderer for the workflow export');
      }
      findButton(modal, 'Mermaid').click();
      const workflowMermaid = await readDiagramData('Mermaid');
      if (!workflowMermaid.startsWith('flowchart LR\\n') || !workflowMermaid.includes('n3 -->|"需要补充"| n5')
        || !workflowMermaid.includes('n4["能力缺失 · 分派维修工单"]:::missing') || !workflowMermaid.includes('classDef missing')) {
        throw new Error('Mermaid workflow lost its direction, branch condition or restriction');
      }
      findButton(modal, '返回绘图').click();
      await waitFor(workflowReady, 'workflow restored after data view');

      findButton(modal, '系统概要设计').click();
      findButton(modal, '纵向布局').click();
      await waitFor(() => modal.querySelector('[data-kind="business"]') && modal.querySelector('[data-kind="basic"]')
        && graphNodes().length === ${mockAppDesign.systemDesign.nodes.length + 1}
        && graphEdges().length === ${mockAppDesign.systemDesign.edges.length},
      'skill hierarchy');
      assertMissing('find-team');
      for (const id of ['pick-team', 'dispatch']) {
        assertMissing(id);
      }
      await exportPng();
      if (diagramNode('read-record').hasAttribute('data-status') || diagramNode('repair-intake').hasAttribute('data-status')) {
        throw new Error('Restriction leaked into the unrelated branch');
      }
      const boot = await window.agentChat.bootstrap();
      const skillRestrictions = boot.history.find(item => item.runId === state.lastResult.runId && item.diagram)?.diagram.skillRestrictions;
      if (skillRestrictions?.['find-team'] !== 'unavailable' || skillRestrictions?.dispatch !== 'blocked') {
        throw new Error('Missing skill restrictions in the window reload snapshot');
      }
      findButton(modal, '查看绘图数据').click();
      const overviewExport = JSON.parse(await readDiagramData('React Flow JSON'));
      const exportedSkills = new Map(overviewExport.nodes.map(node => [node.id, node]));
      const unassignedFrame = overviewExport.nodes.find(node => node.type === 'group' && node.data.label === '');
      if (overviewExport.nodes.length !== ${mockAppDesign.systemDesign.nodes.length + 1} || !unassignedFrame
        || exportedSkills.get('find-team')?.parentId !== unassignedFrame.id
        || exportedSkills.get('find-team')?.data.restriction !== 'missing' || exportedSkills.get('find-team').data.level !== 'basic'
        || exportedSkills.get('pick-team')?.data.restriction !== 'missing'
        || exportedSkills.get('repair-intake')?.data.restriction) {
        throw new Error('Overview export lost skill restrictions or applied them to unrelated nodes');
      }
      findButton(modal, 'Mermaid').click();
      const overviewMermaid = await readDiagramData('Mermaid');
      if (!overviewMermaid.startsWith('flowchart TB\\n') || !overviewMermaid.includes('n4 --> n7')
        || !overviewMermaid.includes('n7["能力缺失 · 基础能力 · 查询团队名录"]:::missing')) {
        throw new Error('Mermaid overview lost a skill level, dependency or restriction');
      }
      findButton(modal, '返回绘图').click();
      const workflowWithUnavailableSkill = structuredClone(firstDesign);
      workflowWithUnavailableSkill.workflow.nodes.find(node => node.id === 'collect').data.skillIds = ['dispatch', 'find-team'];
      findButton(window.appDiagram.resultCard(workflowWithUnavailableSkill, skillRestrictions), '查看流程图').click();
      await waitFor(workflowReady, 'workflow with an unavailable skill');
      assertMissing('collect');
      assertMissing('dispatch');

      const validDesign = structuredClone(firstDesign);
      validDesign.workflow.edges[0].target = 'missing';
      const errorCard = window.appDiagram.resultCard(validDesign);
      if (errorCard.getAttribute('role') !== 'alert' || errorCard.querySelector('button')) {
        throw new Error('Invalid semantic graph was accepted for rendering');
      }

      const branchEnds = ['crowd', 'injury', 'water'];
      const historicalDesign = { ...${JSON.stringify(legacyAppDesign)}, workflow: {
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

      // 含空地并行分发、汇合及下一区域回跳循环且输入节点顺序倒置的流程图：
      // 1) 纵向须开始在最上、结束在最下，横向须开始在最左、结束在最右；
      // 2) 并行分支 uav-patrol 与 ugv-patrol 保持在汇合节点 merge 之前；
      // 3) merge 入端口箭头间距充足不重叠，且 merge -> result 单主干连线保持笔直无微小 Z 字折角。
      const cyclicDesign = {
        ...firstDesign,
        workflow: {
          viewport: { x: 0, y: 0, zoom: 1 },
          nodes: [
            { id: 'end', position: { x: 0, y: 0 }, data: { kind: 'end', label: '流程结束' } },
            { id: 'dispatch-next', position: { x: 0, y: 0 }, data: { kind: 'task', label: '安排空地两路前往下一区域' } },
            { id: 'next-check', position: { x: 0, y: 0 }, data: { kind: 'decision', label: '是否还有待巡检区域' } },
            { id: 'record', position: { x: 0, y: 0 }, data: { kind: 'task', label: '归档巡检记录' } },
            { id: 'review', position: { x: 0, y: 0 }, data: { kind: 'task', label: '值班员人工复核' } },
            { id: 'result', position: { x: 0, y: 0 }, data: { kind: 'decision', label: '两路是否均完成巡查' } },
            { id: 'merge', position: { x: 0, y: 0 }, data: { kind: 'task', label: '等待两路巡查结果并合并' } },
            { id: 'ugv-patrol', position: { x: 0, y: 0 }, data: { kind: 'task', label: '无人狗沿路线巡查' } },
            { id: 'uav-patrol', position: { x: 0, y: 0 }, data: { kind: 'task', label: '无人机按航线巡查' } },
            { id: 'dispatch', position: { x: 0, y: 0 }, data: { kind: 'task', label: '启动空地联合巡查' } },
            { id: 'start', position: { x: 0, y: 0 }, data: { kind: 'start', label: '开始巡检' } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'dispatch' },
            { id: 'e2a', source: 'dispatch', target: 'uav-patrol', label: '派出无人机' },
            { id: 'e2b', source: 'dispatch', target: 'ugv-patrol', label: '派出无人狗' },
            { id: 'e3a', source: 'uav-patrol', target: 'merge', label: '无人机结果' },
            { id: 'e3b', source: 'ugv-patrol', target: 'merge', label: '无人狗结果' },
            { id: 'e4', source: 'merge', target: 'result', label: '两路结果已汇总' },
            { id: 'e5', source: 'result', target: 'record', label: '正常' },
            { id: 'e6', source: 'result', target: 'review', label: '疑似异常' },
            { id: 'e7', source: 'review', target: 'record' },
            { id: 'e8', source: 'record', target: 'next-check' },
            { id: 'e9', source: 'next-check', target: 'dispatch-next', label: '还有下一区域' },
            { id: 'e10', source: 'next-check', target: 'end', label: '全部完成' },
            { id: 'e11a', source: 'dispatch-next', target: 'uav-patrol' },
            { id: 'e11b', source: 'dispatch-next', target: 'ugv-patrol' },
          ],
        },
      };
      findButton(window.appDiagram.resultCard(cyclicDesign), '查看流程图').click();
      await waitFor(() => graphNodes().length === 11 && graphEdges().length === 14, 'cyclic workflow vertical layout');
      for (const mode of ['纵向布局', '横向布局']) {
        findButton(modal, mode).click();
        await waitFor(() => findButton(modal, mode)?.getAttribute('aria-pressed') === 'true'
          && graphNodes().length === 11 && graphEdges().length === 14, 'cyclic workflow ' + mode);
        const rects = new Map(graphNodes().map(el => [el.dataset.id, el.getBoundingClientRect()]));
        const s = rects.get('start');
        const e = rects.get('end');
        const mergeRect = rects.get('merge');
        const uavRect = rects.get('uav-patrol');
        const ugvRect = rects.get('ugv-patrol');
        const vert = mode === '纵向布局';
        for (const [id, r] of rects) {
          if (id === 'start' || id === 'end') continue;
          if ((vert ? !(s.bottom < r.top && e.top > r.bottom) : !(s.right < r.left && e.left > r.right))) {
            throw new Error('Cyclic workflow start/end extremal constraint failed in ' + mode + ' for ' + id);
          }
        }
        if (vert ? !(uavRect.bottom < mergeRect.top && ugvRect.bottom < mergeRect.top)
          : !(uavRect.right < mergeRect.left && ugvRect.right < mergeRect.left)) {
          throw new Error('Parallel patrol branches were torn past merge node in ' + mode);
        }
        const mergeTrunkD = graphEdges().find(p => p.id === 'e4')?.getAttribute('d') ?? '';
        if (/ Q/.test(mergeTrunkD) || (mergeTrunkD.match(/ L/g) ?? []).length !== 1) {
          throw new Error('Expected straight micro-jog-free trunk edge e4 in ' + mode + ', got: ' + mergeTrunkD);
        }
      }

      node('closeDiagramBtn').click();
      if (modal.open) throw new Error('Design dialog did not close');

      const sendDesignFollowUp = async (text, invalid = false) => {
        if (select.value) throw new Error('The follow-up must use the default skill selection');
        const previousRunId = (await window.agentChat.getState()).lastResult.runId;
        node('promptInput').value = text;
        node('sendBtn').click();
        let result;
        await waitFor(async () => {
          result = (await window.agentChat.getState()).lastResult;
          return result && result.runId !== previousRunId && !node('sendBtn').disabled;
        }, 'follow-up result');
        const dismissed = !result.data && (result.text.includes('应用设计提交失败') || result.error?.code === 'invalid_result_submission');
        const accepted = result.status === 'completed' && result.data?.kind === 'app-design-result';
        if (result.invokedSkills.length !== 0 || !(invalid ? dismissed : accepted)) {
          throw new Error('Unexpected follow-up result ' + JSON.stringify({ prompt: text, status: result.status, text: result.text, error: result.error, data: result.data?.kind }));
        }
        return result;
      };

      const revision = await sendDesignFollowUp(${JSON.stringify(mockAppDesignRevisionPrompt)});
      const revisedCard = node('design-' + revision.runId);
      if (!revisedCard || !findButton(revisedCard, '查看系统概要设计') || modal.open) {
        throw new Error('The design revision did not add both view buttons without opening the dialog');
      }
      findButton(revisedCard, '查看流程图').click();
      await waitFor(() => diagramNode('record-result')?.textContent.includes('记录派单结果'), 'revised workflow');
      node('closeDiagramBtn').click();

      const invalid = await sendDesignFollowUp(${JSON.stringify(mockInvalidAppDesignPrompt)}, true);
      if (node('design-' + invalid.runId)
        || !findButton(revisedCard, '查看流程图')) {
        throw new Error('An invalid revision must report its cause and leave the last valid design available');
      }

      await window.agentChat.run('第一条普通续聊消息');
      await window.agentChat.run('第二条普通续聊消息');
      return { sessionId: state.sessionId, userId: boot.userId, runId: state.lastResult.runId,
        revisedRunId: revision.runId };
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
  const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
  const designPath = accountBaselinePath(userId)
  const workspaceDesign = JSON.parse(readFileSync(designPath, 'utf8'))
  if (workspaceDesign.schemaVersion !== 2 || workspaceDesign.title !== mockAppDesign.title
    || workspaceDesign.project.revision !== '2') {
    throw new Error('The submitted workspace file does not contain the original v2 design')
  }
  const savedWorkspaceTitle = '在工作区手动保存的设计标题'
  writeFileSync(designPath, JSON.stringify({ ...workspaceDesign, title: savedWorkspaceTitle }))
  const resultFile = join(app.getPath('userData'), 'diagram-results', userId === undefined ? 'default' : hash(userId), hash(sessionId), `${hash(runId)}.json`)
  const savedResult = JSON.parse(readFileSync(resultFile, 'utf8'))
  const legacyLayout = (graph: AppDesign[DiagramView]) => ({
    ...graph, nodes: graph.nodes.map(({ data, ...node }) => ({ ...node, data: { label: data.label } })),
  })
  const oldWorkflowLayout = legacyLayout(mockAppDesign.workflow)
  oldWorkflowLayout.nodes[0].position = { x: 17, y: 29 }
  writeFileSync(resultFile, JSON.stringify({
    ...savedResult,
    data: { ...legacyAppDesign, reactFlow: { workflow: oldWorkflowLayout, systemDesign: legacyLayout(mockAppDesign.systemDesign) } },
  }))
  await window.loadFile(join(__dirname, 'index.html'))
  await window.webContents.executeJavaScript(`
    (async () => {
      const sessionId = ${JSON.stringify(sessionId)};
      const designId = ${JSON.stringify(`design-${runId}`)};
      const design = () => document.getElementById(designId);
      const revisedId = ${JSON.stringify(`design-${revisedRunId}`)};
      const revisedDesign = () => document.getElementById(revisedId);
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
      if (design() || revisedDesign()) throw new Error('Earlier design appeared before its history page loaded');
      click(banner, '加载更早轮次');
      await waitFor(revisedDesign);
      document.getElementById('dkInput').value = ${JSON.stringify(catalogDirectory)};
      click(document.querySelector('.preview-banner'), '继续该会话');
      await waitFor(() => !document.querySelector('.preview-banner') && !document.getElementById('sendBtn').disabled && design() && revisedDesign());
      const state = await window.agentChat.getState();
      if (state.sessionId !== sessionId || state.persistence.mode !== 'resume_only' || state.lastResult) {
        throw new Error('Diagram history check did not use a fresh resumed session');
      }
      const { history } = await window.agentChat.bootstrap();
      const current = document.getElementById('design-workspace');
      if (history.find(item => item.id === 'design-workspace')?.diagram?.data?.title !== ${JSON.stringify(savedWorkspaceTitle)}
        || !current?.textContent.includes('当前账户设计')) {
        throw new Error('Opening the workspace did not load its current design file');
      }
      click(current, '查看流程图');
      await waitFor(() => document.getElementById('diagramTitle')?.textContent === ${JSON.stringify(savedWorkspaceTitle)});
      document.getElementById('closeDiagramBtn').click();
      const migrated = history.find(item => item.id === designId)?.diagram?.data;
      if (migrated?.schemaVersion !== 2 || migrated.systemDesign.nodes.length !== ${mockAppDesign.systemDesign.nodes.length}
        || migrated.workflow.nodes[0].position.x !== 17 || migrated.workflow.nodes[0].position.y !== 29
        || 'reactFlow' in migrated) {
        throw new Error('A saved v1 design was not migrated to native React Flow graphs');
      }
      if (design().querySelectorAll('button').length !== 2) throw new Error('The restored card should only show two view buttons');
      click(design(), '查看流程图');
      await waitFor(() => document.querySelector('#diagramPanel [data-id="dispatch"] [data-status="missing"]'));
      if (document.getElementById('diagramTitle').textContent !== ${JSON.stringify(legacyAppDesign.title)}
        || document.querySelector('#diagramPanel [data-id="record-result"]')) {
        throw new Error('The first drawing card reopened the latest design instead of its stored snapshot');
      }
      const panel = document.getElementById('diagramPanel');
      click(panel, '查看绘图数据');
      await waitFor(() => [...panel.querySelectorAll('button')].some(button => button.textContent === 'Mermaid'));
      click(panel, 'Mermaid');
      await waitFor(() => panel.querySelector('textarea[aria-label="Mermaid"]')?.value.includes(':::missing'));
      document.getElementById('closeDiagramBtn').click();
      click(design(), '查看系统概要设计');
      await waitFor(() => document.querySelector('#diagramPanel [data-status="missing"]'));
      document.getElementById('closeDiagramBtn').click();
      click(revisedDesign(), '查看流程图');
      await waitFor(() => document.querySelector('#diagramPanel [data-id="record-result"]'));
      document.getElementById('closeDiagramBtn').click();
    })()
  `)

  const copied: unknown[] = []
  const writeClipboard = clipboard.writeText
  clipboard.writeText = (value) => { copied.push(JSON.parse(value)) }
  const displayed = await window.webContents.executeJavaScript(`
    (async () => {
      const node = id => document.getElementById(id);
      const button = (element, text) => [...element.querySelectorAll('button')].find(item => item.textContent === text);
      const waitFor = async check => {
        const deadline = Date.now() + 10000;
        while (!check()) {
          if (Date.now() > deadline) throw new Error('Catalog design did not render');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      };
      node('addUserBtn').click();
      node('newUserIdInput').value = 'catalog-design-smoke';
      node('addUserForm').requestSubmit();
      await waitFor(() => node('userSelect').value === 'catalog-design-smoke' && node('sendBtn').disabled);
      node('toggleCfgBtn').click();
      node('demoSkillsBtn').click();
      node('startFromSettingsBtn').click();
      await waitFor(() => !node('sendBtn').disabled && node('skillSelect').options.length > 1);
      const result = await window.agentChat.run(${JSON.stringify(mockCatalogDesignPrompt)});
      const direct = result.data?.design;
      if (result.status !== 'completed' || direct?.schemaVersion !== 2 || 'reactFlow' in direct || node('diagramDialog').open) {
        throw new Error('Agent React Flow JSON was not delivered with the design');
      }
      const cardId = 'design-' + result.runId;
      await waitFor(() => {
        const error = node('design-error-' + result.runId);
        if (error) throw new Error(error.textContent);
        return node(cardId);
      });
      const card = node(cardId);
      const { sessionState, userId } = await window.agentChat.bootstrap();
      const page = await window.agentChat.getSessionMessages({ sessionId: sessionState.sessionId, userId, limitTurns: 1 });
      if (JSON.stringify(page.turns[0]?.diagram?.data) !== JSON.stringify(direct)) {
        throw new Error('The saved design lost the directly submitted React Flow graphs');
      }
      const source = page.turns[0].diagram.data.systemDesign.nodes.find(
        item => item.id === 'UAV-OBSERVE.composite.stationary-observation',
      )?.data;
      if (source?.skillId !== 'UAV-OBSERVE.composite.stationary-observation' || source?.deviceId !== 'example-observation'
        || source?.module !== 'example-observation'
        || source?.modelId !== 'UAV-OBSERVE' || source?.declaredAvailability !== 'available'
        || source?.effectiveAvailability !== 'unavailable' || source?.blocked !== true) {
        throw new Error('The stored React Flow graph lost its custom node metadata');
      }

      if (card.querySelectorAll('button').length !== 2) {
        throw new Error('The new design card should only show two view buttons');
      }
      const panel = node('diagramPanel');
      const graphNode = id => panel.querySelector('[data-id="' + id + '"] .diagram-node');
      const readAndCopyGraph = async () => {
        button(panel, '查看绘图数据').click();
        const field = () => panel.querySelector('textarea[aria-label="React Flow JSON"]');
        await waitFor(() => field()?.value);
        button(panel, '复制').click();
        await waitFor(() => panel.querySelector('.diagram-copy-data [role="status"]')?.textContent === '已复制');
        return JSON.parse(field().value);
      };
      button(card, '查看流程图').click();
      await waitFor(() => graphNode('measure')?.dataset.status === 'missing');
      if (!graphNode('observe')?.textContent.includes('观测型无人机') || graphNode('observe').dataset.status
        || !graphNode('measure').textContent.includes('能力缺失')) {
        throw new Error('The workflow did not show the catalog hardware assignment and the separate capability gap');
      }
      const workflow = await readAndCopyGraph();
      node('closeDiagramBtn').click();
      button(card, '查看系统概要设计').click();
      await waitFor(() => graphNode('gap.thermal-sensor')?.dataset.status === 'missing');
      await waitFor(() => panel.querySelector('.react-flow__edge-path[id="direct-takeoff"]'), 'direct business-to-basic dependency');
      if (graphNode('temperature-measurement')?.dataset.status !== 'missing'
        || !graphNode('gap.thermal-sensor').title.includes('红外测温')
        || !graphNode('inspection')?.textContent.includes('能力缺失')) {
        throw new Error('The system design lost the missing capability or its dependency chain');
      }
      const systemDesign = await readAndCopyGraph();
      node('closeDiagramBtn').click();
      if (workflow.nodes.find(item => item.id === 'observe')?.data.module !== 'example-observation'
        || systemDesign.nodes.find(item => item.id === 'UAV-OBSERVE.basic.takeoff')?.data.module !== 'example-observation'
        || systemDesign.nodes.find(item => item.id === 'gap.thermal-sensor')?.data.module !== 'example-observation') {
        throw new Error('React Flow exports must preserve modules for catalog skills and missing capabilities');
      }
      const bad = structuredClone(direct);
      bad.systemDesign.edges[0].source = 'UAV-OBSERVE.composite.stationary-observation';
      bad.systemDesign.edges[0].target = 'inspection';
      if (window.appDiagram.resultCard(bad).getAttribute('role') !== 'alert') {
        throw new Error('An upward system design dependency was accepted');
      }
      const duplicated = { ...direct, reactFlow: { workflow: direct.workflow, systemDesign: direct.systemDesign } };
      if (window.appDiagram.resultCard(duplicated).getAttribute('role') !== 'alert') {
        throw new Error('V2 accepted a second copy of the graph');
      }
      return [workflow, systemDesign];
    })()
  `).finally(() => { clipboard.writeText = writeClipboard })
  if (JSON.stringify(copied) !== JSON.stringify(displayed)) {
    throw new Error('Clipboard did not receive the two React Flow graphs shown in the data panel')
  }
  await closeSession()
  await checkAssistantDrawing(window)
  await closeSession()
  await checkDrawingClarification(window)
  await closeSession()
  await checkLegacyAssistantSnapshot(window)
  console.log('ELECTRON_DIAGRAM_SMOKE_OK')
}

async function checkAssistantDrawing(window: BrowserWindow): Promise<void> {
  const userId = 'assistant-drawing-account'
  const workspace = join(app.getPath('userData'), 'assistant-workspace')
  mkdirSync(workspace, { recursive: true })
  await window.webContents.executeJavaScript(`
    (async () => {
      const { defaults } = await window.agentChat.bootstrap();
      const view = await window.agentChat.configure({
        baseUrl: defaults.baseUrl, model: defaults.model, workspaceRoot: ${JSON.stringify(workspace)},
        userId: ${JSON.stringify(userId)}, skillsDirs: [defaults.demoSkillsDir],
        scene: 'assistant', persistence: 'create_or_resume',
      });
      const result = await window.agentChat.run(${JSON.stringify(mockAssistantDrawingPrompt)});
      const page = await window.agentChat.getSessionMessages({
        sessionId: view.sessionState.sessionId, userId: view.userId,
      });
      const { diagram } = page.turns.find(turn => turn.runId === result.runId) ?? {};
      if (result.status !== 'completed' || !result.invokedSkills.some(skill =>
        skill.name === ${JSON.stringify(APP_DESIGN_SKILL)} && skill.trigger === 'model')
        || result.data?.kind !== 'app-design-result' || result.files.length !== 0
        || !diagram?.data?.workflow?.nodes.length || !diagram?.data?.systemDesign?.nodes.length) {
        throw new Error('The model-invoked drawing skill did not deliver both graphs for the account');
      }
      const credentials = { baseUrl: defaults.baseUrl, model: defaults.model, workspaceRoot: ${JSON.stringify(workspace)}, userId: view.userId };
      const drawing = await window.agentChat.configure({ ...credentials, scene: 'drawing' });
      const current = await window.agentChat.readAccountDesign({ sessionId: drawing.sessionState.sessionId, userId: view.userId });
      if (current.data.title !== diagram.data.title) throw new Error('Drawing did not read the assistant’s formal design');
      const edited = await window.agentChat.run(${JSON.stringify(mockDrawingEditPrompt)});
      if (edited.data?.baseRevision !== '1' || edited.files.length) throw new Error('Drawing edited a different baseline');
      const assistant = await window.agentChat.configure({ ...credentials, scene: 'assistant', skillsDirs: [defaults.demoSkillsDir] });
      const recent = await window.agentChat.readAccountDesign({ sessionId: assistant.sessionState.sessionId, userId: view.userId });
      if (!recent.data.workflow.nodes.some(node => node.data.label === ${JSON.stringify(mockDrawingEditLabel)})) {
        throw new Error('Assistant did not read the drawing scene’s edit');
      }
      const followup = await window.agentChat.run(${JSON.stringify(mockDrawingFollowupPrompt)});
      if (followup.data?.baseRevision !== '2' || followup.files.length) throw new Error('Assistant edited a different baseline');
    })()
  `)
  const path = accountBaselinePath(userId)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  if (saved.project.revision !== '3' || saved.title !== mockAppDesign.title
    || !saved.workflow.nodes.some((node: AppDesign['workflow']['nodes'][number]) => node.data.label === mockDrawingFollowupLabel)) {
    throw new Error('The model-invoked drawing skill did not save to the account directory')
  }
  console.log('ELECTRON_ASSISTANT_DRAWING_ACCOUNT_PATH_OK')
}

async function seedDiagramHistory(window: BrowserWindow, sessionId: string, userId: string,
  workspaceRoot: string, design: AppDesign): Promise<string> {
  const { defaults } = await window.webContents.executeJavaScript('window.agentChat.bootstrap()')
  const session = await createAgentSession({
    sessionId, userId, workspaceRoot, persistence: 'create_or_resume',
    onEvent() {},
    model: {
      protocol: 'anthropic-messages', model: defaults.model, baseUrl: defaults.baseUrl, apiKey: 'sk-legacy-smoke',
      maxContextTokens: defaults.maxContextTokens, maxOutputTokens: 4096,
    },
  })
  try {
    const result = await session.run({ text: '旧绘图会话' })
    if (result.status !== 'completed') throw new Error('Could not seed a legacy drawing turn')
    new ResultHistory(join(app.getPath('userData'), 'diagram-results'))
      .save(sessionId, userId, result.runId, { data: design })
    return result.runId
  } finally {
    await session.dispose()
  }
}

async function checkLegacyAssistantSnapshot(window: BrowserWindow): Promise<void> {
  const userId = 'legacy-assistant-snapshot'
  const sessionId = randomUUID()
  const title = '旧助手会话的双图快照'
  const workspace = join(app.getPath('userData'), 'legacy-assistant-workspace')
  mkdirSync(workspace, { recursive: true })
  await window.loadFile(join(__dirname, 'index.html'))
  const runId = await seedDiagramHistory(window, sessionId, userId, workspace, { ...mockAppDesign, title })
  await window.webContents.executeJavaScript(`
    (async () => {
      const node = id => document.getElementById(id);
      const button = (parent, text) => [...parent.querySelectorAll('button')].find(item => item.textContent === text);
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 8000;
        let value;
        while (!(value = check())) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return value;
      };
      node('addUserBtn').click();
      node('newUserIdInput').value = ${JSON.stringify(userId)};
      node('addUserForm').requestSubmit();
      const session = await waitFor(() => [...document.querySelectorAll('.session-card')]
        .find(card => card.title.includes(${JSON.stringify(sessionId)})), 'legacy assistant session');
      session.click();
      const resume = await waitFor(() => {
        const banner = document.querySelector('.preview-banner');
        return banner && button(banner, '继续该会话');
      }, 'resume action');
      resume.click();
      const card = await waitFor(() => !node('sendBtn').disabled && node(${JSON.stringify(`design-${runId}`)}), 'resumed snapshot card');
      const { sessionState, scene } = await window.agentChat.bootstrap();
      if (scene !== 'assistant' || sessionState.sessionId !== ${JSON.stringify(sessionId)}
        || sessionState.persistence.mode !== 'resume_only' || node('design-workspace')) {
        throw new Error('The old assistant session should reopen with its snapshot and without a current design card');
      }
      for (const [view, graphNode] of [['查看流程图', 'start'], ['查看系统概要设计', 'repair-intake']]) {
        button(card, view).click();
        await waitFor(() => {
          const error = card.querySelector('[role="alert"]:not([hidden])');
          if (error) throw new Error('Could not reopen the stored snapshot: ' + error.textContent);
          return node('diagramTitle').textContent === ${JSON.stringify(title)}
            && node('diagramPanel').querySelector('[data-id="' + graphNode + '"]');
        }, view);
        node('closeDiagramBtn').click();
      }
      node('userSelect').value = '';
      node('userSelect').dispatchEvent(new Event('change'));
    })()
  `)
  console.log('ELECTRON_LEGACY_ASSISTANT_SNAPSHOT_OK')
}

export async function checkModuleGrouping(window: BrowserWindow): Promise<void> {
  const grouped = structuredClone(mockAppDesign)
  const modules = {
    '报修模组': ['repair-intake', 'collect-fields', 'check-fields'],
    '派单模组': ['dispatch', 'pick-team', 'find-team'],
  }
  for (const [module, ids] of Object.entries(modules)) {
    for (const node of [...grouped.workflow.nodes, ...grouped.systemDesign.nodes]) {
      if (ids.includes(node.id) || (node.id === 'collect' && module === '报修模组')) node.data.module = module
    }
  }
  grouped.systemDesign.edges.push({ id: 'cross-module', source: 'dispatch', target: 'collect-fields' })
  const disconnected = structuredClone(mockAppDesign)
  for (const node of disconnected.systemDesign.nodes) {
    if (node.id !== 'dispatch') node.data.module = '报修模组'
  }
  disconnected.systemDesign.nodes.push(
    { id: 'standalone-record', position: { x: 0, y: 0 }, data: { label: '未绑定模组的归档检查', level: 'basic' } },
    { id: 'standalone-review', position: { x: 0, y: 0 }, data: { label: '未绑定模组的人工复核', level: 'basic' } },
  )
  disconnected.systemDesign.edges = [
    ...disconnected.systemDesign.edges.filter(edge => !['dispatch:pick-team', 'pick-team:read-record'].includes(edge.id)),
    { id: 'repair-intake:pick-team', source: 'repair-intake', target: 'pick-team' },
  ]
  const png = join(app.getPath('userData'), 'grouped-overview.png')
  const showSaveDialog = dialog.showSaveDialog
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: png })
  try {
    await window.webContents.executeJavaScript(`
      (async () => {
        const design = ${JSON.stringify(grouped)};
        const modules = { ...${JSON.stringify(modules)}, '': ['read-record'] };
        const panel = document.getElementById('diagramPanel');
        const card = window.appDiagram.resultCard(design);
        const button = (root, text) => [...root.querySelectorAll('button')].find(item => item.textContent === text);
        const waitFor = async (check, label) => {
          const deadline = Date.now() + 10000;
          let value;
          while (!(value = check())) {
            const alert = panel.querySelector('[role="alert"]');
            if (alert || Date.now() > deadline) throw new Error(alert?.textContent ?? 'Timed out: ' + label);
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          return value;
        };
        const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const inside = (point, box) => point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom;
        const frameTitles = () => [...panel.querySelectorAll('.diagram-module-title')];
        const node = id => panel.querySelector('.react-flow__node[data-id="' + id + '"]');
        const edge = () => panel.querySelector('path[id="cross-module"]');
        button(card, '查看系统概要设计').click();
        for (const layout of ['纵向布局', '横向布局']) {
          (await waitFor(() => button(panel, layout), layout + ' button')).click();
          await waitFor(() => button(panel, layout)?.getAttribute('aria-pressed') === 'true'
            && frameTitles().length === 3 && edge() && node('read-record'), layout);
          const boxes = new Map(frameTitles().map(title =>
            [title.textContent, title.closest('.react-flow__node').getBoundingClientRect()]));
          const [intake, dispatch] = [boxes.get('报修模组'), boxes.get('派单模组')];
          const blank = boxes.get('');
          if (!intake || !dispatch || !blank) throw new Error('Named or blank module frame is missing in ' + layout);
          if (overlaps(intake, dispatch) || [intake, dispatch].some(box => overlaps(box, blank))) {
            throw new Error('A module frame overlaps another frame');
          }
          for (const [module, ids] of Object.entries(modules)) {
            const frame = boxes.get(module);
            for (const id of ids) {
              const rect = node(id).getBoundingClientRect();
              if (!inside({ x: rect.left, y: rect.top }, frame) || !inside({ x: rect.right, y: rect.bottom }, frame)) {
                throw new Error(id + ' is outside module ' + module + ' in ' + layout);
              }
            }
          }
          const path = edge();
          const screen = path.getScreenCTM();
          if (!inside(path.getPointAtLength(0).matrixTransform(screen), dispatch)
            || !inside(path.getPointAtLength(path.getTotalLength()).matrixTransform(screen), intake)) {
            throw new Error('A cross-module edge does not connect its original endpoints');
          }
        }
        panel.querySelector('[aria-label="导出 PNG"]').click();
        await waitFor(() => panel.querySelector('.diagram-export-feedback')?.textContent === 'PNG 已保存', 'grouped PNG');
        button(panel, '查看绘图数据').click();
        const flow = JSON.parse(await waitFor(() => panel.querySelector('textarea[aria-label="React Flow JSON"]')?.value, 'grouped React Flow JSON'));
        for (const [module, ids] of Object.entries(modules)) {
          const frame = flow.nodes.find(item => item.data.label === module);
          if (!frame || (!module && frame.type !== 'group')
            || ids.some(id => flow.nodes.find(item => item.id === id)?.parentId !== frame.id)) {
            throw new Error('React Flow export lost a module frame or its children');
          }
        }
        button(panel, 'Mermaid').click();
        const mermaid = await waitFor(() => panel.querySelector('textarea[aria-label="Mermaid"]')?.value, 'grouped Mermaid');
        if (!mermaid.includes('subgraph module1["报修模组"]') || !mermaid.includes('subgraph module2["派单模组"]')
          || !mermaid.includes('subgraph module3[" "]')) {
          throw new Error('Mermaid export lost a module frame');
        }
        button(panel, '返回绘图').click();
        button(panel, '流程图').click();
        await waitFor(() => node('collect'), 'workflow canvas');
        if (frameTitles().length) throw new Error('Workflow must retain its ordinary layout');
        const disconnected = ${JSON.stringify(disconnected)};
        button(window.appDiagram.resultCard(disconnected), '查看系统概要设计').click();
        for (const layout of ['纵向布局', '横向布局']) {
          (await waitFor(() => button(panel, layout), layout + ' button')).click();
          await waitFor(() => button(panel, layout)?.getAttribute('aria-pressed') === 'true'
            && panel.querySelectorAll('.diagram-node').length === disconnected.systemDesign.nodes.length
            && panel.querySelectorAll('.react-flow__edge-path').length === disconnected.systemDesign.edges.length
            && frameTitles().length === 2, 'overview with disconnected nodes in ' + layout);
          const titles = frameTitles();
          const frame = titles.find(title => title.dataset.module === '报修模组').closest('.react-flow__node').getBoundingClientRect();
          const blank = titles.find(title => title.dataset.module === '' && title.textContent === '');
          if (!blank) throw new Error('Unassigned nodes must share one frame with an empty title');
          const emptyFrame = blank.closest('.react-flow__node').getBoundingClientRect();
          if (overlaps(frame, emptyFrame)) throw new Error('The module and unassigned frame overlap');
          for (const id of ['dispatch', 'standalone-record', 'standalone-review']) {
            const rect = node(id).getBoundingClientRect();
            if (!inside({ x: rect.left, y: rect.top }, emptyFrame) || !inside({ x: rect.right, y: rect.bottom }, emptyFrame)) {
              throw new Error(id + ' is outside the untitled frame in ' + layout);
            }
          }
        }
        for (const item of disconnected.systemDesign.nodes) delete item.data.module;
        button(window.appDiagram.resultCard(disconnected), '查看系统概要设计').click();
        await waitFor(() => panel.querySelectorAll('.diagram-node').length === disconnected.systemDesign.nodes.length
          && frameTitles().length === 1 && frameTitles()[0].textContent === '', 'overview with no assigned modules');
        document.getElementById('closeDiagramBtn').click();
      })()
    `)
  } finally {
    dialog.showSaveDialog = showSaveDialog
  }
  const image = nativeImage.createFromPath(png)
  const pixels = image.toBitmap()
  let frameFill = 0
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index] === 0xfb && pixels[index + 1] === 0xf4 && pixels[index + 2] === 0xed) frameFill++
  }
  if (frameFill < 200) throw new Error('PNG did not contain the module frame background')
  console.log('ELECTRON_MODULE_GROUPING_OK')
}

async function checkDrawingClarification(window: BrowserWindow): Promise<void> {
  const userId = 'drawing-account-a'
  const otherUserId = 'drawing-account-b'
  const workspace = join(app.getPath('userData'), 'old-shared-drawing-workspace')
  mkdirSync(workspace, { recursive: true })
  const store = projectDesignStorageRoot(homedir(), app.getPath('userData'))
  mkdirSync(store, { recursive: true })
  const editProbe = join(store, 'edit-probe.json')
  writeFileSync(editProbe, 'original', { flag: 'wx' })
  const sharedPath = join(workspace, 'app-design.json')
  const sharedDesign = JSON.stringify({ ...mockAppDesign, title: '旧共享图' })
  writeFileSync(sharedPath, sharedDesign)
  const accountDirectory = join(realpathSync(app.getPath('userData')), 'drawing-workspaces',
    createHash('sha256').update(userId).digest('hex'))
  await window.loadFile(join(__dirname, 'index.html'))
  const legacyId = `drawing-${randomUUID()}`
  await seedDiagramHistory(window, legacyId, userId, workspace, mockAppDesign)
  const { sessionId, firstRunId, editedRunId } = await window.webContents.executeJavaScript(`
    (async () => {
      const node = id => document.getElementById(id);
      const button = (parent, text) => [...parent.querySelectorAll('button')].find(item => item.textContent === text);
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 10000;
        let value;
        while (!(value = await check())) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return value;
      };

      await waitFor(() => node('workspaceInput').value && node('modelInput').value, 'bootstrap drawing session');
      node('addUserBtn').click();
      node('newUserIdInput').value = ${JSON.stringify(userId)};
      node('addUserForm').requestSubmit();
      await waitFor(() => node('userSelect').value === ${JSON.stringify(userId)}, 'select account A');
      node('toggleCfgBtn').click();
      node('workspaceInput').value = ${JSON.stringify(workspace)};
      node('sessionSceneInput').value = 'drawing';
      node('startFromSettingsBtn').click();
      await waitFor(() => !node('sendBtn').disabled && !node('drawingModeBadge').hidden, 'drawing session');
      const boot = await window.agentChat.bootstrap();
      if (boot.scene !== 'drawing' || boot.userId !== ${JSON.stringify(userId)}
        || !node('skillControls').hidden || !node('workspaceField').hidden || boot.history.some(item => item.diagram)) {
        throw new Error('The new account did not start with an empty drawing workspace');
      }
      node('promptInput').value = ${JSON.stringify(`${mockDrawingClarificationPrompt} 这是湖区巡检项目的业务应用，请画业务流程图和系统概要图。`)};
      node('sendBtn').click();

      const answer = await waitFor(() => {
        const card = node('messages').querySelector('[data-interaction-id]');
        return card && button(card, ${JSON.stringify(mockDrawingClarificationAnswer)});
      }, 'AskUserQuestion card');
      const pendingCard = answer.closest('[data-interaction-id]');
      const pendingInteractionId = pendingCard?.dataset.interactionId;
      if (!pendingCard?.querySelector('.question-option-desc')?.textContent?.includes('信息完整后直接派单')) {
        throw new Error('The AskUserQuestion card did not render option descriptions inline');
      }
      const { activeRun, lastResult, domainKnowledge } = await window.agentChat.getState();
      if (domainKnowledge?.status !== 'loaded' || domainKnowledge.directory.split(/[\\\\/]/).at(-1) !== 'domainKnowledge') {
        throw new Error('The drawing turn did not load the bundled reference directory');
      }
      if (!activeRun?.runId || lastResult || node('design-' + activeRun.runId)) {
        throw new Error('The design should wait for the question response');
      }
      answer.click();
      const card = await waitFor(() => node('design-' + activeRun.runId), 'design card in the original run');
      const resolvedCard = node('messages').querySelector('[data-resolved-interaction-id="' + CSS.escape(String(pendingInteractionId)) + '"]');
      if (!resolvedCard || !resolvedCard.classList.contains('card-resolved')
        || !resolvedCard.textContent?.includes('✓ ' + ${JSON.stringify(mockDrawingClarificationAnswer)})
        || !resolvedCard.textContent?.includes('信息完整后直接派单')) {
        throw new Error('The answered AskUserQuestion card was not preserved as a resolved record in the message stream');
      }
      const liveBootAfterQuestion = await window.agentChat.bootstrap();
      if (!liveBootAfterQuestion.history.some(item => item.resolvedQuestion?.interactionId === String(pendingInteractionId))) {
        throw new Error('Active session bootstrap history did not retain the answered AskUserQuestion card');
      }
      const result = await waitFor(async () => (await window.agentChat.getState()).lastResult, 'completed drawing run');
      if (result.runId !== activeRun.runId || result.status !== 'completed'
        || result.data?.kind !== 'app-design-result' || result.files?.length !== 0 || node('ui-action-' + result.runId)
        || result.invokedSkills.length !== 0) {
        throw new Error('The question response did not complete the original drawing run with a reviewed design');
      }
      const submissionCount = () => [...node('messages').querySelectorAll('.tool-name')]
        .filter(item => item.textContent === 'submit_result').length;
      if (submissionCount() !== 1) throw new Error('The first drawing did not submit exactly one final result');
      const panel = node('diagramPanel');
      button(card, '查看流程图').click();
      await waitFor(() => panel.querySelector('.react-flow__node[data-id="collect"]'), 'workflow canvas');
      node('closeDiagramBtn').click();
      button(card, '查看系统概要设计').click();
      await waitFor(() => panel.querySelector('.react-flow__node[data-id="collect-fields"]'), 'system overview canvas');
      node('closeDiagramBtn').click();

      const readPaths = new Map();
      const unsubscribeReads = window.agentChat.onEvent(event => {
        if (event.type !== 'tool.started' || event.toolName !== 'Read') return;
        const paths = readPaths.get(event.runId) ?? [];
        paths.push(event.input.file_path);
        readPaths.set(event.runId, paths);
      });
      let edit, followup;
      try {
        edit = await window.agentChat.run(${JSON.stringify(mockDrawingEditPrompt)});
        const editCard = await waitFor(() => node('design-' + edit.runId), 'first edit result card');
        if (edit.data?.kind !== 'app-design-result' || edit.data.baseRevision !== '1' || edit.files.length
          || edit.invokedSkills.length || edit.data.review[0].mustVisit.afterEdgeIds[0] !== 'ready-for-dispatch') {
          throw new Error('The first edit did not submit against the saved version without a Skill invocation');
        }
        button(editCard, '查看流程图').click();
        await waitFor(() => panel.querySelector('.react-flow__node[data-id="dispatch"]')?.textContent
          .includes(${JSON.stringify(mockDrawingEditLabel)}), 'first edit appears in the workflow');
        node('closeDiagramBtn').click();

        followup = await window.agentChat.run(${JSON.stringify(mockDrawingFollowupPrompt)});
        const followupCard = await waitFor(() => node('design-' + followup.runId), 'second edit result card');
        if (followup.data?.kind !== 'app-design-result' || followup.data.baseRevision !== '2' || followup.files.length
          || followup.invokedSkills.length || followup.data.review[0].mustVisit.afterEdgeIds[0] !== 'ready-for-dispatch') {
          throw new Error('The second edit did not build on the first without a Skill invocation');
        }
        button(followupCard, '查看流程图').click();
        await waitFor(() => panel.querySelector('.react-flow__node[data-id="collect"]')?.textContent
          .includes(${JSON.stringify(mockDrawingFollowupLabel)}) && panel.querySelector('.react-flow__node[data-id="dispatch"]')?.textContent
          .includes(${JSON.stringify(mockDrawingEditLabel)}), 'both edits appear in the saved workflow');
        node('closeDiagramBtn').click();
      } finally {
        unsubscribeReads();
      }
      const [firstContext, firstBase] = readPaths.get(edit.runId) ?? [];
      const [secondContext, secondBase] = readPaths.get(followup.runId) ?? [];
      if (!firstContext?.endsWith('drawing-context.json') || firstContext !== secondContext
        || !firstBase?.endsWith('current-design.json') || !secondBase?.endsWith('current-design.json') || firstBase === secondBase) {
        throw new Error('The two edits did not read fresh baselines through the same context entry');
      }
      const beforeCancel = submissionCount();
      const cancelled = await window.agentChat.send({ text: ${JSON.stringify(mockDrawingGoalPrompt)} });
      const cancelAnswer = await waitFor(() => Array.from(node('messages').querySelectorAll('[data-interaction-id]'))
        .map(item => button(item, ${JSON.stringify(mockDrawingCancelChoice)})).find(Boolean), 'cancel change option');
      cancelAnswer.click();
      const cancelledResult = await waitFor(async () => {
        const { lastResult } = await window.agentChat.getState();
        return lastResult?.runId === cancelled.runId ? lastResult : null;
      }, 'cancelled drawing change');
      if (cancelledResult.status !== 'completed' || cancelledResult.data !== undefined || cancelledResult.files.length
        || !cancelledResult.text.includes('已取消') || node('design-' + cancelled.runId) || submissionCount() !== beforeCancel) {
        throw new Error('The cancelled drawing change should complete in text only');
      }

      const goal = await window.agentChat.send({
        text: ${JSON.stringify(mockDrawingGoalPrompt)}, skill: ${JSON.stringify(APP_DESIGN_SKILL)},
      });
      const goalAnswer = await waitFor(() => Array.from(node('messages').querySelectorAll('[data-interaction-id]'))
        .map(item => button(item, ${JSON.stringify(mockDrawingGoalChoice)})).find(Boolean), 'goal change option');
      const goalCard = goalAnswer.closest('[data-interaction-id]');
      const details = goalCard.querySelector('.goal-change-details');
      if (node('design-' + goal.runId) || !details || details.open
        || goalCard.querySelector(':scope > div > strong')?.textContent !== ${JSON.stringify(`派单目标: ${mockDrawingGoalQuestion}`)}) {
        throw new Error('The question should show only its prompt with collapsed goal details');
      }
      const summary = details.querySelector(':scope > summary');
      summary.click();
      if (!details.open || !details.innerText.includes('变更前') || !details.innerText.includes('结束前经过派单任务')
        || !details.innerText.includes('变更后') || !details.innerText.includes('值班员确认后派单')
        || !details.innerText.includes(${JSON.stringify(mockDrawingGoalPrompt)}) || node('design-' + goal.runId)) {
        throw new Error('The disclosure should show the exact before and after goals without submitting an answer');
      }
      const savedQuestion = (await window.agentChat.getState()).activeRun.pendingInteractions[0];
      if (savedQuestion.questions[0].question !== ${JSON.stringify(mockDrawingGoalQuestion)}
        || savedQuestion.goalChangeDetails[0].changes[0].after.source !== ${JSON.stringify(mockDrawingGoalPrompt)}) {
        throw new Error('The pending question snapshot should reconstruct the same prompt and goal details');
      }
      summary.click();
      if (details.open) throw new Error('The goal change disclosure should close without submitting an answer');
      goalAnswer.click();
      const goalDesignCard = await waitFor(() => node('design-' + goal.runId), 'saved goal adjustment');
      const goalResult = (await window.agentChat.getState()).lastResult;
      if (goalResult?.runId !== goal.runId || !goalResult.invokedSkills.some(skill =>
        skill.name === ${JSON.stringify(APP_DESIGN_SKILL)} && skill.trigger === 'explicit')) {
        throw new Error('The requested drawing Skill did not load on demand');
      }
      button(goalDesignCard, '查看流程图').click();
      await waitFor(() => panel.querySelector('.react-flow__node[data-id="operator-review"]'), 'reviewed workflow');
      node('closeDiagramBtn').click();
      const deniedTools = await window.agentChat.run({ text: ${JSON.stringify(mockDrawingToolProbePrompt)} });
      if (deniedTools.status !== 'completed' || deniedTools.text !== ${JSON.stringify(mockDrawingToolProbeResult)}
        || node('design-' + deniedTools.runId)) {
        throw new Error('The drawing tool permission probe did not finish with denied tool requests');
      }
      const toolsUsed = [];
      const unsubscribe = window.agentChat.onEvent(event => {
        if (event.type === 'tool.started') toolsUsed.push(event.toolName);
      });
      try {
        for (const [text, reply] of [
          ['列出项目', '绘图场景无法管理业务项目'],
          ['删除这个项目', '绘图场景无法管理业务项目'],
          ['删除群衍万象里的湖区巡检项目。', '请回到常驻助手'],
        ]) {
          const denied = await window.agentChat.run({ text });
          if (denied.status !== 'completed' || !denied.text.includes(reply) || toolsUsed.length > 0
            || denied.data !== undefined || denied.files.length > 0 || node('ui-action-' + denied.runId)
            || node('design-' + denied.runId)) {
            throw new Error('Drawing session did not decline project management in plain text: ' + text);
          }
        }
      } finally {
        unsubscribe();
      }
      const locator = { projectName: '湖区巡检' };
      const forbidden = await Promise.allSettled([
        window.agentChat.resolveProject(locator),
        window.agentChat.previewHostAction({ kind: 'host-action.delete-project', schemaVersion: 1, payload: locator }),
      ]);
      if (forbidden.some(result => result.status !== 'rejected')) {
        throw new Error('Drawing IPC accepted a platform project action');
      }
      return { sessionId: boot.sessionState.sessionId, firstRunId: activeRun.runId, editedRunId: edit.runId };
    })()
  `)
  if (existsSync(join(store, 'write-probe.json')) || readFileSync(editProbe, 'utf8') !== 'original') {
    throw new Error('A drawing tool modified the host project storage')
  }
  // A file write cannot replace an existing formal version.
  mkdirSync(accountDirectory, { recursive: true })
  writeFileSync(join(accountDirectory, 'app-design.json'), JSON.stringify({ ...mockAppDesign, title: '非正式图' }), { flag: 'wx' })
  await window.webContents.executeJavaScript(`
    (async () => {
      const sessionId = ${JSON.stringify(sessionId)};
      const savedTitle = ${JSON.stringify(mockAppDesign.title)};
      const node = id => document.getElementById(id);
      const panel = node('diagramPanel');
      const firstCard = () => node('design-' + ${JSON.stringify(firstRunId)});
      const waitFor = async (check, label) => {
        const deadline = Date.now() + 10000;
        while (!check()) {
          if (Date.now() > deadline) throw new Error('Timed out: ' + label);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      };
      for (const runId of [${JSON.stringify(firstRunId)}, ${JSON.stringify(editedRunId)}]) {
        const card = node('design-' + runId);
        [...card.querySelectorAll('button')].find(item => item.textContent === '查看系统概要设计').click();
        await waitFor(() => node('diagramTitle').textContent === savedTitle
          && panel.querySelector('.react-flow__node[data-id="repair-intake"]')?.textContent.includes('受理报修'),
        'overview card shows the saved turn snapshot');
        node('closeDiagramBtn').click();
      }
      const currentCard = node('design-workspace');
      if (!currentCard?.textContent.includes('当前账户设计')) throw new Error('Missing current design card after a formal save');
      [...currentCard.querySelectorAll('button')].find(item => item.textContent === '查看流程图').click();
      await waitFor(() => panel.querySelector('.react-flow__node[data-id="dispatch"]')?.textContent.includes(${JSON.stringify(mockDrawingEditLabel)})
        && panel.querySelector('.react-flow__node[data-id="operator-review"]'), 'current card shows the latest formal workflow');
      node('closeDiagramBtn').click();

      const { defaults } = await window.agentChat.bootstrap();
      const userId = ${JSON.stringify(userId)};
      const otherUserId = ${JSON.stringify(otherUserId)};
      const options = { baseUrl: defaults.baseUrl, model: defaults.model, workspaceRoot: ${JSON.stringify(workspace)} };
      node('addUserBtn').click();
      node('newUserIdInput').value = otherUserId;
      node('addUserForm').requestSubmit();
      await waitFor(() => node('userSelect').value === otherUserId && !firstCard()
        && !node('messages').querySelector('.card-resolved') && node('sendBtn').disabled,
        'account switch hides previous cards');
      const other = await window.agentChat.configure({ ...options, userId: otherUserId, scene: 'drawing', persistence: 'disabled' });
      if (other.history.some(item => item.diagram || item.resolvedQuestion)
        || other.workspaceRoot.startsWith(${JSON.stringify(accountDirectory + sep)})) {
        throw new Error('Account B inherited account A drawings or resolved question cards');
      }
      const otherRun = await window.agentChat.run('生成账户 B 的双图');
      const otherId = other.sessionState.sessionId;
      const otherDesign = (await window.agentChat.readAccountDesign({ sessionId: otherId, userId: otherUserId })).data;
      if (otherRun.status !== 'completed' || otherRun.data?.kind !== 'app-design-result' || otherRun.data.baseRevision !== null || otherRun.files.length
        || otherDesign.workflow.nodes.find(node => node.id === 'dispatch').data.label === ${JSON.stringify(mockDrawingEditLabel)}
        || otherDesign.workflow.nodes.some(node => node.id === 'operator-review')) {
        throw new Error('Account B inherited the edited workflow or overview from account A');
      }
      const rejected = await Promise.allSettled([
        window.agentChat.readAccountDesign({ sessionId: otherId, userId }),
        window.agentChat.configure({ ...options, sessionId, userId: otherUserId, persistence: 'resume_only' }),
      ]);
      if (rejected.some(result => result.status !== 'rejected')) throw new Error('A mismatched account accessed the drawings');

      node('userSelect').value = userId;
      node('userSelect').dispatchEvent(new Event('change'));
      const newSession = await window.agentChat.configure({ ...options, workspaceRoot: '', userId, scene: 'drawing', persistence: 'disabled' });
      const current = (await window.agentChat.readAccountDesign({ sessionId: newSession.sessionState.sessionId, userId })).data;
      if (current.title !== savedTitle || current.workflow.nodes.find(node => node.id === 'dispatch').data.label !== ${JSON.stringify(mockDrawingEditLabel)}
        || !current.workflow.nodes.some(node => node.id === 'operator-review')) {
        throw new Error('A new drawing session did not load the existing pair of graphs for its account');
      }
      const restored = await window.agentChat.configure({ ...options, userId, sessionId, persistence: 'resume_only', scene: 'assistant' });
      if (restored.scene !== 'drawing' || restored.sessionState.persistence.mode !== 'resume_only'
        || restored.workspaceRoot === ${JSON.stringify(accountDirectory)} || restored.workspaceRoot === newSession.workspaceRoot
        || !restored.history.some(item => item.id === 'design-workspace' && item.diagram?.data?.title === savedTitle)) {
        throw new Error('Resuming did not reload the account design');
      }
      await waitFor(firstCard, 'renderer restores the original drawing cards');
      const persistedPage = await window.agentChat.getSessionMessages({ userId, sessionId });
      if (!persistedPage.turns.some(turn => turn.resolvedQuestions?.some(q => q.answers[q.questions[0]?.id] === ${JSON.stringify(mockDrawingClarificationAnswer)}))
        || !persistedPage.turns.some(turn => turn.resolvedQuestions?.some(q => q.goalChangeDetails?.length && q.answers[q.questions[0]?.id] === ${JSON.stringify(mockDrawingGoalChoice)}))) {
        throw new Error('getSessionMessages did not restore persisted resolvedQuestions with goalChangeDetails for account A');
      }
      const restoredResolvedCards = [...node('messages').querySelectorAll('.card.card-resolved')];
      if (restoredResolvedCards.length < 3
        || !restoredResolvedCards.some(el => el.textContent?.includes('✓ ' + ${JSON.stringify(mockDrawingClarificationAnswer)}) && el.textContent?.includes('信息完整后直接派单'))
        || !restoredResolvedCards.some(el => el.textContent?.includes('✓ ' + ${JSON.stringify(mockDrawingGoalChoice)}) && el.querySelector('.goal-change-details'))) {
        throw new Error('Resuming historical session did not render persisted .card-resolved question cards in DOM');
      }
      const legacyId = ${JSON.stringify(legacyId)};
      const legacy = await window.agentChat.configure({ ...options, userId, sessionId: legacyId, persistence: 'resume_only' });
      const oldSnapshot = await window.agentChat.getSessionMessages({ userId, sessionId: legacyId });
      if (legacy.workspaceRoot === restored.workspaceRoot || legacy.workspaceRoot === ${JSON.stringify(workspace)}
        || legacy.workspaceRoot === ${JSON.stringify(accountDirectory)}
        || !legacy.history.some(item => item.id === 'design-workspace' && item.diagram?.data?.title === savedTitle)
        || !oldSnapshot.turns.some(turn => turn.diagram?.data?.title === ${JSON.stringify(mockAppDesign.title)})) {
        throw new Error('The legacy session did not keep its snapshot and resume against the account drawings');
      }
    })()
  `)
  if (readFileSync(sharedPath, 'utf8') !== sharedDesign) throw new Error('The old shared design was modified')
  // 验证提交答案在途重载窗口竞态（新窗口无本地 submittedAnswers 时收到携带 resolvedQuestion 的 interaction.resolved）
  // 及多选组合选项（分别勾选「短信」「邮件」与同名组合项「短信, 邮件」并存）的结构化高亮恢复
  const liveLegacyState = await window.webContents.executeJavaScript(`
    (async () => {
      const state = await window.agentChat.getState();
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (document.getElementById('statusPill')?.textContent?.includes(state.sessionId.slice(0, 8))) break;
        await new Promise(r => setTimeout(r, 30));
      }
      return { sessionId: state.sessionId, sessionInstanceId: state.sessionInstanceId };
    })()
  `) as { sessionId: string; sessionInstanceId: string }
  const reloadRaceInteractionId = 'smoke-reload-race-multiselect'
  const reloadRaceQuestions = [{
    id: 'channels',
    header: '通知方式',
    question: '请选择告警通知渠道',
    multiSelect: true,
    options: [
      { label: '短信' },
      { label: '邮件' },
      { label: '短信, 邮件' },
    ],
  }]
  window.webContents.send('agent:event', {
    type: 'interaction.requested',
    sessionId: liveLegacyState.sessionId,
    sessionInstanceId: liveLegacyState.sessionInstanceId,
    sequence: 999_001,
    runId: 'smoke-reload-run',
    timestamp: Date.now(),
    interaction: {
      interactionId: reloadRaceInteractionId,
      runId: 'smoke-reload-run',
      kind: 'question',
      questions: reloadRaceQuestions,
    },
  })
  window.webContents.send('agent:event', {
    type: 'interaction.resolved',
    sessionId: liveLegacyState.sessionId,
    sessionInstanceId: liveLegacyState.sessionInstanceId,
    sequence: 999_002,
    runId: 'smoke-reload-run',
    timestamp: Date.now(),
    interactionId: reloadRaceInteractionId,
    resolution: 'responded',
    resolvedQuestion: {
      interactionId: reloadRaceInteractionId,
      questions: reloadRaceQuestions,
      answers: { channels: '短信, 邮件, 阈值设为 1,000 次' },
      selectedLabels: { channels: ['短信', '邮件'] },
    },
  })
  await window.webContents.executeJavaScript(`
    (() => {
      const card = document.querySelector('[data-resolved-interaction-id="${reloadRaceInteractionId}"]');
      if (!card || !card.classList.contains('card-resolved')) {
        throw new Error('Reloaded window lost the answered question card when interaction.resolved arrived without local submittedAnswers');
      }
      const selected = [...card.querySelectorAll('.resolved-option-item.is-selected .resolved-option-label')]
        .map(el => el.textContent?.trim());
      if (JSON.stringify(selected) !== JSON.stringify(['✓ 短信', '✓ 邮件', '✓ 自定义回答：阈值设为 1,000 次'])) {
        throw new Error('Multi-select resolved card highlighted wrong option or rewrote custom punctuation: ' + JSON.stringify(selected));
      }
      card.remove();
    })()
  `)
  await window.webContents.executeJavaScript(`
    (() => {
      const users = document.getElementById('userSelect');
      users.value = '';
      users.dispatchEvent(new Event('change'));
    })()
  `)
  console.log('ELECTRON_DRAWING_CLARIFICATION_OK')
  console.log('ELECTRON_DRAWING_FINAL_SUBMISSION_OK')
  console.log('ELECTRON_DRAWING_CANCEL_CHANGE_OK')
  console.log('ELECTRON_DRAWING_TWO_FOLLOWUPS_WITHOUT_SKILL_OK')
  console.log('ELECTRON_DRAWING_GOAL_CONFIRMATION_OK')
  console.log('ELECTRON_DRAWING_TOOL_SCOPE_OK')
  console.log('ELECTRON_DRAWING_ACCOUNT_ISOLATION_OK')
}
