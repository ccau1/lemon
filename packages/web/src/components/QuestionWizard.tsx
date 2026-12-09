import { useState } from 'react'

export type WizardQuestion = {
  from: string
  question: string
  askedAt: string
}

/**
 * Batch clarification wizard: step through each question, then review a
 * summary and confirm once. Empty answers mean "no preference — the AI
 * decides".
 */
export default function QuestionWizard({
  questions,
  submitting,
  onSubmit,
  onClose,
}: {
  questions: WizardQuestion[]
  submitting?: boolean
  onSubmit: (answers: Array<{ question: string; answer: string }>) => void
  onClose: () => void
}) {
  const [idx, setIdx] = useState(0)
  const [answers, setAnswers] = useState<string[]>(questions.map(() => ''))
  const [reviewing, setReviewing] = useState(false)

  const current = questions[idx]
  const isLast = idx === questions.length - 1

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white rounded-lg shadow-xl w-full max-w-xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 pt-4 pb-2 border-b">
          <h3 className="font-semibold text-gray-900">
            {reviewing ? 'Review your answers' : `Clarification ${idx + 1} of ${questions.length}`}
          </h3>
          <button className="text-gray-400 hover:text-gray-600" onClick={onClose} aria-label="Close">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {!reviewing && (
          <div className="px-5 py-4 flex-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-amber-700 mb-1">
              From agent ({current.from})
            </div>
            <p className="text-sm text-gray-800 whitespace-pre-wrap mb-3">{current.question}</p>
            <textarea
              className="w-full border border-gray-300 px-3 py-2 rounded text-sm bg-white text-gray-900 resize-none"
              rows={3}
              placeholder="Your answer... (leave empty to let the AI decide)"
              value={answers[idx]}
              onChange={(e) => setAnswers((prev) => prev.map((a, i) => (i === idx ? e.target.value : a)))}
              autoFocus
            />
            <div className="flex justify-between mt-4">
              <button
                className="px-4 py-2 rounded text-sm text-gray-700 hover:bg-gray-100 disabled:opacity-40"
                disabled={idx === 0}
                onClick={() => setIdx((i) => i - 1)}
              >
                Back
              </button>
              <button
                className="bg-indigo-600 text-white px-4 py-2 rounded text-sm"
                onClick={() => (isLast ? setReviewing(true) : setIdx((i) => i + 1))}
              >
                {isLast ? 'Review answers' : 'Next'}
              </button>
            </div>
            <div className="flex gap-1 mt-3 justify-center">
              {questions.map((_, i) => (
                <span
                  key={i}
                  className={`w-2 h-2 rounded-full ${i === idx ? 'bg-indigo-600' : answers[i].trim() ? 'bg-green-400' : 'bg-gray-300'}`}
                />
              ))}
            </div>
          </div>
        )}

        {reviewing && (
          <div className="px-5 py-4 flex-1">
            <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
              {questions.map((q, i) => (
                <div key={i} className="border rounded p-3">
                  <p className="text-xs text-gray-500 mb-1">{q.question}</p>
                  <p className="text-sm text-gray-900 whitespace-pre-wrap">
                    {answers[i].trim() || <span className="italic text-gray-400">No preference — AI decides</span>}
                  </p>
                  <button
                    className="text-xs text-indigo-600 hover:text-indigo-800 mt-1"
                    onClick={() => { setIdx(i); setReviewing(false) }}
                  >
                    Edit
                  </button>
                </div>
              ))}
            </div>
            <div className="flex justify-between mt-4">
              <button
                className="px-4 py-2 rounded text-sm text-gray-700 hover:bg-gray-100"
                onClick={() => setReviewing(false)}
              >
                Back
              </button>
              <button
                className="bg-green-600 text-white px-4 py-2 rounded text-sm disabled:opacity-50"
                disabled={submitting}
                onClick={() => onSubmit(questions.map((q, i) => ({ question: q.question, answer: answers[i].trim() })))}
              >
                {submitting ? 'Submitting...' : 'Confirm & submit'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
