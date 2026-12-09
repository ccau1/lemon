/**
 * Banner shown when agents raised clarification questions. Answering happens
 * through the QuestionWizard (batch) or one-by-one in the chat input.
 */
export default function TeamControlBar({
  pendingQuestions,
  onOpenWizard,
}: {
  workspaceId: string
  ticketId: string
  pendingQuestion?: { from: string; question: string; askedAt: string } | null
  pendingQuestions?: Array<{ from: string; question: string; askedAt: string }>
  ticketState?: string
  onOpenWizard?: () => void
}) {
  if (!pendingQuestions || pendingQuestions.length === 0) return null
  const first = pendingQuestions[0]
  return (
    <div className="mb-3 border border-amber-300 bg-amber-50 rounded p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wide text-amber-700 mb-1">
            {pendingQuestions.length === 1
              ? `Question from agent (${first.from})`
              : `${pendingQuestions.length} questions need your input`}
          </div>
          <p className="text-sm text-gray-800 whitespace-pre-wrap truncate">{first.question}</p>
        </div>
        {onOpenWizard && (
          <button
            className="bg-amber-600 text-white px-3 py-2 rounded text-sm shrink-0"
            onClick={onOpenWizard}
          >
            Answer
          </button>
        )}
      </div>
    </div>
  )
}
