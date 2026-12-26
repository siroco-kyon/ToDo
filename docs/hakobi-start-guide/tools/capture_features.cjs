// Capture the built renderer against a temporary team DB. Nothing is published.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const root = path.resolve(__dirname, '../../..')
const output = path.join(__dirname, '../.build/feature-captures')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function host() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hakobi-guide-'))
  const probe = require('node:net').createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  if ([4577, 5273].includes(port)) throw new Error('Reserved port')
  const origin = 'http://127.0.0.1:' + port
  const envFile = path.join(temp, 'empty.env')
  fs.writeFileSync(envFile, '')
  const secret = randomUUID()
  const server = spawn(process.execPath, ['--import', pathToFileURL(path.join(root, 'server/node_modules/tsx/dist/loader.mjs')).href, path.join(root, 'server/src/index.ts')], {
    cwd: path.join(root, 'server'), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, TODO_ENV_FILE: envFile, TODO_DATA_DIR: path.join(temp, 'db'), TODO_WEB_DIST: path.join(root, 'dist-web'),
      PORT: String(port), ADMIN_USERNAME: 'guide', ADMIN_PASSWORD: secret }
  })
  try {
    let ready = false
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      if (await fetch(origin + '/api/health').then(r => r.ok).catch(() => false)) { ready = true; break }
      await delay(100)
    }
    if (!ready || server.exitCode !== null) throw new Error('Fixture server unavailable')
    fs.mkdirSync(output, { recursive: true })
    await new Promise((resolve, reject) => {
      const child = spawn(require('electron'), [__filename, temp, origin], {
        windowsHide: true, stdio: 'inherit', env: { ...process.env, GUIDE_LOGIN: secret, GUIDE_NODE: process.execPath }
      })
      child.on('error', reject)
      child.on('exit', code => code === 0 ? resolve() : reject(new Error('Capture failed')))
    })
  } finally {
    server.kill()
  }
}

// Runs inside the isolated renderer. Dates stay near the visible part of the timeline.
async function seed() {
  const api = window.api
  const day = offset => {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
  }
  const me = await api.authGetCurrentUser()
  await api.userUpdate(me.id, { display_name: '高橋', color: '#6952b3' })
  const pass = crypto.randomUUID()
  const member = async (username, display_name, color) => api.userCreate({ username, display_name, color, password: pass })
  const sato = await member('sato', '佐藤', '#3364b4')
  const suzuki = await member('suzuki', '鈴木', '#10756c')
  const category = await api.categoryCreate('業務の見直し', '#3364b4', false)
  const event = await api.categoryCreate('説明会', '#10756c', false)
  const add = (title, who, start, end, extra = {}) => api.todoCreate({
    title, category_id: category.id, assignee_id: who.id, start_date: day(start), due_date: day(end), status: 'active', ...extra
  })
  const task = await add('月次集計の見直し', sato, -3, 4, { progress: 45, description: '部署ごとに異なる集計項目を整理する。', memo: '試作した入力フォームを定例で確認。' })
  await add('申請手順の確認', me, -2, 1, { status: 'on_hold', memo: '経理からの回答待ち' })
  await add('点検結果をまとめる', suzuki, 2, 7, { status: 'not_started' })
  await add('会場の下見', suzuki, -3, -1, { status: 'done', progress: 100, category_id: event.id })
  const material = await add('説明会の配布資料を整える', me, -1, 3, { progress: 40, category_id: event.id, description: '参加者に配る資料の最終確認。', memo: '会場案内を差し替えたら、担当者に送る。' })
  const next = await add('資料を参加者へ送る', me, 4, 5, { status: 'not_started', category_id: event.id })
  await api.todoDependencyCreate(material.id, next.id, 0)
  for (const title of ['見出しと図を確認する', '会場案内を差し替える', '印刷用PDFを作る']) await api.subtaskCreate(material.id, { title })
  const list = await add('説明会前の確認リスト', me, -2, 3, { list_mode: 1, category_id: event.id })
  const done = await api.subtaskCreate(list.id, { title: '会場を予約する' })
  await api.subtaskUpdate(done.id, { done: true })
  await api.subtaskCreate(list.id, { title: '参加者の人数を確認する' })
  await api.subtaskCreate(list.id, { title: '配布資料を印刷する' })
  await api.dailyPlanAdd(day(0), material.id, { scheduled_start: '09:00', estimated_minutes: 60, lane: 0 })
  await api.dailyPlanAdd(day(0), list.id, { scheduled_start: '10:15', estimated_minutes: 30, lane: 0 })
  await api.dailyPlanAdd(day(0), material.id, { scheduled_start: '13:00', estimated_minutes: 45, allowDuplicate: true, lane: 0 })
  await api.settingsSet('themeMode', 'light')
  localStorage.setItem('app-theme-mode', 'light')
  localStorage.setItem('hakobi-tabs-notice', 'new')
  localStorage.setItem('hakobi-getting-started:' + me.id, '1')
  localStorage.setItem('hakobi-list-assignee:' + me.id, '__all__')
  return { materialId: material.id, taskId: task.id, pass }
}

