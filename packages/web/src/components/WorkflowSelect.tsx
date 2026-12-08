import { useQuery } from '@tanstack/react-query'
import { api } from '../api.ts'

export default function WorkflowSelect({
  workspaceId,
  value,
  onChange,
  className,
}: {
  workspaceId: string
  value: string
  onChange: (v: string) => void
  className?: string
}) {
  const { data } = useQuery({
    queryKey: ['workflows', workspaceId],
    queryFn: () => api.getWorkflows(workspaceId),
    enabled: !!workspaceId,
  })
  const workflows: Array<{ id: string; def: { name?: string } }> = data?.workflows ?? []
  if (workflows.length <= 1) return null
  return (
    <select
      className={className ?? 'border px-3 py-2 rounded'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      title="Workflow"
    >
      <option value="">Default workflow{data?.defaultWorkflow ? ` (${data.defaultWorkflow})` : ''}</option>
      {workflows.map((w) => (
        <option key={w.id} value={w.id}>
          {w.def.name ?? w.id}
        </option>
      ))}
    </select>
  )
}
