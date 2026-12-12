import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api.ts'
import ModelsTab from './ModelsTab.tsx'

vi.mock('../api.ts', () => ({
  api: {
    getModels: vi.fn(async () => []),
    getCliModelCatalog: vi.fn(),
    createModel: vi.fn(),
  },
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

async function addModel(provider: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModelsTab />
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Add Model' }))
  fireEvent.click(await screen.findByText(provider))
  return within(await screen.findByRole('dialog'))
}

describe('subscription model picker', () => {
  it.each([
    ['Claude Code', 'claude-code-cli', 'sonnet[1m]', 'Claude Sonnet', 'claude:sonnet[1m]'],
    ['Grok CLI', 'grok-cli', 'claude-sonnet', 'Claude Sonnet', 'grok:claude-sonnet'],
    ['Kimi Code', 'kimi-code-cli', 'kimi-code/k3,thinking', 'K3 (thinking)', 'kimi:kimi-code/k3,thinking'],
  ])('saves discovered %s models for execution', async (label, provider, id, name, modelId) => {
    vi.mocked(api.getCliModelCatalog).mockResolvedValue([{ id, name }])
    const wizard = await addModel(label)
    await wizard.findByRole('option', { name })
    fireEvent.change(wizard.getByRole('combobox', { name: 'Model' }), { target: { value: modelId } })
    fireEvent.click(wizard.getByRole('button', { name: 'Add Model' }))
    await waitFor(() => expect(api.createModel).toHaveBeenCalledWith(
      { name, provider, modelId },
      expect.anything(),
    ))
  })

  it('saves the exact model ID reported by Copilot CLI', async () => {
    vi.mocked(api.getCliModelCatalog).mockResolvedValue([
      { id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro' },
    ])
    const wizard = await addModel('GitHub Copilot CLI')
    await wizard.findByRole('option', { name: 'Gemini 3 Pro' })
    fireEvent.change(wizard.getByRole('combobox', { name: 'Model' }), { target: { value: 'gemini-3-pro-preview' } })
    fireEvent.click(wizard.getByRole('button', { name: 'Add Model' }))
    await waitFor(() => expect(api.createModel).toHaveBeenCalledWith(
      { name: 'Gemini 3 Pro', provider: 'copilot-cli', modelId: 'gemini-3-pro-preview' },
      expect.anything(),
    ))
  })

  it('keeps manual entry usable when Gemini discovery fails', async () => {
    vi.mocked(api.getCliModelCatalog).mockRejectedValue(new Error('CLI unavailable'))
    const wizard = await addModel('Gemini CLI')
    await wizard.findByRole('alert')
    fireEvent.change(wizard.getByRole('combobox', { name: 'Model' }), { target: { value: '' } })
    const save = wizard.getByRole('button', { name: 'Add Model' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(wizard.getByRole('textbox', { name: 'Manual model ID or command' }), {
      target: { value: 'gemini:pro' },
    })
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => expect(api.createModel).toHaveBeenCalledWith(
      { name: 'Gemini CLI', provider: 'gemini-cli', modelId: 'gemini:pro' },
      expect.anything(),
    ))
  })
})
