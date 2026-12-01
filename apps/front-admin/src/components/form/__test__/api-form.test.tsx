import { z } from 'zod'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type WriteResult } from '@/api/http'
import { ApiForm, TextField } from '@/components/form'

const schema = z.object({ name: z.string().min(1, '请填写名称') })

async function renderForm(
  onSubmit: (values: { name: string }) => Promise<WriteResult<null>>,
  onEdit?: () => void
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ApiForm
        schema={schema}
        defaultValues={{ name: '' }}
        successText='已保存'
        resetOnDone
        onEdit={onEdit}
        onSubmit={onSubmit}
      >
        {({ control }) => (
          <TextField control={control} name='name' label='名称' />
        )}
      </ApiForm>
    </QueryClientProvider>
  )
}

describe('ApiForm', () => {
  it('reports invalid input without sending it', async () => {
    const onSubmit = vi.fn()
    const screen = await renderForm(onSubmit)
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await expect.element(screen.getByText('请填写名称')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('locks the form while a write is pending and unlocks it afterwards', async () => {
    let finish = (_: WriteResult<null>) => {}
    const onSubmit = vi.fn(
      () =>
        new Promise<WriteResult<null>>((resolve) => {
          finish = resolve
        })
    )
    const screen = await renderForm(onSubmit)
    const name = screen.getByLabelText('名称')
    const save = screen.getByRole('button', { name: '保存' })
    await userEvent.fill(name, 'demo')
    await userEvent.click(save)

    await expect.element(save).toBeDisabled()
    await expect.element(name).toBeDisabled()
    expect(onSubmit).toHaveBeenCalledOnce()

    finish({ data: null, pending: false })
    await expect.element(save).toBeEnabled()
    await expect.element(name).toHaveValue('')
  })

  it('reports user edits but not the reset after a successful write', async () => {
    const onEdit = vi.fn()
    const screen = await renderForm(
      async () => ({ data: null, pending: false }),
      onEdit
    )
    const name = screen.getByLabelText('名称')
    await userEvent.fill(name, 'demo')
    expect(onEdit).toHaveBeenCalled()

    onEdit.mockClear()
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await expect.element(name).toHaveValue('')
    expect(onEdit).not.toHaveBeenCalled()
  })
})
