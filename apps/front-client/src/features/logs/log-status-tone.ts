export function httpStatusToneClass(status: number): string {
  if (status >= 200 && status < 300) {
    return 'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
  }
  if (status >= 400 && status < 500) {
    return 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
  }
  return 'border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-300'
}
