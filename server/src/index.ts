import http from 'http'
import path from 'path'
import fs from 'fs'
import express from 'express'
import cookieParser from 'cookie-parser'
import { DESKTOP_DIST_DIR, PORT, WEB_DIST_DIR } from './config'
import { initDb } from './db/connection'
import { attachUser, cleanupExpiredSessions, seedAdminUser } from './auth'
import { broadcastDataChanged, initRealtime, sendNotificationChanged } from './realtime'
import { resetRecurringSubTasks } from './db/subtasks'
import { countUnreadNotifications, runReminders, runReportReminders } from './db/notifications'
import { runDailyBackup } from './backup'
import { toLocalDateKey } from './shared/recurring-period'
import { authRouter } from './routes/auth'
import { dataRouter } from './routes/data'
import { createDesktopReleaseRouter } from './routes/desktopRelease'
import { usersRouter } from './routes/users'

initDb()
cleanupExpiredSessions()
seedAdminUser()

const app = express()
app.use(express.json({ limit: '2mb' }))
app.use(cookieParser())
app.use(attachUser)

// Vite が HTML に書き込む内容ハッシュ付きのエントリー。配信中の差し替えにも追従する。
function webStatus() {
  try {
    const html = fs.readFileSync(path.join(WEB_DIST_DIR, 'index.html'), 'utf8')
    return { webReady: true, webVersion: html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/)?.[1] }
  } catch {
    return { webReady: false }
  }
}

app.get('/api/health', (_req, res) => {
  // desktopProtocol: デスクトップ版が使える機能の版。1 = タイマー・進捗入力、2 = 操作がなかった時間を除く（/desktop/timer/cut）
  res.json({ ok: true, time: new Date().toISOString(), desktopProtocol: 2,
    ...webStatus() })
})

// デスクトップ版インストーラーの配布はログイン不要。認証が必要な dataRouter（/api 以下すべて）より前に置く。
app.use('/api/desktop-release', createDesktopReleaseRouter(DESKTOP_DIST_DIR))

app.use('/api/auth', authRouter)
app.use('/api/users', usersRouter)
app.use('/api', dataRouter)

// Static web app (built separately into dist-web). Served when present.
if (fs.existsSync(WEB_DIST_DIR)) {
  app.use(express.static(WEB_DIST_DIR))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next()
    res.sendFile(path.join(WEB_DIST_DIR, 'index.html'))
  })
}

const server = http.createServer(app)
initRealtime(server)

// 1日1回の自動バックアップ。今日の分がなければ取る（起動したときと、1分ごとの点検で確かめる）
function backupIfNeeded(): void {
  runDailyBackup()
    .then((file) => { if (file) console.log(`[backup] 自動バックアップを取りました: ${file}`) })
    .catch((error) => console.error('[backup] 自動バックアップを取れませんでした', error))
}
backupIfNeeded()

// 「あとで知らせる」。止まっていた間の分は、起動したときに出す
function remind(): void {
  try {
    for (const userId of runReminders()) sendNotificationChanged(userId, countUnreadNotifications(userId))
  } catch (error) {
    console.error('[server] 「あとで知らせる」を確かめられませんでした', error)
  }
}
remind()

// ToDoリストの繰り返しの項目は、日付が変わったら未チェックに戻して各画面に取り直してもらう。
// 報告のリマインド（定例の前日の17時）も、アプリを開いていない人のデスクトップ版に届くよう1分ごとに確かめる
let lastDayKey = toLocalDateKey(new Date())
setInterval(() => {
  backupIfNeeded()
  remind()
  try {
    for (const userId of runReportReminders()) sendNotificationChanged(userId, countUnreadNotifications(userId))
  } catch (error) {
    console.error('[server] 報告のリマインドを確かめられませんでした', error)
  }
  const dayKey = toLocalDateKey(new Date())
  if (dayKey === lastDayKey) return
  lastDayKey = dayKey
  try {
    resetRecurringSubTasks()
    broadcastDataChanged('subtask')
  } catch (error) {
    console.error('[server] ToDoリストの項目を未チェックに戻せませんでした', error)
  }
}, 60 * 1000)

server.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`)
  if (!fs.existsSync(WEB_DIST_DIR)) {
    console.log(`[server] web build not found at ${WEB_DIST_DIR} — run the web build to serve the UI`)
  }
  const desktopDist = fs.existsSync(DESKTOP_DIST_DIR) ? 'あり' : 'なし。npm run publish:desktop で作成されます'
  console.log(`[server] デスクトップ版の配布フォルダ: ${DESKTOP_DIST_DIR}（${desktopDist}）`)
})
