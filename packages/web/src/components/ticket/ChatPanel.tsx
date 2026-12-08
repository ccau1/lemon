import { useRef, useEffect, useState } from 'react'
import MarkdownSections from '../MarkdownSections.tsx'

const mdClasses = 'text-sm [&_h1]:text-base [&_h1]:font-bold [&_h2]:text-sm [&_h2]:font-bold [&_h3]:text-sm [&_h3]:font-semibold [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_pre]:bg-gray-800 [&_pre]:text-gray-100 [&_pre]:p-2 [&_pre]:rounded [&_pre]:overflow-x-auto [&_pre]:text-xs [&_code]:bg-gray-200 [&_code]:px-1 [&_code]:rounded [&_code]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_blockquote]:border-l-2 [&_blockquote]:border-gray-300 [&_blockquote]:pl-2 [&_blockquote]:text-gray-500 [&_table]:text-xs [&_th]:border [&_th]:px-2 [&_td]:border [&_td]:px-2'

export type ActivityMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
  step?: string
  modelId?: string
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

function agentLabel(step?: string): string {
  if (!step) return 'assistant'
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

function MessageRow({ msg, defaultCollapsed }: { msg: ActivityMessage; defaultCollapsed: boolean }) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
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

  // Full artifact documents live in the main pane — compact static chip here
  const looksLikeDoc = !isUser && (msg.content.length > 300 || /^#{1,6}\s/m.test(msg.content))
  if (looksLikeDoc) {
    const lines = msg.content.split('\n').length
    return (
      <div className="text-xs px-2 py-1.5 rounded bg-gray-100 text-gray-500">
        <span className="font-bold uppercase">{agentLabel(msg.step)}</span> · wrote document ({lines} lines)
      </div>
    )
  }

  const isLong = display.length > 600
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
        isUser
          ? <div className="whitespace-pre-wrap break-words">{display}</div>
          : <MarkdownSections content={display} className={mdClasses} />
      )}
    </div>
  )
}

function EventRow({ event }: { event: ActivityEvent }) {
  if (event.kind === 'thought') {
    return (
      <div className="text-xs text-gray-500 italic pl-2 border-l-2 border-indigo-200 py-1">
        <div className="not-italic font-semibold text-indigo-400 uppercase text-[10px] mb-0.5">
          thinking · {agentLabel(event.step)}
        </div>
        <div className="max-h-24 overflow-hidden [&_*]:text-xs [&_*]:text-gray-500 [&_*]:italic [&_pre]:bg-gray-100 [&_pre]:p-1 [&_pre]:rounded">
          <MarkdownSections content={event.text} />
        </div>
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
  onSendChat,
  isChatPending,
  ticketState,
}: {
  activity: FeedItem[]
  pendingTurn?: PendingTurn | null
  onSendChat?: (message: string) => void
  isChatPending?: boolean
  ticketState?: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [input, setInput] = useState('')

  const visible = activity.filter((i) => i.kind === 'event' || i.msg.role !== 'system')

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [visible.length, pendingTurn])

  const isRunning = ticketState === 'running' || ticketState === 'queued'
  const awaitingInput = ticketState === 'awaiting_input'
  const canSend = !!onSendChat && ticketState !== 'done'
  const placeholder = isChatPending
    ? 'Working...'
    : awaitingInput
    ? "Answer the AI's question..."
    : isRunning
    ? 'Steer the team while it works...'
    : 'Comment to revise this step...'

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
        {canSend && (
          <div className="mt-3 shrink-0">
            <textarea
              rows={1}
              className="w-full border border-gray-400 bg-white text-gray-900 placeholder-gray-400 px-3 py-2 rounded text-sm resize-none"
              placeholder={placeholder}
              value={input}
              disabled={isChatPending}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && input.trim() && !isChatPending) {
                  e.preventDefault()
                  onSendChat!(input.trim())
                  setInput('')
                }
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
