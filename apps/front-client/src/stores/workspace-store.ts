import { create } from 'zustand'

const storageKey = 'stg-client-workspace-v6'

type WorkspaceState = {
  orgId: string | null
  setOrg: (orgId: string | null) => void
  reset: () => void
}

function readOrgId(): string | null {
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { orgId?: unknown }
    return typeof parsed.orgId === 'string' && parsed.orgId.length > 0
      ? parsed.orgId
      : null
  } catch {
    return null
  }
}

function writeOrgId(orgId: string | null) {
  try {
    if (orgId) sessionStorage.setItem(storageKey, JSON.stringify({ orgId }))
    else sessionStorage.removeItem(storageKey)
  } catch {
    return
  }
}

export const useWorkspaceStore = create<WorkspaceState>()((set) => ({
  orgId: readOrgId(),
  setOrg: (orgId) => {
    writeOrgId(orgId)
    set({ orgId })
  },
  reset: () => {
    writeOrgId(null)
    set({ orgId: null })
  },
}))
