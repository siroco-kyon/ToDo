import type { QuickWriteMode } from '../../src/shared/desktop'

/** すぐ書く小さな画面の開き方。write は「進捗を書く」「つぶやく」を選んで開いたときだけ付く */
export interface QuickTarget { todoId: string; write?: QuickWriteMode }

const listeners = new Set<(target: QuickTarget) => void>()
let queuedTarget: QuickTarget | null = null

export function readQuickTarget(hash: string): QuickTarget {
  const query = new URLSearchParams(hash.split('?')[1] ?? '')
  const write = query.get('write')
  return { todoId: query.get('todo') ?? '', write: write === 'tweet' || write === 'progress' ? write : undefined }
}

function deliver(target: QuickTarget): void {
  if (!target.todoId && !target.write) return
  if (!listeners.size) queuedTarget = target
  else for (const listener of [...listeners]) listener(target)
}

// Installed before AuthGate resolves. Reopening a loading window must not lose its target.
window.desktop?.onCommand((command) => {
  if (command.type === 'progress-target') deliver({ todoId: command.todoId ?? '', write: command.write })
})
window.addEventListener('hashchange', () => {
  if (location.hash.split('?')[0] !== '#hakobi-progress') return
  deliver(readQuickTarget(location.hash))
})

export function subscribeProgressTarget(listener: (target: QuickTarget) => void): () => void {
  listeners.add(listener)
  if (queuedTarget) { const target = queuedTarget; queuedTarget = null; listener(target) }
  return () => { listeners.delete(listener) }
}
