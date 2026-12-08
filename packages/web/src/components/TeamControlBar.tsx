export type PendingQuestion = {
  from: string
  question: string
  askedAt: string
}

/**
 * Banner shown when an agent raised a question. Answering happens through
 * the regular chat input (Team activity panel / section comment box),
 * which routes to the answer endpoint while the ticket is awaiting_input.
 */
export default function TeamControlBar({
  pendingQuestion,
}: {
  workspaceId: string
  ticketId: string
  pendingQuestion?: PendingQuestion | null
  ticketState?: string
}) {
  if (!pendingQuestion) return null
  return (
    <div className="mb-3 border border-amber-300 bg-amber-50 rounded p-3">
      <div className="flex items-center gap-2 mb-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-amber-700">
          Question from agent ({pendingQuestion.from})
        </span>
      </div>
      <p className="text-sm text-gray-800 whitespace-pre-wrap">{pendingQuestion.question}</p>
      <p className="text-xs text-amber-700 mt-2">Answer in the Team activity panel or the step's comment box.</p>
    </div>
  )
}
