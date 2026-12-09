import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api.ts'
import { useEffect, useState, useMemo, useCallback } from 'react'
import type { WorkflowStep } from '@lemon/shared'
import TicketView from '../components/TicketView.tsx'
import TeamControlBar from '../components/TeamControlBar.tsx'
import QuestionWizard from '../components/QuestionWizard.tsx'

const allSteps: WorkflowStep[] = ['spec', 'plan', 'tasks', 'implement', 'done']

const viewTabs: Array<WorkflowStep | 'workflow'> = ['spec', 'plan', 'tasks']

export interface TicketContainerProps {
  workspaceId: string
  ticketId: string
  onOpenWorkspace?: (workspaceId: string) => void
}

export default function TicketContainer({ workspaceId, ticketId, onOpenWorkspace }: TicketContainerProps) {
  const [searchParams, setSearchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['ticketDetails', workspaceId, ticketId],
    queryFn: async () => {
      const result = await api.getTicketDetails(workspaceId, ticketId)
      const lmState = await api.getTicketLmState(workspaceId, ticketId).catch(() => null)
      console.log('[TicketContainer] ticketDetails:', {
        planOutdated: result.plan?.outdated,
        tasksOutdated: result.tasks?.some((t: any) => t.outdated),
        taskCount: result.tasks?.length,
        _debugOutdatedSteps: (result as any)._debugOutdatedSteps,
        rawLmState: lmState,
      })
      return result
    },
    enabled: !!workspaceId && !!ticketId,
  })
  const { data: actionLinkages } = useQuery({
    queryKey: ['ticketActionLinkages', workspaceId, ticketId],
    queryFn: () => api.getTicketActionLinkages(workspaceId, ticketId),
    enabled: !!workspaceId && !!ticketId,
  })
  const { data: globalConfig } = useQuery({
    queryKey: ['config'],
    queryFn: () => api.getConfig(),
  })
  const { data: rawConfig } = useQuery({
    queryKey: ['configRaw', workspaceId],
    queryFn: () => api.getConfigRaw(workspaceId),
    enabled: !!workspaceId,
  })
  const { data: workspaces } = useQuery({
    queryKey: ['workspaces'],
    queryFn: api.getWorkspaces,
  })
  const workspace = useMemo(() => {
    return (workspaces || []).find((w: any) => w.id === workspaceId)
  }, [workspaces, workspaceId])

  const effectiveAutoApprove = useMemo(() => {
    const global = (globalConfig?.autoApprove || {}) as Record<string, boolean>
    const workspace = (rawConfig?.autoApprove || {}) as Record<string, boolean>
    const ticket = (data?.ticket?.autoApprove || {}) as Record<string, boolean>
    const result: Record<string, boolean> = {}
    for (const step of allSteps) {
      if (step in ticket) result[step] = ticket[step]!
      else if (step in workspace) result[step] = workspace[step]!
      else result[step] = global[step] ?? false
    }
    return result as Record<WorkflowStep, boolean>
  }, [globalConfig, rawConfig, data?.ticket?.autoApprove])

  const effectiveStep = (!isLoading && data?.ticket?.effectiveStep) || 'spec'
  const columnStep = (!isLoading && data?.ticket?.columnStep) || 'spec'
  const paramTab = searchParams.get('tab')
  const activeTab: WorkflowStep | 'workflow' = useMemo(() => {
    if (paramTab && viewTabs.includes(paramTab as any)) {
      const paramIdx = viewTabs.indexOf(paramTab as any)
      const effIdx = viewTabs.indexOf(effectiveStep as any)
      if (paramIdx <= effIdx) return paramTab as WorkflowStep | 'workflow'
      // Allow viewing downstream tabs that have content (outdated or not)
      if (paramTab === 'plan' && data?.plan?.content) return 'plan'
      if (paramTab === 'tasks' && data?.tasks?.length) return 'tasks'
    }
    return effectiveStep
  }, [paramTab, effectiveStep, data?.plan?.content, data?.tasks])
  const [expandedTab, setExpandedTab] = useState<WorkflowStep | null>(null)
  const [actionError, setActionError] = useState<string>('')
  const [dismissedServerError, setDismissedServerError] = useState(false)
  const [blockedModal, setBlockedModal] = useState<{ open: boolean; reason: string }>({ open: false, reason: '' })

  useEffect(() => {
    setDismissedServerError(false)
  }, [data?.ticket?.errorMessage])

  type ChatTurn = { user: string; assistant?: string; status: 'fetching' | 'responded' | 'failed'; error?: string }
  const [chatTurns, setChatTurns] = useState<ChatTurn[]>([])
  const [pendingTurn, setPendingTurn] = useState<{ user: string; status: 'fetching' | 'failed'; error?: string } | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [suggestionHandledFor, setSuggestionHandledFor] = useState<string | null>(null)

  function extractSuggestion(content: string): { answer: string; suggestion?: string } {
    const m = content.match(/SUGGESTION:\s*([\s\S]+)$/i)
    if (!m) return { answer: content }
    return { answer: content.slice(0, m.index).trim(), suggestion: m[1].trim() }
  }

  const { data: threadData } = useQuery({
    queryKey: ['ticketThread', workspaceId, ticketId, activeTab],
    queryFn: () => api.getTicketThread(workspaceId, ticketId, activeTab),
    enabled: !!workspaceId && !!ticketId && activeTab !== 'workflow',
  })

  const ticketState = data?.ticket?.state as string | undefined
  const isActive = ticketState === 'running' || ticketState === 'queued' || ticketState === 'awaiting_input'
  const { data: activityData } = useQuery({
    queryKey: ['ticketActivity', workspaceId, ticketId],
    queryFn: () => api.getTicketThread(workspaceId, ticketId, 'all'),
    enabled: !!workspaceId && !!ticketId,
    refetchInterval: isActive ? 2000 : false,
  })
  const { data: activityEvents } = useQuery({
    queryKey: ['ticketActivityEvents', workspaceId, ticketId],
    queryFn: () => api.getTicketActivity(workspaceId, ticketId),
    enabled: !!workspaceId && !!ticketId,
    refetchInterval: isActive ? 2000 : false,
  })

  const { data: models = [] } = useQuery({
    queryKey: ['models'],
    queryFn: api.getModels,
  })
  const feed = useMemo(() => {
    const msgs = (activityData?.thread || []).map((m: any) => ({ kind: 'message' as const, ts: m.createdAt || '', msg: m }))
    const events = (activityEvents?.activity || []).map((e: any) => ({ kind: 'event' as const, ts: e.ts, event: e }))
    return [...msgs, ...events].sort((a, b) => a.ts.localeCompare(b.ts))
  }, [activityData, activityEvents])

  useEffect(() => {
    const thread = threadData?.thread || []
    const turns: ChatTurn[] = []
    for (let i = 0; i < thread.length; i++) {
      const m = thread[i]
      if (m.role === 'user') {
        const next = thread[i + 1]
        turns.push({
          user: m.content,
          assistant: next?.role === 'assistant' ? next.content : undefined,
          status: next?.role === 'assistant' ? 'responded' : 'fetching',
        })
        if (next?.role === 'assistant') i++
      }
    }
    setChatTurns(turns)
  }, [threadData])

  // Suggested-change card is derived from the thread so it survives refresh;
  // dismiss/apply only hides it until a new suggestion arrives.
  const lastAssistantMsg = useMemo(() => {
    const msgs = (threadData?.thread || []).filter((m: any) => m.role === 'assistant')
    return msgs[msgs.length - 1] as any | undefined
  }, [threadData])
  const pendingSuggestion = useMemo(() => {
    if (!lastAssistantMsg?.content) return null
    if (suggestionHandledFor && lastAssistantMsg.createdAt === suggestionHandledFor) return null
    return extractSuggestion(lastAssistantMsg.content).suggestion ?? null
  }, [lastAssistantMsg, suggestionHandledFor])

  const regenerate = useMutation({
    mutationFn: ({ step }: { step: WorkflowStep }) => api.regenerateTicket(workspaceId, ticketId, step),
    onSuccess: () => {
      setActionError('')
      refetch()
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Regenerate failed')
      refetch()
    },
  })

  const cancelRun = useMutation({
    mutationFn: () => api.cancelTicketRun(workspaceId, ticketId),
    onSuccess: () => {
      setActionError('')
      refetch()
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Cancel failed')
      refetch()
    },
  })

  const stopImplement = useMutation({
    mutationFn: () => api.stopImplementation(workspaceId, ticketId),
    onSuccess: () => {
      setActionError('')
      refetch()
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Stop failed')
      refetch()
    },
  })

  const startImplement = useMutation({
    mutationFn: () => api.startImplementation(workspaceId, ticketId),
    onSuccess: () => {
      setActionError('')
      refetch()
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Start failed')
      refetch()
    },
  })

  const retryTask = useMutation({
    mutationFn: (taskId: string) => api.retryTask(workspaceId, ticketId, taskId),
    onSuccess: () => {
      setActionError('')
      refetch()
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Retry failed')
      refetch()
    },
  })

  const startTaskEarly = useMutation({
    mutationFn: (taskId: string) => api.startTaskEarly(workspaceId, ticketId, taskId),
    onSuccess: () => {
      setActionError('')
      setBlockedModal({ open: false, reason: '' })
      refetch()
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      if (err?.status === 409) {
        setBlockedModal({ open: true, reason: err?.message || 'This task cannot be started early due to dependencies.' })
      } else {
        setActionError(err?.message || 'Start early failed')
      }
      refetch()
    },
  })

  const approve = useMutation({
    mutationFn: () => api.approveTicket(workspaceId, ticketId),
    onSuccess: async () => {
      setActionError('')
      await refetch()
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
      const fresh = queryClient.getQueryData(['ticketDetails', workspaceId, ticketId]) as any
      const newStep = (fresh?.ticket?.effectiveStep as WorkflowStep) || effectiveStep
      if (activeTab !== 'workflow') {
        const activeIdx = viewTabs.indexOf(activeTab)
        const newIdx = viewTabs.indexOf(newStep as any)
        if (newIdx > activeIdx) {
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev)
            next.set('tab', newStep)
            return next
          })
        }
      }
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Approve failed')
      refetch()
    },
  })

  const updateAutoApprove = useMutation({
    mutationFn: ({ step, value }: { step: WorkflowStep; value: boolean }) => {
      const current = (data?.ticket?.autoApprove || {}) as Partial<Record<WorkflowStep, boolean>>
      return api.updateTicket(workspaceId, ticketId, { autoApprove: { ...current, [step]: value } })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
    },
  })

  const updateTriggers = useMutation({
    mutationFn: ({ event, actionName }: { event: string; actionName: string }) => {
      const current = (data?.ticket?.triggers || {}) as Record<string, string[]>
      const currentActions = current[event] || []
      const nextActions = currentActions.includes(actionName)
        ? currentActions.filter((a) => a !== actionName)
        : [...currentActions, actionName]
      return api.updateTicket(workspaceId, ticketId, { triggers: { ...current, [event]: nextActions } })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
    },
  })

  const updateTitle = useMutation({
    mutationFn: (title: string) => api.updateTicket(workspaceId, ticketId, { title }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
  })

  const archive = useMutation({
    mutationFn: () => api.archiveTicket(workspaceId, ticketId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
      queryClient.invalidateQueries({ queryKey: ['allTickets'] })
    },
  })

  const unarchive = useMutation({
    mutationFn: () => api.unarchiveTicket(workspaceId, ticketId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
      queryClient.invalidateQueries({ queryKey: ['allTickets'] })
    },
  })

  const deleteTicket = useMutation({
    mutationFn: () => api.deleteTicket(workspaceId, ticketId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
      queryClient.invalidateQueries({ queryKey: ['allTickets'] })
    },
  })

  const openInIde = useMutation({
    mutationFn: () => api.openWorkspaceInIde(workspaceId),
    onSuccess: () => setActionError(''),
    onError: (err: any) => setActionError(err?.message || 'Failed to open IDE'),
  })

  const updateStepModel = useMutation({
    mutationFn: ({ step, modelId }: { step: string; modelId: string | null }) => {
      const current = (data?.ticket?.models || {}) as Record<string, string>
      const nextModels = { ...current }
      if (modelId) {
        nextModels[step] = modelId
        if (step === 'tasks') {
          nextModels['implement'] = modelId
        }
      } else {
        delete nextModels[step]
        if (step === 'tasks') {
          delete nextModels['implement']
        }
      }
      return api.updateTicket(workspaceId, ticketId, { models: nextModels })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
  })

  const updateTaskModel = useMutation({
    mutationFn: ({ taskId, modelId }: { taskId: string; modelId: string | null }) => {
      return api.updateTask(workspaceId, ticketId, taskId, { model: modelId })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
    },
  })


  const chat = useMutation({
    mutationFn: ({ message, revise }: { message: string; revise: boolean }) =>
      api.chatTicket(workspaceId, ticketId, { step: expandedTab || activeTab, messages: [{ role: 'user', content: message }], revise }),
    onSuccess: (res) => {
      setPendingTurn(null)
      const { answer } = extractSuggestion(res.content)
      setChatTurns((prev) => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last) {
          last.assistant = answer
          last.status = 'responded'
        }
        return next
      })
      refetch()
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['ticketThread', workspaceId, ticketId, activeTab] })
      queryClient.invalidateQueries({ queryKey: ['ticketActivity', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['ticketActivityEvents', workspaceId, ticketId] })
    },
    onError: (err: any) => {
      setPendingTurn((p) => (p ? { ...p, status: 'failed', error: err?.message || 'Failed' } : p))
      setChatTurns((prev) => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last) {
          last.status = 'failed'
          last.error = err?.message || 'Failed to revise'
        }
        return next
      })
    },
  })

  const answerQuestion = useMutation({
    mutationFn: (answer: string) => api.answerTicketQuestion(workspaceId, ticketId, answer),
    onSuccess: () => {
      setPendingTurn(null)
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['ticketActivity', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
    onError: (err: any) => {
      setPendingTurn((p) => (p ? { ...p, status: 'failed', error: err?.message || 'Failed to send answer' } : p))
    },
  })

  const answerQuestionsBatch = useMutation({
    mutationFn: (answers: Array<{ question: string; answer: string }>) => api.answerTicketQuestions(workspaceId, ticketId, answers),
    onSuccess: () => {
      setWizardOpen(false)
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['ticketActivity', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['tickets'] })
    },
  })

  const steer = useMutation({
    mutationFn: (message: string) => api.steerTicket(workspaceId, ticketId, message),
    onSuccess: () => {
      setPendingTurn(null)
      queryClient.invalidateQueries({ queryKey: ['ticketActivity', workspaceId, ticketId] })
      queryClient.invalidateQueries({ queryKey: ['ticketDetails', workspaceId, ticketId] })
    },
    onError: (err: any) => {
      setPendingTurn((p) => (p ? { ...p, status: 'failed', error: err?.message || 'Failed to steer' } : p))
    },
  })

  const handleSendChat = (message: string) => {
    const state = data?.ticket?.state
    // One input box, routed by ticket state: answer questions, steer a
    // running team, or revise the artifact when idle.
    if (state === 'awaiting_input' && (data as any).pendingQuestion) {
      setPendingTurn({ user: message, status: 'fetching' })
      answerQuestion.mutate(message)
      return
    }
    if (state === 'running' || state === 'queued') {
      setPendingTurn({ user: message, status: 'fetching' })
      steer.mutate(message)
      return
    }
    const nextTurns: ChatTurn[] = [...chatTurns, { user: message, status: 'fetching' }]
    setChatTurns(nextTurns)
    setPendingTurn({ user: message, status: 'fetching' })
    chat.mutate({ message, revise: false })
  }

  const handleApplySuggestion = () => {
    if (!pendingSuggestion) return
    const instruction = pendingSuggestion
    setSuggestionHandledFor(lastAssistantMsg?.createdAt ?? null)
    setChatTurns((prev) => [...prev, { user: `Apply: ${instruction}`, status: 'fetching' }])
    setPendingTurn({ user: `Apply: ${instruction}`, status: 'fetching' })
    chat.mutate({ message: instruction, revise: true })
  }


  const handleSetTab = useCallback((step: WorkflowStep | 'workflow') => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('tab', step)
      return next
    })
  }, [setSearchParams])

  if (isLoading || !data) {
    return <p>Loading...</p>
  }

  return (
    <>
      <TeamControlBar
        workspaceId={workspaceId}
        ticketId={ticketId}
        pendingQuestion={(data as any).pendingQuestion}
        pendingQuestions={(data as any).pendingQuestions}
        ticketState={data.ticket?.state}
        onOpenWizard={() => setWizardOpen(true)}
      />
      <TicketView
        ticket={data.ticket}
        spec={data.spec}
        plan={data.plan}
        tasks={data.tasks}
        implementation={data.implementation}
        activeTab={activeTab}
        effectiveStep={effectiveStep}
        columnStep={columnStep}
        errorMessage={(!dismissedServerError && data.ticket?.errorMessage) || actionError}
        isRunning={data?.ticket?.state === 'running' || data?.ticket?.state === 'queued'}
        isChatPending={chat.isPending || answerQuestion.isPending || steer.isPending}
        chatTurns={chatTurns}
        activity={feed}
        pendingTurn={pendingTurn}
        pendingSuggestion={pendingSuggestion}
        onApplySuggestion={handleApplySuggestion}
        onDismissSuggestion={() => setSuggestionHandledFor(lastAssistantMsg?.createdAt ?? null)}
        onSetTab={handleSetTab}
        onDismissError={() => {
          if (data.ticket?.errorMessage) setDismissedServerError(true)
          setActionError('')
        }}
        expandedTab={expandedTab}
        setExpandedTab={setExpandedTab}
        onApprove={() => approve.mutate()}
        onSendChat={handleSendChat}
        onRegenerate={(step) => regenerate.mutate({ step })}
        onCancelRun={() => cancelRun.mutate()}
        onUpdateTitle={(title) => updateTitle.mutate(title)}
        onArchive={() => archive.mutate()}
        onUnarchive={() => unarchive.mutate()}
        onDelete={() => deleteTicket.mutate()}
        stepAutoApprove={effectiveAutoApprove}
        onToggleStepAutoApprove={(step, value) => updateAutoApprove.mutate({ step, value })}
        onStopImplement={() => stopImplement.mutate()}
        onStartImplement={() => startImplement.mutate()}
        onRetryTask={(taskId) => retryTask.mutate(taskId)}
        onStartTaskEarly={(taskId) => startTaskEarly.mutate(taskId)}
        actionLinkages={actionLinkages?.linkages || []}
        ticketTriggers={(data?.ticket?.triggers || {}) as Record<string, string[]>}
        triggerActions={{ ...(globalConfig?.actions || {}), ...(rawConfig?.actions || {}) }}
        onToggleTicketTrigger={(event, actionName) => updateTriggers.mutate({ event, actionName })}
        models={models}
        onUpdateStepModel={(step, modelId) => updateStepModel.mutate({ step, modelId })}
        onUpdateTaskModel={(taskId, modelId) => updateTaskModel.mutate({ taskId, modelId })}
        workspacePath={workspace?.path}
        workspaceId={workspaceId}
        workspaceName={workspace?.name}
        onOpenWorkspace={onOpenWorkspace ? () => onOpenWorkspace(workspaceId) : undefined}
        onOpenPathInIde={() => openInIde.mutate()}
      />
      {wizardOpen && Array.isArray((data as any).pendingQuestions) && (data as any).pendingQuestions.length > 0 && (
        <QuestionWizard
          questions={(data as any).pendingQuestions}
          submitting={answerQuestionsBatch.isPending}
          onSubmit={(answers) => answerQuestionsBatch.mutate(answers)}
          onClose={() => setWizardOpen(false)}
        />
      )}
      {blockedModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ backgroundColor: 'rgba(0,0,0,0.4)' }} onClick={() => setBlockedModal({ open: false, reason: '' })}>
          <div className="bg-white rounded-lg shadow-xl max-w-lg w-full mx-4 p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-gray-900">Cannot Start Task Early</h3>
              <button
                className="text-gray-400 hover:text-gray-600"
                onClick={() => setBlockedModal({ open: false, reason: '' })}
                aria-label="Close"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <p className="text-sm text-gray-700 mb-6">{blockedModal.reason}</p>
            <div className="flex justify-end">
              <button
                className="px-4 py-2 rounded text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700"
                onClick={() => setBlockedModal({ open: false, reason: '' })}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