async function discuss(taskId) {
  const api = window.api
  const note = await api.progressNoteCreate(taskId, '入力フォームを試作しました。部署ごとに異なる集計項目をどこまでそろえるか、相談したいです。@高橋')
  await api.progressNoteSetNeedsDiscussion(note.id, true)
  return note.id
}

async function capture() {
  const { app, BrowserWindow } = require('electron')
  const [, , temp, origin] = process.argv
  if (!path.basename(temp).startsWith('hakobi-guide-') || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Expected isolated fixture')
  app.setPath('userData', path.join(temp, 'profile'))
  app.disableHardwareAcceleration()
  await app.whenReady()
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const js = code => win.webContents.executeJavaScript(code)
  const wait = async expression => {
    for (let i = 0; i < 80; i++) { if (await js(expression)) return; await delay(100) }
    throw new Error('UI not ready: ' + expression)
  }
  const open = async view => {
    await win.loadURL(origin + '/?view=' + view)
    await wait('Boolean(window.api && document.querySelector("main")?.innerText.trim())')
    await delay(550)
  }
  const shots = []
  // Frame the part being explained, retaining the navigation on destination screens.
  const regions = {
    'gantt-wide': [0, 0, 1280, 490],
    'tour-checklist': [0, 0, 660, 630],
    'tour-record': [0, 0, 1280, 300],
    'tour-timer': [868, 369, 390, 271],
    'tour-dependencies': [868, 458, 390, 315],
    'team-focus': [0, 0, 1280, 665],
    'report-focus': [0, 0, 1280, 630],
    discussion: [0, 0, 1280, 620]
  }
  const shot = async name => {
    await delay(380)
    const full = await win.webContents.capturePage()
    const [x, y, width, height] = regions[name] ?? [0, 0, 1280, 800]
    if (name.startsWith('tour-')) fs.writeFileSync(path.join(output, 'source-' + name + '.png'), full.toPNG())
    fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage({ x, y, width, height })).toPNG())
    shots.push(name)
    console.log('Captured ' + name)
  }
  const login = async (username, password) => {
    const response = await win.webContents.session.fetch(origin + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
      body: JSON.stringify({ username, password })
    })
    if (!response.ok) throw new Error('Fixture login failed')
  }
  await login('guide', process.env.GUIDE_LOGIN)
  await open('gantt')
  const { materialId: id, taskId, pass } = await js('(' + seed.toString() + ')()')
  await login('sato', pass)
  await open('progress')
  const note = await js('(' + discuss.toString() + ')(' + JSON.stringify(taskId) + ')')
  await login('guide', process.env.GUIDE_LOGIN)
  await open('gantt')
  await js('window.api.progressNoteCommentCreate(' + JSON.stringify(note) + ', "定例で共通項目と部署ごとに残す項目を決めましょう。")')
  await js('(async()=>localStorage.setItem("hakobi-list-assignee:" + (await window.api.authGetCurrentUser()).id, "__all__"))()')
  await open('gantt')
  await shot('gantt-wide')
  await open('kanban')
  await shot('tour-kanban')
  await open('plan')
  await js('document.querySelector("[aria-label=予定の時間割]").parentElement.parentElement.scrollTop=960;void 0')
  await shot('tour-plan')
  await open('todo')
  await js('document.querySelectorAll("details").forEach(d=>{if(d.querySelector("summary")?.textContent.includes("済み"))d.open=true})')
  await shot('tour-checklist')
  await js('window.api.timerStart(' + JSON.stringify(id) + ')')
  // Only change the timer in this run's temporary DB, using Node's native module.
  require('node:child_process').execFileSync(process.env.GUIDE_NODE, ['-e',
    'const DB=require("./server/node_modules/better-sqlite3");const db=new DB(process.argv[1],{fileMustExist:true});db.prepare("UPDATE RunningState SET start_time = ?").run(new Date(Date.now()-35*60000).toISOString());db.close()',
    path.join(temp, 'db/todo.db')], { cwd: root, windowsHide: true })
  await open('detail&task=' + id)
  await shot('tour-timer')
  await js('[...document.querySelectorAll("h3")].find(e=>e.textContent==="依存関係").scrollIntoView({block:"center"})')
  await shot('tour-dependencies')
  await js('window.api.timerStop("配布資料の見出しと図を確認した")')
  await open('log')
  await js('[...document.querySelectorAll("button[aria-expanded=false]")].find(b=>b.textContent.includes("説明会の配布資料"))?.click()')
  await shot('tour-record')
  await open('team')
  await shot('team-focus')
  await open('progress')
  await shot('discussion')
  await open('report')
  await js('document.querySelector("button[aria-label=ほかの操作]").click()')
  await shot('report-focus')
  await js('document.querySelector(":popover-open").hidePopover();document.querySelector("[data-meeting-open]").click()')
  const meeting = 'document.querySelector("[aria-label=定例モード]")'
  const press = async label => {
    const expr = 'Array.from(' + meeting + '?.querySelectorAll("button")??[]).find(b=>!b.disabled&&b.textContent===' + JSON.stringify(label) + ')'
    await wait('Boolean(' + expr + ')')
    await js(expr + '.click()')
  }
  await press('定例を始める')
  await press('1人目へ')
  await wait('Boolean(' + meeting + '.querySelector("input[aria-label^=決まったこと]"))')
  await js('(()=>{const i=document.querySelector("input[aria-label^=決まったこと]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,"部署ごとに残す項目を確認する");i.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await press('追加')
  await wait('document.querySelector("ul[aria-label=この定例で決まったこと]")?.textContent.includes("部署ごとに残す項目を確認する")')
  await js('document.querySelectorAll("[data-toast] button[aria-label=この知らせを閉じる]").forEach(b=>b.click())')
  await js('(()=>{const t=document.querySelector("[aria-label=定例モード] textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(t,"共通項目は高橋が整理。部署別の項目は佐藤が確認する。");t.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await wait(meeting + '.innerText.includes("保存済み")')
  await shot('meeting-focus')
  fs.writeFileSync(path.join(output, 'capture-info.json'), JSON.stringify({
    date: new Date().toLocaleDateString('sv-SE'), team: shots, viewport: [1280, 800], regions, fictional: true, timerDemoMinutes: 35
  }, null, 2) + '\n')
  win.destroy()
  app.exit(0)
}

if (process.versions.electron) capture().catch(error => { console.error(error.message); require('electron').app.exit(1) })
else host().catch(error => { console.error(error.message); process.exitCode = 1 })
