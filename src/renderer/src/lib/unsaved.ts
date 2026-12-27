const checks = new Set<() => boolean>()

export function hasUnsavedChanges(): boolean {
  return [...checks].some(check => check())
}

function onUnload(event: BeforeUnloadEvent) {
  if (!hasUnsavedChanges()) return
  event.preventDefault()
  event.returnValue = true
}

function onCheck(event: Event) {
  if (hasUnsavedChanges()) event.preventDefault()
}

export function registerUnsaved(check: () => boolean): () => void {
  checks.add(check)
  // 旧チーム版は will-prevent-unload を扱えず、終了も再読み込みもできなくなる。
  if (!window.desktop || window.desktop.otherWindowHasDraft) window.addEventListener('beforeunload', onUnload)
  window.addEventListener('hakobi-check-drafts', onCheck)
  return () => {
    checks.delete(check)
    if (!checks.size) {
      window.removeEventListener('beforeunload', onUnload)
      window.removeEventListener('hakobi-check-drafts', onCheck)
    }
  }
}
