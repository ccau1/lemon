import { useState, useRef, useEffect, useMemo } from 'react'

export interface ErrorItem {
  type: string
  message: string
  step?: string | null
  taskId?: string
}

interface ErrorBannerProps {
  errors?: ErrorItem[]
  errorMessage?: string | null
  onDismiss?: () => void
}

function ErrorMessageBody({ message }: { message: string }) {
  const preRef = useRef<HTMLPreElement>(null)
  const [canScroll, setCanScroll] = useState(false)

  useEffect(() => {
    const checkScroll = () => {
      const el = preRef.current
      if (el) {
        setCanScroll(el.scrollHeight > el.clientHeight + 2)
      }
    }
    checkScroll()
    window.addEventListener('resize', checkScroll)
    return () => window.removeEventListener('resize', checkScroll)
  }, [message])

  return (
    <div className="relative">
      <pre
        ref={preRef}
        className={`text-xs text-red-800 font-mono whitespace-pre-wrap max-h-24 leading-relaxed select-text p-2 rounded bg-red-100/40 border border-red-200/60 ${
          canScroll ? 'overflow-y-scroll scrollbar-always-visible pr-3' : 'overflow-y-auto'
        }`}
      >
        {message}
      </pre>
      {canScroll && (
        <div className="absolute right-3 bottom-1.5 pointer-events-none text-[9px] font-sans font-medium text-red-600 bg-red-200/90 border border-red-300 rounded px-1 shadow-xs opacity-80">
          scroll for more ↓
        </div>
      )}
    </div>
  )
}

export function ErrorBanner({ errors = [], errorMessage, onDismiss }: ErrorBannerProps) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(new Set())
  const containerRef = useRef<HTMLDivElement>(null)

  const itemKey = (err: ErrorItem) => `${err.type}:${err.step ?? ''}:${err.taskId ?? ''}:${err.message}`

  // Unify and deduplicate incoming error items
  const allItems = useMemo(() => {
    const list: ErrorItem[] = []
    const seen = new Set<string>()

    for (const err of errors) {
      const key = `${err.type}:${err.message}`
      if (!seen.has(key)) {
        seen.add(key)
        list.push(err)
      }
    }

    if (errorMessage && !seen.has(`step:${errorMessage}`) && !seen.has(`unknown:${errorMessage}`)) {
      list.unshift({
        type: 'error',
        message: errorMessage,
      })
    }

    return list
  }, [errors, errorMessage])

  // Filter out any dismissed error (dismissed 1-by-1)
  const items = useMemo(() => {
    return allItems.filter((item) => !dismissedKeys.has(itemKey(item)))
  }, [allItems, dismissedKeys])

  // Sync scroll position when index changes
  const scrollTo = (index: number) => {
    if (!containerRef.current) return
    const clamped = Math.max(0, Math.min(items.length - 1, index))
    setCurrentIndex(clamped)
    const targetLeft = clamped * containerRef.current.clientWidth
    containerRef.current.scrollTo({ left: targetLeft, behavior: 'smooth' })
  }

  // Detect scroll events to update current index
  const handleScroll = () => {
    if (!containerRef.current) return
    const width = containerRef.current.clientWidth
    if (width === 0) return
    const newIdx = Math.round(containerRef.current.scrollLeft / width)
    if (newIdx !== currentIndex && newIdx >= 0 && newIdx < items.length) {
      setCurrentIndex(newIdx)
    }
  }

  // Dismiss currently visible error card
  const dismissCurrent = () => {
    if (items.length === 0) return
    const current = items[currentIndex]
    if (!current) return
    const nextDismissed = new Set(dismissedKeys)
    nextDismissed.add(itemKey(current))
    setDismissedKeys(nextDismissed)

    if (items.length <= 1) {
      onDismiss?.()
    } else if (currentIndex >= items.length - 1) {
      scrollTo(Math.max(0, items.length - 2))
    }
  }

  useEffect(() => {
    if (currentIndex >= items.length && items.length > 0) {
      setCurrentIndex(items.length - 1)
    }
  }, [items.length, currentIndex])

  if (items.length === 0) return null

  return (
    <div className="mb-4 bg-red-50 border border-red-200 rounded-lg shadow-xs overflow-hidden flex flex-col">
      {/* Top Header: Title, Navigation, and Dismiss Current */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-red-100 bg-red-100/50 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-red-800 uppercase tracking-wide">
            {items.length > 1 ? `Errors (${currentIndex + 1}/${items.length})` : 'Error'}
          </span>
          {items.length > 1 && (
            <div className="flex items-center gap-1">
              {items.map((_, idx) => (
                <button
                  key={idx}
                  onClick={() => scrollTo(idx)}
                  className={`h-1.5 rounded-full transition-all cursor-pointer ${
                    idx === currentIndex ? 'w-4 bg-red-600' : 'w-1.5 bg-red-300 hover:bg-red-400'
                  }`}
                  aria-label={`Jump to error ${idx + 1}`}
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {items.length > 1 && (
            <div className="flex items-center gap-0.5">
              <button
                disabled={currentIndex === 0}
                onClick={() => scrollTo(currentIndex - 1)}
                className="p-0.5 rounded text-red-700 hover:bg-red-200/60 disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                aria-label="Previous error"
                title="Previous error"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </button>
              <button
                disabled={currentIndex === items.length - 1}
                onClick={() => scrollTo(currentIndex + 1)}
                className="p-0.5 rounded text-red-700 hover:bg-red-200/60 disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer disabled:cursor-not-allowed"
                aria-label="Next error"
                title="Next error"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </button>
            </div>
          )}
          <button
            onClick={dismissCurrent}
            className="text-red-500 hover:text-red-800 hover:bg-red-200/60 rounded px-1 py-0.5 text-xs font-semibold leading-none ml-1 cursor-pointer flex items-center gap-1"
            aria-label="Dismiss this error"
            title="Dismiss this error"
          >
            <span>✕</span>
          </button>
        </div>
      </div>

      {/* Snap Scroll Body */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="flex overflow-x-auto snap-x snap-mandatory scroll-smooth pb-1"
      >
        {items.map((err, idx) => (
          <div
            key={idx}
            className="min-w-full snap-start px-3 py-2 flex flex-col justify-center box-border"
          >
            <div className="flex items-center gap-2 mb-1.5 text-xs">
              <span className="font-medium text-red-900 capitalize bg-red-200/70 px-1.5 py-0.5 rounded">
                {err.type.replace(/_/g, ' ')}
              </span>
              {err.step && (
                <span className="text-red-700 font-mono text-[11px] bg-red-100 px-1 py-0.5 rounded border border-red-200">
                  step: {err.step}
                </span>
              )}
              {err.taskId && (
                <span className="text-red-700 font-mono text-[11px] bg-red-100 px-1 py-0.5 rounded border border-red-200">
                  task: {err.taskId.slice(0, 8)}
                </span>
              )}
            </div>
            <ErrorMessageBody message={err.message} />
          </div>
        ))}
      </div>
    </div>
  )
}
