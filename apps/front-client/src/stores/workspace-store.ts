import { create } from 'zustand'

const storageKey = 'stg-client-workspace'

type WorkspaceSelection = {
  orgId: string | null
  billingAccountId: string | null
}

type WorkspaceState = WorkspaceSelection & {
  setOrg: (orgId: string | null, billingAccountId?: string | null) => void
  setBillingAccount: (billingAccountId: string | null) => void
  reset: () => void
}

function readSelection(): WorkspaceSelection {
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (!raw) return { orgId: null, billingAccountId: null }
    const parsed = JSON.parse(raw) as Partial<WorkspaceSelection>
    return {
      orgId: typeof parsed.orgId === 'string' ? parsed.orgId : null,
      billingAccountId:
        typeof parsed.billingAccountId === 'string'
          ? parsed.billingAccountId
          : null,
    }
  } catch {
    return { orgId: null, billingAccountId: null }
  }
}

function writeSelection(selection: WorkspaceSelection) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(selection))
  } catch {
    return
  }
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => ({
  ...readSelection(),
  setOrg: (orgId, billingAccountId) => {
    const next: WorkspaceSelection = {
      orgId,
      billingAccountId:
        billingAccountId === undefined ? null : billingAccountId,
    }
    writeSelection(next)
    set(next)
  },
  setBillingAccount: (billingAccountId) => {
    const next: WorkspaceSelection = {
      orgId: get().orgId,
      billingAccountId,
    }
    writeSelection(next)
    set({ billingAccountId })
  },
  reset: () => {
    const next: WorkspaceSelection = { orgId: null, billingAccountId: null }
    writeSelection(next)
    set(next)
  },
}))
