import { createContext, useContext, useState, type ReactNode } from 'react'

type TodoDrawerContextValue = {
  open: boolean
  setOpen: (open: boolean) => void
  openTodoDrawer: () => void
}

const TodoDrawerContext = createContext<TodoDrawerContextValue>({
  open: false,
  setOpen: () => {},
  openTodoDrawer: () => {},
})

export function TodoDrawerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <TodoDrawerContext.Provider
      value={{
        open,
        setOpen,
        openTodoDrawer: () => setOpen(true),
      }}
    >
      {children}
    </TodoDrawerContext.Provider>
  )
}

export function useTodoDrawer() {
  return useContext(TodoDrawerContext)
}
