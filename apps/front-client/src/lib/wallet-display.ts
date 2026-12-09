import { type ClientWallet } from '@/api/billing'

export function resolvePersonalWalletAtoms(wallet?: ClientWallet | null) {
  if (!wallet) return undefined
  if (wallet.enterprise_managed) {
    if (wallet.self_member_available_atoms !== undefined) {
      return wallet.self_member_available_atoms
    }
    if (wallet.member_available_atoms !== undefined) {
      return wallet.member_available_atoms
    }
  }
  return wallet.available_atoms
}

export function resolvePersonalReservedAtoms(wallet?: ClientWallet | null) {
  if (!wallet) return undefined
  if (wallet.enterprise_managed) {
    if (wallet.self_member_reserved_atoms !== undefined) {
      return wallet.self_member_reserved_atoms
    }
    if (wallet.member_reserved_atoms !== undefined) {
      return wallet.member_reserved_atoms
    }
  }
  return wallet.reserved_atoms
}

export function resolvePersonalSpentAtoms(wallet?: ClientWallet | null) {
  if (!wallet) return undefined
  if (
    wallet.enterprise_managed &&
    wallet.self_member_spent_atoms !== undefined
  ) {
    return wallet.self_member_spent_atoms
  }
  return wallet.spent_atoms
}
