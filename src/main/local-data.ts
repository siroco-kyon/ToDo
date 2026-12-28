import { dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import { brokenConfig, getDataDir, getDefaultDataDir, setDataDir } from './config'
import { switchDatabase } from './db'

interface Problem { message: string; reason: string; dir: string }

const dbFile = (dir: string): string => path.join(dir, 'todo.db')

/** 開けなかった理由。SQLite や Windows の英語の文は、することが分かる文に替える */
export function openFailureReason(error: unknown): string {
  const code = String((error as { code?: unknown } | null)?.code ?? '')
  if (/^SQLITE_(NOTADB|CORRUPT)/.test(code)) return 'データのファイル（todo.db）が壊れています。'
  if (/^SQLITE_(BUSY|LOCKED)/.test(code)) return 'データのファイル（todo.db）を、ほかのアプリが使っています。'
  if (/^SQLITE_(READONLY|PERM)|^(EACCES|EPERM|EROFS)$/.test(code)) return 'フォルダに書き込めません。フォルダの権限を確認してください。'
  if (/^SQLITE_FULL|^ENOSPC$/.test(code)) return 'ディスクの空きが足りません。'
  if (/^SQLITE_(CANTOPEN|IOERR)|^(ENOENT|ENOTDIR|EIO|UNKNOWN)$/.test(code)) return 'データのファイル（todo.db）を読めません。ドライブや共有フォルダにつながっているか確認してください。'
  return error instanceof Error ? error.message : '理由は分かりませんでした。'
}

/** 開いて問題がなければ null。空の一覧で始めてしまう前に、前のデータがあるかを確かめる */
function openDataDir(dir: string, commit?: () => void, allowNew = false): Problem | null {
  if (!allowNew && !fs.existsSync(dbFile(dir))) {
    return fs.existsSync(dir)
      ? { dir, message: `前の保存先 ${dir} に、HAKOBIのデータ（todo.db）が見つかりません`, reason: 'ファイルが移されたか、名前が変わった可能性があります。' }
      : { dir, message: `前の保存先 ${dir} が見つかりません`, reason: 'フォルダが移されたか、ドライブや共有フォルダにつながっていない可能性があります。' }
  }
  try {
    // 中身のない todo.db は、そのまま開くと新しいデータとして書き込まれてしまう
    if (fs.existsSync(dbFile(dir)) && fs.statSync(dbFile(dir)).size === 0) throw Object.assign(new Error(), { code: 'SQLITE_NOTADB' })
    switchDatabase(dir, commit)
    return null
  } catch (error) {
    console.error('[HAKOBI] 保存先を開けませんでした', dir, error)
    return { dir, message: `保存先 ${dir} を開けません`, reason: openFailureReason(error) }
  }
}

function openConfigured(): Problem | null {
  const broken = brokenConfig()
  if (!broken) return openDataDir(getDataDir())
  const known = broken.dataDir
  const usual = getDefaultDataDir()
  const hint = known ? `前の保存先は ${known} のようです。「別のフォルダを選ぶ」で、そのフォルダを選んでください。`
    : fs.existsSync(dbFile(usual)) ? `いつもの保存先 ${usual} にはデータがあります。「別のフォルダを選ぶ」で、そのフォルダか、保存先を移していたときは移した先を選んでください。`
      : '「別のフォルダを選ぶ」で、前の保存先を選んでください。'
  return { dir: known ?? usual, message: '前の保存先が分かりません', reason: `保存先を書いた設定ファイル（${broken.file}）が壊れています。${hint}` }
}

/** 選んだフォルダを開けたので、次からの保存先にする。読めなかった設定ファイルは控えを残す */
function commitDataDir(dir: string): void {
  const broken = brokenConfig()
  if (broken) fs.copyFileSync(broken.file, `${broken.file}.broken`)
  setDataDir(dir)
}

function pickDataDir(current: string): { dir: string; isNew: boolean } | null {
  const picked = dialog.showOpenDialogSync({
    title: 'データ保存フォルダを選択', properties: ['openDirectory', 'createDirectory'],
    ...(fs.existsSync(current) ? { defaultPath: current } : {})
  })?.[0]
  if (!picked) return null
  if (fs.existsSync(dbFile(picked))) return { dir: picked, isNew: false }
  const start = dialog.showMessageBoxSync({
    type: 'question', title: 'HAKOBI — データの保存先', message: `${picked} には、HAKOBIのデータ（todo.db）がありません`,
    detail: 'このフォルダで、タスクのない状態から新しく始めますか？前の保存先のデータは変えません。',
    buttons: ['戻る', '新しく始める'], defaultId: 0, cancelId: 0
  }) === 1
  return start ? { dir: picked, isNew: true } : null
}

/**
 * 個人用のデータを開く。開けないときや前の保存先が見つからないときは、空の一覧で始めずに案内を出す。
 * ここでは今あるファイルを消したり書き換えたりしない。「終了」を選んだら false。
 */
export function openLocalData(): boolean {
  let open = openConfigured
  for (;;) {
    const problem = open()
    if (!problem) return true
    const choice = dialog.showMessageBoxSync({
      type: 'error', title: 'HAKOBI — データの保存先', message: problem.message,
      detail: `${problem.reason}\n\nデータは変えていません。別のフォルダを選んでも、元のデータはそのまま残ります。`,
      buttons: ['もう一度試す', '別のフォルダを選ぶ', '終了'], defaultId: 0, cancelId: 2, noLink: true
    })
    if (choice === 2) return false
    if (choice !== 1) continue
    const picked = pickDataDir(problem.dir)
    // 開けたときだけ保存先を切り替える
    if (picked) open = () => openDataDir(picked.dir, () => commitDataDir(picked.dir), picked.isNew)
  }
}
