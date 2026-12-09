import { useRef, useEffect, useState } from 'react'
import MarkdownSections from '../MarkdownSections.tsx'

const mdClasses = 'text-sm [&_h1]:text-base [&_h1]:font-bold [&_h2]:text-sm [&_h2]:font-bold [&_h3]:text-sm [&_h3]:font-semibold [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_pre]:bg-gray-800 [&_pre]:text-gray-100 [&_pre]:p-2 [&_pre]:rounded [&_pre]:overflow-x-auto [&_pre]:text-xs [&_code]:bg-gray-200 [&_code]:px-1 [&_code]:rounded [&_code]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_blockquote]:border-l-2 [&_blockquote]:border-gray-300 [&_blockquote]:pl-2 [&_blockquote]:text-gray-500 [&_table]:text-xs [&_th]:border [&_th]:px-2 [&_td]:border [&_td]:px-2'

export type ActivityMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
  step?: string
  modelId?: string
  kind?: 'artifact' | 'revision' | 'chat'
  createdAt?: string
}

export type ActivityEvent = {
  ts: string
  kind: 'action' | 'thought'
  step: string
  text: string
  status?: string
}

export type FeedItem =
  | { kind: 'message'; ts: string; msg: ActivityMessage }
  | { kind: 'event'; ts: string; event: ActivityEvent }

type PendingTurn = { user: string; status: 'fetching' | 'failed'; error?: string }

function ExpandButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      className="absolute bottom-1 right-1 p-1 rounded text-gray-400 hover:text-gray-600 hover:bg-gray-200"
      onClick={onClick}
      aria-label="Expand"
      title="Open in larger view"
    >
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3" />
      </svg>
    </button>
  )
}

function SuggestionBlock({ text }: { text: string }) {
  return (
    <div className="mt-2 border border-green-300 bg-green-50 rounded p-2">
      <div className="text-xs font-semibold uppercase text-green-700 mb-1">Suggested change</div>
      <div className="text-sm text-gray-800 whitespace-pre-wrap">{text}</div>
    </div>
  )
}

function MessageModal({
  label,
  isUser,
  content,
  suggestion,
  onClose,
}: {
  label: string
  isUser: boolean
  content: string
  suggestion?: string
  onClose: () => void
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden relative p-5">
        <button
          className="absolute top-3 right-3 p-1 rounded hover:bg-gray-100 text-gray-500"
          onClick={onClose}
          aria-label="Close"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
        <div className="text-xs font-bold uppercase mb-2 text-gray-500">{label}</div>
        <div className="flex-1 overflow-y-auto min-h-0">
          {isUser ? (
            <div className="whitespace-pre-wrap break-words text-sm">{content}</div>
          ) : (
            <MarkdownSections content={content} className={mdClasses} />
          )}
          {suggestion && <SuggestionBlock text={suggestion} />}
        </div>
      </div>
    </div>
  )
}

function agentLabel(step?: string): string {  if (!step) return 'assistant'
  const parts = step.split(':')
  if (parts.length === 1) return step
  if (parts[1] === 'verify') return `${parts[2]} review`
  if (parts[1] === 'consolidate') return 'consolidator'
  return step
}

function parseVerdict(content: string): { pass: boolean; issues?: Array<{ section?: string; problem: string; fix?: string }> } | null {
  const t = content.trim()
  if (!t.startsWith('{')) return null
  try {
    const parsed = JSON.parse(t)
    if (typeof parsed.pass === 'boolean') return parsed
  } catch {}
  return null
}

/**
 * Long user messages in the thread usually contain engine-injected context
 * (ticket, spec, plan, prompts) with the human-typed part at the end.
 * Split so the bubble shows the typed part; the rest is nested-collapsed.
 */
function splitUserContent(content: string): { main: string; context?: string } {
  if (content.length < 300) return { main: content }
  for (const marker of ['\n\nComment: ', '\n\nUser message: ', '\n\nWrite the ']) {
    const idx = content.indexOf(marker)
    if (idx > 0) {
      return { main: content.slice(idx + marker.length).trim(), context: content.slice(0, idx).trim() }
    }
  }
  return { main: content.slice(0, 200).trim() + '…', context: content }
}

