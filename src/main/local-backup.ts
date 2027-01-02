import Database from 'better-sqlite3'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { toLocalDateKey } from '../../server/src/shared/recurring-period'
import { getDb, getRunningState, getSetting, setSetting, stopTimer, switchDatabase, upgradeDatabase } from './db'
import type { LocalBackupFile, LocalBackupInfo } from './db'

// 個人用のデータの自動バックアップと、そこから戻す処理。窓を閉じる・開き直すのは index.ts、起動時の案内は local-data.ts

const KEEP_DAILY = 14
const KEEP_BEFORE_RESTORE = 5
const RETRY_AFTER_MS = 60 * 60 * 1000
const MEGABYTE = 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
/** 戻したあと、保持期間の整理を休む日数。すぐ整理すると、取り戻した古いアーカイブや作業ログがまた消える */
const CLEANUP_PAUSE_DAYS = 7
const CLEANUP_PAUSED_UNTIL = 'cleanupPausedUntil'
const RESTORE_NOTICE = 'restoreNotice'

// この形の名前のファイルとフォルダだけを、HAKOBI が作ったものとして扱う（ほかは消さない・開かない）
const DAILY_FILE = /^hakobi-(\d{4}-\d{2}-\d{2})\.db$/
const BEFORE_RESTORE_FILE = /^hakobi-before-restore-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/
const TEMPORARY_FILE = /^\.hakobi-backup-[0-9a-f-]{36}\.tmp(?:-journal|-wal|-shm)?$/
const STAGING_DIR = /^\.hakobi-restore-[0-9a-f-]{36}$/
const SIDECARS = ['-wal', '-shm', '-journal']

const backupDir = (dataDir: string): string => path.join(dataDir, 'backups')
const liveDataDir = (): string => path.dirname(path.resolve(getDb().name))
const fileSize = (file: string): number => { try { return fs.statSync(file).size } catch { return 0 } }
const pad = (value: number): string => String(value).padStart(2, '0')
const clock = (date: Date): string => pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())

/** 取れない・戻せない理由。SQLite や OS の英語の文は、することが分かる文に替える */
function failureReason(error: unknown): string {
  const code = String((error as { code?: unknown } | null)?.code ?? '')
  if (/^(SQLITE_FULL|ENOSPC)/.test(code)) return 'ディスクの空きが足りません。'
  if (/^SQLITE_(NOTADB|CORRUPT)/.test(code)) return 'データのファイル（todo.db）に、壊れている所があります。'
  if (/^(SQLITE_BUSY|SQLITE_LOCKED|EBUSY)/.test(code)) return 'ほかのアプリがファイルを使っています。'
  if (/^(SQLITE_READONLY|SQLITE_PERM|SQLITE_CANTOPEN|EACCES|EPERM|EROFS|EEXIST|ENOTDIR)/.test(code)) return 'フォルダに書き込めません。フォルダの権限を確認してください。'
  if (/^(SQLITE_IOERR|EIO|ENOENT|UNKNOWN)/.test(code)) return 'ファイルを読み書きできません。ドライブや共有フォルダにつながっているか確認してください。'
  if (/^SQLITE_/.test(code)) return 'データの形を読み取れませんでした。'
  return error instanceof Error && error.message ? error.message : '理由は分かりませんでした。'
}

/** Windows では、ウイルス対策ソフトなどが書いたばかりのファイルを少しのあいだ開いていることがあるので、1秒ほど待つ */
function rename(from: string, to: string): void {
  for (let left = 10; ; left -= 1) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      if (left === 0 || !/^(EPERM|EACCES|EBUSY)$/.test(String((error as NodeJS.ErrnoException).code))) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}

function syncFile(file: string): void {
  // Windows では、書き込みで開いていないと fsync できない
  const descriptor = fs.openSync(file, 'r+')
  try { fs.fsyncSync(descriptor) } finally { fs.closeSync(descriptor) }
}

