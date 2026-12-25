import { app } from 'electron'

/** PC の起動時に Windows が付ける印。これが付いていたら、窓を出さずにトレイで待つ */
export const LOGIN_ARGUMENT = '--hakobi-login'

/**
 * Electron 29 はパスを引用符で囲まない。空白（「Program Files」やユーザー名）で切れて、
 * 同じ場所にあるほかのアプリの登録を HAKOBI のものと読み違えるので、こちらで囲む
 */
const loginItem = (): { path: string; args: string[] } => ({ path: `"${process.execPath}"`, args: [LOGIN_ARGUMENT] })

/**
 * PC の起動時に始めるか。タスクマネージャーや Windows の設定からも切り替えられるので、いつも Windows の値を見る。
 * 変えられない環境（開発中や Windows 以外）では undefined
 */
export function launchesAtLogin(): boolean | undefined {
  if (process.platform !== 'win32' || !app.isPackaged) return undefined
  return app.getLoginItemSettings(loginItem()).executableWillLaunchAtLogin
}

export function setLaunchAtLogin(openAtLogin: boolean): void {
  if (launchesAtLogin() !== undefined) app.setLoginItemSettings({ openAtLogin, ...loginItem() })
  if (launchesAtLogin() !== openAtLogin) {
    throw new Error('PCの起動時に始める設定を変えられませんでした。Windows の設定の「アプリ」→「スタートアップ」を確認してください。')
  }
}
