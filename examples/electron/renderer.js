(() => {
  const modeBadge = document.getElementById('modeBadge')
  const newSessionBtn = document.getElementById('newSessionBtn')
  const accountScopeBadge = document.getElementById('accountScopeBadge')
  const userIdInput = document.getElementById('userIdInput')
  const switchUserBtn = document.getElementById('switchUserBtn')
  const historyHeading = document.getElementById('historyHeading')
  const historyBtn = document.getElementById('historyBtn')
  const historyBar = document.getElementById('historyBar')

  const statusDot = document.getElementById('statusDot')
  const statusEl = document.getElementById('sessionStatusText')
  const usageEl = document.getElementById('usageText')
  const toggleCfgBtn = document.getElementById('toggleCfgBtn')
  const connectBtn = document.getElementById('connectBtn')

  const settingsDrawer = document.getElementById('settingsDrawer')
  const baseUrlInput = document.getElementById('baseUrlInput')
  const modelInput = document.getElementById('modelInput')
  const apiKeyInput = document.getElementById('apiKeyInput')
  const workspaceInput = document.getElementById('workspaceInput')
  const dkInput = document.getElementById('dkInput')
  const ephemeralCheckbox = document.getElementById('ephemeralCheckbox')
  const saveCfgBtn = document.getElementById('saveCfgBtn')

  const messagesEl = document.getElementById('messages')
  const promptInput = document.getElementById('promptInput')
  const cancelBtn = document.getElementById('cancelBtn')
  const sendBtn = document.getElementById('sendBtn')

  const HISTORY_LIST_PAGE_SIZE = 8
  const PREVIEW_TURN_PAGE_SIZE = 2
  const messageNodes = new Map()
  let sessionReady = false
  let running = false
  let switchingSession = false
  let switchOpSeq = 0
  let historyListOpSeq = 0
  let localMsgSeq = 0
  let statusHintText = ''
  let activeSessionId = null
  let activeUserId = null
  let previewState = null
  let liveHistoryState = null
  let cachedHistoryItems = []
  let cachedHistoryNextCursor = null

  function currentUserId() {
    if (!userIdInput) return undefined
    const trimmed = userIdInput.value.trim()
    return trimmed === '' ? undefined : trimmed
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
    if (!settingsDrawer || !toggleCfgBtn) return
    settingsDrawer.classList.toggle('is-collapsed', !open)
    toggleCfgBtn.textContent = open ? '收起配置 ▴' : '配置 ▾'
  }

  function updateAccountBadge() {
    const scope = currentUserId()
    if (!accountScopeBadge) return
    if (scope !== undefined) {
      accountScopeBadge.textContent = `userId: ${scope}`
      accountScopeBadge.className = 'badge accent'
    } else {
      accountScopeBadge.textContent = '默认空间'
      accountScopeBadge.className = 'badge'
    }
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
        const node = document.createElement('div')
        node.className = `msg ${msg.role}`
        node.textContent = msg.text
        messageNodes.set(msg.messageId, node)
        fragment.appendChild(node)
        appended += 1
      }
      if (turn.status !== 'completed') {
        const statusId = `status-${turn.runId}`
        if (!messageNodes.has(statusId)) {
          const node = document.createElement('div')
          node.className = 'msg system'
          node.textContent = `历史轮次状态: ${turn.status}`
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

      if (sessionReady && activeSessionId) {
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

  async function returnToLiveSession() {
    previewState = null
    renderSidebarHistory()
    try {
      const boot = await window.agentChat.bootstrap()
      messagesEl.innerHTML = ''
      messageNodes.clear()
      if ((boot.history || []).length === 0) {
        showEmptyState('当前会话就绪', '可直接输入消息开始与真实模型对话。')
      } else {
        for (const item of boot.history) {
          appendMessage(item.id, item.role, item.text)
        }
      }
      if (liveHistoryState && liveHistoryState.nextCursor) {
        upsertHistoryBanner({ ...liveHistoryState, mode: 'live' })
      }
      if (boot.sessionState) {
        activeSessionId = boot.sessionState.sessionId
        sessionReady = boot.sessionState.lifecycle === 'ready'
        running = Boolean(boot.sessionState.activeRun)
        if (boot.sessionState.activeRun?.pendingInteraction) {
          appendInteractionCard(boot.sessionState.activeRun.pendingInteraction)
        }
        setStatus(
          `当前会话 #${boot.sessionState.sessionId.slice(0, 8)}${activeUserId !== null ? ` (${activeUserId})` : ''}`,
          running ? 'running' : sessionReady ? 'ready' : 'idle',
        )
      } else {
        sessionReady = false
        running = false
        setStatus('当前无活跃会话', 'idle')
      }
      updateControls()
      renderSidebarHistory()
    } catch (err) {
      setStatus(`返回当前会话失败: ${err.message || err}`, 'error')
    }
  }

  function appendMessage(id, role, text) {
    removeEmptyState()
    let node = messageNodes.get(id)
    if (!node) {
      node = document.createElement('div')
      node.className = `msg ${role}`
      messagesEl.appendChild(node)
      messageNodes.set(id, node)
    }
    node.textContent = text
    scrollToBottom()
    return node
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
    sendBtn.disabled = !sessionReady || running || Boolean(previewState)
    cancelBtn.disabled = !running
    if (newSessionBtn) newSessionBtn.disabled = switchingSession || running
    if (connectBtn) connectBtn.disabled = switchingSession || running
  }

  window.agentChat.onEvent((ev) => {
    switch (ev.type) {
      case 'session.state':
        sessionReady = ev.state === 'ready'
        if (!sessionReady) {
          running = false
          statusHintText = ''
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
          setStatus(`正在回复 (${ev.status}) · run #${ev.runId.slice(0, 8)}`, 'running')
        }
        updateControls()
        break
      case 'message.delta': {
        if (previewState) break
        const existing = messageNodes.get(ev.messageId)?.textContent ?? ''
        appendMessage(ev.messageId, 'assistant', existing + ev.delta)
        break
      }
      case 'message.completed':
        if (previewState) break
        appendMessage(ev.messageId, 'assistant', ev.text)
        break
      case 'tool.started':
        if (previewState) break
        appendMessage(`tool-${ev.toolUseId}`, 'system', `执行工具: ${ev.toolName}`)
        break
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
              `err-${ev.runId}`,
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
        }
        updateControls()
        void refreshHistoryBar()
        break
    }
  })

  if (toggleCfgBtn && settingsDrawer) {
    toggleCfgBtn.onclick = () => {
      const collapsed = settingsDrawer.classList.contains('is-collapsed')
      setDrawerOpen(collapsed)
    }
  }

  saveCfgBtn.onclick = async () => {
    saveCfgBtn.disabled = true
    try {
      const saved = await window.agentChat.saveSettings({
        baseUrl: baseUrlInput.value,
        model: modelInput.value,
        apiKey: apiKeyInput.value,
        workspaceRoot: workspaceInput.value,
        domainKnowledgeDir: dkInput.value,
      })
      if (saved.hasSavedApiKey) {
        apiKeyInput.value = ''
        apiKeyInput.placeholder = `已保存 (${saved.apiKeyMask})，留空即沿用`
      }
      setStatus('配置已保存到本机，点击「+ 新建会话」或「启动会话」即可使用', sessionReady ? 'ready' : 'idle')
    } catch (err) {
      setStatus(`保存失败: ${err.message || err}`, 'error')
    } finally {
      saveCfgBtn.disabled = false
    }
  }

  async function startNewSession() {
    if (switchingSession || running) return
    const opSeq = ++switchOpSeq
    const scopeUserId = currentUserId()
    const persistenceMode = ephemeralCheckbox?.checked ? 'disabled' : 'create_or_resume'
    switchingSession = true
    updateControls()
    statusHintText = ''
    setStatus('正在启动新会话...', 'idle')
    try {
      const state = await window.agentChat.configure({
        baseUrl: baseUrlInput.value,
        model: modelInput.value,
        apiKey: apiKeyInput.value,
        workspaceRoot: workspaceInput.value,
        domainKnowledgeDir: dkInput.value || undefined,
        ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
        persistence: persistenceMode,
      })
      if (opSeq !== switchOpSeq) return
      if (state.savedApiKeyMask) {
        apiKeyInput.value = ''
        apiKeyInput.placeholder = `已保存 (${state.savedApiKeyMask})，留空即沿用`
      }
      previewState = null
      liveHistoryState = null
      activeSessionId = state.sessionId
      activeUserId = scopeUserId ?? null
      sessionReady = state.lifecycle === 'ready'
      running = Boolean(state.activeRun)
      setDrawerOpen(false)
      showEmptyState(
        `新会话就绪 (#${state.sessionId.slice(0, 8)})`,
        persistenceMode === 'disabled'
          ? '本次为临时会话（不会写入左侧历史列表），可直接在下方输入消息。'
          : `账户空间：${scopeUserId !== undefined ? scopeUserId : '默认空间'} · 对话将自动持久化到历史列表。`,
      )
      statusHintText = `当前会话 #${state.sessionId.slice(0, 8)}${scopeUserId !== undefined ? ` (${scopeUserId})` : ''}${persistenceMode === 'disabled' ? ' · 临时' : ''}`
      setStatus(statusHintText, 'ready')
      updateControls()
      void refreshHistoryBar()
      promptInput.focus()
    } catch (err) {
      if (opSeq === switchOpSeq) {
        sessionReady = false
        running = false
        activeSessionId = null
        activeUserId = null
        liveHistoryState = null
        setDrawerOpen(true)
        setStatus(`启动失败: ${err.message || err}`, 'error')
        updateControls()
      }
    } finally {
      if (opSeq === switchOpSeq) {
        switchingSession = false
        updateControls()
      }
    }
  }

  connectBtn.onclick = () => { void startNewSession() }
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
    updateAccountBadge()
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
    if (running) {
      setStatus('当前会话正在运行中，请等待回复完成后再预览其他历史', 'running')
      return
    }
    if (!window.agentChat.getSessionMessages) return
    try {
      const page = await window.agentChat.getSessionMessages({
        sessionId,
        ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
        limitTurns: PREVIEW_TURN_PAGE_SIZE,
      })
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
      setStatus(`读取历史消息失败: ${err.message || err}`, 'error')
    }
  }

  async function resumeHistoricalSession(sessionId, scopeUserId = currentUserId()) {
    if (switchingSession || running) return
    const opSeq = ++switchOpSeq
    switchingSession = true
    updateControls()
    statusHintText = ''
    setStatus(`正在恢复会话 #${sessionId.slice(0, 8)}...`, 'idle')
    let prefetchedPage = { turns: [], nextCursor: null }
    try {
      prefetchedPage = await window.agentChat.getSessionMessages({
        sessionId,
        ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
        limitTurns: 50,
      })
      const state = await window.agentChat.configure({
        baseUrl: baseUrlInput.value,
        model: modelInput.value,
        apiKey: apiKeyInput.value,
        workspaceRoot: workspaceInput.value,
        domainKnowledgeDir: dkInput.value || undefined,
        sessionId,
        ...(scopeUserId !== undefined ? { userId: scopeUserId } : {}),
        persistence: 'resume_only',
      })
      if (opSeq !== switchOpSeq) return
      if (state.savedApiKeyMask) {
        apiKeyInput.value = ''
        apiKeyInput.placeholder = `已保存 (${state.savedApiKeyMask})，留空即沿用`
      }
      previewState = null
      liveHistoryState = null
      messagesEl.innerHTML = ''
      messageNodes.clear()
      if (prefetchedPage.nextCursor) {
        liveHistoryState = {
          sessionId,
          userId: scopeUserId,
          nextCursor: prefetchedPage.nextCursor,
          restoredCount: state.persistence.restoredMessageCount,
          loadingOlder: false,
        }
        upsertHistoryBanner({ ...liveHistoryState, mode: 'live' })
      }
      if (prefetchedPage.turns.length === 0) {
        showEmptyState(`已恢复会话 #${sessionId.slice(0, 8)}`, '暂无历史消息，可直接在下方继续对话。')
      } else {
        renderPersistedTurns(prefetchedPage.turns)
      }
      activeSessionId = state.sessionId
      activeUserId = scopeUserId ?? null
      sessionReady = state.lifecycle === 'ready'
      running = Boolean(state.activeRun)
      setDrawerOpen(false)
      statusHintText = `已恢复会话 #${state.sessionId.slice(0, 8)}${scopeUserId !== undefined ? ` (${scopeUserId})` : ''} · 上下文 ${state.persistence.restoredMessageCount} 条`
      setStatus(statusHintText, 'ready')
      updateControls()
      void refreshHistoryBar()
      promptInput.focus()
    } catch (err) {
      if (opSeq === switchOpSeq) {
        sessionReady = false
        running = false
        activeSessionId = null
        activeUserId = null
        liveHistoryState = null
        setDrawerOpen(true)
        if (prefetchedPage.turns.length > 0) {
          messagesEl.innerHTML = ''
          messageNodes.clear()
          previewState = {
            sessionId,
            userId: scopeUserId,
            nextCursor: prefetchedPage.nextCursor,
            loadingOlder: false,
          }
          upsertHistoryBanner({ ...previewState, mode: 'preview' })
          renderPersistedTurns(prefetchedPage.turns)
          setStatus(`续聊启动失败（${err.message || err}），已先为你预览历史消息`, 'error')
        } else {
          setStatus(`恢复历史失败: ${err.message || err}`, 'error')
        }
        updateControls()
        renderSidebarHistory()
      }
    } finally {
      if (opSeq === switchOpSeq) {
        switchingSession = false
        updateControls()
      }
    }
  }

  if (historyBtn) {
    historyBtn.onclick = () => { void refreshHistoryBar() }
  }
  if (switchUserBtn) {
    switchUserBtn.onclick = () => { void refreshHistoryBar() }
  }
  if (userIdInput) {
    userIdInput.addEventListener('change', () => { void refreshHistoryBar() })
    userIdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        void refreshHistoryBar()
      }
    })
  }

  async function doSend() {
    const text = promptInput.value.trim()
    if (!text || !sessionReady || running || previewState) return
    promptInput.value = ''
    running = true
    updateControls()
    const tempId = `pending-user-${++localMsgSeq}`
    const userNode = appendMessage(tempId, 'user', text)
    try {
      const { runId } = await window.agentChat.send(text)
      if (messageNodes.get(tempId) === userNode) {
        messageNodes.delete(tempId)
        messageNodes.set(runId, userNode)
      }
    } catch (err) {
      running = false
      if (messageNodes.get(tempId) === userNode) {
        messageNodes.delete(tempId)
        userNode.remove()
      }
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
  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void doSend()
    }
  })

  window.agentChat.bootstrap().then((boot) => {
    baseUrlInput.value = boot.defaults.baseUrl
    modelInput.value = boot.defaults.model
    workspaceInput.value = boot.defaults.workspaceRoot
    dkInput.value = boot.defaults.domainKnowledgeDir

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

    if ((boot.history || []).length > 0) {
      messagesEl.innerHTML = ''
      messageNodes.clear()
      for (const item of boot.history) {
        appendMessage(item.id, item.role, item.text)
      }
    }

    if (boot.sessionState) {
      activeSessionId = boot.sessionState.sessionId
      sessionReady = boot.sessionState.lifecycle === 'ready'
      running = Boolean(boot.sessionState.activeRun)
      if (boot.sessionState.activeRun?.pendingInteraction) {
        appendInteractionCard(boot.sessionState.activeRun.pendingInteraction)
      }
      setStatus(
        `当前会话 #${boot.sessionState.sessionId.slice(0, 8)}`,
        running ? 'running' : sessionReady ? 'ready' : 'idle',
      )
      updateControls()
    }
    void refreshHistoryBar()
  }).catch((err) => {
    setStatus(`初始化失败: ${err.message || err}`, 'error')
  })
})()
