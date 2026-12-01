import { useState } from 'react'
import { createIntentIds } from '@/lib/intent-id'

export function useIntentId() {
  const [ids] = useState(() => createIntentIds())
  return ids
}
