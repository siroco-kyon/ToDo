/** 開いているこの画面の版（起動スクリプトの URL）。配信中の版と違えば、開いたあとに更新されている */
export const loadedWebVersion = typeof document === 'undefined' ? null
  : document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null

/** サーバーにつながっていて、画面を配信できるか。つながらないときも投げずに ready: false を返す */
export async function readServerState(): Promise<{ ready: boolean; webVersion?: string }> {
  try {
    const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    const status = response.ok && await response.json() as { ok?: boolean; webReady?: boolean; webVersion?: string }
    return status && status.ok && status.webReady !== false ? { ready: true, webVersion: status.webVersion } : { ready: false }
  } catch {
    return { ready: false }
  }
}