/** 空きが分からないとき（共有フォルダなど）は、調べずに進む */
function requireSpace(dir: string, bytes: number): void {
  let free: number
  try {
    const { bavail, bsize } = fs.statfsSync(dir)
    free = bavail * bsize
  } catch { return }
  if (Number.isFinite(free) && free < bytes) {
    throw new Error(`ディスクの空きが足りません（あと ${Math.ceil((bytes - free) / MEGABYTE)}MB 必要です）。`)
  }
}

/** -wal などがなくても、1つのファイルだけで開ける SQLite か（直接開くと -wal ができる形なら false） */
function isSingleFile(file: string): boolean {
  const header = Buffer.alloc(20)
  const descriptor = fs.openSync(file, 'r')
  try { fs.readSync(descriptor, header, 0, header.length, 0) } finally { fs.closeSync(descriptor) }
  return header.toString('latin1', 0, 16) === 'SQLite format 3\0' && header[18] === 1 && header[19] === 1
}

const isCorrupt = (error: unknown): boolean => /^SQLITE_(NOTADB|CORRUPT)/.test(String((error as { code?: unknown } | null)?.code))

function isUsable(file: string, readonly: boolean): boolean {
  let copy: Database.Database | null = null
  try {
    copy = new Database(file, { readonly, fileMustExist: true })
    return copy.pragma('quick_check', { simple: true }) === 'ok'
      && Boolean(copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Todos'").get())
  } catch (error) {
    if (isCorrupt(error)) return false
    throw error
  } finally { copy?.close() }
}

/** 今のデータを dir/name に書き出す。書き終えて確かめるまでは別の名前にしておく */
function writeSnapshot(dir: string, name: string): void {
  const temporary = path.join(dir, `.hakobi-backup-${randomUUID()}.tmp`)
  try {
    // VACUUM INTO は、まだ WAL にある変更も入れて1つのファイルにする
    getDb().prepare('VACUUM INTO ?').run(temporary)
    if (!isSingleFile(temporary) || !isUsable(temporary, true)) throw new Error('書き出したバックアップを確かめられませんでした。')
    syncFile(temporary)
    rename(temporary, path.join(dir, name))
  } finally {
    for (const suffix of ['', ...SIDECARS]) {
      try { fs.rmSync(temporary + suffix, { force: true }) } catch { /* 次に取るときに片付ける */ }
    }
  }
}

function describe(dir: string, name: string): LocalBackupFile | null {
  const day = DAILY_FILE.exec(name)
  const before = BEFORE_RESTORE_FILE.exec(name)
  if (!day && !before) return null
  if (day && toLocalDateKey(new Date(`${day[1]}T00:00:00`)) !== day[1]) return null
  try {
    const stat = fs.lstatSync(path.join(dir, name))
    if (!stat.isFile()) return null
    if (before) {
      const [year, month, date, hour, minute, second] = before.slice(1).map(Number)
      return { name, kind: 'before_restore', takenAt: new Date(year, month - 1, date, hour, minute, second).toISOString(), bytes: stat.size }
    }
    // ほかの場所から写したファイルは、更新日時が取った日と違うことがある
    const takenAt = toLocalDateKey(stat.mtime) === day![1] ? stat.mtime.toISOString() : day![1]
    return { name, kind: 'daily', takenAt, bytes: stat.size }
  } catch { return null }
}

/** 新しい順 */
function listBackups(dir: string): LocalBackupFile[] {
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return [] }
  const at = ({ takenAt }: LocalBackupFile): number => new Date(takenAt.length === 10 ? `${takenAt}T00:00:00` : takenAt).getTime()
  return names.map((name) => describe(dir, name)).filter((file): file is LocalBackupFile => file !== null)
    .sort((a, b) => at(b) - at(a) || (a.name < b.name ? 1 : -1))
}

