(() => {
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
  const permissionModeBadge = document.getElementById('permissionModeBadge')
  const toggleCfgBtn = document.getElementById('toggleCfgBtn')
  const connectBtn = document.getElementById('connectBtn')

  const settingsDrawer = document.getElementById('settingsDrawer')
  const closeCfgBtn = document.getElementById('closeCfgBtn')
  const startFromSettingsBtn = document.getElementById('startFromSettingsBtn')
  const settingsFeedback = document.getElementById('settingsFeedback')
  const baseUrlInput = document.getElementById('baseUrlInput')
  const modelInput = document.getElementById('modelInput')
  const apiKeyInput = document.getElementById('apiKeyInput')
  const workspaceInput = document.getElementById('workspaceInput')
  const permissionModeInput = document.getElementById('permissionModeInput')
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
  const sendBtn = document.getElementById('sendBtn')
  const skillControls = document.getElementById('skillControls')
  const skillSelect = document.getElementById('skillSelect')
  const skillArgsInput = document.getElementById('skillArgsInput')
  const activeSkillStatus = document.getElementById('activeSkillStatus')

  const HISTORY_LIST_PAGE_SIZE = 8
  const PREVIEW_TURN_PAGE_SIZE = 2
  const messageNodes = new Map()
  let sessionReady = false
  let running = false
  let switchingSession = false
  let historyListOpSeq = 0
  let previewOpSeq = 0
  let composingPrompt = false
  let statusHintText = ''
  let activeSessionId = null
  let activeSessionInstanceId = null
  let lastSequence = 0
  let bufferedEvents = null
  let announcedSessionInstanceId = null
  let activeUserId = null
  let previewState = null
  let liveHistoryState = null
  let cachedHistoryItems = []
  let demoSkillsDir = ''
  let activeSkills

  function getSkillsDirs() {
    return skillsDirsInput.value.split(/\r?\n/).map(dir => dir.trim()).filter(Boolean)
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

  function removeEmptyState() {
    const empty = messagesEl.querySelector('.empty-state')
    if (empty) empty.remove()
  }

  function showEmptyState(title, subtitle) {
    messagesEl.innerHTML = ''
    messageNodes.clear()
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
      for (const msg of turn.messages || []) {
        if (messageNodes.has(msg.messageId)) continue
        const node = createMessageNode(msg.role)
        messageTextNode(node).textContent = msg.text
        messageNodes.set(msg.messageId, node)
        fragment.appendChild(node)
        appended += 1
      }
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

  function restoreLiveSession({ sessionState, history, nextCursor, userId, initialSkills }, events, keepPreview = false) {
    const instanceChanged = (sessionState?.sessionInstanceId ?? null) !== activeSessionInstanceId
    activeSessionId = sessionState?.sessionId ?? null
    activeSessionInstanceId = sessionState?.sessionInstanceId ?? null
    lastSequence = sessionState?.sequence ?? 0
    activeUserId = userId ?? null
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
      messagesEl.replaceChildren()
      messageNodes.clear()
      if (sessionState && !isLiveAccountSelected()) {
        showEmptyState('此用户暂无打开的会话', '可以新建会话，或从左侧选择历史。')
        replaySessionEvents(events)
        updateControls()
        return
      }
      for (const item of history) appendMessage(item.id, item.role, item.text)
      if (liveHistoryState) upsertHistoryBanner({ ...liveHistoryState, mode: 'live' })
      const lastResult = sessionState?.lastResult
      if (lastResult) renderInvokedSkills(lastResult.runId, lastResult.invokedSkills)
      if (run?.userMessage) appendMessage(run.userMessage.messageId, 'user', run.userMessage.text)
      for (const message of run?.assistantMessages ?? []) appendMessage(message.messageId, 'assistant', message.text)
      for (const tool of run?.activeTools ?? []) renderActiveTool(tool.toolUseId, tool.toolName, tool.progressPreview)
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

  function createMessageNode(role) {
    const node = document.createElement('div')
    node.className = `msg ${role}`
    if (role !== 'user' && role !== 'assistant') return node

    const body = document.createElement('div')
    body.className = 'msg-text'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'msg-copy'
    const copyLabel = role === 'user' ? '复制问题' : '复制回答'
    copy.title = copyLabel
    copy.setAttribute('aria-label', copyLabel)
    let resetCopyFeedback
    copy.onclick = async () => {
      try {
        await window.agentChat.copyMessage(body.textContent ?? '')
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
    node.append(body, copy)
    return node
  }

  function appendMessage(id, role, text) {
    removeEmptyState()
    let node = messageNodes.get(id)
    if (!node) {
      node = createMessageNode(role)
      messagesEl.appendChild(node)
      messageNodes.set(id, node)
    }
    messageTextNode(node).textContent = text
    scrollToBottom()
    return node
  }

  function renderActiveTool(toolUseId, toolName, progressPreview = '') {
    const node = appendMessage(
      `tool-${toolUseId}`,
      'system',
      `执行工具: ${toolName}${progressPreview ? `\n${progressPreview}` : ''}`,
    )
    node.dataset.progressPreview = progressPreview
  }

  function appendInteractionCard(interaction) {
    removeEmptyState()
    const existingCard = messagesEl.querySelector(
      `[data-interaction-id="${CSS.escape(String(interaction.interactionId))}"]`,
    )
    if (existingCard) return

    const card = document.createElement('div')
    card.className = 'card'
    card.dataset.interactionId = interaction.interactionId

    const finishRespond = async (payload, setDisabled) => {
      setDisabled(true)
      try {
        const receipt = await window.agentChat.respond(payload)
        card.remove()
        if (receipt && receipt.status !== 'applied' && receipt.status !== 'duplicate') {
          appendMessage(`int-${interaction.interactionId}`, 'system', `交互已结束 (${receipt.status})`)
        }
      } catch (err) {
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

          const selectedSet = new Set()
          const optionBtns = []
          const customInput = document.createElement('input')
          customInput.type = 'text'
          customInput.placeholder =
            Array.isArray(q.options) && q.options.length > 0 ? '或输入自定义回答...' : '输入回答...'
          inputs.push(customInput)

          if (Array.isArray(q.options) && q.options.length > 0) {
            const actions = document.createElement('div')
            actions.className = 'actions'
            for (const opt of q.options) {
              const btn = document.createElement('button')
              btn.className = 'btn-secondary btn-sm'
              btn.textContent = opt.label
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
                  )
                  return
                }
                if (q.multiSelect) {
                  if (selectedSet.has(opt.label)) selectedSet.delete(opt.label)
                  else selectedSet.add(opt.label)
                  btn.style.outline = selectedSet.has(opt.label) ? '2px solid var(--accent)' : ''
                  answers[qKey] = [...selectedSet].join(', ')
                } else {
                  for (const b of optionBtns) b.style.outline = ''
                  btn.style.outline = '2px solid var(--accent)'
                  answers[qKey] = opt.label
                }
              }
              actions.appendChild(btn)
            }
            qBlock.appendChild(actions)
          }

          customInput.addEventListener('input', () => {
            const custom = customInput.value.trim()
            if (custom) {
              answers[qKey] = custom
              for (const b of optionBtns) b.style.outline = ''
            } else if (!Array.isArray(q.options) || q.options.length === 0) {
              delete answers[qKey]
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
          )
        }
        card.appendChild(submitBtn)
      }
    }

    messagesEl.appendChild(card)
    scrollToBottom()
  }

  function updateControls() {
    const liveAccountSelected = isLiveAccountSelected()
    sendBtn.disabled = !sessionReady || !liveAccountSelected || switchingSession || running || Boolean(previewState)
    skillControls.hidden = !sessionReady || !liveAccountSelected || !activeSkills || Boolean(previewState)
    skillSelect.disabled = sendBtn.disabled || skillSelect.options.length < 2
    skillArgsInput.disabled = skillSelect.disabled
    cancelBtn.disabled = !running
    if (newSessionBtn) newSessionBtn.disabled = switchingSession || running
    connectBtn.disabled = startFromSettingsBtn.disabled = switchingSession || running
    userSelect.disabled = addUserBtn.disabled = switchingSession || running
    removeUserBtn.disabled = userSelect.disabled || !currentUserId()
    addUserForm.querySelector('[type="submit"]').disabled = userSelect.disabled
    permissionModeInput.disabled = switchingSession
  }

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
            appendMessage(ev.userMessage.messageId, 'user', ev.userMessage.text)
          }
          setStatus(`正在回复 (${ev.status}) · run #${ev.runId.slice(0, 8)}`, 'running')
        }
        updateControls()
        break
      case 'message.delta': {
        if (previewState) break
        const existing = messageTextNode(messageNodes.get(ev.messageId))?.textContent ?? ''
        appendMessage(ev.messageId, 'assistant', existing + ev.delta)
        break
      }
      case 'message.completed':
        if (previewState) break
        appendMessage(ev.messageId, 'assistant', ev.text)
        break
      case 'message.discarded':
        if (previewState) break
        for (const id of ev.messageIds || []) {
          const node = messageNodes.get(id)
          if (node) {
            node.remove()
            messageNodes.delete(id)
          }
        }
        break
      case 'tool.started':
        if (previewState) break
        renderActiveTool(ev.toolUseId, ev.toolName)
        break
      case 'tool.progress': {
        if (previewState) break
        const previous = messageNodes.get(`tool-${ev.toolUseId}`)?.dataset.progressPreview ?? ''
        renderActiveTool(ev.toolUseId, ev.toolName, (previous + ev.outputDelta).slice(-1000))
        break
      }
      case 'tool.completed':
        if (previewState) break
        appendMessage(
          `tool-${ev.toolUseId}`,
          'system',
          `工具完成: ${ev.toolName} (${ev.isError ? '失败' : '成功'})`,
        )
        break
      case 'context.domain_knowledge':
        if (previewState) break
        appendMessage(
          `dk-${ev.runId}`,
          'system',
          `行业资料: ${ev.knowledge.status}, 文件数=${ev.knowledge.totalMarkdownFiles}`,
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
        const card = messagesEl.querySelector(
          `[data-interaction-id="${CSS.escape(String(ev.interactionId))}"]`,
        )
        if (card) card.remove()
        break
      }
      case 'usage.updated':
        usageEl.textContent = `Tokens: ${ev.inputTokens} in / ${ev.outputTokens} out (${ev.estimatedContextTokens}/${ev.maxContextTokens})`
        break
      case 'run.completed':
        running = false
        statusHintText = ''
        if (!previewState) {
          setStatus(
            `当前会话 #${activeSessionId ? activeSessionId.slice(0, 8) : ''}${activeUserId !== null ? ` (${activeUserId})` : ''} · 上轮: ${ev.result.status}`,
            ev.result.status === 'completed' ? 'ready' : 'error',
          )
          if (ev.result.status !== 'completed') {
            appendMessage(
              `status-${ev.runId}`,
              'system',
              `执行未完成 (${ev.result.status}): ${ev.result.error?.code ?? ''} ${ev.result.error?.message ?? ''}`,
            )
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
    if (switchingSession || running) return
    const resuming = sessionId !== undefined
    const persistence = resuming ? 'resume_only' : ephemeralCheckbox?.checked ? 'disabled' : 'create_or_resume'
    const permissionMode = permissionModeInput.value
    switchingSession = true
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
        apiKey: apiKeyInput.value,
        workspaceRoot: workspaceInput.value,
        domainKnowledgeDir: dkInput.value || undefined,
        skillsDirs: getSkillsDirs(),
        sessionId,
        userId,
        permissionMode,
        persistence,
      })
      if (view.savedApiKeyMask) {
        apiKeyInput.value = ''
        apiKeyInput.placeholder = '已保存 (' + view.savedApiKeyMask + ')，留空即沿用'
      }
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
        scopeUserId !== undefined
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
      delBtn.title = isCurrentActive ? '当前活跃会话不可直接删除' : `删除历史会话 ${s.sessionId}`
      delBtn.disabled = switchingSession || isCurrentActive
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
      messagesEl.innerHTML = ''
      messageNodes.clear()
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
    const skill = skillSelect.value ? { name: skillSelect.value, args: skillArgsInput.value || undefined } : undefined
    promptInput.value = ''
    running = true
    updateControls()
    try {
      await window.agentChat.send({ text, skill })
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
  promptInput.addEventListener('compositionstart', () => { composingPrompt = true })
  promptInput.addEventListener('compositionend', () => { composingPrompt = false })
  promptInput.addEventListener('blur', () => { composingPrompt = false })
  promptInput.addEventListener('keydown', (e) => {
    if (composingPrompt || e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void doSend()
    }
  })

  switchingSession = true
  const bootEvents = bufferSessionEvents()
  updateControls()
  window.agentChat.bootstrap().then((boot) => {
    baseUrlInput.value = boot.defaults.baseUrl
    modelInput.value = boot.defaults.model
    workspaceInput.value = boot.defaults.workspaceRoot
    dkInput.value = boot.defaults.domainKnowledgeDir
    skillsDirsInput.value = boot.defaults.skillsDirs.join('\n')
    demoSkillsDir = boot.defaults.demoSkillsDir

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
    setDrawerOpen(!hasReadyKey && !boot.sessionState)

    if (boot.defaults.mockMode) {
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