function MessageRow({ msg, defaultCollapsed }: { msg: ActivityMessage; defaultCollapsed: boolean }) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [contextOpen, setContextOpen] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const isUser = msg.role === 'user'
  const isSteering = isUser && msg.content.startsWith('STEERING:')
  const isAnswer = isUser && /^ANSWER/.test(msg.content)
  const isQuestion = !isUser && msg.content.startsWith('QUESTION:')
  const verdict = !isUser ? parseVerdict(msg.content) : null

  let label = agentLabel(msg.step)
  let bubbleClass = 'bg-white border'
  let labelClass = 'text-gray-500'
  if (isUser) {
    label = 'you'
    bubbleClass = 'bg-indigo-100'
    labelClass = 'text-gray-500'
  }
  // Engine-generated prompts (generation, task, revise instructions) are role=user
  // in the thread but were not typed by the human — label them as engine prompts.
  const isEnginePrompt = isUser && !isSteering && !isAnswer && (
    /^Ticket: /m.test(msg.content) ||
    /^You are /.test(msg.content) ||
    /Write the [\w -]+\.?\s*$/m.test(msg.content)
  )
  if (isEnginePrompt) {
    label = `${agentLabel(msg.step)} · prompt`
    bubbleClass = 'bg-gray-100'
    labelClass = 'text-gray-400'
  }
  if (isSteering) {
    label = 'you · steering'
    bubbleClass = 'bg-indigo-50 border border-indigo-200'
    labelClass = 'text-indigo-600'
  }
  if (isAnswer) {
    label = 'you · answer'
    bubbleClass = 'bg-amber-50 border border-amber-200'
    labelClass = 'text-amber-700'
  }
  if (isQuestion) {
    label = `${agentLabel(msg.step)} · question`
    bubbleClass = 'bg-indigo-50 border border-indigo-200'
    labelClass = 'text-indigo-600'
  }

  let display = msg.content
  if (isSteering) display = msg.content.slice('STEERING:'.length).trim()
  if (isQuestion) display = msg.content.slice('QUESTION:'.length).trim()
  // SUGGESTION block (may span multiple lines) renders styled, not inline
  let suggestion: string | undefined
  if (!isUser && !isQuestion) {
    const m = display.match(/SUGGESTION:\s*([\s\S]+)$/i)
    if (m) {
      suggestion = m[1].trim()
      display = display.slice(0, m.index).trim()
    }
  }

  if (verdict) {
    return (
      <div className={`text-sm p-2 rounded border ${verdict.pass ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
        <div className={`text-xs font-bold uppercase mb-1 ${verdict.pass ? 'text-green-700' : 'text-red-700'}`}>
          {agentLabel(msg.step)} · {verdict.pass ? 'pass' : 'issues found'}
        </div>
        {!verdict.pass && Array.isArray(verdict.issues) && (
          <ul className="list-disc pl-4 space-y-1 text-red-800">
            {verdict.issues.map((i, idx) => (
              <li key={idx}>
                {i.section && <span className="font-medium">[{i.section}] </span>}
                {i.problem}
                {i.fix && <span className="text-red-600"> — {i.fix}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  // Full artifact documents live in the main pane — compact chip, expandable on demand
  const looksLikeDoc = !isUser && (display.length > 300 || /^#{1,6}\s/m.test(display))
  if (looksLikeDoc) {
    const lines = display.split('\n').length
    const docLabel = msg.kind === 'revision' ? 'revised document' : msg.kind === 'chat' ? 'response' : 'wrote document'
    return (
      <div className="text-xs px-2 py-1.5 rounded bg-gray-100 text-gray-500">
        <button
          className="font-bold uppercase flex items-center gap-1 cursor-pointer"
          onClick={() => setCollapsed((c) => !c)}
        >
          {agentLabel(msg.step)} · {docLabel} ({lines} lines)
          <span className="normal-case font-normal text-gray-400">{collapsed ? '▸ show' : '▾ hide'}</span>
        </button>
        {!collapsed && (
          <div className="mt-1 border-t border-gray-200 pt-1 relative">
            <div className="max-h-64 overflow-y-auto pr-5">
              <MarkdownSections content={display} className={mdClasses} />
              {suggestion && <SuggestionBlock text={suggestion} />}
            </div>
            {display.length > 600 && <ExpandButton onClick={() => setModalOpen(true)} />}
          </div>
        )}
        {modalOpen && (
          <MessageModal label={agentLabel(msg.step)} isUser={false} content={display} suggestion={suggestion} onClose={() => setModalOpen(false)} />
        )}
      </div>
    )
  }

  const isLong = display.length > 600
  const { main: userMain, context: userContext } = isUser ? splitUserContent(display) : { main: display, context: undefined }
  return (
    <div className={`text-sm p-2 rounded ${bubbleClass}`}>
      <button
        className={`text-xs font-bold uppercase mb-1 flex items-center gap-1 ${labelClass} ${isLong ? 'cursor-pointer' : 'cursor-default'}`}
        onClick={() => isLong && setCollapsed((c) => !c)}
        disabled={!isLong}
      >
        {label}
        {isLong && <span className="normal-case font-normal">{collapsed ? '▸ show' : '▾ hide'}</span>}
      </button>
      {(!collapsed || !isLong) && (
        <div className="relative">
          {isUser ? (
            <div>
              <div className="whitespace-pre-wrap break-words">{userMain}</div>
              {userContext && (
                <div className="mt-1">
                  <button
                    className="text-xs text-indigo-400 hover:text-indigo-600 flex items-center gap-1"
                    onClick={() => setContextOpen((o) => !o)}
                  >
                    {contextOpen ? '▾ hide context' : '▸ added context'}
                  </button>
                  {contextOpen && (
                    <div className="text-xs text-gray-500 whitespace-pre-wrap break-words max-h-32 overflow-y-auto mt-1 border-t border-indigo-100 pt-1">
                      {userContext}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <MarkdownSections content={display} className={mdClasses} />
          )}
          {suggestion && <SuggestionBlock text={suggestion} />}
          {isLong && <ExpandButton onClick={() => setModalOpen(true)} />}
        </div>
      )}
      {modalOpen && (
        <MessageModal label={label} isUser={isUser} content={display} suggestion={suggestion} onClose={() => setModalOpen(false)} />
      )}
    </div>
  )
}

function EventRow({ event }: { event: ActivityEvent }) {
  const [expanded, setExpanded] = useState(false)
  if (event.kind === 'thought') {
    return (
      <div className="text-xs text-gray-500 italic pl-2 border-l-2 border-indigo-200 py-1">
        <button
          className="not-italic font-semibold text-indigo-400 uppercase text-[10px] flex items-center gap-1 cursor-pointer"
          onClick={() => setExpanded((e) => !e)}
        >
          thinking · {agentLabel(event.step)}
          <span className="normal-case font-normal">{expanded ? '▾ hide' : '▸ show'}</span>
        </button>
        {expanded && (
          <div className="mt-0.5 [&_*]:text-xs [&_*]:text-gray-500 [&_*]:italic [&_pre]:bg-gray-100 [&_pre]:p-1 [&_pre]:rounded">
            <MarkdownSections content={event.text} />
          </div>
        )}
      </div>
    )
  }
  const dot =
    event.status === 'done' ? 'bg-green-400' : event.status === 'error' ? 'bg-red-400' : 'bg-indigo-400'
  return (
    <div className="flex items-start gap-2 text-xs text-gray-600 px-1">
      <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} />
      <span className="whitespace-pre-wrap break-words">{event.text}</span>
    </div>
  )
}

export function ChatPanel({
  activity,
  pendingTurn,
  ticketState,
}: {
  activity: FeedItem[]
  pendingTurn?: PendingTurn | null
  ticketState?: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)

  const visible = activity.filter((i) => i.kind === 'event' || i.msg.role !== 'system')

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [visible.length, pendingTurn])

  const isRunning = ticketState === 'running' || ticketState === 'queued'
  const awaitingInput = ticketState === 'awaiting_input'

  return (
    <div className="hidden lg:flex flex-col h-full bg-white rounded overflow-hidden">
      <div className="flex flex-col h-full p-4">
        <h2 className="font-semibold mb-2">
          Team activity
          {isRunning && <span className="ml-2 text-xs font-normal text-indigo-600">processing…</span>}
          {awaitingInput && <span className="ml-2 text-xs font-normal text-amber-600">needs your answer</span>}
        </h2>
        <div ref={scrollRef} className="flex-1 overflow-y-auto bg-gray-50 rounded p-3 space-y-2 min-h-0">
          {visible.length === 0 && !pendingTurn && (
            <div className="text-sm text-gray-400">No activity yet</div>
          )}
          {visible.map((item, idx) =>
            item.kind === 'event' ? (
              <EventRow key={idx} event={item.event} />
            ) : (
              <MessageRow key={idx} msg={item.msg} defaultCollapsed={item.msg.content.length > 300} />
            )
          )}
          {pendingTurn && (
            <div className="space-y-1">
              <div className="text-sm p-2 rounded bg-indigo-100">
                <div className="text-xs font-bold uppercase text-gray-500 mb-1">you</div>
                <div className="whitespace-pre-wrap">{pendingTurn.user}</div>
              </div>
              {pendingTurn.status === 'fetching' && (
                <div className="text-sm p-2 rounded bg-white border text-gray-500 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce [animation-delay:-0.3s]" />
                  <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce [animation-delay:-0.15s]" />
                  <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce" />
                </div>
              )}
              {pendingTurn.status === 'failed' && (
                <div className="text-sm p-2 rounded bg-red-50 border border-red-200 text-red-700">
                  <div className="text-xs font-bold uppercase text-red-600 mb-1">Error</div>
                  <div className="whitespace-pre-wrap">{pendingTurn.error}</div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