/** 名前の日時が新しい順に keep 個を残す。spare は数を超えていても消さない */
function prune(dir: string, kind: LocalBackupFile['kind'], keep: number, spare: string[]): void {
  const names = listBackups(dir).filter((file) => file.kind === kind).map((file) => file.name).sort().reverse()
  for (const name of names.slice(keep)) {
    if (spare.includes(name)) continue
    try {
      for (const suffix of ['', ...SIDECARS]) fs.rmSync(path.join(dir, name + suffix), { force: true })
    } catch (error) { console.error('[HAKOBI] 古いバックアップを消せませんでした', name, error) }
  }
}

let failure: { dir: string; at: number; reason: string } | null = null

/** 今日の分がなければ取って、そのファイルのパスを返す。取れなくてもアプリは止めず、古い分も消さない */
export function runDailyBackup(now = new Date()): string | null {
  let dir = ''
  try {
    if (!getDb()?.open) return null
    dir = backupDir(liveDataDir())
    const name = `hakobi-${toLocalDateKey(now)}.db`
    const target = path.join(dir, name)
    if (fs.existsSync(target)) {
      failure = null
      return null
    }
    // 1分ごとに呼ばれるので、失敗したあとは重い処理を繰り返さない
    if (failure?.dir === dir && Math.abs(now.getTime() - failure.at) < RETRY_AFTER_MS) return null
    fs.mkdirSync(dir, { recursive: true })
    for (const leftover of fs.readdirSync(dir).filter((entry) => TEMPORARY_FILE.test(entry))) {
      try { fs.rmSync(path.join(dir, leftover), { force: true }) } catch { /* 使われていれば次に */ }
    }
    const live = getDb().name
    requireSpace(dir, (fileSize(live) + fileSize(`${live}-wal`)) * 2 + 200 * MEGABYTE)
    writeSnapshot(dir, name)
    failure = null
    prune(dir, 'daily', KEEP_DAILY, [name])
    return target
  } catch (error) {
    console.error('[HAKOBI] 自動バックアップを取れませんでした', error)
    failure = { dir, at: now.getTime(), reason: failureReason(error) }
    return null
  }
}

export function getLocalBackupInfo(): LocalBackupInfo {
  const directory = backupDir(liveDataDir())
  return {
    directory, keep: KEEP_DAILY, files: listBackups(directory),
    failure: failure?.dir === directory ? { at: new Date(failure.at).toISOString(), reason: failure.reason } : null
  }
}

/** 「1月2日 10:31」。今年でなければ年も付ける */
export function backupLabel({ takenAt }: LocalBackupFile, now = new Date()): string {
  const timed = takenAt.length > 10
  const date = new Date(timed ? takenAt : `${takenAt}T00:00:00`)
  return `${date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日`
    + (timed ? ` ${date.getHours()}:${pad(date.getMinutes())}` : '')
}

/** 戻した直後の1回だけ、画面に出す文を返す */
export function takeRestoreNotice(): { message: string; detail: string } | null {
  try {
    const text = getSetting(RESTORE_NOTICE)
    if (!text) return null
    getDb().prepare('DELETE FROM Settings WHERE key = ?').run(RESTORE_NOTICE)
    return JSON.parse(text) as { message: string; detail: string }
  } catch (error) {
    console.error('[HAKOBI] 戻したことの知らせを読めませんでした', error)
    return null
  }
}

export function isCleanupPaused(now = new Date()): boolean {
  const left = Date.parse(getSetting(CLEANUP_PAUSED_UNTIL) ?? '') - now.getTime()
  // 時計が先に進んでいたあいだに戻したときの、遠い先の日付は使わない
  return left > 0 && left <= (CLEANUP_PAUSE_DAYS + 1) * DAY_MS
}

const RETENTION_KEYS = ['archiveRetentionDays', 'workLogRetentionDays'] as const
type Retention = Partial<Record<typeof RETENTION_KEYS[number], string>>

/** 保持期間の設定。0 と数字でないものは「消さない」 */
function retentionDays(value: string | undefined): number {
  const days = parseInt(value ?? '', 10)
  return days > 0 ? days : Infinity
}

