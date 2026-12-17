import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'

;(() => {
  const modeBadge = document.getElementById('modeBadge')
  const newSessionBtn = document.getElementById('newSessionBtn')
  const userSelect = document.getElementById('userSelect')
  const addUserBtn = document.getElementById('addUserBtn')
  const removeUserBtn = document.getElementById('removeUserBtn')
  const addUserForm = document.getElementById('addUserForm')
  const newUserIdInput = document.getElementById('newUserIdInput')
  const historyHeading = document.getElementById('historyHeading')
  const historyBtn = document.getElementById('historyBtn')
  const historyBar = document.getElementById('historyBar')

  const statusDot = document.getElementById('statusDot')
  const statusEl = document.getElementById('sessionStatusText')
  const usageEl = document.getElementById('usageText')
  const drawingModeBadge = document.getElementById('drawingModeBadge')
  const permissionModeBadge = document.getElementById('permissionModeBadge')
  const toggleCfgBtn = document.getElementById('toggleCfgBtn')
  const connectBtn = document.getElementById('connectBtn')

  const settingsDrawer = document.getElementById('settingsDrawer')
  const closeCfgBtn = document.getElementById('closeCfgBtn')
  const startFromSettingsBtn = document.getElementById('startFromSettingsBtn')
  const settingsFeedback = document.getElementById('settingsFeedback')
  const baseUrlInput = document.getElementById('baseUrlInput')
  const modelInput = document.getElementById('modelInput')
  const maxContextTokensInput = document.getElementById('maxContextTokensInput')
  const apiKeyInput = document.getElementById('apiKeyInput')
  const workspaceInput = document.getElementById('workspaceInput')
  const workspaceField = document.getElementById('workspaceField')
  const sessionSceneInput = document.getElementById('sessionSceneInput')
  const workspaceTarget = document.getElementById('workspaceTarget')
  const hardwareSetup = document.getElementById('hardwareSetup')
  const hardwareDockerContextSelect = document.getElementById('hardwareDockerContextSelect')
  const hardwareDockerContextStatus = document.getElementById('hardwareDockerContextStatus')
  const refreshHardwareDockerContextsBtn = document.getElementById('refreshHardwareDockerContextsBtn')
  const importHardwareZipBtn = document.getElementById('importHardwareZipBtn')
  const importHardwareDirectoryBtn = document.getElementById('importHardwareDirectoryBtn')
  const prepareHardwareDockerBtn = document.getElementById('prepareHardwareDockerBtn')
  const hardwareProjectInfo = document.getElementById('hardwareProjectInfo')
  const hardwareSetupStatus = document.getElementById('hardwareSetupStatus')
  const permissionModeInput = document.getElementById('permissionModeInput')
  const thinkingCheckbox = document.getElementById('thinkingCheckbox')
  const imageInputCheckbox = document.getElementById('imageInputCheckbox')
  const nativePdfCheckbox = document.getElementById('nativePdfCheckbox')
  const permissionModeWarning = document.getElementById('permissionModeWarning')
  const dkInput = document.getElementById('dkInput')
  const skillsDirsInput = document.getElementById('skillsDirsInput')
  const demoSkillsBtn = document.getElementById('demoSkillsBtn')
  const scanSkillsBtn = document.getElementById('scanSkillsBtn')
  const skillsScanStatus = document.getElementById('skillsScanStatus')
  const ephemeralCheckbox = document.getElementById('ephemeralCheckbox')
  const saveCfgBtn = document.getElementById('saveCfgBtn')

  const messagesEl = document.getElementById('messages')
  const promptInput = document.getElementById('promptInput')
  const cancelBtn = document.getElementById('cancelBtn')
  const attachBtn = document.getElementById('attachBtn')
  const attachmentDraft = document.getElementById('attachmentDraft')
  let selectedAttachments = []
  let selectingAttachments = false
  const sendBtn = document.getElementById('sendBtn')
  const skillControls = document.getElementById('skillControls')
  const skillSelect = document.getElementById('skillSelect')
  const skillArgsInput = document.getElementById('skillArgsInput')
  const activeSkillStatus = document.getElementById('activeSkillStatus')
  const appShell = document.getElementById('appShell')
  const projectCreateView = document.getElementById('projectCreateView')
  const projectCreateForm = document.getElementById('projectCreateForm')
  const projectNameInput = document.getElementById('projectNameInput')
  const projectCreateStatus = document.getElementById('projectCreateStatus')
  const projectEnterView = document.getElementById('projectEnterView')
  const projectEnterTitle = document.getElementById('projectEnterTitle')
  const projectEnterStatus = document.getElementById('projectEnterStatus')
  const projectChoices = document.getElementById('projectChoices')
  const hostActionDialog = document.getElementById('hostActionDialog')
  const hostActionTitle = document.getElementById('hostActionTitle')
  const hostActionStatus = document.getElementById('hostActionStatus')
  const hostActionDetails = document.getElementById('hostActionDetails')
  const hostActionChoices = document.getElementById('hostActionChoices')
  const hostActionConfirm = document.getElementById('hostActionConfirmBtn')

  const hostActionLabels = Object.freeze({
    'host-action.create-project': '新建平台项目',
    'host-action.enter-project': '进入平台项目',
    'host-action.delete-project': '删除平台项目',
    'host-action.import-module': '导入模组',
    'host-action.delete-module': '删除模组',
    'host-action.import-skill': '导入技能',
    'host-action.delete-skill': '删除技能',
    'host-action.create-skill': '创建技能',
    'host-action.edit-skill': '编辑技能',
  })

  const HISTORY_LIST_PAGE_SIZE = 8
  const PREVIEW_TURN_PAGE_SIZE = 2
  const IME_CONFIRM_GRACE_MS = 100
  const messageNodes = new Map()
  const thinkingRuns = new Map()
  const rawMessageText = new WeakMap()
  const markdownExtensions = [gfm()]
  let markdownFootnoteSequence = 0
  const runningBashCards = new Map()
  let bashCardTicker
  let sessionReady = false
  let running = false
  let switchingSession = false
  let startupRequestId = null
  let startupIsSlow = false
  let historyListOpSeq = 0
  let previewOpSeq = 0
  let composingPrompt = false
  let lastCompositionEndAt = 0
  let statusHintText = ''
  let activeSessionId = null
  let activeSessionInstanceId = null
  let activeThinkingEnabled = false
  let lastSequence = 0
  let bufferedEvents = null
  let announcedSessionInstanceId = null
  let activeUserId = null
  let activeScene = 'assistant'
  let previewState = null
  let liveHistoryState = null
  let cachedHistoryItems = []
  let demoSkillsDir = ''
  let activeSkills
  let hardwareImportMode = false
  let hardwareProject
  let hardwareChecks = []
  let hardwareDockerContext = ''
  let loadingDockerContexts = false
  let dockerContainer
  let preparingHardware = false
  let projectActionTrigger = null
  let chatScrollTop = 0
  let projectLookupSequence = 0
  let hostActionPreviewSequence = 0

  hostActionConfirm.addEventListener('click', () => {
    hostActionStatus.textContent = '已确认演示流程。'
    hostActionConfirm.disabled = true
    hostActionDialog.querySelector('[autofocus]').focus()
  })

  projectCreateForm.addEventListener('input', () => {
    projectNameInput.setCustomValidity('')
    projectCreateStatus.textContent = ''
  })
  projectCreateForm.addEventListener('submit', event => {
    event.preventDefault()
    projectNameInput.setCustomValidity(projectNameInput.value.trim() ? '' : '请填写平台项目名称')
    if (projectCreateForm.reportValidity()) projectCreateStatus.textContent = '表单校验通过。示例未接入项目存储。'
  })
  for (const button of document.querySelectorAll('[data-back-to-chat]')) {
    button.addEventListener('click', () => {
      projectLookupSequence++
      projectCreateForm.reset()
      projectNameInput.setCustomValidity('')
      projectCreateStatus.textContent = ''
      projectCreateView.hidden = true
      projectEnterView.hidden = true
      appShell.hidden = false
      messagesEl.scrollTop = chatScrollTop
      const focusTarget = projectActionTrigger?.isConnected ? projectActionTrigger : promptInput
      focusTarget.focus({ preventScroll: true })
      projectActionTrigger = null
    })
  }

  function getSkillsDirs() {
    return skillsDirsInput.value.split(/\r?\n/).map(dir => dir.trim()).filter(Boolean)
  }

  function getMaxContextTokens() {
    if (!maxContextTokensInput.validity.valid) throw new Error('上下文长度必须为正整数')
    return maxContextTokensInput.value === '' ? null : maxContextTokensInput.valueAsNumber
  }

  function skillCatalogMessage(status) {
    if (!status) return ''
    if (status.status === 'error') return status.errorMessage || '技能目录不可用'
    if (status.status === 'empty') return '未发现可用技能'
    const count = status.warnings.length
    return `已发现 ${status.totalSkills} 个技能${count ? ` · ${count} 条告警` : ''}`
  }

  function updateSkillSelection() {
    const selected = activeSkills?.skills.find(skill => skill.name === skillSelect.value)
    skillArgsInput.hidden = !selected
    if (!selected) skillArgsInput.value = ''
    skillArgsInput.placeholder = selected?.argumentHint || '技能参数（可选）'
    activeSkillStatus.textContent = selected?.description || skillCatalogMessage(activeSkills)
  }

  function renderSkillCatalog(status, reset = false) {
    const selected = reset ? '' : skillSelect.value
    if (reset) skillArgsInput.value = ''
    activeSkills = status
    const options = status?.skills.filter(skill => skill.userInvocable) ?? []
    skillSelect.replaceChildren(
      new Option('由模型按需选用', ''),
      ...options.map(skill => new Option(skill.name + (skill.disableModelInvocation ? '（仅显式）' : ''), skill.name)),
    )
    skillSelect.value = options.some(skill => skill.name === selected) ? selected : ''
    updateSkillSelection()
  }

  function renderInvokedSkills(runId, skills) {
    if (!skills?.length) return
    const invocations = skills.map(skill => `${skill.name}（${skill.trigger === 'explicit' ? '显式' : '模型调用'}）`)
    appendMessage(`skills-${runId}`, 'system', `已调用技能：${invocations.join('、')}`)
  }

  function isHostActionData(data) {
    return typeof data?.kind === 'string' && (data.kind.startsWith('host-action.') || data.kind === 'ui-actions')
  }

  async function showProjectLookup(locator) {
    const sequence = ++projectLookupSequence
    projectEnterTitle.textContent = hostActionLabels['host-action.enter-project']
    projectEnterStatus.textContent = '正在查找平台项目…'
    projectChoices.replaceChildren()
    try {
      const result = await window.agentChat.resolveProject(locator, currentUserId())
      if (sequence !== projectLookupSequence) return
      if (result.status === 'resolved') {
        projectEnterTitle.textContent = result.target.name
        projectEnterStatus.textContent = `需求分析 · ${result.target.area} · ${result.target.id}`
      } else if (result.status === 'ambiguous') {
        projectEnterStatus.textContent = '找到多个同名项目，请选择。'
        for (const project of result.targets) {
          const choice = document.createElement('button')
          choice.type = 'button'
          choice.className = 'btn-secondary'
          choice.textContent = `${project.name} · ${project.area} · ${project.id}`
          choice.addEventListener('click', () => {
            projectEnterTitle.focus()
            void showProjectLookup({ projectId: project.id, projectName: project.name })
          })
          projectChoices.append(choice)
        }
      } else {
        projectEnterStatus.textContent = result.status === 'conflict'
          ? '项目编号与名称不一致，请核对后重试。'
          : '当前账号未找到该项目。'
      }
    } catch {
      if (sequence === projectLookupSequence) projectEnterStatus.textContent = '查找项目失败，请返回对话后重试。'
    }
  }

  async function showHostActionPreview(action) {
    const sequence = ++hostActionPreviewSequence
    hostActionDetails.replaceChildren()
    hostActionChoices.replaceChildren()
    hostActionConfirm.hidden = true
    hostActionStatus.textContent = '正在读取动作信息…'
    try {
      const preview = await window.agentChat.previewHostAction(action, currentUserId())
      if (!hostActionDialog.open || sequence !== hostActionPreviewSequence) return
      if (preview.status === 'blocked') {
        hostActionStatus.textContent = preview.message
      } else if (preview.status === 'choose') {
        hostActionStatus.textContent = '找到多个同名对象，请选择。'
        for (const option of preview.choices) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'btn-secondary'
          button.textContent = option.label
          button.addEventListener('click', () => {
            hostActionDialog.querySelector('[autofocus]').focus()
            void showHostActionPreview(option.action)
          })
          hostActionChoices.append(button)
        }
      } else {
        for (const [label, value] of preview.details) {
          const term = document.createElement('dt')
          term.textContent = label
          const definition = document.createElement('dd')
          definition.textContent = value
          hostActionDetails.append(term, definition)
        }
        hostActionStatus.textContent = '此弹窗仅演示宿主操作。'
        hostActionConfirm.textContent = preview.destructive ? '确认删除（演示）' : '确认（演示）'
        hostActionConfirm.className = preview.destructive ? 'btn-danger' : 'btn-primary'
        hostActionConfirm.disabled = false
        hostActionConfirm.hidden = false
      }
    } catch {
      if (hostActionDialog.open && sequence === hostActionPreviewSequence) hostActionStatus.textContent = '读取动作失败，请重试。'
    }
  }

  function appendHostActions(container, runId, result) {
    if (!result) return false
    const id = `ui-action-${runId}`
    if (messageNodes.has(id)) return false
    const group = document.createElement('div')
    group.id = id
    group.className = 'chat-actions'
    for (const action of result.kind === 'host-action.batch' ? result.actions : [result]) {
      const isCreate = action.kind === 'host-action.create-project'
      const isEnter = action.kind === 'host-action.enter-project'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'btn-outline btn-sm chat-action'
      button.textContent = hostActionLabels[action.kind]
      button.addEventListener('click', () => {
        if (!isCreate && !isEnter) {
          hostActionTitle.textContent = hostActionLabels[action.kind]
          hostActionDialog.showModal()
          void showHostActionPreview(action)
          return
        }
        projectActionTrigger = button
        chatScrollTop = messagesEl.scrollTop
        appShell.hidden = true
        if (isCreate) {
          for (const [field, value] of Object.entries(action.payload)) {
            projectCreateForm.elements.namedItem(field).value = value
          }
          projectCreateView.hidden = false
          projectNameInput.focus()
        } else {
          projectEnterView.hidden = false
          projectEnterTitle.focus()
          void showProjectLookup(action.payload)
        }
      })
      group.append(button)
    }
    messageNodes.set(id, group)
    container.append(group)
    return true
  }

  function appendDesignCard(container, id, { data, skillRestrictions }) {
    if (messageNodes.has(id)) return false
    const sessionId = activeSessionId
    const userId = activeUserId ?? undefined
    const loadCurrent = id === 'design-workspace' && !previewState && sessionId
      ? () => window.agentChat.readAccountDesign({ sessionId, userId })
      : undefined
    const card = window.appDiagram.resultCard(data, skillRestrictions, loadCurrent)
    card.id = id
    messageNodes.set(id, card)
    container.append(card)
    return true
  }
  let cachedHistoryNextCursor = null

  const accountStorageKey = 'loom-example-accounts'
  let savedAccounts
  try {
    savedAccounts = JSON.parse(localStorage.getItem(accountStorageKey))
  } catch {
    savedAccounts = null
  }
  const userIds = new Set(Array.isArray(savedAccounts?.users)
    ? savedAccounts.users.filter(id => typeof id === 'string' && id && id.trim() === id && id !== 'default')
    : [])
  userSelect.append(...Array.from(userIds, id => new Option(id, id)))
  userSelect.value = userIds.has(savedAccounts?.selected) ? savedAccounts.selected : ''
  const accountDrafts = new Map()
  let draftAccount = userSelect.value

  function currentUserId() {
    return userSelect.value || undefined
  }

  function isLiveAccountSelected() {
    return (currentUserId() ?? null) === activeUserId
  }

  function setStatus(text, kind = 'idle') {
    statusEl.textContent = text
    if (!statusDot) return
    statusDot.className =
      kind === 'ready'
        ? 'status-dot ready'
        : kind === 'running'
          ? 'status-dot running'
          : kind === 'error'
            ? 'status-dot error'
            : 'status-dot'
  }

  function setDrawerOpen(open) {
    if (settingsDrawer.open === open) return
    if (open) settingsDrawer.showModal()
    else settingsDrawer.close()
    toggleCfgBtn.setAttribute('aria-expanded', String(open))
  }

  function setSettingsFeedback(text, isError = false) {
    settingsFeedback.textContent = text
    settingsFeedback.classList.toggle('is-error', isError)
  }

  function renderPermissionMode(mode) {
    const bypass = mode === 'bypassPermissions'
    permissionModeBadge.hidden = !mode
    permissionModeBadge.textContent = bypass ? '权限：免审批' : '权限：按需审批'
    permissionModeBadge.classList.toggle('permission-bypass', bypass)
  }

  function updatePermissionModeWarning() {
    permissionModeWarning.hidden = permissionModeInput.value !== 'bypassPermissions'
  }
  function basenameOf(path) {
    const parts = String(path || '').split(/[\\/]/).filter(Boolean)
    return parts.length > 0 ? parts[parts.length - 1] : String(path || '')
  }

  function formatTimestamp(ts) {
    if (!Number.isFinite(ts)) return ''
    const d = new Date(ts)
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    const timePart = `${pad(d.getHours())}:${pad(d.getMinutes())}`
    return sameDay ? `今天 ${timePart}` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${timePart}`
  }

  function scrollToBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight
  }

  function isFollowingMessages() {
    return messagesEl.scrollHeight - messagesEl.clientHeight - messagesEl.scrollTop < 24
  }

  function removeEmptyState() {
    const empty = messagesEl.querySelector('.empty-state')
    if (empty) empty.remove()
  }

  const pendingQuestionRecords = new Map()

  function clearMessages() {
    messagesEl.replaceChildren()
    messageNodes.clear()
    pendingQuestionRecords.clear()
    for (const group of thinkingRuns.values()) clearInterval(group.durationTimer)
    thinkingRuns.clear()
    runningBashCards.clear()
    syncBashCardTicker()
  }

  function showEmptyState(title, subtitle) {
    clearMessages()
    const box = document.createElement('div')
    box.className = 'empty-state'
    const h = document.createElement('h3')
    h.textContent = title
    const p = document.createElement('p')
    p.textContent = subtitle
    box.append(h, p)
    messagesEl.appendChild(box)
  }

  function createTurnElements(turns) {
    const fragment = document.createDocumentFragment()
    let appended = 0
    for (const turn of turns || []) {
      const pendingQs = Array.isArray(turn.resolvedQuestions) ? turn.resolvedQuestions : []
      let qIdx = 0
      const flushQuestionsBefore = (msgTimestamp) => {
        while (qIdx < pendingQs.length) {
          const q = pendingQs[qIdx]
          if (msgTimestamp !== undefined && (q.timestamp === undefined || q.timestamp > msgTimestamp)) break
          if (appendResolvedQuestionCard(fragment, q)) appended += 1
          qIdx += 1
        }
      }
      for (const msg of turn.messages || []) {
        if (msg.role !== 'user') flushQuestionsBefore(msg.timestamp)
        if (messageNodes.has(msg.messageId)) continue
        const node = createMessageNode(msg.role)
        setMessageText(node, msg.text, true)
        setMessageTime(node, msg.timestamp)
        setMessageAttachments(node, msg.attachments, turn.runId)
        messageNodes.set(msg.messageId, node)
        fragment.appendChild(node)
        appended += 1
      }
      flushQuestionsBefore(undefined)
      if (turn.status !== 'completed') {
        const statusId = `status-${turn.runId}`
        if (!messageNodes.has(statusId)) {
          const node = document.createElement('div')
          node.className = 'msg system'
          const detail = turn.error ? ` ([${turn.error.code}] ${turn.error.message})` : ''
          node.textContent = `历史轮次状态: ${turn.status}${detail}`
          messageNodes.set(statusId, node)
          fragment.appendChild(node)
          appended += 1
        }
      }
      if (turn.diagram && appendDesignCard(fragment, `design-${turn.runId}`, turn.diagram)) appended += 1
      if (appendHostActions(fragment, turn.runId, turn.hostActions)) appended += 1
    }
    return { fragment, appended }
  }

  function renderPersistedTurns(turns) {
    const { fragment, appended } = createTurnElements(turns)
    if (appended > 0) {
      removeEmptyState()
      messagesEl.appendChild(fragment)
      scrollToBottom()
    }
  }

  function upsertHistoryBanner(options) {
    const existing = messagesEl.querySelector('.preview-banner')
    if (existing) existing.remove()
    if (!options) return null

    removeEmptyState()
    const banner = document.createElement('div')
    banner.className = 'preview-banner'
    const label = document.createElement('span')
    if (options.mode === 'preview') {
      label.textContent = `历史预览 · 会话 #${options.sessionId.slice(0, 8)} (${options.userId !== undefined ? `userId=${options.userId}` : '默认空间'})`
    } else {
      label.textContent = `已恢复会话 #${options.sessionId.slice(0, 8)} · 上下文已加载，更早消息可按需加载`
    }

    const actions = document.createElement('div')
    actions.className = 'actions'

    if (options.nextCursor) {
      const olderBtn = document.createElement('button')
      olderBtn.className = 'btn-secondary btn-xs'
      olderBtn.textContent = options.loadingOlder ? '加载中...' : '加载更早轮次'
      olderBtn.disabled = Boolean(options.loadingOlder)
      olderBtn.onclick = () => { void loadOlderTurns(options.mode) }
      actions.appendChild(olderBtn)
    }

    if (options.mode === 'preview') {
      const resumeBtn = document.createElement('button')
      resumeBtn.className = 'btn-primary btn-xs'
      resumeBtn.textContent = '继续该会话'
      resumeBtn.disabled = switchingSession || running
      resumeBtn.onclick = () => { void resumeHistoricalSession(options.sessionId, options.userId) }
      actions.appendChild(resumeBtn)

      if (sessionReady && activeSessionId && isLiveAccountSelected()) {
        const backBtn = document.createElement('button')
        backBtn.className = 'btn-secondary btn-xs'
        backBtn.textContent = '回到当前会话'
        backBtn.onclick = () => { void returnToLiveSession() }
        actions.appendChild(backBtn)
      }
    }

    banner.append(label, actions)
    messagesEl.prepend(banner)
    return banner
  }

  async function loadOlderTurns(mode) {
    const target = mode === 'preview' ? previewState : liveHistoryState
    if (!target || !target.nextCursor || target.loadingOlder || !window.agentChat.getSessionMessages) return
    target.loadingOlder = true
    upsertHistoryBanner({ ...target, mode })
    try {
      const page = await window.agentChat.getSessionMessages({
        sessionId: target.sessionId,
        ...(target.userId !== undefined ? { userId: target.userId } : {}),
        before: target.nextCursor,
        limitTurns: PREVIEW_TURN_PAGE_SIZE,
      })
      if ((mode === 'preview' ? previewState : liveHistoryState) !== target) return
      target.nextCursor = page.nextCursor
      const prevHeight = messagesEl.scrollHeight
      const { fragment } = createTurnElements(page.turns)
      const bannerEl = messagesEl.querySelector('.preview-banner')
      if (bannerEl && bannerEl.nextSibling) {
        messagesEl.insertBefore(fragment, bannerEl.nextSibling)
      } else {
        messagesEl.appendChild(fragment)
      }
      messagesEl.scrollTop += Math.max(0, messagesEl.scrollHeight - prevHeight)
      setStatus(
        `${mode === 'preview' ? '历史预览' : '会话就绪'}: 已向前加载 ${page.turns.length} 轮对话`,
        mode === 'preview' ? 'idle' : 'ready',
      )
    } catch (err) {
      setStatus(`加载更早历史失败: ${err.message || err}`, 'error')
    } finally {
      target.loadingOlder = false
      if ((mode === 'preview' ? previewState : liveHistoryState) === target) {
        if (mode === 'preview' || target.nextCursor) {
          upsertHistoryBanner({ ...target, mode })
        } else {
          upsertHistoryBanner(null)
        }
      }
    }
  }

  function bufferSessionEvents() {
    bufferedEvents = []
    return bufferedEvents
  }

  function replaySessionEvents(events) {
    if (bufferedEvents !== events) return
    bufferedEvents = null
    for (const event of events.sort((a, b) => a.sequence - b.sequence)) applyLiveEvent(event)
  }

  function refreshAnnouncedSession() {
    if (switchingSession || !announcedSessionInstanceId) return
    const instanceId = announcedSessionInstanceId
    announcedSessionInstanceId = null
    if (instanceId !== activeSessionInstanceId) void returnToLiveSession(true)
  }

  function finishSessionSync(events) {
    replaySessionEvents(events)
    switchingSession = false
    updateControls()
    refreshAnnouncedSession()
  }

  function restoreLiveSession({ sessionState, history, streamingTimestamps, thinkingEnabled, inputCapabilities,
    attachmentDrafts, nextCursor, userId, initialSkills, scene }, events, keepPreview = false) {
    const instanceChanged = (sessionState?.sessionInstanceId ?? null) !== activeSessionInstanceId
    if (instanceChanged) {
      selectedAttachments = attachmentDrafts ?? []
      renderAttachmentDraft()
      window.appDiagram?.close()
    }
    activeThinkingEnabled = thinkingEnabled === true
    if (instanceChanged && sessionState) {
      thinkingCheckbox.checked = activeThinkingEnabled
      imageInputCheckbox.checked = inputCapabilities?.images === true
      nativePdfCheckbox.checked = inputCapabilities?.nativePdf === true
    }
    activeSessionId = sessionState?.sessionId ?? null
    activeSessionInstanceId = sessionState?.sessionInstanceId ?? null
    lastSequence = sessionState?.sequence ?? 0
    activeUserId = userId ?? null
    activeScene = scene ?? 'assistant'
    const run = sessionState?.activeRun
    sessionReady = sessionState?.lifecycle === 'ready'
    renderPermissionMode(sessionReady && isLiveAccountSelected() ? sessionState.permissionMode : undefined)
    // An admission rejected after a reload only settles the old document's send promise.
    running = Boolean(run?.userMessage)
    renderSkillCatalog(sessionState?.skills ?? initialSkills, instanceChanged)
    liveHistoryState = sessionState && nextCursor
      ? { sessionId: sessionState.sessionId, userId, nextCursor, loadingOlder: false }
      : null

    if (!keepPreview || !previewState) {
      previewState = null
      clearMessages()
      if (sessionState && !isLiveAccountSelected()) {
        showEmptyState('此用户暂无打开的会话', '可以新建会话，或从左侧选择历史。')
        replaySessionEvents(events)
        updateControls()
        return
      }
      for (const item of history) {
        if (item.toolActivity) renderToolActivity(item.toolActivity, item.runId)
        else if (item.diagram) appendDesignCard(messagesEl, item.id, item.diagram)
        else if (item.hostActions) appendHostActions(messagesEl, item.runId, item.hostActions)
        else if (item.resolvedQuestion) appendResolvedQuestionCard(messagesEl, item.resolvedQuestion)
        else if (item.role === 'thinking') {
          renderThinkingBlock(item.runId, item.id, item.text, item.status === 'completed', {
            timestamp: item.timestamp, finishedAt: item.thinkingFinishedAt,
          })
        }
        else {
          const node = appendMessage(item.id, item.role, item.text, item.timestamp, true)
          setMessageAttachments(node, item.attachments, item.runId)
        }
      }
      for (const runId of thinkingRuns.keys()) {
        if (runId !== run?.runId) finishThinkingRun(runId)
      }
      if (liveHistoryState) upsertHistoryBanner({ ...liveHistoryState, mode: 'live' })
      const lastResult = sessionState?.lastResult
      if (lastResult) renderInvokedSkills(lastResult.runId, lastResult.invokedSkills)
      if (run?.userMessage && !messageNodes.has(run.userMessage.messageId)) {
        const node = appendMessage(run.userMessage.messageId, 'user', run.userMessage.text)
        setMessageAttachments(node, run.userMessage.attachments, run.runId)
      }
      for (const message of run?.assistantMessages ?? []) {
        // The active-run snapshot can contain messages already completed in history.
        if (!messageNodes.has(message.messageId)) {
          appendMessage(message.messageId, 'assistant', message.text, streamingTimestamps?.[message.messageId])
        }
      }
      for (const tool of run?.activeTools ?? []) {
        const id = `tool-${JSON.stringify([run.runId, tool.toolUseId])}`
        if (!messageNodes.has(id)) {
          renderToolActivity({ id, toolName: tool.toolName, status: 'running', outputPreview: tool.progressPreview }, run.runId)
        }
      }
      for (const interaction of run?.pendingInteractions ?? []) appendInteractionCard(interaction)
      if (run) renderInvokedSkills(run.runId, run.invokedSkills)
      if (sessionState) {
        setStatus(
          statusHintText || `当前会话 #${activeSessionId.slice(0, 8)}${activeUserId !== null ? ` (${activeUserId})` : ''}`,
          running ? 'running' : sessionReady ? 'ready' : sessionState.lifecycle === 'unavailable' ? 'error' : 'idle',
        )
      }
    }
    replaySessionEvents(events)
    updateControls()
  }

  async function returnToLiveSession(keepPreview = false) {
    if (switchingSession) return
    switchingSession = true
    const events = bufferSessionEvents()
    updateControls()
    try {
      const boot = await window.agentChat.bootstrap()
      if (keepPreview && (!boot.sessionState || boot.sessionState.sessionInstanceId === activeSessionInstanceId)) return
      if (boot.sessionState?.sessionInstanceId !== activeSessionInstanceId) statusHintText = ''
      restoreLiveSession(boot, events, keepPreview)
      if (!previewState && isLiveAccountSelected()) {
        if (!boot.sessionState) {
          setStatus('当前无活跃会话', 'idle')
        } else if (!messagesEl.hasChildNodes()) {
          showEmptyState('当前会话就绪', '可直接输入消息开始与真实模型对话。')
        }
      }
      renderSidebarHistory()
    } catch (err) {
      setStatus(`返回当前会话失败: ${err.message || err}`, 'error')
    } finally {
      finishSessionSync(events)
    }
  }

  function messageTextNode(node) {
    return node?.querySelector('.msg-text') ?? node
  }

  function setMessageText(node, text, completed) {
    rawMessageText.set(node, text)
    const body = messageTextNode(node)
    body.classList.remove('markdown')
    if (completed && node.classList.contains('assistant')) {
      const template = document.createElement('template')
      const footnotePrefix = `markdown-footnote-${++markdownFootnoteSequence}-`
      try {
        template.innerHTML = micromark(text, {
          extensions: markdownExtensions,
          htmlExtensions: [gfmHtml({ clobberPrefix: footnotePrefix })],
        }).trimEnd()
        // Filter generated URLs while the template content is still inert.
        for (const image of template.content.querySelectorAll('img')) image.replaceWith(image.alt)
        for (const link of template.content.querySelectorAll('a[href]')) {
          const url = link.getAttribute('href')
          if (url.startsWith('#' + footnotePrefix)) {
            const target = template.content.getElementById(url.slice(1))
            if (target) {
              link.addEventListener('click', event => {
                event.preventDefault()
                if (target.tabIndex < 0) target.setAttribute('tabindex', '-1')
                target.focus({ preventScroll: true })
                target.scrollIntoView({ block: 'nearest' })
              })
              continue
            }
          }
          if (!/^https?:\/\//i.test(url)) link.removeAttribute('href')
        }
        body.replaceChildren(template.content)
        body.classList.add('markdown')
        return
      } catch {
        // A parsing failure still leaves the original message readable and copyable.
      }
    }
    body.textContent = text
  }

  function createMessageNode(role) {
    const node = document.createElement('div')
    node.className = `msg ${role}`
    if (role !== 'user' && role !== 'assistant') return node

    const body = document.createElement('div')
    body.className = 'msg-text'
    const footer = document.createElement('div')
    footer.className = 'msg-meta'
    const time = document.createElement('time')
    time.className = 'msg-time'
    time.hidden = true
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'msg-copy'
    const copyLabel = role === 'user' ? '复制问题' : '复制回答'
    copy.title = copyLabel
    copy.setAttribute('aria-label', copyLabel)
    let resetCopyFeedback
    copy.onclick = async () => {
      try {
        await window.agentChat.copyMessage(rawMessageText.get(node) ?? '')
        copy.dataset.state = 'copied'
        copy.title = '已复制'
      } catch {
        copy.dataset.state = 'error'
        copy.title = '复制失败'
      }
      clearTimeout(resetCopyFeedback)
      copy.setAttribute('aria-label', copy.title)
      resetCopyFeedback = setTimeout(() => {
        delete copy.dataset.state
        copy.title = copyLabel
        copy.setAttribute('aria-label', copyLabel)
      }, 1600)
    }
    footer.append(time, copy)
    node.append(body, footer)
    return node
  }

  const messageTimeFormat = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })

  function setMessageTime(node, timestamp) {
    const time = node.querySelector('.msg-time')
    if (!time || !Number.isFinite(timestamp)) return
    time.dateTime = new Date(timestamp).toISOString()
    time.textContent = messageTimeFormat.format(timestamp)
    time.hidden = false
  }

  function appendMessage(id, role, text, timestamp, completed = false) {
    removeEmptyState()
    let node = messageNodes.get(id)
    if (!node) {
      node = createMessageNode(role)
      messagesEl.appendChild(node)
      messageNodes.set(id, node)
    }
    setMessageText(node, text, completed)
    if (timestamp !== undefined) setMessageTime(node, timestamp)
    scrollToBottom()
    return node
  }

  function setMessageAttachments(node, attachments, runId) {
    if (!attachments?.length) return
    const list = document.createElement('div')
    list.className = 'attachment-list'
    list.dataset.attachmentRun = runId
    list.setAttribute('aria-label', '附件')
    for (const attachment of attachments) {
      const chip = document.createElement('span')
      chip.className = 'attachment-chip'
      chip.textContent = attachment.name
      if (attachment.available === false) chip.textContent += '（不可用）'
      list.append(chip)
    }
    node.querySelector('.attachment-list')?.remove()
    node.querySelector('.msg-text')?.after(list)
  }

  function getThinkingRun(runId) {
    let group = thinkingRuns.get(runId)
    if (!group) {
      removeEmptyState()
      const panel = document.createElement('details')
      panel.className = 'model-thinking'
      panel.dataset.thinkingStatus = 'streaming'
      const summary = document.createElement('summary')
      const title = document.createElement('span')
      title.textContent = '执行过程'
      const status = document.createElement('span')
      status.className = 'model-thinking-status'
      status.textContent = '进行中'
      const duration = document.createElement('time')
      duration.className = 'model-thinking-duration'
      duration.hidden = true
      const flow = document.createElement('div')
      flow.className = 'model-thinking-flow'
      summary.append(title, status, duration)
      panel.append(summary, flow)
      messagesEl.appendChild(panel)
      group = { panel, title, status, duration, flow, blocks: new Map() }
      thinkingRuns.set(runId, group)
    }
    return group
  }

  function syncThinkingDuration(group) {
    clearInterval(group.durationTimer)
    group.durationTimer = undefined
    const startedAt = group.blocks.values().next().value?.startedAt
    group.duration.hidden = startedAt === undefined
    if (startedAt === undefined) return

    // 以事件时间计算用时，刷新、窗口重载和工具续轮都不会重置计时。
    const update = () => {
      const seconds = Math.floor(Math.max(0, (group.finishedAt ?? Date.now()) - startedAt) / 1000)
      const minutes = Math.floor(seconds / 60)
      group.duration.dateTime = `PT${seconds}S`
      group.duration.textContent = minutes === 0
        ? `${seconds} 秒`
        : `${minutes} 分 ${String(seconds % 60).padStart(2, '0')} 秒`
    }
    update()
    if (group.finishedAt === undefined) group.durationTimer = setInterval(update, 1000)
  }

  function renderThinkingBlock(runId, blockId, text, completed, { append = false, timestamp, finishedAt } = {}) {
    const followMessages = isFollowingMessages()
    const isNewRun = !thinkingRuns.has(runId)
    const group = getThinkingRun(runId)
    let block = group.blocks.get(blockId)
    if (!block) {
      group.title.textContent = '模型思考'
      const node = document.createElement('p')
      node.className = 'model-thinking-text'
      const content = document.createTextNode('')
      node.append(content)
      group.flow.append(node)
      block = { node, content, completed, startedAt: timestamp }
      group.blocks.set(blockId, block)
      if (group.blocks.size === 1) {
        group.finishedAt = finishedAt
        syncThinkingDuration(group)
      }
    }
    // 思考块与工具步骤按首次出现顺序排列，后续事件只更新对应节点。
    block.completed = completed
    if (append) block.content.appendData(text)
    else block.content.data = text
    if (followMessages && (isNewRun || group.panel.open)) scrollToBottom()
  }

  function removeThinkingBlocks(runId, blockIds) {
    const group = thinkingRuns.get(runId)
    if (!group) return
    for (const id of blockIds) {
      group.blocks.get(id)?.node.remove()
      group.blocks.delete(id)
    }
    syncThinkingDuration(group)
    if (!group.flow.childElementCount) {
      group.panel.remove()
      thinkingRuns.delete(runId)
    } else if (group.blocks.size === 0) {
      group.title.textContent = '执行过程'
    }
  }

  function finishThinkingRun(runId, timestamp) {
    const group = thinkingRuns.get(runId)
    if (!group) return
    group.finishedAt ??= timestamp ?? Date.now()
    const unfinished = [...group.blocks].filter(([, block]) => !block.completed)
    removeThinkingBlocks(runId, unfinished.map(([id]) => id))
    if (!group.flow.childElementCount) return
    group.panel.dataset.thinkingStatus = 'completed'
    group.status.textContent = '已结束'
  }

  const toolTimeFormat = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
  })
  const toolStatusLabels = {
    running: '执行中', waiting_approval: '待审批', succeeded: '成功', failed: '失败',
    timed_out: '已超时', cancelled: '已取消', interrupted: '未收到结束事件',
  }
  const BASH_SILENCE_MS = 30_000

  function createToolStep() {
    const node = document.createElement('details')
    node.className = 'tool-step'
    const header = document.createElement('summary')
    header.className = 'tool-header'
    const name = document.createElement('strong')
    name.className = 'tool-name'
    const status = document.createElement('span')
    status.className = 'tool-status'
    const target = document.createElement('span')
    target.className = 'tool-target'
    const duration = document.createElement('span')
    duration.className = 'tool-duration'
    header.append(name, target, status, duration)

    const timings = document.createElement('div')
    timings.className = 'tool-timings'
    for (const [key, label] of [['start', '开始'], ['end', '结束']]) {
      const field = document.createElement('span')
      const value = document.createElement('time')
      value.className = `tool-${key}`
      field.append(`${label} `, value)
      timings.appendChild(field)
    }
    const summary = document.createElement('div')
    summary.className = 'tool-summary'
    const silence = document.createElement('div')
    silence.className = 'tool-silence'
    silence.setAttribute('role', 'status')
    silence.hidden = true
    const output = document.createElement('pre')
    output.className = 'tool-output'
    output.tabIndex = 0
    output.setAttribute('aria-label', '工具输出')
    const detail = document.createElement('div')
    detail.className = 'tool-details'
    detail.append(timings, summary, silence, output)
    node.append(header, detail)
    return node
  }

  function updateBashCardClock({ activity, node }, now) {
    const { startedAt, lastOutputAt } = activity
    const seconds = Math.floor(Math.max(0, now - startedAt) / 1000)
    const duration = node.querySelector('.tool-duration')
    duration.hidden = false
    duration.textContent = `${seconds} 秒`
    const silence = node.querySelector('.tool-silence')
    const message = now - (lastOutputAt ?? startedAt) < BASH_SILENCE_MS ? '' : lastOutputAt === undefined
      ? '命令仍在执行，暂未收到输出'
      : '命令仍在执行，最近 30 秒未收到新输出'
    if (silence.textContent !== message) silence.textContent = message
    silence.hidden = !message
  }

  function syncBashCardTicker() {
    if (runningBashCards.size === 0) {
      clearInterval(bashCardTicker)
      bashCardTicker = undefined
    } else if (bashCardTicker === undefined) {
      bashCardTicker = setInterval(() => {
        const now = Date.now()
        for (const card of runningBashCards.values()) updateBashCardClock(card, now)
      }, 1000)
    }
  }

  function renderToolActivity(activity, runId) {
    const { id, toolName, summary, startedAt, finishedAt, durationMs, outputPreview = '', status } = activity
    const followMessages = isFollowingMessages()
    removeEmptyState()
    let node = messageNodes.get(id)
    if (!node) {
      node = createToolStep()
      node.open = toolName === 'Bash' && status === 'running'
      const flow = activeThinkingEnabled && runId ? getThinkingRun(runId).flow : messagesEl
      flow.appendChild(node)
      messageNodes.set(id, node)
    }
    node.dataset.toolStatus = status
    node.querySelector('.tool-name').textContent = toolName
    node.querySelector('.tool-status').textContent = toolStatusLabels[status]
    const target = node.querySelector('.tool-target')
    target.textContent = /^(?:[A-Za-z]:)?[\\/]/.test(summary ?? '') && !summary.includes(' · ') ? basenameOf(summary) : (summary ?? '')
    target.hidden = !summary
    for (const [selector, timestamp] of [['.tool-start', startedAt], ['.tool-end', finishedAt]]) {
      const time = node.querySelector(selector)
      time.textContent = timestamp === undefined ? '—' : toolTimeFormat.format(timestamp)
      if (timestamp !== undefined) time.dateTime = new Date(timestamp).toISOString()
      else time.removeAttribute('datetime')
    }
    const duration = node.querySelector('.tool-duration')
    duration.hidden = durationMs === undefined
    duration.textContent = durationMs === undefined ? '' : durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(2)} 秒`

    const detail = node.querySelector('.tool-summary')
    detail.textContent = summary ?? ''
    detail.hidden = !summary
    const output = node.querySelector('.tool-output')
    if (output.textContent !== outputPreview) {
      const previousScrollTop = output.scrollTop
      const followOutput = output.hidden || output.scrollHeight - output.clientHeight - previousScrollTop < 8
      output.textContent = outputPreview
      output.hidden = !outputPreview
      output.scrollTop = followOutput ? output.scrollHeight : previousScrollTop
    } else {
      output.hidden = !outputPreview
    }
    if (toolName === 'Bash' && status === 'running' && Number.isFinite(startedAt)) {
      const card = { activity, node }
      runningBashCards.set(id, card)
      updateBashCardClock(card, Date.now())
    } else {
      runningBashCards.delete(id)
      node.querySelector('.tool-silence').hidden = true
    }
    syncBashCardTicker()
    if (followMessages) scrollToBottom()
  }

  /** 展示实际绑定的目标前后值。展开详情不提交回答。 */
  function renderGoalChangeDetails(options) {
    const details = document.createElement('details')
    details.className = 'goal-change-details'
    const summary = document.createElement('summary')
    summary.textContent = '查看目标变更详情'
    details.append(summary)
    for (const { label, changes } of options) {
      const title = document.createElement('strong')
      title.textContent = label
      const list = document.createElement('ul')
      for (const { before, after } of changes) {
        const item = document.createElement('li')
        for (const [stage, goal] of [['变更前', before], ['变更后', after]]) {
          const row = document.createElement('p')
          row.textContent = goal
            ? `${stage}｜${goal.condition}。${goal.acceptance}。依据：${goal.source}`
            : `${stage}｜${before ? '移除此目标' : '无此目标'}`
          item.append(row)
        }
        list.append(item)
      }
      details.append(title, list)
    }
    return details
  }

  function distinctOptionDescription(opt) {
    const desc = typeof opt?.description === 'string' ? opt.description.trim() : ''
    const lbl = typeof opt?.label === 'string' ? opt.label.trim() : ''
    return desc && desc !== lbl ? desc : ''
  }

  function parseMultiSelectAnswer(answerValue, options) {
    if (!answerValue) return { selected: [], custom: '' }
    const remaining = (Array.isArray(options) ? options : [])
      .map((o) => String(o?.label ?? '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
    let rest = answerValue.trim()
    const matched = []
    while (rest.length > 0 && remaining.length > 0) {
      const hitIdx = remaining.findIndex(
        (lbl) => rest === lbl || (rest.startsWith(lbl) && /^\s*,/.test(rest.slice(lbl.length))),
      )
      if (hitIdx < 0) break
      const [hit] = remaining.splice(hitIdx, 1)
      matched.push(hit)
      rest = rest.slice(hit.length).replace(/^\s*,\s*/, '').trim()
    }
    return { selected: matched, custom: rest }
  }

  function extractRemainingCustomText(answerValue, selectedList) {
    if (!answerValue || !Array.isArray(selectedList)) return ''
    const remaining = selectedList
      .map((lbl) => String(lbl ?? '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
    let rest = answerValue.trim()
    while (rest.length > 0 && remaining.length > 0) {
      const hitIdx = remaining.findIndex(
        (lbl) => rest === lbl || (rest.startsWith(lbl) && /^\s*,/.test(rest.slice(lbl.length))),
      )
      if (hitIdx < 0) break
      const [hit] = remaining.splice(hitIdx, 1)
      rest = rest.slice(hit.length).replace(/^\s*,\s*/, '').trim()
    }
    while (rest.length > 0 && remaining.length > 0) {
      const hitIdx = remaining.findIndex(
        (lbl) => rest === lbl || (rest.endsWith(lbl) && /,\s*$/.test(rest.slice(0, -lbl.length))),
      )
      if (hitIdx < 0) break
      const [hit] = remaining.splice(hitIdx, 1)
      rest = rest.slice(0, rest.length - hit.length).replace(/\s*,\s*$/, '').trim()
    }
    return rest
  }

  function resolveQuestionCard(card, interaction, submittedAnswers, selectedLabelsByKey = null, customAnswersByKey = null) {
    if (!card || card.dataset.resolvedInteractionId) return
    const idKey = String(interaction.interactionId)
    pendingQuestionRecords.delete(idKey)
    delete card.dataset.interactionId
    card.dataset.resolvedInteractionId = idKey
    card.classList.add('card-resolved')

    const questions = Array.isArray(interaction.questions) ? interaction.questions : []
    const fragment = document.createDocumentFragment()
    if (questions.length === 0) {
      const header = document.createElement('div')
      header.className = 'card-resolved-header'
      const title = document.createElement('strong')
      title.textContent = '已提交回答'
      const badge = document.createElement('span')
      badge.className = 'badge accent'
      badge.textContent = '已回答'
      header.append(title, badge)
      const ans = document.createElement('div')
      ans.className = 'question-option-desc'
      ans.textContent = submittedAnswers?.q_0 || '（空回答）'
      fragment.append(header, ans)
    } else {
      questions.forEach((q, idx) => {
        const qKey = q.id || `q_${idx}`
        const answerValue = String(submittedAnswers?.[qKey] ?? '').trim()
        const explicitSelected = Array.isArray(selectedLabelsByKey?.[qKey]) ? selectedLabelsByKey[qKey] : null
        const explicitCustom = typeof customAnswersByKey?.[qKey] === 'string' ? customAnswersByKey[qKey].trim() : null
        const parsedMulti = !explicitSelected && q.multiSelect
          ? parseMultiSelectAnswer(answerValue, q.options)
          : null
        const resolvedCustomText = explicitCustom !== null
          ? explicitCustom
          : explicitSelected
            ? extractRemainingCustomText(answerValue, explicitSelected)
            : parsedMulti
              ? parsedMulti.custom
              : ''
        const selectedLabels = new Set(
          explicitSelected
            ? explicitSelected
            : parsedMulti
              ? parsedMulti.selected
              : explicitCustom && explicitCustom === answerValue
                ? []
                : answerValue ? [answerValue] : [],
        )
        const qBlock = document.createElement('div')
        qBlock.style.display = 'flex'
        qBlock.style.flexDirection = 'column'
        qBlock.style.gap = '6px'

        const header = document.createElement('div')
        header.className = 'card-resolved-header'
        const title = document.createElement('strong')
        title.textContent = q.header ? `${q.header}: ${q.question}` : q.question
        header.appendChild(title)
        if (idx === 0) {
          const badge = document.createElement('span')
          badge.className = 'badge accent'
          badge.textContent = '已选择'
          header.appendChild(badge)
        }
        qBlock.appendChild(header)

        if (idx === 0 && interaction.goalChangeDetails?.length) {
          qBlock.append(renderGoalChangeDetails(interaction.goalChangeDetails))
        }

        const options = Array.isArray(q.options) ? q.options : []
        let matchedAnyOption = false
        if (options.length > 0) {
          const list = document.createElement('ul')
          list.className = 'resolved-options'
          for (const opt of options) {
            const isSelected = selectedLabels.has(opt.label)
            if (isSelected) matchedAnyOption = true
            const item = document.createElement('li')
            item.className = isSelected ? 'resolved-option-item is-selected' : 'resolved-option-item'
            const lbl = document.createElement('div')
            lbl.className = 'resolved-option-label'
            lbl.textContent = isSelected ? `✓ ${opt.label}` : opt.label
            item.appendChild(lbl)
            const desc = distinctOptionDescription(opt)
            if (desc) {
              const descEl = document.createElement('div')
              descEl.className = 'question-option-desc'
              descEl.textContent = desc
              item.appendChild(descEl)
            }
            list.appendChild(item)
          }
          const customToRender = resolvedCustomText || (answerValue && !matchedAnyOption ? answerValue : '')
          if (customToRender) {
            const customItem = document.createElement('li')
            customItem.className = 'resolved-option-item is-selected'
            const lbl = document.createElement('div')
            lbl.className = 'resolved-option-label'
            lbl.textContent = `✓ 自定义回答：${customToRender}`
            customItem.appendChild(lbl)
            list.appendChild(customItem)
          }
          qBlock.appendChild(list)
        } else {
          const customEl = document.createElement('div')
          customEl.className = 'resolved-option-item is-selected'
          customEl.textContent = answerValue ? `✓ ${answerValue}` : '（未填写）'
          qBlock.appendChild(customEl)
        }
        fragment.appendChild(qBlock)
      })
    }
    card.replaceChildren(fragment)
  }

  function appendResolvedQuestionCard(container, resolvedQuestion) {
    if (!resolvedQuestion || !resolvedQuestion.interactionId) return false
    const escapedId = CSS.escape(String(resolvedQuestion.interactionId))
    const selector = `[data-interaction-id="${escapedId}"], [data-resolved-interaction-id="${escapedId}"]`
    if (messagesEl.querySelector(selector)) return false
    if (container !== messagesEl && container.querySelector?.(selector)) return false
    const card = document.createElement('div')
    card.className = 'card'
    resolveQuestionCard(
      card,
      resolvedQuestion,
      resolvedQuestion.answers,
      resolvedQuestion.selectedLabels ?? null,
      resolvedQuestion.customAnswers ?? null,
    )
    container.appendChild(card)
    return true
  }

  function appendInteractionCard(interaction) {
    removeEmptyState()
    const escapedId = CSS.escape(String(interaction.interactionId))
    const existingCard = messagesEl.querySelector(
      `[data-interaction-id="${escapedId}"], [data-resolved-interaction-id="${escapedId}"]`,
    )
    if (existingCard) return

    const idKey = String(interaction.interactionId)
    if (interaction.kind !== 'approval') {
      pendingQuestionRecords.set(idKey, {
        interaction,
        submittedAnswers: null,
        selectedLabels: null,
        customAnswers: null,
      })
    }

    const card = document.createElement('div')
    card.className = 'card'
    card.dataset.interactionId = interaction.interactionId

    const finishRespond = async (payload, setDisabled, meta = null) => {
      setDisabled(true)
      const record = pendingQuestionRecords.get(idKey)
      if (record && payload.kind === 'question') {
        record.submittedAnswers = payload.answers
        record.selectedLabels = meta?.selectedLabels ?? null
        record.customAnswers = meta?.customAnswers ?? null
      }
      try {
        const receipt = await window.agentChat.respond(
          payload,
          payload.kind === 'question' && meta ? meta : undefined,
        )
        if (!card.isConnected) {
          pendingQuestionRecords.delete(idKey)
          return
        }
        if (payload.kind === 'question' && (!receipt || receipt.status === 'applied')) {
          resolveQuestionCard(card, interaction, payload.answers, meta?.selectedLabels ?? null, meta?.customAnswers ?? null)
        } else if (payload.kind === 'question' && receipt.status === 'duplicate') {
          // 首个在途/已生效提交已胜出，不能把后一次重复提交的本地选项写进卡片；若尚未由 interaction.resolved 转卡则同步主进程权威记录
          pendingQuestionRecords.delete(idKey)
          if (!card.dataset.resolvedInteractionId) {
            const latest = await window.agentChat.bootstrap()
            const committed = latest?.history?.find((item) => item.resolvedQuestion?.interactionId === idKey)?.resolvedQuestion
            if (committed && card.isConnected) {
              resolveQuestionCard(
                card,
                committed,
                committed.answers,
                committed.selectedLabels ?? null,
                committed.customAnswers ?? null,
              )
            }
          }
        } else {
          pendingQuestionRecords.delete(idKey)
          card.remove()
        }
        if (receipt && receipt.status !== 'applied' && receipt.status !== 'duplicate') {
          appendMessage(`int-${interaction.interactionId}`, 'system', `交互已结束 (${receipt.status})`)
        }
      } catch (err) {
        if (!card.isConnected) {
          pendingQuestionRecords.delete(idKey)
          return
        }
        if (record) {
          record.submittedAnswers = null
          record.selectedLabels = null
          record.customAnswers = null
        }
        setDisabled(false)
        appendMessage(`int-err-${Date.now()}`, 'system', `交互提交失败: ${err.message || err}`)
      }
    }

    if (interaction.kind === 'approval') {
      const title = document.createElement('strong')
      title.textContent = `需要审批工具：${interaction.toolName}`
      const pre = document.createElement('pre')
      pre.style.margin = '0'
      pre.style.whiteSpace = 'pre-wrap'
      pre.textContent = JSON.stringify(interaction.input, null, 2)

      const actions = document.createElement('div')
      actions.className = 'actions'
      const allowBtn = document.createElement('button')
      allowBtn.className = 'btn-primary btn-sm'
      allowBtn.textContent = '允许本次'
      const denyBtn = document.createElement('button')
      denyBtn.className = 'btn-danger btn-sm'
      denyBtn.textContent = '拒绝'

      const setDisabled = (disabled) => {
        allowBtn.disabled = disabled
        denyBtn.disabled = disabled
      }
      allowBtn.onclick = () =>
        finishRespond({ interactionId: interaction.interactionId, kind: 'approval', decision: 'allow' }, setDisabled)
      denyBtn.onclick = () =>
        finishRespond({ interactionId: interaction.interactionId, kind: 'approval', decision: 'deny' }, setDisabled)
      actions.append(allowBtn, denyBtn)
      card.append(title, pre, actions)
    } else {
      const questions = Array.isArray(interaction.questions) ? interaction.questions : []
      const answers = {}
      const selectedLabelsByKey = {}
      const customAnswersByKey = {}
      const inputs = []
      const allButtons = []

      const submitBtn = document.createElement('button')
      submitBtn.className = 'btn-primary btn-sm'
      submitBtn.textContent = '提交回答'

      const setAllDisabled = (disabled) => {
        submitBtn.disabled = disabled
        for (const btn of allButtons) btn.disabled = disabled
        for (const inp of inputs) inp.disabled = disabled
      }

      if (questions.length === 0) {
        const title = document.createElement('strong')
        title.textContent = '需要用户输入'
        const inputEl = document.createElement('input')
        inputEl.type = 'text'
        inputEl.placeholder = '输入回答...'
        inputs.push(inputEl)
        submitBtn.onclick = () =>
          finishRespond(
            { interactionId: interaction.interactionId, kind: 'question', answers: { q_0: inputEl.value } },
            setAllDisabled,
            {
              selectedLabels: {},
              customAnswers: inputEl.value.trim() ? { q_0: inputEl.value.trim() } : {},
            },
          )
        card.append(title, inputEl, submitBtn)
      } else {
        questions.forEach((q, idx) => {
          const qKey = q.id || `q_${idx}`
          const qBlock = document.createElement('div')
          qBlock.style.display = 'flex'
          qBlock.style.flexDirection = 'column'
          qBlock.style.gap = '6px'

          const title = document.createElement('strong')
          title.textContent = q.header ? `${q.header}: ${q.question}` : q.question
          qBlock.appendChild(title)
          if (idx === 0 && interaction.goalChangeDetails?.length) {
            qBlock.append(renderGoalChangeDetails(interaction.goalChangeDetails))
          }

          const selectedSet = new Set()
          selectedLabelsByKey[qKey] = []
          const optionBtns = []
          const customInput = document.createElement('input')
          customInput.type = 'text'
          customInput.placeholder =
            Array.isArray(q.options) && q.options.length > 0 ? '或输入自定义回答...' : '输入回答...'
          inputs.push(customInput)

          if (Array.isArray(q.options) && q.options.length > 0) {
            const hasDescriptions = q.options.some((opt) => Boolean(distinctOptionDescription(opt)))
            const actions = document.createElement('div')
            actions.className = hasDescriptions ? 'actions question-options-list' : 'actions'
            for (const opt of q.options) {
              const btn = document.createElement('button')
              btn.className = 'btn-secondary btn-sm'
              btn.textContent = opt.label
              const desc = distinctOptionDescription(opt)
              if (opt.description) btn.title = opt.description
              optionBtns.push(btn)
              allButtons.push(btn)
              btn.onclick = () => {
                if (questions.length === 1 && !q.multiSelect && !customInput.value.trim()) {
                  void finishRespond(
                    {
                      interactionId: interaction.interactionId,
                      kind: 'question',
                      answers: { [qKey]: opt.label },
                    },
                    setAllDisabled,
                    { selectedLabels: { [qKey]: [opt.label] }, customAnswers: {} },
                  )
                  return
                }
                if (q.multiSelect) {
                  if (selectedSet.has(opt.label)) selectedSet.delete(opt.label)
                  else selectedSet.add(opt.label)
                  btn.style.outline = selectedSet.has(opt.label) ? '2px solid var(--accent)' : ''
                  selectedLabelsByKey[qKey] = [...selectedSet]
                  const custom = customAnswersByKey[qKey] || ''
                  answers[qKey] = [...selectedSet, ...(custom ? [custom] : [])].join(', ')
                } else {
                  for (const b of optionBtns) b.style.outline = ''
                  btn.style.outline = '2px solid var(--accent)'
                  selectedLabelsByKey[qKey] = [opt.label]
                  delete customAnswersByKey[qKey]
                  answers[qKey] = opt.label
                }
              }
              if (hasDescriptions) {
                const row = document.createElement('div')
                row.className = 'question-option-row'
                row.appendChild(btn)
                if (desc) {
                  const descEl = document.createElement('span')
                  descEl.className = 'question-option-desc'
                  descEl.textContent = desc
                  row.appendChild(descEl)
                }
                actions.appendChild(row)
              } else {
                actions.appendChild(btn)
              }
            }
            qBlock.appendChild(actions)
          }

          customInput.addEventListener('input', () => {
            const custom = customInput.value.trim()
            if (q.multiSelect) {
              if (custom) customAnswersByKey[qKey] = custom
              else delete customAnswersByKey[qKey]
              const combined = [...selectedSet, ...(custom ? [custom] : [])].join(', ')
              if (combined) answers[qKey] = combined
              else delete answers[qKey]
            } else if (custom) {
              customAnswersByKey[qKey] = custom
              selectedLabelsByKey[qKey] = []
              answers[qKey] = custom
              for (const b of optionBtns) b.style.outline = ''
            } else {
              delete customAnswersByKey[qKey]
              if (!Array.isArray(q.options) || q.options.length === 0) {
                delete answers[qKey]
              }
            }
          })
          qBlock.appendChild(customInput)
          card.appendChild(qBlock)
        })

        submitBtn.onclick = () => {
          const payloadAnswers = { ...answers }
          for (const [idx, q] of questions.entries()) {
            const qKey = q.id || `q_${idx}`
            if (!payloadAnswers[qKey]) payloadAnswers[qKey] = ''
          }
          void finishRespond(
            {
              interactionId: interaction.interactionId,
              kind: 'question',
              answers: payloadAnswers,
            },
            setAllDisabled,
            { selectedLabels: { ...selectedLabelsByKey }, customAnswers: { ...customAnswersByKey } },
          )
        }
        card.appendChild(submitBtn)
      }
    }

    messagesEl.appendChild(card)
    scrollToBottom()
  }

  function renderHardwareSetup() {
    hardwareSetup.hidden = !hardwareImportMode
    const runtime = hardwareProject?.runtimeKind === 'container' ? 'Docker Run' : 'Compose 镜像开发模式'
    hardwareProjectInfo.textContent = hardwareProject
      ? [hardwareProject.name, hardwareProject.profile, hardwareProject.apiVersion, runtime, hardwareProject.image].filter(Boolean).join(' · ')
      : ''
    const containerLabel = hardwareImportMode ? dockerContainer?.slice(0, 12) : dockerContainer
    const locations = [
      containerLabel ? `Docker 容器 ${containerLabel}` : '',
      hardwareProject ? `Agent 初始目录 ${hardwareProject.workingDirectory}` : '',
    ].filter(Boolean)
    workspaceTarget.hidden = !locations.length
    workspaceTarget.textContent = locations.join(' · ')
    if (hardwareImportMode) {
      workspaceInput.value = hardwareProject?.workspaceRoot ?? ''
      dkInput.value = hardwareProject?.domainKnowledgeDir ?? ''
      skillsDirsInput.value = hardwareProject?.skillsDirs.join('\n') ?? ''
      scanSkillsBtn.disabled = !dockerContainer || !hardwareProject?.skillsDirs.length
      if (dockerContainer) {
        const labels = { passed: '通过', failed: '失败', 'pending-build': '待构建', 'not-run': '未执行' }
        const summary = hardwareChecks.map(check => [check.name, labels[check.status], check.status === 'failed' && check.detail].filter(Boolean).join(' '))
        hardwareSetupStatus.textContent = ['开发容器已就绪', ...summary].join(' · ')
        hardwareSetupStatus.title = hardwareChecks.map(check => [check.name, labels[check.status], check.detail].filter(Boolean).join(' · ')).join('\n')
      }
    }
    updateControls()
  }

  function hardwareErrorMessage(error) {
    return String(error?.message || error).replace(/^Error invoking remote method 'hardware:[^']+': (?:Error: )?/, '')
  }

  async function refreshHardwareDockerContexts() {
    if (loadingDockerContexts) return
    loadingDockerContexts = true
    hardwareDockerContextStatus.textContent = '正在读取 Docker context…'
    updateControls()
    try {
      const { names, current } = await window.agentChat.listHardwareDockerContexts()
      hardwareDockerContext = names.includes(hardwareDockerContext) ? hardwareDockerContext : current ?? ''
      hardwareDockerContextSelect.replaceChildren(new Option('请选择 Docker context', ''), ...names.map(name => new Option(name, name)))
      hardwareDockerContextSelect.value = hardwareDockerContext
      hardwareDockerContextStatus.textContent = names.length ? '' : '未找到 Docker context'
    } catch (error) {
      hardwareDockerContextStatus.textContent = `读取 Docker context 失败。 ${hardwareErrorMessage(error)}`
    } finally {
      loadingDockerContexts = false
      updateControls()
    }
  }

  refreshHardwareDockerContextsBtn.onclick = () => { void refreshHardwareDockerContexts() }
  hardwareDockerContextSelect.onchange = () => {
    hardwareDockerContext = hardwareDockerContextSelect.value
    if (hardwareProject && !dockerContainer) hardwareSetupStatus.textContent = '项目已导入。请准备 Docker。'
    updateControls()
  }

  async function setupHardware(message, action) {
    if (preparingHardware) return
    preparingHardware = true
    hardwareSetupStatus.textContent = message
    updateControls()
    try {
      await action()
    } catch (error) {
      hardwareSetupStatus.textContent = hardwareErrorMessage(error)
    } finally {
      preparingHardware = false
      renderHardwareSetup()
    }
  }

  function importHardware(message, select) {
    void setupHardware(message, async () => {
      const imported = await select()
      if (!imported) {
        hardwareSetupStatus.textContent = hardwareProject ? '项目已导入。请准备 Docker。' : ''
        return
      }
      hardwareProject = imported
      hardwareChecks = []
      previewOpSeq += 1
      previewState = null
      cachedHistoryItems = []
      cachedHistoryNextCursor = null
      showEmptyState('已导入项目', '可查看左侧历史，准备 Docker 后可继续对话。')
      renderSidebarHistory()
      hardwareSetupStatus.textContent = '项目已导入。请确认镜像后准备 Docker。'
      void refreshHistoryBar()
    })
  }
  importHardwareZipBtn.onclick = () => importHardware('正在选择并导入 ZIP…', window.agentChat.importHardwareZip)
  importHardwareDirectoryBtn.onclick = () => importHardware('正在选择并导入目录…', window.agentChat.importHardwareDirectory)

  prepareHardwareDockerBtn.onclick = () => {
    void setupHardware('正在启动容器并检查开发环境…', async () => {
      const ready = await window.agentChat.prepareHardwareDocker(hardwareDockerContext)
      dockerContainer = ready.containerId
      hardwareDockerContext = ready.context
      hardwareChecks = ready.checks ?? []
      setStatus('开发容器已就绪，可以启动会话。业务启动单独验证。', 'idle')
      void refreshHistoryBar()
    })
  }

  function updateControls() {
    const liveAccountSelected = isLiveAccountSelected()
    const sceneVisible = sessionReady && liveAccountSelected && !previewState
    const drawingActive = sceneVisible && activeScene === 'drawing'
    const developmentActive = sceneVisible && activeScene === 'hardware-skill-development'
    sendBtn.disabled = !sessionReady || !liveAccountSelected || switchingSession || running || Boolean(previewState)
    sendBtn.disabled ||= selectingAttachments
    attachBtn.disabled = sendBtn.disabled
    attachmentDraft.hidden = !selectedAttachments.length || !sceneVisible
    for (const button of attachmentDraft.querySelectorAll('button')) button.disabled = sendBtn.disabled
    drawingModeBadge.hidden = !drawingActive && !developmentActive
    drawingModeBadge.textContent = developmentActive ? '开发模组技能' : '应用绘图'
    skillControls.hidden = drawingActive || !sessionReady || !liveAccountSelected || !activeSkills || Boolean(previewState)
    skillSelect.disabled = drawingActive || sendBtn.disabled || skillSelect.options.length < 2
    skillArgsInput.disabled = skillSelect.disabled
    cancelBtn.disabled = !running
    if (newSessionBtn) newSessionBtn.disabled = switchingSession || running
    connectBtn.disabled = switchingSession || running || preparingHardware
    startFromSettingsBtn.disabled = connectBtn.disabled || (hardwareImportMode && !dockerContainer)
    const hardwareSetupDisabled = preparingHardware || Boolean(dockerContainer)
    importHardwareZipBtn.disabled = importHardwareDirectoryBtn.disabled = hardwareSetupDisabled
    hardwareDockerContextSelect.disabled = hardwareSetupDisabled || loadingDockerContexts
    refreshHardwareDockerContextsBtn.disabled = hardwareDockerContextSelect.disabled
    prepareHardwareDockerBtn.disabled = hardwareSetupDisabled || loadingDockerContexts || !hardwareProject || !hardwareDockerContext
    userSelect.disabled = addUserBtn.disabled = switchingSession || running
    removeUserBtn.disabled = userSelect.disabled || !currentUserId()
    addUserForm.querySelector('[type="submit"]').disabled = userSelect.disabled
    permissionModeInput.disabled = switchingSession
    thinkingCheckbox.disabled = switchingSession
    imageInputCheckbox.disabled = switchingSession
    nativePdfCheckbox.disabled = switchingSession
    sessionSceneInput.disabled = switchingSession || workspaceInput.readOnly
    workspaceField.hidden = sessionSceneInput.value === 'drawing'
  }

  sessionSceneInput.onchange = updateControls

  function applyLiveEvent(ev) {
    if (ev.sessionInstanceId !== activeSessionInstanceId) {
      if (ev.type === 'session.state' && ev.state === 'ready') {
        // A reload can see an empty snapshot while the previous document is opening a session.
        announcedSessionInstanceId = ev.sessionInstanceId
        refreshAnnouncedSession()
      }
      return
    }
    if (ev.sequence <= lastSequence) return
    lastSequence = ev.sequence
    if (!isLiveAccountSelected()) {
      if (ev.type === 'session.state') {
        sessionReady = ev.state === 'ready'
        if (!sessionReady) {
          running = false
          statusHintText = ''
          renderPermissionMode(undefined)
        }
        updateControls()
      } else if (ev.type === 'run.state') {
        running = true
        updateControls()
      } else if (ev.type === 'run.completed') {
        running = false
        updateControls()
      }
      return
    }
    if (!previewState) {
      for (const activity of ev.toolActivities ?? []) renderToolActivity(activity, ev.runId)
    }
    switch (ev.type) {
      case 'session.state':
        sessionReady = ev.state === 'ready'
        if (!sessionReady) {
          running = false
          statusHintText = ''
          renderPermissionMode(undefined)
        }
        if (!previewState) {
          if (ev.state === 'ready' && statusHintText) {
            setStatus(statusHintText, 'ready')
          } else {
            setStatus(
              `会话 ${ev.state} · #${ev.sessionId.slice(0, 8)}`,
              ev.state === 'ready' ? 'ready' : ev.state === 'unavailable' ? 'error' : 'idle',
            )
          }
        }
        updateControls()
        break
      case 'run.state':
        running = true
        statusHintText = ''
        if (!previewState) {
          if (ev.status === 'started' && ev.userMessage) {
            const node = appendMessage(ev.userMessage.messageId, 'user', ev.userMessage.text, ev.timestamp)
            setMessageAttachments(node, ev.userMessage.attachments, ev.runId)
          }
          setStatus(`正在回复 (${ev.status}) · run #${ev.runId.slice(0, 8)}`, 'running')
        }
        updateControls()
        break
      case 'message.delta': {
        if (previewState) break
        const node = messageNodes.get(ev.messageId)
        const existing = rawMessageText.get(node) ?? ''
        appendMessage(ev.messageId, 'assistant', existing + ev.delta, node ? undefined : ev.timestamp)
        break
      }
      case 'message.completed':
        if (previewState) break
        appendMessage(ev.messageId, 'assistant', ev.text, ev.timestamp, true)
        break
      case 'thinking.delta':
        if (!previewState && ev.delta) renderThinkingBlock(ev.runId, ev.blockId, ev.delta, false, { append: true, timestamp: ev.timestamp })
        break
      case 'thinking.completed':
        if (!previewState) renderThinkingBlock(ev.runId, ev.blockId, ev.text, true, { timestamp: ev.timestamp })
        break
      case 'thinking.discarded':
        if (!previewState) removeThinkingBlocks(ev.runId, ev.blockIds)
        break
      case 'message.discarded':
        if (previewState) break
        for (const id of ev.messageIds) {
          const node = messageNodes.get(id)
          if (node) {
            node.remove()
            messageNodes.delete(id)
          }
        }
        break
      case 'context.domain_knowledge':
        if (previewState) break
        appendMessage(
          `dk-${ev.runId}`,
          'system',
          `领域知识  ${ev.knowledge.status} · ${ev.knowledge.totalMarkdownFiles} 个文件`,
        )
        break
      case 'context.skills':
        renderSkillCatalog(ev.skills)
        updateControls()
        break
      case 'interaction.requested':
        if (previewState) break
        appendInteractionCard(ev.interaction)
        break
      case 'interaction.resolved': {
        if (previewState) break
        const idKey = String(ev.interactionId)
        const card = messagesEl.querySelector(
          `[data-interaction-id="${CSS.escape(idKey)}"]`,
        )
        const record = pendingQuestionRecords.get(idKey)
        if ((!ev.resolution || ev.resolution === 'responded') && ev.resolvedQuestion) {
          if (card) {
            resolveQuestionCard(
              card,
              ev.resolvedQuestion,
              ev.resolvedQuestion.answers,
              ev.resolvedQuestion.selectedLabels ?? null,
              ev.resolvedQuestion.customAnswers ?? null,
            )
          } else if (appendResolvedQuestionCard(messagesEl, ev.resolvedQuestion)) {
            scrollToBottom()
          }
        } else if (card && record?.submittedAnswers && (!ev.resolution || ev.resolution === 'responded')) {
          resolveQuestionCard(card, record.interaction, record.submittedAnswers, record.selectedLabels, record.customAnswers)
        } else {
          pendingQuestionRecords.delete(idKey)
          if (card) card.remove()
        }
        break
      }
      case 'usage.updated':
        usageEl.textContent = `Tokens: ${ev.inputTokens} in / ${ev.outputTokens} out (${ev.estimatedContextTokens}/${ev.maxContextTokens})`
        break
      case 'run.completed':
        running = false
        statusHintText = ''
        if (!previewState) {
          finishThinkingRun(ev.runId, ev.timestamp)
          setStatus(
            `当前会话 #${activeSessionId ? activeSessionId.slice(0, 8) : ''}${activeUserId !== null ? ` (${activeUserId})` : ''} · 上轮: ${ev.result.status}`,
            ev.result.status === 'completed' ? 'ready' : 'error',
          )
          if (ev.result.status !== 'completed') {
            const attachmentList = messagesEl.querySelector(`[data-attachment-run="${CSS.escape(ev.runId)}"]`)
            for (const chip of attachmentList?.children ?? []) chip.textContent += '（不可用）'
            appendMessage(
              `status-${ev.runId}`,
              'system',
              ev.executionBudgetMessage
                ?? `执行未完成 (${ev.result.status}): ${ev.result.error?.code ?? ''} ${ev.result.error?.message ?? ''}`,
            )
          } else if (isHostActionData(ev.result.data)) {
            if (appendHostActions(messagesEl, ev.runId, ev.hostActions)) scrollToBottom()
          } else if (ev.diagram) {
            if (ev.savedProject) appendDesignCard(messagesEl, 'design-workspace', ev.diagram)
            if (appendDesignCard(messagesEl, `design-${ev.runId}`, ev.diagram)) scrollToBottom()
          } else if (ev.diagramError) {
            appendMessage(`design-error-${ev.runId}`, 'system', ev.diagramError)
          } else if (ev.result.data !== undefined || ev.result.files.length > 0) {
            appendMessage(
              `res-${ev.runId}`,
              'system',
              `结构化成果: ${JSON.stringify({ data: ev.result.data, files: ev.result.files, referenceFiles: ev.result.referenceFiles })}`,
            )
          }
          renderInvokedSkills(ev.runId, ev.result.invokedSkills)
        }
        updateControls()
        void refreshHistoryBar()
        break
    }
  }

  window.agentChat.onEvent((ev) => {
    if (bufferedEvents) bufferedEvents.push(ev)
    else applyLiveEvent(ev)
  })
  window.agentChat.onStartupProgress((event) => {
    if (event.requestId !== startupRequestId) return
    if (event.status === 'slow') startupIsSlow = true
    if (!startupIsSlow || event.status === 'completed') return
    const message = {
      spawn: '正在启动 Runtime…',
      initialize: '正在等待 Runtime 握手…',
      thread_start: '正在创建会话…',
      restore: '正在读取存档并恢复会话…',
      ready: '正在完成会话切换…',
    }[event.phase]
    if (!message) return
    setSettingsFeedback(message)
    setStatus(message, 'idle')
  })

  toggleCfgBtn.onclick = () => setDrawerOpen(true)
  closeCfgBtn.onclick = () => setDrawerOpen(false)
  permissionModeInput.addEventListener('change', updatePermissionModeWarning)
  settingsDrawer.addEventListener('close', () => {
    toggleCfgBtn.setAttribute('aria-expanded', String(settingsDrawer.open))
  })
  settingsDrawer.addEventListener('click', (event) => {
    if (event.target !== settingsDrawer) return
    const bounds = settingsDrawer.getBoundingClientRect()
    if (event.clientX < bounds.left || event.clientX >= bounds.right) setDrawerOpen(false)
  })

  demoSkillsBtn.onclick = () => {
    skillsDirsInput.value = demoSkillsDir
    skillsDirsInput.dispatchEvent(new Event('input'))
  }
  skillsDirsInput.addEventListener('input', () => { skillsScanStatus.textContent = '' })
  scanSkillsBtn.onclick = async () => {
    const draft = skillsDirsInput.value
    const directories = getSkillsDirs()
    if (!directories.length) {
      skillsScanStatus.textContent = '请填写技能目录'
      return
    }
    scanSkillsBtn.disabled = true
    skillsScanStatus.textContent = '正在扫描…'
    try {
      const status = await window.agentChat.listSkills(directories)
      if (skillsDirsInput.value !== draft) return
      const names = status.skills.slice(0, 12).map(skill => skill.name).join('、')
      const warnings = status.warnings.slice(0, 3).map(warning => warning.message)
      skillsScanStatus.textContent = [
        skillCatalogMessage(status) + (names ? ` · ${names}${status.skills.length > 12 ? '…' : ''}` : ''),
        ...warnings,
      ].join('\n')
    } catch (err) {
      if (skillsDirsInput.value === draft) skillsScanStatus.textContent = `扫描失败：${err.message || err}`
    } finally {
      scanSkillsBtn.disabled = false
    }
  }
  skillSelect.addEventListener('change', () => {
    skillArgsInput.value = ''
    updateSkillSelection()
  })

  saveCfgBtn.onclick = async () => {
    saveCfgBtn.disabled = true
    setSettingsFeedback('正在保存配置…')
    try {
      const saved = await window.agentChat.saveSettings({
        baseUrl: baseUrlInput.value,
        model: modelInput.value,
        maxContextTokens: getMaxContextTokens(),
        apiKey: apiKeyInput.value,
        workspaceRoot: workspaceInput.value,
        domainKnowledgeDir: dkInput.value,
        skillsDirs: getSkillsDirs(),
      })
      if (saved.hasSavedApiKey) {
        apiKeyInput.value = ''
        apiKeyInput.placeholder = `已保存 (${saved.apiKeyMask})，留空即沿用`
      }
      const message = '配置已保存，下次启动会话时生效'
      setSettingsFeedback(message)
      setStatus(message, sessionReady ? 'ready' : 'idle')
    } catch (err) {
      const message = `保存失败: ${err.message || err}`
      setSettingsFeedback(message, true)
      setStatus(message, 'error')
    } finally {
      saveCfgBtn.disabled = false
    }
  }

  async function configureLiveSession(sessionId, userId) {
    if (switchingSession || running || preparingHardware) return
    if (hardwareImportMode && !dockerContainer) {
      setDrawerOpen(true)
      setStatus(hardwareProject ? '请先准备 Docker 再继续对话' : '请先导入项目并准备 Docker', 'idle')
      return
    }
    const resuming = sessionId !== undefined
    const persistence = resuming ? 'resume_only' : ephemeralCheckbox?.checked ? 'disabled' : 'create_or_resume'
    const permissionMode = permissionModeInput.value
    switchingSession = true
    startupRequestId = crypto.randomUUID()
    startupIsSlow = false
    const events = bufferSessionEvents()
    updateControls()
    statusHintText = ''
    const message = resuming ? '正在恢复会话…' : '正在启动新会话…'
    setSettingsFeedback(message)
    setStatus(message, 'idle')
    try {
      const view = await window.agentChat.configure({
        baseUrl: baseUrlInput.value,
        model: modelInput.value,
        maxContextTokens: getMaxContextTokens(),
        apiKey: apiKeyInput.value,
        workspaceRoot: workspaceInput.value,
        domainKnowledgeDir: dkInput.value,
        skillsDirs: getSkillsDirs(),
        scene: resuming ? undefined : sessionSceneInput.value,
        sessionId,
        userId,
        permissionMode,
        thinking: thinkingCheckbox.checked,
        inputCapabilities: { images: imageInputCheckbox.checked, nativePdf: nativePdfCheckbox.checked },
        persistence,
        startupRequestId,
      })
      if (view.savedApiKeyMask) {
        apiKeyInput.value = ''
        apiKeyInput.placeholder = '已保存 (' + view.savedApiKeyMask + ')，留空即沿用'
      }
      if (view.scene === 'drawing') sessionSceneInput.value = view.scene
      const state = view.sessionState
      const shortId = state.sessionId.slice(0, 8)
      const account = userId ?? '默认空间'
      statusHintText = resuming
        ? '已恢复会话 #' + shortId + ' (' + account + ') · 上下文 ' + state.persistence.restoredMessageCount + ' 条'
        : '当前会话 #' + shortId + ' (' + account + ')' + (persistence === 'disabled' ? ' · 临时' : '')
      if (permissionMode === 'bypassPermissions' && state.permissionMode === 'default') {
        statusHintText += ' · Runtime 已降级为按需审批'
      }
      permissionModeInput.value = 'default'
      updatePermissionModeWarning()
      restoreLiveSession(view, events)
      setSettingsFeedback('')
      setDrawerOpen(false)
      if (!messagesEl.hasChildNodes()) {
        showEmptyState(
          resuming ? '已恢复会话 #' + shortId : '新会话就绪 (#' + shortId + ')',
          resuming ? '暂无历史消息，可直接在下方继续对话。'
            : persistence === 'disabled' ? '本次为临时会话，可直接在下方输入消息。'
              : '账户空间：' + account + ' · 对话将自动持久化到历史列表。',
        )
      }
      if (!resuming && hardwareProject?.exampleTask && !promptInput.value.trim()) {
        promptInput.value = hardwareProject.exampleTask
      }
      void refreshHistoryBar()
      promptInput.focus()
    } catch (err) {
      try {
        const view = await window.agentChat.bootstrap()
        restoreLiveSession(view, events, true)
      } catch {
        replaySessionEvents(events)
      }
      setDrawerOpen(true)
      const message = (resuming ? '恢复历史失败: ' : '启动失败: ') + (err.message || err)
      setSettingsFeedback(message, true)
      setStatus(message, 'error')
      renderSidebarHistory()
    } finally {
      startupRequestId = null
      startupIsSlow = false
      finishSessionSync(events)
    }
  }

  function startNewSession() {
    return configureLiveSession(undefined, currentUserId())
  }

  connectBtn.onclick = startFromSettingsBtn.onclick = () => { void startNewSession() }
  if (newSessionBtn) {
    newSessionBtn.onclick = () => { void startNewSession() }
  }

  function renderSidebarHistory() {
    if (!historyBar) return
    const scopeUserId = currentUserId()
    if (historyHeading) {
      const countText =
        cachedHistoryItems.length > 0
          ? ` (${cachedHistoryItems.length}${cachedHistoryNextCursor ? '+' : ''})`
          : ''
      historyHeading.textContent = `历史会话${countText}`
    }

    if (cachedHistoryItems.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'history-empty'
      empty.textContent =
        hardwareImportMode && !hardwareProject
          ? '请导入项目查看该项目的历史会话。'
          : scopeUserId !== undefined
          ? `账户「${scopeUserId}」暂无历史会话\n发送一条新对话后会自动出现在这里。`
          : '默认空间暂无历史会话\n点击「+ 新建会话」并发起首轮对话。'
      historyBar.replaceChildren(empty)
      return
    }

    const fragment = document.createDocumentFragment()
    for (const s of cachedHistoryItems) {
      const isCurrentActive = s.sessionId === activeSessionId && (scopeUserId ?? null) === activeUserId
      const isPreviewing =
        Boolean(previewState) &&
        previewState.sessionId === s.sessionId &&
        (previewState.userId ?? undefined) === scopeUserId

      const card = document.createElement('div')
      card.className = `session-card${isCurrentActive ? ' is-active' : ''}${isPreviewing ? ' is-previewing' : ''}`
      card.title = `点击预览历史消息\nSession ID: ${s.sessionId}\n工作区: ${s.workspaceRoot}\n更新时间: ${new Date(s.updatedAt).toLocaleString()}`
      card.onclick = () => {
        if (!switchingSession && !running) {
          void previewHistoricalSession(s.sessionId, scopeUserId)
        }
      }

      const top = document.createElement('div')
      top.className = 'session-card-top'

      const title = document.createElement('span')
      title.className = 'session-card-title'
      title.textContent = `会话 #${s.sessionId.slice(0, 8)}`
      top.appendChild(title)

      if (isCurrentActive) {
        const tag = document.createElement('span')
        tag.className = 'badge ok'
        tag.textContent = '当前对话'
        top.appendChild(tag)
      } else if (isPreviewing) {
        const tag = document.createElement('span')
        tag.className = 'badge accent'
        tag.textContent = '预览中'
        top.appendChild(tag)
      }

      const meta = document.createElement('div')
      meta.className = 'session-card-meta'
      meta.textContent = `${formatTimestamp(s.updatedAt)} · ${basenameOf(s.workspaceRoot)}`

      const actions = document.createElement('div')
      actions.className = 'session-card-actions'

      const resumeBtn = document.createElement('button')
      resumeBtn.className = 'btn-outline btn-xs'
      resumeBtn.textContent = isCurrentActive ? '已在当前' : '继续对话'
      resumeBtn.disabled = switchingSession || running || isCurrentActive
      resumeBtn.onclick = (e) => {
        e.stopPropagation()
        void resumeHistoricalSession(s.sessionId, scopeUserId)
      }

      const delBtn = document.createElement('button')
      delBtn.className = 'btn-danger-ghost btn-xs'
      delBtn.textContent = '删除'
      const needsDocker = hardwareImportMode && !dockerContainer
      delBtn.title = needsDocker ? '请先准备 Docker 再删除历史会话'
        : isCurrentActive ? '当前活跃会话不可直接删除' : `删除历史会话 ${s.sessionId}`
      delBtn.disabled = needsDocker || switchingSession || isCurrentActive
      delBtn.onclick = async (e) => {
        e.stopPropagation()
        delBtn.disabled = true
        try {
          const deleted = await window.agentChat.deletePersistedSession({
            sessionId: s.sessionId,
            ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
          })
          if (
            deleted &&
            previewState &&
            previewState.sessionId === s.sessionId &&
            (previewState.userId ?? null) === (scopeUserId ?? null)
          ) {
            previewState = null
            showEmptyState('已删除该历史会话', '可继续选择其他历史，或点击「+ 新建会话」。')
            updateControls()
          }
          setStatus(
            deleted ? `已删除会话 #${s.sessionId.slice(0, 8)}` : `未找到待删除会话 #${s.sessionId.slice(0, 8)}`,
            sessionReady ? 'ready' : 'idle',
          )
          await refreshHistoryBar()
        } catch (err) {
          setStatus(`删除失败: ${err.message || err}`, 'error')
          delBtn.disabled = switchingSession || (s.sessionId === activeSessionId && (scopeUserId ?? null) === activeUserId)
        }
      }

      actions.append(resumeBtn, delBtn)
      card.append(top, meta, actions)
      fragment.appendChild(card)
    }

    if (cachedHistoryNextCursor) {
      const moreBtn = document.createElement('button')
      moreBtn.className = 'btn-secondary btn-block btn-sm'
      moreBtn.textContent = '加载更多历史'
      moreBtn.onclick = () => { void refreshHistoryBar(cachedHistoryNextCursor, true) }
      fragment.appendChild(moreBtn)
    }

    historyBar.replaceChildren(fragment)
  }

  async function refreshHistoryBar(cursor, append = false) {
    if (!historyBar || !window.agentChat.listSessions) return
    const listOp = ++historyListOpSeq
    const scopeUserId = currentUserId()
    try {
      const { sessions, nextCursor } = await window.agentChat.listSessions({
        limit: HISTORY_LIST_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
        ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
      })
      if (listOp !== historyListOpSeq) return
      if (append) {
        const seen = new Set(cachedHistoryItems.map((item) => item.sessionId))
        for (const s of sessions) {
          if (!seen.has(s.sessionId)) cachedHistoryItems.push(s)
        }
      } else {
        cachedHistoryItems = sessions
      }
      cachedHistoryNextCursor = nextCursor
      renderSidebarHistory()
    } catch (err) {
      if (listOp !== historyListOpSeq) return
      const errBox = document.createElement('div')
      errBox.className = 'history-empty'
      errBox.style.color = 'var(--danger)'
      errBox.textContent = `历史读取失败: ${err.message || err}`
      historyBar.replaceChildren(errBox)
    }
  }

  async function previewHistoricalSession(sessionId, scopeUserId = currentUserId()) {
    if (running || switchingSession) {
      setStatus('当前会话正在运行中，请等待回复完成后再预览其他历史', 'running')
      return
    }
    if (!window.agentChat.getSessionMessages) return
    const instanceId = activeSessionInstanceId
    const previewOp = ++previewOpSeq
    try {
      const page = await window.agentChat.getSessionMessages({
        sessionId,
        ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
        limitTurns: PREVIEW_TURN_PAGE_SIZE,
      })
      if (previewOp !== previewOpSeq || switchingSession || running || instanceId !== activeSessionInstanceId) return
      clearMessages()
      previewState = {
        sessionId,
        userId: scopeUserId,
        nextCursor: page.nextCursor,
        loadingOlder: false,
      }
      upsertHistoryBanner({ ...previewState, mode: 'preview' })
      if (page.turns.length > 0) {
        renderPersistedTurns(page.turns)
      } else {
        appendMessage(`empty-preview-${sessionId}`, 'system', '该会话暂无已持久化的消息轮次')
      }
      setStatus(
        `正在预览历史 #${sessionId.slice(0, 8)} (本页 ${page.turns.length} 轮${page.nextCursor ? '，可点击加载更早轮次' : ''})`,
        'idle',
      )
      updateControls()
      renderSidebarHistory()
    } catch (err) {
      if (previewOp === previewOpSeq) setStatus(`读取历史消息失败: ${err.message || err}`, 'error')
    }
  }

  function resumeHistoricalSession(sessionId, scopeUserId = currentUserId()) {
    return configureLiveSession(sessionId, scopeUserId)
  }

  if (historyBtn) {
    historyBtn.onclick = () => { void refreshHistoryBar() }
  }
  function selectAccount() {
    window.appDiagram?.close()
    accountDrafts.set(draftAccount, promptInput.value)
    draftAccount = userSelect.value
    promptInput.value = accountDrafts.get(draftAccount) ?? ''
    previewOpSeq += 1
    previewState = null
    liveHistoryState = null
    cachedHistoryItems = []
    cachedHistoryNextCursor = null
    statusHintText = ''
    usageEl.textContent = 'Tokens: 0 in / 0 out'
    renderPermissionMode(undefined)
    clearMessages()
    showEmptyState('此用户暂无打开的会话', '可以新建会话，或从左侧选择历史。')
    setStatus(`当前用户: ${currentUserId() ?? 'default'}`)
    try {
      localStorage.setItem(accountStorageKey, JSON.stringify({ users: [...userIds], selected: userSelect.value }))
    } catch {
      setStatus('当前用户已切换，但用户列表无法保存到本机', 'error')
    }
    renderSidebarHistory()
    updateControls()
    void refreshHistoryBar()
    if (activeSessionId && isLiveAccountSelected()) void returnToLiveSession()
  }

  userSelect.addEventListener('change', selectAccount)
  addUserBtn.onclick = () => {
    addUserForm.hidden = false
    newUserIdInput.setCustomValidity('')
    newUserIdInput.focus()
  }
  document.getElementById('cancelAddUserBtn').onclick = () => {
    addUserForm.hidden = true
    newUserIdInput.value = ''
    addUserBtn.focus()
  }
  newUserIdInput.oninput = () => newUserIdInput.setCustomValidity('')
  addUserForm.onsubmit = async (event) => {
    event.preventDefault()
    const id = newUserIdInput.value.trim()
    const previousAccount = userSelect.value
    if (userSelect.disabled) return
    if (!id || id === 'default' || userIds.has(id)) {
      newUserIdInput.setCustomValidity('请输入新的 User ID，default 为保留名称')
      newUserIdInput.reportValidity()
      return
    }
    try {
      // Reuse the host's userId validation before adding a history scope.
      await window.agentChat.listSessions({ userId: id, limit: 1 })
      if (userSelect.disabled || userSelect.value !== previousAccount || addUserForm.hidden ||
          newUserIdInput.value.trim() !== id || userIds.has(id)) return
      userIds.add(id)
      userSelect.add(new Option(id, id))
      userSelect.value = id
      newUserIdInput.value = ''
      addUserForm.hidden = true
      selectAccount()
      userSelect.focus()
    } catch (err) {
      if (!addUserForm.hidden && newUserIdInput.value.trim() === id) {
        newUserIdInput.setCustomValidity(err.message || String(err))
        newUserIdInput.reportValidity()
      }
    }
  }
  removeUserBtn.onclick = () => {
    const id = currentUserId()
    if (!id || userSelect.disabled) return
    userIds.delete(id)
    userSelect.remove(userSelect.selectedIndex)
    userSelect.value = ''
    selectAccount()
    accountDrafts.delete(id)
    userSelect.focus()
  }

  async function doSend() {
    const text = promptInput.value.trim()
    if (!text || sendBtn.disabled) return
    const instanceId = activeSessionInstanceId
    const skill = activeScene !== 'drawing' && skillSelect.value
      ? { name: skillSelect.value, args: skillArgsInput.value || undefined } : undefined
    promptInput.value = ''
    running = true
    updateControls()
    try {
      const attachmentIds = selectedAttachments.map(attachment => attachment.id)
      await window.agentChat.send({ text, skill }, attachmentIds.length ? attachmentIds : undefined)
      if (instanceId === activeSessionInstanceId && attachmentIds.length) {
        const sent = new Set(attachmentIds)
        selectedAttachments = selectedAttachments.filter(attachment => !sent.has(attachment.id))
        renderAttachmentDraft()
        updateControls()
      }
      if (skill && instanceId === activeSessionInstanceId) {
        skillSelect.value = ''
        updateSkillSelection()
      }
    } catch (err) {
      if (instanceId !== activeSessionInstanceId) return
      running = false
      if (!promptInput.value) promptInput.value = text
      appendMessage(`send-err-${Date.now()}`, 'system', `发送失败: ${err.message || err}`)
      updateControls()
    }
  }

  function renderAttachmentDraft() {
    attachmentDraft.replaceChildren(...selectedAttachments.map(attachment => {
      const chip = document.createElement('span')
      chip.className = 'attachment-chip'
      const name = document.createElement('span')
      name.textContent = attachment.name
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'btn-ghost btn-sm'
      remove.textContent = '移除'
      remove.setAttribute('aria-label', '移除 ' + attachment.name)
      remove.onclick = async () => {
        const instanceId = activeSessionInstanceId
        try {
          await window.agentChat.removeAttachment(attachment.id)
          if (instanceId !== activeSessionInstanceId) return
          selectedAttachments = selectedAttachments.filter(item => item.id !== attachment.id)
          renderAttachmentDraft()
          updateControls()
        } catch (error) {
          if (instanceId === activeSessionInstanceId) setStatus(error.message || '移除附件失败', 'error')
        }
      }
      chip.append(name, remove)
      return chip
    }))
  }

  attachBtn.onclick = async () => {
    const instanceId = activeSessionInstanceId
    selectingAttachments = true
    updateControls()
    try {
      const attachments = await window.agentChat.selectAttachments(instanceId)
      if (instanceId === activeSessionInstanceId && attachments.length) {
        selectedAttachments = [...selectedAttachments, ...attachments]
        renderAttachmentDraft()
      }
    } catch (error) {
      if (instanceId === activeSessionInstanceId) setStatus(error.message || '选择附件失败', 'error')
    } finally {
      selectingAttachments = false
      updateControls()
    }
  }
  sendBtn.onclick = doSend
  cancelBtn.onclick = async () => {
    try {
      const res = await window.agentChat.cancel()
      if (!res.confirmed) {
        appendMessage(`cancel-${Date.now()}`, 'system', '取消请求已发出，正在等待终止...')
      }
    } catch (err) {
      appendMessage(`cancel-err-${Date.now()}`, 'system', `停止失败: ${err.message || err}`)
    }
  }
  promptInput.addEventListener('compositionstart', () => {
    composingPrompt = true
    lastCompositionEndAt = 0
  })
  promptInput.addEventListener('compositionend', () => {
    composingPrompt = false
    lastCompositionEndAt = performance.now()
  })
  promptInput.addEventListener('blur', () => {
    composingPrompt = false
    lastCompositionEndAt = 0
  })
  promptInput.addEventListener('keydown', (e) => {
    if (composingPrompt || e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) {
      // macOS Chromium/Electron may fire compositionend right before the confirming Enter keydown (keyCode 13).
      if (lastCompositionEndAt > 0 && performance.now() - lastCompositionEndAt < IME_CONFIRM_GRACE_MS) {
        lastCompositionEndAt = 0
        return
      }
      lastCompositionEndAt = 0
      e.preventDefault()
      void doSend()
    } else {
      lastCompositionEndAt = 0
    }
  })

  switchingSession = true
  const bootEvents = bufferSessionEvents()
  updateControls()
  window.agentChat.bootstrap().then((boot) => {
    baseUrlInput.value = boot.defaults.baseUrl
    modelInput.value = boot.defaults.model
    maxContextTokensInput.placeholder = String(boot.defaults.maxContextTokens)
    maxContextTokensInput.value = boot.defaults.savedMaxContextTokens ?? ''
    workspaceInput.value = boot.defaults.workspaceRoot
    hardwareImportMode = Boolean(boot.defaults.hardwareImportMode)
    hardwareProject = boot.defaults.hardwareProject
    hardwareChecks = boot.defaults.hardwareChecks ?? []
    hardwareDockerContext = boot.defaults.hardwareDockerContext ?? ''
    dockerContainer = boot.defaults.dockerContainer
    workspaceInput.readOnly = hardwareImportMode || Boolean(dockerContainer)
    dkInput.readOnly = skillsDirsInput.readOnly = hardwareImportMode
    dkInput.value = boot.defaults.domainKnowledgeDir
    skillsDirsInput.value = boot.defaults.skillsDirs.join('\n')
    demoSkillsDir = boot.defaults.demoSkillsDir
    demoSkillsBtn.hidden = !demoSkillsDir

    renderHardwareSetup()
    if (boot.defaults.hardwareRestoreError) hardwareSetupStatus.textContent = boot.defaults.hardwareRestoreError
    else if (hardwareProject && !dockerContainer) hardwareSetupStatus.textContent = '已恢复上次选择的项目。请准备 Docker 后继续对话。'
    if (hardwareImportMode) void refreshHardwareDockerContexts()
    if (workspaceInput.readOnly) {
      dkInput.placeholder = '容器内绝对路径，留空不加载'
      for (const option of sessionSceneInput.options) {
        option.hidden = option.disabled = option.value !== boot.defaults.scene
      }
      document.getElementById('sessionSceneHint').textContent = hardwareImportMode
        ? '导入项目并准备 Docker 后启动技能开发会话。'
        : '按 Docker 配置使用容器工作区和技能目录。'
    }
    sessionSceneInput.value = (boot.sessionState && boot.userId === currentUserId() && boot.scene) || boot.defaults.scene

    if (modeBadge) {
      modeBadge.textContent = boot.defaults.mockMode ? 'Mock 模式' : '真实模型'
      modeBadge.className = boot.defaults.mockMode ? 'badge' : 'badge accent'
    }

    if (boot.defaults.hasSavedApiKey) {
      apiKeyInput.placeholder = `已保存 (${boot.defaults.apiKeyMask})，留空即沿用`
    } else if (boot.defaults.hasPresetKey) {
      apiKeyInput.placeholder = `环境变量预设 (${boot.defaults.apiKeyMask || 'mock'})，留空即沿用`
    }

    const hasReadyKey = boot.defaults.mockMode || boot.defaults.hasSavedApiKey || boot.defaults.hasPresetKey
    setDrawerOpen((!hasReadyKey || (hardwareImportMode && !dockerContainer)) && !boot.sessionState)

    if (hardwareImportMode && !dockerContainer) {
      setStatus(hardwareProject ? '可以查看历史，准备 Docker 后可继续对话' : '请导入硬件项目 ZIP 或目录并准备 Docker', 'idle')
    } else if (boot.defaults.mockMode) {
      setStatus('Mock 模式就绪：点击「+ 新建会话」或选择左侧历史', 'idle')
    } else if (boot.defaults.hasSavedApiKey || boot.defaults.hasPresetKey) {
      setStatus('已加载模型配置：点击「+ 新建会话」开始，或选择左侧历史', 'idle')
    } else {
      setStatus('请先填写 API Key 后点击「启动会话」，或直接点击左侧历史进行预览', 'idle')
    }

    if (boot.sessionState) restoreLiveSession(boot, bootEvents)
    void refreshHistoryBar()
  }).catch((err) => {
    setStatus(`初始化失败: ${err.message || err}`, 'error')
  }).finally(() => {
    finishSessionSync(bootEvents)
  })
})()