function discard(staging: string): void {
  if (!STAGING_DIR.test(path.basename(staging))) throw new Error('一時フォルダの場所を確認できません')
  try { fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  catch (error) { console.error('[HAKOBI] 戻すときの一時フォルダを消せませんでした', error) }
}

/** 戻したあとのデータで、古い時点のままだと困るものを直す（db.ts の今の接続が、戻す写しになっているあいだに呼ぶ） */
function adjustRestored(file: LocalBackupFile, now: Date, kept: string, retention: Retention): void {
  const db = getDb()
  const running = getRunningState()
  if (running) {
    // 何日も前に始めた計測が続いていることにしない。戻す直前まで計っていた分は、そこまでの記録として残す
    const until = new Date(file.takenAt)
    if (file.kind === 'before_restore' && until.getTime() > Date.parse(running.start_time)) stopTimer('', until)
    else db.prepare('DELETE FROM RunningState').run()
  }
  // 保持期間を延ばす前の時点に戻しても、消してよい範囲を広げない（長いほうを残す）
  for (const key of RETENTION_KEYS) {
    const current = retention[key]
    if (current !== undefined && retentionDays(current) > retentionDays(getSetting(key))) setSetting(key, current)
  }
  const reminders = db.prepare('DELETE FROM TodoReminders WHERE remind_at <= ?').run(now.toISOString()).changes
  const pausedUntil = new Date(now)
  pausedUntil.setDate(pausedUntil.getDate() + CLEANUP_PAUSE_DAYS)
  setSetting(CLEANUP_PAUSED_UNTIL, pausedUntil.toISOString())
  const cleans = RETENTION_KEYS.some((key) => Number.isFinite(retentionDays(getSetting(key))))
  setSetting(RESTORE_NOTICE, JSON.stringify({
    message: `${backupLabel(file, now)}の状態に戻しました`,
    detail: [
      kept,
      cleans ? `保持期間を過ぎたアーカイブや作業ログの自動削除は、${pausedUntil.getMonth() + 1}月${pausedUntil.getDate()}日まで止めています。残したいものがあれば、それまでに設定の保持期間を延ばしてください。` : '',
      reminders > 0 ? `「あとで知らせる」のうち、時刻を過ぎていた${reminders}件は取り消しました。` : ''
    ].filter(Boolean).join('\n\n')
  }))
}

/**
 * 控えの写しを一時フォルダに作り、今の版の形にそろえるところまで済ませる。今のデータにはまだ触らない。
 * 控えそのものは開かない（-wal ができたり、古い版の控えが書き換わったりしないように）
 */
function stageRestore(dataDir: string, name: unknown, now: Date, kept: string, retention: Retention = {}): { staging: string; file: LocalBackupFile } {
  const file = typeof name === 'string' ? describe(backupDir(dataDir), name) : null
  if (!file) throw new Error('選んだバックアップが見つかりません。')
  requireSpace(dataDir, file.bytes * 2 + 20 * MEGABYTE)
  const staging = path.join(dataDir, `.hakobi-restore-${randomUUID()}`)
  const copy = path.join(staging, 'todo.db')
  fs.mkdirSync(staging)
  try {
    fs.copyFileSync(path.join(backupDir(dataDir), file.name), copy, fs.constants.COPYFILE_EXCL)
    // 読み取り専用の印も写るので外す
    fs.chmodSync(copy, 0o600)
    if (!isUsable(copy, false)) throw new Error('このバックアップは壊れています。ほかの日のものを選んでください。')
    upgradeDatabase(staging, () => {
      adjustRestored(file, now, kept, retention)
      getDb().pragma('journal_mode = DELETE')
    })
    if (!isSingleFile(copy) || SIDECARS.some((suffix) => fs.existsSync(copy + suffix))) throw new Error('バックアップの写しを1つのファイルにできませんでした。')
    syncFile(copy)
    return { staging, file }
  } catch (error) {
    discard(staging)
    throw error
  }
}

/**
 * 今の todo.db（と -wal など）を retired の名前へよけて、用意した写しを置いて開く。
 * 失敗したら、よけたファイルを元の名前に戻してから投げる。Windows では開いているファイルの名前を変えられないので、接続を閉じてから呼ぶ
 */
function replaceDatabase(dataDir: string, staging: string, retired: (suffix: string) => string): void {
  const live = path.join(dataDir, 'todo.db')
  const staged = path.join(staging, 'todo.db')
  const moved: string[] = []
  let placed = false
  try {
    // 本体を先によける。-wal を先によけて途中で止まると、本体だけで開いて新しい変更が抜ける
    for (const suffix of ['', ...SIDECARS]) {
      if (!fs.existsSync(live + suffix)) continue
      rename(live + suffix, retired(suffix))
      moved.push(suffix)
    }
    rename(staged, live)
    placed = true
    switchDatabase(dataDir)
  } catch (error) {
    try {
      if (placed) for (const suffix of ['', ...SIDECARS]) if (fs.existsSync(live + suffix)) rename(live + suffix, staged + suffix)
      // 本体が最後（本体があれば、そろっていると分かる）
      for (const suffix of moved.reverse()) rename(retired(suffix), live + suffix)
    } catch (rollbackError) {
      console.error('[HAKOBI] 元のデータを戻せませんでした', rollbackError)
      throw Object.assign(new Error(`${failureReason(error)}\n元のデータは ${retired('')} にあります。`), { unrestored: true })
    }
    throw error
  }
}

/** 開けなかった・壊れていた todo.db を残すときの名前 */
function brokenName(dataDir: string, now: Date): (suffix: string) => string {
  const at = new Date(now)
  const name = (suffix: string): string => path.join(dataDir, `todo.db.broken-${toLocalDateKey(at).replace(/-/g, '')}-${clock(at)}${suffix}`)
  while (['', ...SIDECARS].some((suffix) => fs.existsSync(name(suffix)))) at.setSeconds(at.getSeconds() + 1)
  return name
}

function isLiveBroken(): boolean {
  try { return getDb().pragma('quick_check', { simple: true }) !== 'ok' } catch (error) { return isCorrupt(error) }
}

export interface PreparedRestore {
  /** 今のデータを控えに残す。できなければ投げる（何も変わっていない） */
  keepCurrent: () => void
  /** 今のデータと入れ替える。窓をすべて閉じてから呼ぶ。失敗したら元のデータに戻して、画面に出す文を返す */
  replace: () => string | null
  /** やめたときの片付け */
  cancel: () => void
}

/** 設定の「この時点に戻す」の用意。控えが使えなければ、ここで断る */
export function prepareRestore(name: unknown, now = new Date()): PreparedRestore {
  const dataDir = liveDataDir()
  const refuse = (error: unknown): Error => new Error(`戻せませんでした。データは変えていません。${failureReason(error)}`)
  // 今のデータが壊れていて控えを作れないときも戻せるように、そのときは元のファイルを名前を変えて残す
  const broken = isLiveBroken() ? brokenName(dataDir, now) : null
  const retention: Retention = {}
  try { for (const key of RETENTION_KEYS) retention[key] = getSetting(key) } catch { /* 壊れていて読めなければ、控えの値のまま */ }
  let staged: ReturnType<typeof stageRestore>
  try {
    staged = stageRestore(dataDir, name, now, broken ? `壊れていた元のファイルは、${broken('')} という名前で残しています。`
      : '戻す前のデータは、設定の「データ」→「バックアップ」に「戻す前のデータ」として残しています。', retention)
  } catch (error) {
    console.error('[HAKOBI] バックアップから戻せませんでした', error)
    throw refuse(error)
  }
  const { staging, file } = staged
  return {
    keepCurrent: () => {
      try {
        if (liveDataDir() !== dataDir) throw new Error('データの保存先が変わりました。')
        if (broken) return
        const dir = backupDir(dataDir)
        const live = getDb().name
        requireSpace(dir, fileSize(live) + fileSize(`${live}-wal`) + 20 * MEGABYTE)
        const at = new Date()
        const nameOf = (): string => `hakobi-before-restore-${toLocalDateKey(at)}-${clock(at)}.db`
        while (fs.existsSync(path.join(dir, nameOf()))) at.setSeconds(at.getSeconds() + 1)
        writeSnapshot(dir, nameOf())
        // いま選んだ控えは、数を超えていても残す
        prune(dir, 'before_restore', KEEP_BEFORE_RESTORE, [nameOf(), file.name])
      } catch (error) {
        console.error('[HAKOBI] 戻す前のデータを控えに残せませんでした', error)
        throw refuse(error)
      }
    },
    replace: () => {
      try {
        const previous = path.join(staging, 'previous')
        fs.mkdirSync(previous)
        getDb().close()
        replaceDatabase(dataDir, staging, broken ?? ((suffix) => path.join(previous, `todo.db${suffix}`)))
        discard(staging)
        return null
      } catch (error) {
        console.error('[HAKOBI] バックアップから戻せませんでした', error)
        // 一時フォルダに元のデータが残っているときは消さない（次に開いたときに recoverInterruptedRestore が戻す）
        if ((error as { unrestored?: boolean }).unrestored) return failureReason(error)
        try { switchDatabase(dataDir) } catch (reopenError) { console.error('[HAKOBI] 元のデータを開き直せませんでした', reopenError) }
        discard(staging)
        return `${failureReason(error)}\n元のデータに戻しました。`
      }
    },
    cancel: () => discard(staging)
  }
}

function stagingDirs(dataDir: string): string[] {
  try { return fs.readdirSync(dataDir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && STAGING_DIR.test(entry.name)).map((entry) => path.join(dataDir, entry.name)) }
  catch { return [] }
}

/** 戻している途中で電源が切れるなどして todo.db がよけたままなら、元の場所に戻す */
export function recoverInterruptedRestore(dataDir: string): void {
  const live = path.join(dataDir, 'todo.db')
  if (fs.existsSync(live)) return
  const previous = stagingDirs(dataDir).map((dir) => path.join(dir, 'previous', 'todo.db')).find((file) => fs.existsSync(file))
  if (!previous) return
  for (const suffix of [...SIDECARS, '']) if (fs.existsSync(previous + suffix)) rename(previous + suffix, live + suffix)
}

/** データを開けたあとに、途中で止まった「戻す」の一時フォルダを片付ける。よけたデータは、戻す前に控えへ残してある */
export function clearInterruptedRestore(dataDir: string): void {
  for (const dir of stagingDirs(dataDir)) discard(dir)
}

/** 起動時の案内で勧める、いちばん新しい使える自動バックアップ。PC の時計が先に進んでいた日の分（先の日付）は後回しにする */
export function newestUsableBackup(dataDir: string, now = new Date()): LocalBackupFile | null {
  const dir = backupDir(dataDir)
  const files = listBackups(dir)
  const isAhead = (file: LocalBackupFile): boolean => file.name > `hakobi-${toLocalDateKey(now)}.db`
  return [...files.filter((file) => !isAhead(file)), ...files.filter(isAhead)].find((file) => {
    if (file.kind !== 'daily') return false
    try { return isSingleFile(path.join(dir, file.name)) && isUsable(path.join(dir, file.name), true) } catch { return false }
  }) ?? null
}

/** 壊れた・なくなった todo.db の代わりに、バックアップから戻して開く。元のファイルは名前を変えて残す。失敗したら元のままで投げる */
export function restoreBrokenDatabase(dataDir: string, name: string, now = new Date()): void {
  const live = path.join(dataDir, 'todo.db')
  const broken = brokenName(dataDir, now)
  const renamed = ['', ...SIDECARS].some((suffix) => fs.existsSync(live + suffix))
  let staging: string | null = null
  try {
    staging = stageRestore(dataDir, name, now, renamed ? `開けなかった元のファイルは、${broken('')} という名前で残しています。` : '').staging
    replaceDatabase(dataDir, staging, broken)
  } catch (error) {
    console.error('[HAKOBI] バックアップから戻せませんでした', error)
    throw new Error(failureReason(error))
  } finally { if (staging) discard(staging) }
}
