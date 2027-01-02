// Real shared UI against an isolated server. Build both targets before running.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function runElectron() {
  const { app, BrowserWindow, ipcMain } = require('electron')
  const fixture = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
  app.setPath('userData', path.join(fixture.temporaryDir, 'user-data'))
  app.commandLine.appendSwitch('disable-gpu')
  app.on('window-all-closed', () => {})
  const preferences = { showTimer: false, alwaysOnTop: false, hideTaskTitle: false }
  ipcMain.handle('hakobi:context', () => ({ version: 1, serverVersion: 1, groupName: '詳細テスト', serverUrl: fixture.origin, preferences }))
  ipcMain.handle('hakobi:state', () => {})
  for (const action of ['main', 'timer', 'progress', 'gantt', 'report', 'connection', 'hide', 'resize-timer']) ipcMain.handle('hakobi:' + action, () => {})
  let main
  const js = async (expression) => {
    try { return await main.webContents.executeJavaScript(expression) }
    catch (error) { throw new Error(error.message + '\nRenderer operation: ' + expression) }
  }
  async function until(expression, label) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) { if (await js(expression)) return; await delay(75) }
    throw new Error(label + ': ' + (await js('document.body.innerText')).slice(0, 1700))
  }
  const click = (text) => js('Array.from(document.querySelectorAll("button")).find(b => b.textContent === ' + JSON.stringify(text) + ').click()')
  // タブの中で前に開いた画面や件数のバッジに左右されず、目的の画面を開く。
  async function openView(tab, choice) {
    const find = (selector, label) => 'Array.from(document.querySelectorAll(' + JSON.stringify(selector) +
      ')).find(e=>e.textContent.trim().startsWith(' + JSON.stringify(label) + '))'
    const top = find('[role=tab]', tab)
    await js(top + '.click();void 0')
    if (!choice) return
    const button = find('.hakobi-view-switch button', choice)
    await until('Boolean(' + button + ')', choice + ' switch unavailable')
    if (await js(button + '.getAttribute("aria-pressed")') !== 'true') await js(button + '.click();void 0')
    await until(button + '?.getAttribute("aria-pressed")==="true"', choice + ' switch failed')
  }
  async function clickProgressMenuItem(label) {
    const point = await js('(function(){const button=Array.from(document.querySelectorAll("[role=menuitem]")).find(e=>e.textContent===' + JSON.stringify(label) + ');const r=button.getBoundingClientRect();const x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);if(r.top<0||r.bottom>innerHeight||r.left<0||r.right>innerWidth||!button.contains(document.elementFromPoint(x,y)))throw new Error("Progress menu item cannot be clicked within the viewport");return {x,y};})()')
    main.webContents.sendInputEvent({ type: 'mouseMove', ...point })
    main.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
    main.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
  }
  async function editTitle(title) {
    await click('編集')
    await until('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="編集をやめる")', 'Full editor did not open')
    await js('(function(){ const input=Array.from(document.querySelectorAll("input")).find(e=>e.value===window.tasks.currentTitle); if(!input)throw new Error("Missing title input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,' + JSON.stringify(title) + '); input.dispatchEvent(new Event("input",{bubbles:true})); })()')
    await delay(100)
  }
  const navigate = (id) => main.webContents.send('hakobi:command', { type: 'navigate', todoId: id })
  async function currentTask(id, title) {
    navigate(id)
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent===' + JSON.stringify(title) + ')', 'Native detail target did not change')
    await js('window.tasks.currentTitle=' + JSON.stringify(title))
  }
  try {
    await app.whenReady()
    main = new BrowserWindow({ show: false, width: 1400, height: 900, webPreferences: { preload: path.join(fixture.root, 'out/preload/desktop.js'), partition: 'persist:detail-fixture',
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } })
    main.webContents.on('console-message', (_event, level, message) => { if (level >= 3) console.error(message) })
    await main.loadURL(fixture.origin)
    await until('Boolean(document.querySelector("input[autocomplete=username]"))', 'Login did not render')
    await js('(async()=>{ const response=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(' + JSON.stringify({ username: fixture.username, password: fixture.password }) + ')});if(!response.ok)throw new Error("Fixture login"); })()')
    main.reload()
    await until('document.body.innerText.includes("ガント") && !document.querySelector("input[autocomplete=username]")', 'App did not start')
    const tasks = await js('(async()=>{ const a=await window.api.todoCreate({title:"詳細テストA",start_date:"2026-10-09",due_date:"2026-10-20"}); const b=await window.api.todoCreate({title:"詳細テストB",start_date:"2026-10-09",due_date:"2026-10-20"});const ca=await window.api.subtaskCreate(a.id,{title:"Aだけの子",progress:0});const cb=await window.api.subtaskCreate(b.id,{title:"Bだけの子",progress:0}); window.tasks={a,b,ca,cb,currentTitle:b.title};return window.tasks; })()')
    await js('window.originalFetch=window.fetch; window.unhandled=[]; window.addEventListener("unhandledrejection",event=>{window.unhandled.push(String(event.reason));event.preventDefault()});')

    const feedback = await js(`(() => {
      const button=document.querySelector('button[aria-label="タスクを追加"]')
      const bounds=button.getBoundingClientRect()
      button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,isPrimary:true,clientX:bounds.left+5,clientY:bounds.top+8}))
      return matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches ||
        button.getAnimations({subtree:true}).some(a=>a.effect.pseudoElement==='::after')
    })()`)
    assert.equal(feedback,true,'Missing button press feedback')
    await currentTask(tasks.a.id,tasks.a.title)
    await until('!!document.querySelector("[data-subtask-row] .steps")','Missing subtask checklist')
    await js('document.querySelector("[data-subtask-row] .steps").click()')
    await until('!!document.querySelector("dialog.hakobi-flow textarea")','Missing checklist input')
    assert.equal(await js('document.activeElement===document.querySelector("dialog.hakobi-flow textarea")'),true,'チェックリストは追加欄から始まる')
    await js(`(()=>{
      const field=document.querySelector('dialog.hakobi-flow textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,['資料準備','確認'].join(String.fromCharCode(10)))
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await js('document.querySelector("dialog.hakobi-flow .primary").click()')
    await until('document.querySelector("dialog.hakobi-flow")?.innerText.includes("0/2 完了")','Checklist paste failed')
    await js('document.querySelector("dialog.hakobi-flow .flow-item input").click()')
    await until('document.querySelector("dialog.hakobi-flow")?.innerText.includes("1/2 完了")','Checklist toggle failed')
    // 「•••」を開いただけなら、ほかの人が直した名前を古い名前で上書きしない
    await js('document.querySelector("dialog.hakobi-flow [aria-label=資料準備の操作]").click()')
    await js(`(async()=>{
      const steps=await window.api.stepsGet(window.tasks.a.id)
      const step=steps.find(s=>s.title==='資料準備')
      await window.api.stepsEdit({todo:window.tasks.a.id,sub:step.subtask_id,expected:JSON.stringify(steps),action:{kind:'rename',id:step.id,title:'資料準備（A4）'}})
    })()`)
    await until('document.querySelector("dialog.hakobi-flow input[aria-label=項目名]")?.value==="資料準備（A4）"','Rename by someone else is not shown')
    // 応答を待たずに続けて押しても、2つとも保存する
    await js('(()=>{const second=()=>document.querySelectorAll("dialog.hakobi-flow .flow-item input[type=checkbox]")[1];second().click();second().click()})()')
    await until('!document.querySelector("dialog.hakobi-flow input[aria-label=項目名]")&&document.querySelector("dialog.hakobi-flow fieldset").getAttribute("aria-busy")==="false"','Checklist actions did not finish')
    assert.deepEqual(await js('window.api.stepsGet(window.tasks.a.id).then(steps=>steps.map(s=>[s.title,Boolean(s.done)]))'),[['資料準備（A4）',true],['確認',false]])
    assert.equal(await js('Boolean(document.querySelector("dialog.hakobi-flow [role=alert]"))'),false)
    // 応答を待たずに「↓」を2回押したら2つ下がる。「削除を確定」を2回押しても、消せたのに失敗の知らせを出さない
    await js(`(async()=>{
      const steps=await window.api.stepsGet(window.tasks.a.id)
      await window.api.stepsEdit({todo:window.tasks.a.id,sub:steps[0].subtask_id,expected:JSON.stringify(steps),action:{kind:'add',titles:['送付']}})
      window.stepButton=text=>Array.from(document.querySelectorAll('dialog.hakobi-flow button')).find(b=>b.textContent===text)
      window.stepMenu=title=>Array.from(document.querySelectorAll('dialog.hakobi-flow button')).find(b=>b.getAttribute('aria-label')===title+'の操作')
    })()`)
    await until('Boolean(window.stepMenu("送付"))','Third step is not listed')
    await js('window.stepMenu("資料準備（A4）").click();void 0')
    await until('Boolean(window.stepButton("↓"))','Step menu did not open')
    await js('window.stepButton("↓").click();window.stepButton("↓").click();void 0')
    await until('window.api.stepsGet(window.tasks.a.id).then(steps=>steps.map(s=>s.title).join()==="確認,送付,資料準備（A4）")','Two presses must move a step twice')
    await js('window.stepMenu("送付").click();void 0')
    await until('Boolean(window.stepButton("削除"))','Delete button missing')
    await js('window.stepButton("削除").click();void 0')
    await until('Boolean(window.stepButton("削除を確定"))','Delete confirmation missing')
    await js('window.stepButton("削除を確定").click();window.stepButton("削除を確定").click();void 0')
    await until('!window.stepMenu("送付")&&document.querySelector("dialog.hakobi-flow fieldset").getAttribute("aria-busy")==="false"','Step was not deleted')
    assert.equal(await js('Boolean(document.querySelector("dialog.hakobi-flow [role=alert]"))'),false,'A repeated delete must not report a failure')
    await js('document.querySelector("dialog.hakobi-flow header button").click()')
    assert.equal((await js('window.api.stepsGet(window.tasks.a.id)')).length,2)
    await click('進捗')
    await until('Boolean(document.querySelector(".post-start"))', 'Progress composer did not render')
    await js('document.querySelector(".post-start").click()')
    await js(`(() => {
      window.composerDetails = document.querySelector('.post-composer')
      window.composerDetails.querySelector('.dependency-picker > button').click()
    })()`)
    const progressChoice = 'Array.from(document.querySelectorAll(".dependency-options [role=option]")).find(e=>e.querySelector("span").textContent===window.tasks.b.title)'
    await until('Boolean(' + progressChoice + ')', 'Progress task choices did not load')
    await js(progressChoice + '.click();void 0')
    await until('window.composerDetails.querySelector(".dependency-picker > button").textContent.startsWith(window.tasks.b.title)', 'Progress task was not selected')
    await js(`(() => {
      const details = window.composerDetails
      window.composerInput = details.querySelector('textarea')
      window.composerInput.focus()
      window.setComposerText = (value) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(window.composerInput, value)
        window.composerInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
      window.setComposerText('あ')
    })()`)
    await until('window.composerInput.value === "あ"', 'Progress draft did not update')
    await js('window.setComposerText("")')
    await until('window.composerInput.isConnected && document.activeElement === window.composerInput && window.composerInput.value === ""', 'Clearing a progress draft closed the editor or moved focus')
    await js('window.setComposerText("書き直し")')
    await until('window.composerInput.value === "書き直し" && document.activeElement === window.composerInput', 'Progress draft could not be typed again')
    await js('window.setComposerText("")')
    // 書いている途中に、選んだタスクがなくなっても文は残り、別のタスクを選ぶと引き継ぐ
    await js('window.api.todoCreate({title:"なくなるタスク"}).then(todo=>{window.goneId=todo.id})')
    const composerTask = 'window.composerDetails.querySelector(".dependency-picker > button")'
    const chooseComposerTask = async (title) => {
      const option = 'Array.from(document.querySelectorAll(".dependency-options [role=option]")).find(e=>e.querySelector("span").textContent===' + JSON.stringify(title) + ')'
      await until('!' + composerTask + '.disabled', 'Task search is disabled')
      await js(composerTask + '.click();void 0')
      await until('Boolean(' + option + ')', title + ' is not a choice')
      await js(option + '.click();void 0')
    }
    await chooseComposerTask('なくなるタスク')
    await until(composerTask + '.textContent.startsWith("なくなるタスク")', 'New task was not selected')
    await js('window.setComposerText("残る文")')
    await js('window.api.todoDelete(window.goneId)')
    await until('Boolean(document.getElementById("progress-task-gone"))', 'Missing task is not explained')
    assert.equal(await js('window.composerDetails.querySelector("textarea").value'), '残る文')
    // 別のタブへ移って戻っても、別のタスクを選ぶまで、文と知らせを出しておく
    await openView('カンバン')
    await until('!document.getElementById("progress-task-gone")', 'Progress view did not close')
    await openView('進捗')
    await until('Boolean(document.getElementById("progress-task-gone"))', 'Kept text disappeared after switching views')
    await js('window.composerDetails=document.getElementById("progress-task-gone").closest(".post-composer");window.composerInput=window.composerDetails.querySelector("textarea");void 0')
    assert.deepEqual(await js('[window.composerInput.value,' + composerTask + '.textContent]'), ['残る文', '別のタスクを選ぶ・検索する'])
    await chooseComposerTask(await js('window.tasks.b.title'))
    await until('!document.getElementById("progress-task-gone")&&window.composerDetails.querySelector("textarea").value==="残る文"', 'Text did not move to the chosen task')
    await js('window.setComposerText("")')
    await until('window.composerDetails.querySelector("textarea").value===""', 'Progress draft was not cleared')

    const runDOM = (fn) => js('(' + fn.toString() + ')()')
    const untilDOM = (fn, label) => until('(' + fn.toString() + ')()', label)
    const openQuickAdd = () => runDOM(() => document.querySelector('button[aria-label="タスクを追加"]').click())
    const cancelQuickAdd = async () => {
      await click('キャンセル')
      await untilDOM(() => !!document.querySelector('[role=alertdialog]'), 'Draft close confirmation did not appear')
      await runDOM(() => Array.from(document.querySelectorAll('[role=alertdialog] button')).find(e => e.textContent === '閉じる').click())
      await untilDOM(() => !document.querySelector('#quick-add-input'), 'Draft did not close')
    }
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-input'), 'Quick add did not open')
    await runDOM(() => {
      const input = document.querySelector('#quick-add-input')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '公開範囲確認用の下書き')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      Array.from(document.querySelectorAll('[role=dialog] label')).find(e => e.textContent.includes('自分だけ')).querySelector('input').click()
    })
    await cancelQuickAdd()
    await openQuickAdd()
    await untilDOM(() => document.querySelector('#quick-add-input')?.value === '公開範囲確認用の下書き', 'Draft did not restore')
    assert.equal(await runDOM(() => Array.from(document.querySelectorAll('[role=dialog] label')).find(e => e.textContent.includes('自分だけ')).querySelector('input').checked), true, 'Draft lost its personal visibility')
    await cancelQuickAdd()

    // 遅い追加を待たずに閉じたあと、前の送信の成功で次の窓と下書きが消えない。
    await runDOM(() => {
      window.realCreate = window.api.todoCreate
      window.realTimer = window.setTimeout
      window.setTimeout = (fn, ms, ...args) => window.realTimer(fn, ms === 8000 ? 20 : ms, ...args)
      window.api.todoCreate = () => new Promise(resolve => { window.finishCreate = () => resolve(window.tasks.a) })
    })
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-input'), 'Quick add did not reopen')
    await runDOM(() => document.querySelector('#quick-add-input').form.requestSubmit())
    await untilDOM(() => document.body.innerText.includes('待たずに閉じる'), 'No slow submit action')
    await click('待たずに閉じる')
    await untilDOM(() => !!document.querySelector('[role=alertdialog]'), 'Missing slow submit question')
    await runDOM(() => Array.from(document.querySelectorAll('[role=alertdialog] button')).find(e => e.textContent === '待たずに閉じる').click())
    await untilDOM(() => !document.querySelector('#quick-add-input'), 'Slow submit could not close')
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-input'), 'Next window did not open')
    await runDOM(() => {
      const input = document.querySelector('#quick-add-input')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '次の原稿')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const hasNextDraft = () => Object.keys(localStorage).some(key => key.startsWith('quick-add-draft:') && localStorage.getItem(key).includes('次の原稿'))
    await untilDOM(hasNextDraft, 'Next draft not stored')
    await runDOM(() => {
      window.api.todoCreate = window.realCreate
      window.setTimeout = window.realTimer
      window.finishCreate()
    })
    await delay(250)
    assert.equal(await runDOM(() => document.querySelector('#quick-add-input')?.value), '次の原稿')
    assert.equal(await runDOM(hasNextDraft), true)
    await cancelQuickAdd()

    await openView('今日', 'ToDoリスト')
    await untilDOM(() => !!document.querySelector('input[aria-label="新しい ToDoリストの名前"],button[aria-label="リストを作る"]'), 'ToDo view ready')
    await runDOM(() => document.querySelector('button[aria-label="リストを作る"]')?.click())
    await untilDOM(() => !!document.querySelector('input[aria-label="新しい ToDoリストの名前"]'), 'ToDo quick create did not open')
    await runDOM(() => {
      const input = document.querySelector('input[aria-label="新しい ToDoリストの名前"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '簡易作成した個人ToDo')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form.querySelector('input[type=checkbox]').click()
    })
    await runDOM(() => document.querySelector('input[aria-label="新しい ToDoリストの名前"]').form.querySelector('button[type=submit]').click())
    await untilDOM(() => document.body.innerText.includes('簡易作成した個人ToDo'), 'Personal ToDo did not appear')
    assert.equal(await runDOM(async () => (await window.api.todoGetAll()).find(todo => todo.title === '簡易作成した個人ToDo').is_personal), 1)

    await runDOM(async () => {
      const task = await window.api.todoCreate({ title: '個人計測テスト', is_personal: 1 })
      await window.api.timerStart(task.id)
    })
    await untilDOM(() => !!document.querySelector('button[title^="計測中: 個人計測テスト"]'), 'Timer task did not normally show its name')
    await runDOM(() => document.querySelector('button[aria-label="表示"]').click())
    await untilDOM(() => Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).some(e => e.textContent.includes('自分だけのタスクを隠す')), 'Hide personal menu did not appear')
    await runDOM(() => Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).find(e => e.textContent.includes('自分だけのタスクを隠す')).click())
    await untilDOM(() => document.body.innerText.includes('自分だけを非表示') && !document.body.innerText.includes('個人計測テスト') &&
      !!document.querySelector('button[aria-label="計測を止める"]'), 'Timer exposed its name while personal tasks were hidden')
    await runDOM(async () => { await window.api.timerStop() })
    // 一覧から消えたタスクの書きかけは、「自分だけ」だったかもしれない。隠しているあいだは、押すまで文を出さない
    await runDOM(async () => {
      const me = await window.api.authGetCurrentUser()
      localStorage.setItem('progress-timeline-note-drafts:' + me.id, JSON.stringify({ 'deleted-task': '画面に出さない文' }))
    })
    await openView('進捗')
    await untilDOM(() => document.body.innerText.includes('投稿できなくなったタスクに、書きかけの文があります'), 'Hidden draft was not explained')
    assert.equal(await runDOM(() => Array.from(document.querySelectorAll('textarea')).some(e => e.value.includes('画面に出さない文'))), false)
    await click('表示する')
    await untilDOM(() => document.getElementById('progress-task-gone')?.closest('.post-composer').querySelector('textarea').value === '画面に出さない文', 'Hidden draft could not be shown')
    // 隠すのをやめても、別のタスクを選ぶまで、文と知らせを残す
    await click('自分だけを非表示 ×')
    await untilDOM(() => !document.body.innerText.includes('自分だけを非表示'), 'Personal tasks are still hidden')
    await delay(150)
    assert.equal(await runDOM(() => document.getElementById('progress-task-gone')?.closest('.post-composer').querySelector('textarea').value), '画面に出さない文', 'The kept text disappeared with the privacy setting')
    await runDOM(() => {
      const box = document.getElementById('progress-task-gone').closest('.post-composer').querySelector('textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, '')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await untilDOM(() => !document.getElementById('progress-task-gone'), 'Cleared draft still explained')
    // 書いている途中で「自分だけ」を隠したら、その文は画面から消え、次に選んだみんなのタスクへ移らない
    const setHidesPersonal = async () => {
      await runDOM(() => { if (!document.querySelector('[role=menu]')) document.querySelector('button[aria-label="表示"]').click() })
      await untilDOM(() => Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).some(e => e.textContent.includes('自分だけのタスクを隠す')), 'Hide personal menu did not reopen')
      await runDOM(() => Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).find(e => e.textContent.includes('自分だけのタスクを隠す')).click())
    }
    await js('window.composerDetails=document.querySelector(".post-composer");window.composerInput=window.composerDetails.querySelector("textarea");void 0')
    await chooseComposerTask('個人計測テスト')
    await until(composerTask + '.textContent.startsWith("個人計測テスト")', 'Personal task was not selected')
    await js('window.setComposerText("自分だけの文")')
    await setHidesPersonal()
    await until('document.body.innerText.includes("自分だけを非表示")&&window.composerInput.value===""', 'Personal text stayed on the screen')
    await chooseComposerTask(await js('window.tasks.b.title'))
    await until(composerTask + '.textContent.startsWith(window.tasks.b.title)', 'Shared task was not selected')
    assert.equal(await js('window.composerInput.value'), '', 'Personal text moved to a shared task')
    await click('自分だけを非表示 ×')
    await chooseComposerTask('個人計測テスト')
    await until('window.composerInput.value==="自分だけの文"', 'Personal text was lost')
    await js('window.setComposerText("")')
    await runDOM(() => {
      const display = document.querySelector('button[aria-label="表示"]')
      if (display.getAttribute('aria-expanded') === 'true') display.click()
    })
    await untilDOM(() => !document.querySelector('[role=menu]'), 'Display menu did not close after the privacy check')

    await runDOM(async () => {
      window.reportTestTask = await window.api.todoCreate({ title: '共有解除するレポートテスト' })
      await window.api.progressNoteCreate(window.reportTestTask.id, '公開範囲変更前の進捗')
    })
    await runDOM(() => document.querySelector('button[aria-label$="のメニュー"]').click())
    await untilDOM(() => Array.from(document.querySelectorAll('[role=menuitem]')).some(e => e.textContent.includes('進捗レポート')), 'Progress report menu did not appear')
    await runDOM(() => Array.from(document.querySelectorAll('[role=menuitem]')).find(e => e.textContent.includes('進捗レポート')).click())
    await untilDOM(() => document.querySelector('[aria-label="進捗レポート"]')?.textContent.includes('共有解除するレポートテスト'), 'Report did not contain the shared task')
    await runDOM(async () => {
      window.fetch = (...args) => {
        if (!String(args[0]).startsWith('/api/progress-digest')) return window.originalFetch(...args)
        return new Promise(resolve => {
          window.resumePrivacyReport = () => resolve(window.originalFetch(...args))
        })
      }
      await window.api.todoUpdate(window.reportTestTask.id, { is_personal: 1 })
    })
    await untilDOM(() => typeof window.resumePrivacyReport === 'function' && !document.querySelector('[aria-label="進捗レポート"]').textContent.includes('Markdownをコピー'), 'Stale report remained copyable while refreshing')
    await untilDOM(() => {
      const report = document.querySelector('[aria-label="進捗レポート"]')
      return report?.textContent.includes('タスク別レポート') && !report.textContent.includes('共有解除するレポートテスト')
    }, 'Keep the report mounted while hiding tasks that became personal')
    await runDOM(() => { window.fetch = window.originalFetch; window.resumePrivacyReport() })
    await untilDOM(() => {
      const report = document.querySelector('[aria-label="進捗レポート"]')
      return report?.textContent.includes('Markdownをコピー') && !report.textContent.includes('共有解除するレポートテスト')
    }, 'Refreshed report still includes the now-personal task')
    await click('今年')
    await runDOM(() => Array.from(document.querySelectorAll('[aria-label="進捗レポート"] label')).find(e => e.textContent.includes('メンバーの「自分だけ」タスクも含める')).querySelector('input').click())
    await untilDOM(() => {
      const report = document.querySelector('[aria-label="進捗レポート"]')
      const dates = Array.from(report.querySelectorAll('input[type=date]')).map(field => field.value)
      const year = new Date().getFullYear()
      return dates.join('/') === year + '-01-01/' + year + '-12-31' && report.textContent.includes('共有解除するレポートテスト')
    }, 'Admin could not include a personal task in the annual team report')
    await runDOM(() => document.querySelector('[aria-label="進捗レポート"] button[aria-label="閉じる"]').click())

    await runDOM(() => document.querySelector('button[aria-label$="のメニュー"]').click())
    await untilDOM(() => Array.from(document.querySelectorAll('[role=menuitem]')).some(e => e.textContent.includes('自分の進捗レポート')), 'Personal report menu did not appear')
    await runDOM(() => Array.from(document.querySelectorAll('[role=menuitem]')).find(e => e.textContent.includes('自分の進捗レポート')).click())
    await untilDOM(() => {
      const report = document.querySelector('[aria-label="進捗レポート"]')
      return report?.textContent.includes('Markdownをコピー') && !report.textContent.includes('共有解除するレポートテスト')
    }, 'The personal report included a personal task by default')
    await runDOM(() => Array.from(document.querySelectorAll('[aria-label="進捗レポート"] label')).find(e => e.textContent.includes('自分だけのタスクも含める')).querySelector('input').click())
    await untilDOM(() => document.querySelector('[aria-label="進捗レポート"]')?.textContent.includes('共有解除するレポートテスト'), 'The owner could not include the personal task')
    await runDOM(() => Array.from(document.querySelectorAll('[aria-label="進捗レポート"] button')).find(e => e.textContent.includes('Markdownをコピー')).click())
    await untilDOM(() => document.querySelector('[role=alertdialog]')?.textContent.includes('「自分だけ」のタスクを含むレポートをコピー'), 'Private report copy skipped confirmation')
    await runDOM(() => document.querySelector('[role=alertdialog] button').click())
    await runDOM(() => document.querySelector('[aria-label="進捗レポート"] button[aria-label="閉じる"]').click())

    // A progress log's menu must remain clickable at the bottom of task detail.
    await currentTask(tasks.b.id, tasks.b.title)
    await untilDOM(() => !!document.querySelector('[aria-label="依存関係を追加"]'), '依存関係の＋がありません')
    assert.equal(await runDOM(() => document.querySelector('[aria-label="依存の向き"]') === null), true)
    assert.equal(await runDOM(() => {
      const add = document.querySelector('textarea[aria-label="追加するサブタスク名"]')
      const heading = [...document.querySelectorAll('h3')].find(el => el.textContent.startsWith('サブタスク'))
      const button = heading.parentElement.querySelector('button[aria-label^="チェックリスト "]')
      return !/保存済み|入力後に自動保存|100%で完了になります/.test(document.body.innerText) &&
        getComputedStyle(add).resize === 'none' && getComputedStyle(add).overflowY === 'hidden' &&
        button.getBoundingClientRect().left > heading.getBoundingClientRect().right &&
        Math.abs(button.getBoundingClientRect().top - heading.getBoundingClientRect().top) < 8
    }), true, '詳細の説明と追加欄、チェックリストの配置')
    await runDOM(() => document.querySelector('[aria-label="依存関係を追加"]').click())
    // 下端にある依存先を検索してキーボードで選べる。確定ボタンは押さず、日程を動かさない。
    await untilDOM(() => !!document.querySelector('button[aria-label="依存させるタスク"]'), 'Dependency selector missing')
    await runDOM(() => document.querySelector('button[aria-label="依存させるタスク"]').scrollIntoView({ block: 'end' }))
    await delay(80)
    await runDOM(() => document.querySelector('button[aria-label="依存させるタスク"]').click())
    await untilDOM(() => document.activeElement?.getAttribute('aria-label') === '依存させるタスクを検索', 'Dependency search not focused')
    await runDOM(() => {
      const field = document.activeElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '詳細テストＡ')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await untilDOM(() => {
      const options = document.querySelectorAll('.dependency-options [role=option]')
      if (options.length !== 1 || !options[0].textContent.includes(window.tasks.a.title)) return false
      const rect = options[0].getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= window.innerHeight && options[0].contains(document.elementFromPoint(rect.left + 12, rect.top + 12))
    }, 'Search result is outside the viewport or hidden')
    await runDOM(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await untilDOM(() => document.querySelector('button[aria-label="依存させるタスク"]').textContent.includes(window.tasks.a.title), 'Could not choose dependency')
    // Electron の prompt は使えない。アプリの入力欄で保存し、同名の再送信は上書き前に止まる。
    const openTemplateDialog = async () => {
      await runDOM(() => document.querySelector('button[aria-label="その他の操作"]').click())
      await untilDOM(() => Array.from(document.querySelectorAll('[role=menuitem]')).some(el => el.textContent === 'テンプレートとして保存'), 'Save template menu missing')
      await clickProgressMenuItem('テンプレートとして保存')
      await untilDOM(() => document.activeElement?.getAttribute('aria-label') === 'テンプレート名', 'Template name not focused')
      assert.equal(await runDOM(() => document.activeElement.value), tasks.b.title)
      await runDOM(() => document.activeElement.form.requestSubmit())
    }
    // テンプレートには、サブタスクの担当とチェックリストも入る
    await runDOM(async () => {
      const { b, cb } = window.tasks
      window.templateSteps = await window.api.stepsEdit({ todo: b.id, sub: cb.id, expected: '[]', action: { kind: 'add', titles: ['採寸', '発注'] } })
      await window.api.subtaskUpdate(cb.id, { assignee_id: (await window.api.authGetCurrentUser()).id })
    })
    await openTemplateDialog()
    await untilDOM(() => !document.querySelector('input[aria-label="テンプレート名"]'), 'Template not saved')
    const getTemplates = () => runDOM(async () => JSON.parse(localStorage.getItem('todo-templates:' + (await window.api.authGetCurrentUser()).id)))
    const storedTemplates = await getTemplates()
    assert.equal(storedTemplates[0].name, tasks.b.title)
    assert.equal(storedTemplates[0].todo.memo, tasks.b.memo)
    assert.equal(storedTemplates[0].todo.status, 'not_started')
    assert.equal(storedTemplates[0].todo.progress, 0)
    assert.equal(storedTemplates[0].subTasks[0].title, tasks.cb.title)
    assert.deepEqual(storedTemplates[0].subTasks[0].steps, ['採寸', '発注'])
    await openTemplateDialog()
    await untilDOM(() => document.querySelector('dialog[open]')?.innerText.includes('上書きする'), 'Duplicate name was not detected')
    await runDOM(() => document.querySelector('dialog[open] header button').click())
    assert.deepEqual(await getTemplates(), storedTemplates)
    await runDOM(async () => {
      for (const { id } of window.templateSteps) {
        await window.api.stepsEdit({ todo: window.tasks.b.id, sub: window.tasks.cb.id, expected: JSON.stringify(await window.api.stepsGet(window.tasks.b.id)), action: { kind: 'remove', id } })
      }
    })
    // 先に書いたタスク名は、テンプレートを選んでも残る。空の欄にだけ、テンプレートの文が入る
    const withText = (fn, text) => js('(' + fn.toString() + ')(' + JSON.stringify(text) + ')')
    const typeTitle = (text) => withText((value) => {
      const input = document.querySelector('#quick-add-input')
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, text)
    const pickTemplate = (name) => withText((value) => {
      const select = document.querySelector('#quick-add-template')
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, name)
    const titleAndTemplate = () => runDOM(() => [document.querySelector('#quick-add-input').value, document.querySelector('#quick-add-template').selectedOptions[0].text])
    const checkPersonal = (checked) => withText((value) => {
      const box = Array.from(document.querySelector('#quick-add-input').form.querySelectorAll('label')).find(label => label.textContent.startsWith('自分だけ')).querySelector('input')
      if (box.checked !== value) box.click()
    }, checked)
    const isPersonal = () => runDOM(() => Array.from(document.querySelector('#quick-add-input').form.querySelectorAll('label')).find(label => label.textContent.startsWith('自分だけ')).querySelector('input').checked)
    const otherTemplate = { ...storedTemplates[0], name: '2つ目', todo: { ...storedTemplates[0].todo, title: '2つ目の名前' } }
    const privateTemplate = { ...otherTemplate, name: '自分用', todo: { ...otherTemplate.todo, title: '自分用の名前', is_personal: 1 } }
    const setTemplates = (entries) => withText(async (value) => localStorage.setItem('todo-templates:' + (await window.api.authGetCurrentUser()).id, JSON.stringify(value)), entries)
    const templateNames = async () => (await getTemplates()).map(entry => entry.name)
    const openWithTemplates = async () => {
      await openQuickAdd()
      await untilDOM(() => !!document.querySelector('#quick-add-template'), 'Template picker missing')
    }
    const personalAfter = async (...names) => {
      for (const name of names) await pickTemplate(name)
      return isPersonal()
    }
    await setTemplates([storedTemplates[0], privateTemplate, otherTemplate])
    await runDOM(() => Object.keys(localStorage).filter(key => key.startsWith('quick-add-draft')).forEach(key => localStorage.removeItem(key)))
    // 貼り付ける前に書いた説明にも、あとから付けた「自分だけ」の印を残す。「自分だけ」を隠しているあいだは、付ける前に打った文も下書きに残さない
    const storedDraft = (suffix) => withText(async (value) => JSON.parse(localStorage.getItem('quick-add-draft:' + (await window.api.authGetCurrentUser()).id + value)), suffix)
    await openWithTemplates()
    await runDOM(() => {
      const form = document.querySelector('#quick-add-input').form
      if (!form.querySelector('#quick-add-description')) Array.from(form.querySelectorAll('button')).find(button => button.textContent.includes('詳しく設定')).click()
    })
    await untilDOM(() => !!document.querySelector('#quick-add-description'), 'Description field missing')
    await runDOM(() => {
      const input = document.querySelector('#quick-add-description')
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, '貼る前の説明')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', '1件目\n2件目')
      document.querySelector('#quick-add-input').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })
    await typeTitle('1件目\n2件目')
    await checkPersonal(true)
    assert.deepEqual(await storedDraft(''), { title: '', description: '貼る前の説明', memo: '', personal: true, personalByHand: true })
    await cancelQuickAdd()
    await setHidesPersonal()
    await openWithTemplates()
    await typeTitle('付ける前に打った名前')
    assert.equal((await storedDraft(':team')).title, '付ける前に打った名前')
    await checkPersonal(true)
    assert.equal(await storedDraft(':team'), null)
    await cancelQuickAdd()
    await click('自分だけを非表示 ×')
    await runDOM(() => document.querySelector('button[aria-label="表示"][aria-expanded=true]')?.click())
    await runDOM(() => Object.keys(localStorage).filter(key => key.startsWith('quick-add-draft')).forEach(key => localStorage.removeItem(key)))
    await openWithTemplates()
    // テンプレートが付けた「自分だけ」は、共有のテンプレートを選び直すと外れる（矢印キーで通り過ぎただけのときなど）
    await typeTitle('先に書いた名前')
    assert.equal(await personalAfter('自分用'), true)
    assert.equal(await personalAfter('2つ目'), false)
    assert.deepEqual(await titleAndTemplate(), ['先に書いた名前', '2つ目'])
    // 自分で付けたときと、「自分だけ」のあいだに書いた文が残るときは外さない
    await checkPersonal(true)
    assert.equal(await personalAfter('自分用', '2つ目'), true)
    await checkPersonal(false)
    await pickTemplate('自分用')
    await typeTitle('自分だけで書いた名前')
    assert.equal(await personalAfter('2つ目', tasks.b.title), true)
    await checkPersonal(false)
    // 手で打った文は、選んでいないテンプレートの文と同じでも残す
    await typeTitle('2つ目の名前')
    await pickTemplate('')
    await pickTemplate(tasks.b.title)
    assert.deepEqual(await titleAndTemplate(), ['2つ目の名前', tasks.b.title])
    await untilDOM(() => document.querySelector('#quick-add-template-note')?.textContent === 'サブタスク1件・チェック項目2件も一緒に作ります', 'Template contents are not explained')
    // テンプレートの文のまま閉じて開き直しても、選び直したほうの文に入れ替わり、「自分だけ」も外れる
    const reopenWithTemplates = async () => {
      await runDOM(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
      await untilDOM(() => document.querySelector('[role=alertdialog]')?.textContent.includes('次回まで残ります'), 'Closing did not explain the kept text')
      await runDOM(() => Array.from(document.querySelectorAll('[role=alertdialog] button')).find(button => button.textContent === '閉じる').click())
      await untilDOM(() => !document.querySelector('#quick-add-input'), 'Add window did not close')
      await openWithTemplates()
      assert.deepEqual([await titleAndTemplate(), await isPersonal()], [['自分用の名前', '使わない'], true])
    }
    await typeTitle('')
    await pickTemplate('自分用')
    await reopenWithTemplates()
    assert.equal(await personalAfter(tasks.b.title), false)
    // 自分で付けたことは、閉じて開き直しても覚えておく
    await checkPersonal(true)
    await pickTemplate('自分用')
    await reopenWithTemplates()
    assert.equal(await personalAfter(tasks.b.title), true)
    await checkPersonal(false)
    assert.deepEqual(await titleAndTemplate(), [tasks.b.title, tasks.b.title])
    await setTemplates([storedTemplates[0], otherTemplate])
    // 整理の小窓で名前を変える・削除して元に戻す。選んであるものは選んだままにする。サブタスク・担当・チェックリストごと作る
    await runDOM(() => document.querySelector('button[aria-label="テンプレートの整理"]').click())
    await untilDOM(() => !!document.querySelector('dialog[open] li input'), 'Template organizer missing')
    const undoDeletion = () => runDOM(() => Array.from(document.querySelectorAll('dialog[open] button')).find(button => button.textContent === '元に戻す').click())
    const renameFirst = async (name) => {
      await withText((value) => {
        const input = document.querySelector('dialog[open] li input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, name)
      await runDOM(() => document.querySelector('dialog[open] li input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
      await until('Boolean(document.querySelector(' + JSON.stringify('button[aria-label="テンプレート「' + name + '」を削除"]') + '))', 'Template was not renamed')
    }
    // 削除の二度押しで、下がってきた上の行まで消さない
    await runDOM(async () => {
      const { left, top, width, height } = document.querySelector('button[aria-label="テンプレート「2つ目」を削除"]').getBoundingClientRect()
      const press = (detail) => document.elementFromPoint(left + width / 2, top + height / 2).dispatchEvent(new MouseEvent('click', { detail, bubbles: true }))
      press(1)
      await new Promise(resolve => setTimeout(resolve, 120))
      window.secondPress = document.elementFromPoint(left + width / 2, top + height / 2).getAttribute('aria-label')
      press(2)
    })
    assert.equal(await js('window.secondPress'), 'テンプレート「' + tasks.b.title + '」を削除')
    assert.deepEqual(await templateNames(), [tasks.b.title])
    await undoDeletion()
    await renameFirst('新しい名前')
    await runDOM(() => document.querySelector('button[aria-label="テンプレート「新しい名前」を削除"]').click())
    await untilDOM(() => document.querySelector('dialog[open]').innerText.includes('「新しい名前」を削除しました') && document.activeElement.textContent === '元に戻す', 'Template deletion cannot be undone')
    assert.deepEqual(await templateNames(), ['2つ目'])
    assert.deepEqual(await titleAndTemplate(), [tasks.b.title, '新しい名前（削除済み）'])
    // 残った方を同じ名前に変えても、それを削除して戻しても、選んである削除済みのものと見分ける
    await renameFirst('新しい名前')
    assert.deepEqual(await titleAndTemplate(), [tasks.b.title, '新しい名前（変更前の内容）'])
    await runDOM(() => document.querySelector('button[aria-label="テンプレート「新しい名前」を削除"]').click())
    await undoDeletion()
    assert.deepEqual(await titleAndTemplate(), [tasks.b.title, '新しい名前（変更前の内容）'])
    await renameFirst('2つ目')
    // 続けて削除しても、後の分から順に戻せる。まだ戻せる分があれば「元に戻す」に残り、なくなったら戻した行へ移る
    await runDOM(() => document.querySelector('button[aria-label="テンプレート「2つ目」を削除"]').click())
    assert.deepEqual(await templateNames(), [])
    await undoDeletion()
    await delay(50)
    assert.equal(await runDOM(() => document.activeElement.textContent), '元に戻す')
    await undoDeletion()
    await untilDOM(() => document.querySelectorAll('dialog[open] li input').length === 2 && document.activeElement.tagName === 'INPUT', 'Templates were not restored')
    assert.deepEqual(await getTemplates(), [{ ...storedTemplates[0], name: '新しい名前' }, otherTemplate])
    await runDOM(() => document.querySelector('dialog[open] header button').click())
    await untilDOM(() => !document.querySelector('dialog[open]') && !!document.querySelector('#quick-add-template'), 'Organizer did not close')
    assert.deepEqual(await titleAndTemplate(), [tasks.b.title, '新しい名前'])
    // 「続けて入力」で選んだままにすると、2件目にも説明・メモ・子が付く。付いただけの文は書きかけに数えず、閉じるときに聞かない
    const toggleKeepAdding = () => runDOM(() => Array.from(document.querySelectorAll('label')).find(label => label.textContent.includes('続けて入力')).querySelector('input').click())
    await toggleKeepAdding()
    await runDOM(() => { window.api.todoCreate = () => Promise.reject(new Error('つながりません')) })
    await runDOM(() => document.querySelector('#quick-add-input').form.requestSubmit())
    await untilDOM(() => document.querySelector('#quick-add-input').value === '', 'Title was not cleared for the next task')
    await typeTitle('型の2件目')
    await runDOM(() => document.querySelector('#quick-add-input').form.requestSubmit())
    // 追加できなかった2件の下書きに、同じ説明とメモを2回書かない
    await untilDOM(() => document.querySelector('#quick-add-failed')?.textContent.includes('ほか1件を追加できませんでした'), 'Failed names were not kept')
    assert.deepEqual(await runDOM(async () => JSON.parse(localStorage.getItem('quick-add-draft:' + (await window.api.authGetCurrentUser()).id))),
      { title: tasks.b.title + '\n型の2件目', description: tasks.b.description, memo: tasks.b.memo, personal: false, personalByHand: false })
    await runDOM(() => { window.api.todoCreate = window.realCreate })
    await click('もう一度追加')
    const madeBy = (title) => js('(' + (async (name) => {
      for (let i = 0; i < 100; i++) {
        const todo = (await window.api.todoGetAll()).find(item => item.title === name && item.id !== window.tasks.b.id)
        // 子のあとに手順ができるので、手順を先に読む（逆だと、子ができる前の一覧と組になることがある）
        const steps = todo ? await window.api.stepsGet(todo.id) : []
        const children = todo ? await window.api.subtaskGetByTodo(todo.id) : []
        if (steps.length === 2) {
          const me = (await window.api.authGetCurrentUser()).id
          await window.api.todoDelete(todo.id)
          return [todo.description, todo.memo, children.map(child => [child.title, child.assignee_id === me]), steps.map(step => [step.title, step.subtask_id === children[0].id, Boolean(step.done)])]
        }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }).toString() + ')(' + JSON.stringify(title) + ')')
    const contents = [tasks.b.description, tasks.b.memo, [[tasks.cb.title, true]], [['採寸', true, false], ['発注', true, false]]]
    assert.deepEqual(await madeBy(tasks.b.title), contents)
    assert.deepEqual(await madeBy('型の2件目'), contents)
    await toggleKeepAdding()
    await runDOM(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await untilDOM(() => !document.querySelector('#quick-add-input'), 'Add window asked about text that only came from the template')
    await currentTask(tasks.b.id, tasks.b.title)
    await js('(async()=>{window.deletionNote=await window.api.progressNoteCreate(window.tasks.b.id,"削除確認用の進捗ログ");await window.api.progressNoteCommentCreate(window.deletionNote.id,"一緒に削除する返信",null);await window.api.progressNoteReactionToggle(window.deletionNote.id,"👍");})()')
    await until('Array.from(document.querySelectorAll("article")).some(e=>e.textContent.includes("削除確認用の進捗ログ")&&e.textContent.includes("一緒に削除する返信"))', 'Progress deletion fixture did not render')
    async function openProgressMenu() {
      await js('(function(){const note=Array.from(document.querySelectorAll("article")).find(e=>e.textContent.includes("削除確認用の進捗ログ"));note.querySelector("button[aria-label=\'その他の操作\']").scrollIntoView({block:"end"});})()')
      await delay(75)
      await js('Array.from(document.querySelectorAll("article")).find(e=>e.textContent.includes("削除確認用の進捗ログ")).querySelector("button[aria-label=\'その他の操作\']").click()')
      await until('Array.from(document.querySelectorAll("[role=menuitem]")).some(e=>e.textContent==="削除")', 'Progress menu did not open')
    }
    // ログと返信の書きかけは閉じても残る。変換中の Enter は保存しない。
    const setDraftText = async (selector, text) => {
      await js('(()=>{const box=document.querySelector('+JSON.stringify(selector)+');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(box,'+JSON.stringify(text)+');box.dispatchEvent(new Event("input",{bubbles:true}));})()')
    }
    const openEditor = async () => {
      await openProgressMenu()
      await js('Array.from(document.querySelectorAll("[role=menuitem]")).find(e=>e.textContent==="編集").click()')
      await until('Boolean(document.querySelector("textarea[aria-label=進捗ログを編集]"))','Editor not shown')
    }
    const escapeEditor = async (selector) => {
      const field='document.querySelector('+JSON.stringify(selector)+')'
      await js(field+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))')
      await until('!'+field,'Could not close the draft')
    }
    const editBox = 'textarea[aria-label=進捗ログを編集]'
    await openEditor()
    await setDraftText(editBox,'編集中の下書き')
    await js('document.querySelector("textarea[aria-label=進捗ログを編集]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,isComposing:true,bubbles:true}))')
    await escapeEditor(editBox)
    await openEditor()
    assert.equal(await js('document.querySelector("textarea[aria-label=進捗ログを編集]").value'),'編集中の下書き')
    await setDraftText(editBox,'削除確認用の進捗ログ')
    await escapeEditor(editBox)
    const replyBox = 'textarea[placeholder^=この進捗ログに返信]'
    const replyToLog = async () => {
      await js('Array.from(document.querySelectorAll("article")).find(e=>e.textContent.includes("削除確認用の進捗ログ")).querySelector("button[aria-label$=進捗ログに返信する]").click()')
      await until('Boolean(document.querySelector("textarea[placeholder^=この進捗ログに返信]"))','Reply editor not shown')
    }
    await replyToLog()
    await setDraftText(replyBox, '確認したいこと')
    await escapeEditor(replyBox)
    await replyToLog()
    assert.equal(await js('document.querySelector("textarea[placeholder^=この進捗ログに返信]").value'),'確認したいこと')
    await setDraftText(replyBox, '')
    await escapeEditor(replyBox)
    await js('(function(){const more=Array.from(document.querySelectorAll("article")).find(e=>e.textContent.includes("削除確認用の進捗ログ")).querySelector("button[aria-label=\'その他の操作\']");more.scrollIntoView({block:"end"});more.focus({preventScroll:true});})()')
    await delay(75)
    main.webContents.focus()
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    main.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await until('document.activeElement?.getAttribute("role")==="menuitem"', 'Keyboard open did not focus the first progress menu item')
    assert.equal(await js('document.activeElement.textContent'), '要相談にする')
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    await until('document.activeElement?.textContent==="編集"', 'Tab did not move to the next progress menu item')
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await until('!document.querySelector("[role=menu]")', 'Keyboard Escape did not dismiss the progress menu')
    assert.equal(await js('document.activeElement?.closest("article")?.textContent.includes("削除確認用の進捗ログ")&&document.activeElement?.getAttribute("aria-label")==="その他の操作"'), true, 'Escape did not restore focus to the progress menu trigger')
    await openProgressMenu()
    await js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));void 0;')
    await until('!document.querySelector("[role=menu]")', 'Escape did not dismiss the progress menu')
    await openProgressMenu()
    await js('document.body.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));void 0;')
    await until('!document.querySelector("[role=menu]")', 'Outside click did not dismiss the progress menu')
    await openProgressMenu()
    await js('window.dispatchEvent(new Event("resize"));void 0;')
    await until('!document.querySelector("[role=menu]")', 'Resize did not dismiss the progress menu')
    await openProgressMenu()
    await js('document.querySelector("textarea[aria-label=\'進捗ログを書く\']").parentElement.dispatchEvent(new Event("scroll"));void 0;')
    await until('!document.querySelector("[role=menu]")', 'Detail scroll did not dismiss the progress menu')

    // A portalled menu must use the light theme's colors and remain clickable.
    // Colors come from CSS variables on :root[data-theme], so a menu outside #root gets them too.
    const originalTheme = await js('document.documentElement.getAttribute("data-theme")')
    try {
      await js('document.documentElement.setAttribute("data-theme","light");void 0;')
      await openProgressMenu()
      const colors = await js('(function(){document.getAnimations().forEach(a=>a.finish());const luminance=value=>{const scale=value.startsWith("color(")?255:1;const [r,g,b]=value.match(/[0-9.]+/g).map(Number).map(v=>v*scale/255);const f=v=>v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b)};const menu=document.querySelector("[role=menu]");return {menuInRoot:Boolean(menu.closest("#root")),menu:luminance(getComputedStyle(menu).backgroundColor),item:luminance(getComputedStyle(menu.querySelector("[role=menuitem]")).color)};})()')
      assert.ok(colors.menu > 0.6, 'Portalled progress menu did not use the light theme background')
      assert.ok(colors.item < 0.2, 'Portalled progress menu items did not use the light theme text color')
      await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(false?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return false};void 0;')
      await clickProgressMenuItem('削除')
      await until('window.confirmCount===1', 'Light-theme progress delete did not request confirmation')
      assert.equal((await js('window.api.progressNoteGetByTodo(window.tasks.b.id)')).length, 1, 'Cancel removed the progress log')
    } finally {
      await js(originalTheme === null ? 'document.documentElement.removeAttribute("data-theme");void 0;' : 'document.documentElement.setAttribute("data-theme",'+JSON.stringify(originalTheme)+');void 0;')
    }

    // Failed DELETE and retry keep their existing confirmation semantics.
    await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(true?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return true};window.deleteRequests=0;window.fetch=(...args)=>{if(args[1]?.method==="DELETE"&&String(args[0]).endsWith("/progress-notes/"+window.deletionNote.id)){window.deleteRequests++;return Promise.resolve(new Response(JSON.stringify({error:"進捗削除テスト失敗"}),{status:500,headers:{"Content-Type":"application/json"}}));}return window.originalFetch(...args);};void 0;')
    await openProgressMenu()
    await clickProgressMenuItem('削除')
    await until('document.body.innerText.includes("進捗削除テスト失敗")', 'Failed progress delete was not explained')
    assert.equal(await js('window.deleteRequests'), 1)
    assert.equal((await js('window.api.progressNoteGetByTodo(window.tasks.b.id)')).length, 1, 'Failed delete removed the progress log')
    await js('void(window.fetch=window.originalFetch)')
    await openProgressMenu()
    await clickProgressMenuItem('削除')
    await until('!Array.from(document.querySelectorAll("article")).some(e=>e.textContent.includes("削除確認用の進捗ログ"))', 'Deleted progress log remained in task detail')
    assert.deepEqual(await js('window.api.progressNoteGetByTodo(window.tasks.b.id)'), [], 'Deleted log with replies and reactions was not removed from the server')

    // A's older subsection response must never appear under B.
    await js('window.held=[];window.fetch=async (...args)=>{const response=await window.originalFetch(...args);if(String(args[0]).endsWith("/todos/"+window.tasks.a.id+"/subtasks")){return await new Promise(resolve=>window.held.push(()=>resolve(response)));}return response;};void 0;')
    navigate(tasks.a.id)
    await until('window.held.length>0 && Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="詳細テストA")', 'A request was not held')
    await currentTask(tasks.b.id, tasks.b.title)
    await until('document.body.innerText.includes("Bだけの子")', 'B child did not load')
    await js('window.held.splice(0).forEach(release=>release());void(window.fetch=window.originalFetch)')
    await delay(250)
    assert.equal(await js('document.body.innerText.includes("Aだけの子")'), false, 'Old A response contaminated B')
    assert.equal(await js('document.body.innerText.includes("Bだけの子")'), true)
    assert.equal(Boolean((await js('window.api.subtaskGetByTodo(window.tasks.a.id)'))[0].done), false)

    // A newer response for the same task must win over a held old subsection.
    await js('window.held=[];window.holdNextSubtask=true;window.fetch=async(...args)=>{const response=await window.originalFetch(...args);if(window.holdNextSubtask&&String(args[0]).endsWith("/todos/"+window.tasks.a.id+"/subtasks")){window.holdNextSubtask=false;return new Promise(resolve=>window.held.push(()=>resolve(response)));}return response;};void 0;')
    navigate(tasks.a.id)
    await until('window.held.length>0', 'Old same-task child snapshot was not held')
    await js('window.api.subtaskCreate(window.tasks.a.id,{title:"同じタスクの新しい子"})')
    await until('document.body.innerText.includes("同じタスクの新しい子")', 'New child snapshot did not arrive')
    await js('window.held.splice(0).forEach(release=>release());void(window.fetch=window.originalFetch)')
    await delay(150)
    assert.equal(await js('document.body.innerText.includes("同じタスクの新しい子")'), true, 'Old same-task response replaced a newer subsection')
    await currentTask(tasks.b.id, tasks.b.title)

    // Preserve a second member's unrelated changes during a title-only edit.
    await editTitle('詳細テストB改')
    // タスク追加で選んでいた担当が無効になったら、空に戻して知らせる
    await js('window.api.userCreate(' + JSON.stringify({ username: 'leaving_member', password: fixture.password, display_name: '抜ける人', role: 'member' }) + ').then(user=>{window.leaving=user.id})')
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector(`[role=dialog] select[aria-label="担当者"] option[value="${window.leaving}"]`), 'New member is not offered')
    await runDOM(() => {
      const select = document.querySelector('[role=dialog] select[aria-label="担当者"]')
      select.value = window.leaving
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await js('window.api.userUpdate(window.leaving,{is_active:false})')
    await untilDOM(() => document.querySelector('[role=dialog] select[aria-label="担当者"]').value === '' && Array.from(document.querySelectorAll('[role=status]')).some(e => e.textContent === '選んでいた担当者は今は使えないため、空に戻しました。'), 'Inactive member stayed selected')
    await runDOM(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await untilDOM(() => !document.querySelector('#quick-add-input'), 'Add window did not close')
    await js('window.api.userCreate(' + JSON.stringify({ username: 'detail_member', password: fixture.password, display_name: '別のメンバー', role: 'member' }) + ')')
    const login = await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'detail_member', password: fixture.password }) })
    assert.equal(login.status, 200)
    const cookie = login.headers.get('set-cookie').split(';')[0]
    async function otherUpdate(id, data) {
      const response = await fetch(fixture.origin + '/api/todos/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(data) })
      assert.equal(response.status, 200, await response.text())
    }
    await otherUpdate(tasks.b.id, { status: 'on_hold', priority: 1 })
    await delay(250)
    await click('保存')
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="詳細テストB改")', 'Title save did not finish')
    let persisted = (await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.b.id)
    assert.equal(persisted.title, '詳細テストB改')
    assert.equal(persisted.status, 'on_hold')
    assert.equal(persisted.priority, 1)
    await js('window.tasks.currentTitle="詳細テストB改"')

    // A single-child title edit cannot reset the member's concurrent progress/description.
    await js('Array.from(document.querySelectorAll("button")).find(e=>e.title==="編集").click()')
    await until('Array.from(document.querySelectorAll("input")).some(e=>e.value==="Bだけの子")', 'Child editor did not open')
    await js('(function(){const input=Array.from(document.querySelectorAll("input")).find(e=>e.value==="Bだけの子");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"Bだけの子改");input.dispatchEvent(new Event("input",{bubbles:true}));})()')
    const childResponse = await fetch(fixture.origin + '/api/subtasks/' + tasks.cb.id, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ progress: 40, description: '別メンバーの子の説明' }) })
    assert.equal(childResponse.status, 200, await childResponse.text())
    await delay(150)
    await click('保存')
    await until('document.body.innerText.includes("Bだけの子改") && !document.body.innerText.includes("キャンセル")', 'Child title did not save')
    const persistedChild = (await js('window.api.subtaskGetByTodo(window.tasks.b.id)')).find(child => child.id === tasks.cb.id)
    assert.equal(persistedChild.progress, 40)
    assert.equal(persistedChild.description, '別メンバーの子の説明')

    // Leaving a detail mid-drag must not save the drag to the previous task.
    await js('window.api.todoUpdate(window.tasks.a.id,{progress:35})')
    await currentTask(tasks.a.id, tasks.a.title)
    await js('(function(){const bar=Array.from(document.querySelectorAll("[role=slider]")).find(e=>e.getAttribute("aria-label")===window.tasks.currentTitle+"の進捗率");const rect=bar.getBoundingClientRect();bar.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0,pointerId:1,clientX:rect.left+rect.width*0.7}));})()')
    await currentTask(tasks.b.id, '詳細テストB改')
    await js('window.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,pointerId:1,clientX:0}));window.dispatchEvent(new MouseEvent("mouseup",{clientX:0}));void 0;')
    await delay(150)
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).progress, 35, 'Unmounted main progress drag still changed the previous task')
    await js('(function(){const bar=Array.from(document.querySelectorAll("[role=slider]")).find(e=>e.getAttribute("aria-label")==="Bだけの子改の進捗率");const rect=bar.getBoundingClientRect();bar.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0,pointerId:1,clientX:rect.left+rect.width*0.8}));})()')
    await currentTask(tasks.a.id, tasks.a.title)
    await js('window.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,pointerId:1,clientX:0}));window.dispatchEvent(new MouseEvent("mouseup",{clientX:0}));void 0;')
    await delay(150)
    assert.equal((await js('window.api.subtaskGetByTodo(window.tasks.b.id)')).find(child => child.id === tasks.cb.id).progress, 40, 'Unmounted child progress drag still changed the previous task')
    await currentTask(tasks.b.id, '詳細テストB改')

    // App's older global snapshot cannot reverse a newer member update.
    await js('window.held=[];window.holdNextTodos=true;window.fetch=async(...args)=>{const response=await window.originalFetch(...args);if(window.holdNextTodos&&String(args[0])==="/api/todos"&&(!args[1]?.method||args[1]?.method==="GET")){window.holdNextTodos=false;return new Promise(resolve=>window.held.push(()=>resolve(response)));}return response;};void 0;')
    await js('window.api.todoUpdate(window.tasks.a.id,{memo:"古い取得を開始"})')
    await until('window.held.length>0', 'Global old snapshot was not held')
    await otherUpdate(tasks.a.id, { title: '詳細テストA最新' })
    await currentTask(tasks.a.id, '詳細テストA最新')
    await js('window.held.splice(0).forEach(release=>release());void(window.fetch=window.originalFetch)')
    await delay(150)
    assert.equal(await js('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="詳細テストA最新")'), true, 'Old global todo snapshot reversed the member update')
    tasks.a.title = '詳細テストA最新'
    await js('window.tasks.a.title="詳細テストA最新"')

    // A subscription GET issued before the toggle cannot reverse the completed POST.
    await currentTask(tasks.b.id, '詳細テストB改')
    await js('window.held=[];window.fetch=async(...args)=>{const response=await window.originalFetch(...args);if(String(args[0]).endsWith("/todos/"+window.tasks.a.id+"/subscription")&&(!args[1]?.method||args[1]?.method==="GET"))return new Promise(resolve=>window.held.push(()=>resolve(response)));return response;};void 0;')
    await currentTask(tasks.a.id, tasks.a.title)
    await until('window.held.length>0', 'Subscription GET was not held')
    await click('更新通知: オフ')
    await until('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="更新通知: オン")', 'Subscription POST did not update UI')
    await js('window.held.splice(0).forEach(release=>release());void(window.fetch=window.originalFetch)')
    await delay(150)
    assert.equal(await js('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="更新通知: オン")'), true, 'Old GET reset the subscription toggle')
    await currentTask(tasks.b.id, '詳細テストB改')
    await js('window.tasks.currentTitle="詳細テストB改"')

    // A genuine same-field conflict retains the draft and the remote value.
    await editTitle('手元の競合下書き')
    await otherUpdate(tasks.b.id, { title: '別メンバーの変更' })
    await delay(250)
    await click('保存')
    await until('Array.from(document.querySelectorAll("[role=alert]")).some(e=>e.textContent.includes("変更されています"))', 'Conflict was not shown')
    assert.equal(await js('Array.from(document.querySelectorAll("input")).some(e=>e.value==="手元の競合下書き")'), true)
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.b.id).title, '別メンバーの変更')

    // Native commands obey the current unsaved confirmation.
    await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(false?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return false};void 0;')
    navigate(tasks.a.id)
    await delay(250)
    assert.equal(await js('window.confirmCount'), 1)
    assert.equal(await js('Array.from(document.querySelectorAll("input")).some(e=>e.value==="手元の競合下書き")'), true)
    await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(true?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return true};void 0;')
    await currentTask(tasks.a.id, tasks.a.title)

    // A 400 keeps the draft, gives a retry cue, and is not unhandled.
    await editTitle('失敗しても残すA')
    await js('window.putCount=0;window.fetch=(...args)=>{if(String(args[0]).endsWith("/todos/"+window.tasks.a.id)&&args[1]?.method==="PUT"){window.putCount++;return Promise.resolve(new Response(JSON.stringify({error:"テスト:保存を拒否しました"}),{status:400,headers:{"Content-Type":"application/json"}}));}return window.originalFetch(...args)};void 0;')
    await click('保存')
    await until('Array.from(document.querySelectorAll("[role=alert]")).some(e=>e.textContent.includes("テスト:保存を拒否しました"))', 'Save failure was not visible')
    assert.equal(await js('Array.from(document.querySelectorAll("input")).some(e=>e.value==="失敗しても残すA")'), true)
    assert.equal(await js('Array.from(document.querySelectorAll("button")).find(e=>e.textContent==="保存").disabled'), false)
    assert.deepEqual(await js('window.unhandled'), [])
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).title, tasks.a.title)

    // Repeated clicks while the real request is held issue one PUT only.
    await js('window.putCount=0;window.releasePut=null;window.fetch=async(...args)=>{if(String(args[0]).endsWith("/todos/"+window.tasks.a.id)&&args[1]?.method==="PUT"){window.putCount++;await new Promise(resolve=>window.releasePut=resolve);}return window.originalFetch(...args)};void 0;')
    await click('保存')
    await until('window.releasePut !== null', 'PUT was not held')
    await js('Array.from(document.querySelectorAll("button")).find(e=>e.textContent==="保存中…").click()')
    assert.equal(await js('window.putCount'), 1)
    assert.equal(await js('Array.from(document.querySelectorAll("input")).find(e=>e.value==="失敗しても残すA").disabled'), true)
    await js('window.releasePut();void(window.fetch=window.originalFetch)')
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="失敗しても残すA")', 'Retry did not persist')

    // If the child fails after the parent saves, retry must save only the child.
    await js('window.tasks.currentTitle="失敗しても残すA"')
    await click('編集')
    await until('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="編集をやめる")', 'Full editor did not reopen')
    await js('(function(){const priority=Array.from(document.querySelectorAll("select")).find(e=>Array.from(e.options).some(o=>o.textContent==="最低"));Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(priority,"4");priority.dispatchEvent(new Event("change",{bubbles:true}));const child=Array.from(document.querySelectorAll("input")).find(e=>e.value==="Aだけの子");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(child,"Aの保存途中の子");child.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await js('window.parentWrites=0;window.rejectChild=true;window.fetch=(...args)=>{if(args[1]?.method==="PUT"&&String(args[0]).endsWith("/todos/"+window.tasks.a.id))window.parentWrites++;if(window.rejectChild&&args[1]?.method==="PUT"&&String(args[0]).endsWith("/subtasks/"+window.tasks.ca.id))return Promise.resolve(new Response(JSON.stringify({error:"子の保存失敗"}),{status:400,headers:{"Content-Type":"application/json"}}));return window.originalFetch(...args)};void 0;')
    await delay(100)
    await click('保存')
    await until('Array.from(document.querySelectorAll("[role=alert]")).some(e=>e.textContent.includes("子の保存失敗")&&e.textContent.includes("タスクの変更は保存済み"))', 'Partial save was not explained')
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).priority, 4)
    assert.equal((await js('window.api.subtaskGetByTodo(window.tasks.a.id)')).find(child => child.id === tasks.ca.id).title, 'Aだけの子')
    await js('window.rejectChild=false')
    await click('保存')
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="失敗しても残すA")', 'Partial-save retry did not finish')
    assert.equal(await js('window.parentWrites'), 1, 'Retry repeated the already committed task update')
    assert.equal((await js('window.api.subtaskGetByTodo(window.tasks.a.id)')).find(child => child.id === tasks.ca.id).title, 'Aの保存途中の子')
    await js('void(window.fetch=window.originalFetch)')

    // 説明・メモを書いてすぐほかのタスクへ移っても、確認を出さずに保存し終えてから移る
    const answerConfirm = (ok) => js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(' + ok + '?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});void 0;')
    const write = (label, text) => js('(function(){const field=document.querySelector("textarea[aria-label=' + label + ']");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,' + JSON.stringify(text) + ');field.dispatchEvent(new Event("input",{bubbles:true}));})()')
    const stored = async (id) => (await js('window.api.todoGetAll()')).find(todo => todo.id === id)
    const titleA = '失敗しても残すA'
    const titleB = '別メンバーの変更'
    await answerConfirm(false)
    await write('説明', '移る直前に書いた説明')
    await write('メモ', '移る直前に書いたメモ')
    await currentTask(tasks.b.id, titleB)
    assert.equal(await js('window.confirmCount'), 0, 'Leaving asked about text that can simply be saved')
    const left = await stored(tasks.a.id)
    assert.deepEqual([left.description, left.memo], ['移る直前に書いた説明', '移る直前に書いたメモ'])
    // 保存を待つあいだに書き足した分も保存してから移る
    await currentTask(tasks.a.id, titleA)
    await js('window.releasePut=null;window.fetch=async(...args)=>{if(!window.releasePut&&String(args[0]).endsWith("/todos/"+window.tasks.a.id)&&args[1]?.method==="PUT")await new Promise(resolve=>window.releasePut=resolve);return window.originalFetch(...args)};void 0;')
    await write('メモ', '書きかけ')
    navigate(tasks.b.id)
    await until('Boolean(window.releasePut)', 'Leaving did not start the save')
    assert.equal(await js('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent===' + JSON.stringify(titleA) + ')'), true, 'Left before the save finished')
    await write('メモ', '書きかけに書き足した')
    await js('window.releasePut();void 0')
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent===' + JSON.stringify(titleB) + ')', 'Did not leave after the save')
    assert.equal((await stored(tasks.a.id)).memo, '書きかけに書き足した')
    // 先の保存の応答が遅れ、保存を諦めて移ったら、待っていた処理が書き足しを送らない。
    await currentTask(tasks.a.id, titleA)
    await answerConfirm(true)
    await runDOM(() => {
      window.realTimer = window.setTimeout
      window.memoWrites = []
      window.realUpdate = window.api.todoUpdate
      window.setTimeout = (fn, ms, ...args) => window.realTimer(fn, ms === 5000 ? 500 : ms, ...args)
      window.api.todoUpdate = async (_id, data) => {
        window.memoWrites.push(data.memo)
        if (window.memoWrites.length === 1) await new Promise(resolve => { window.finishMemo = resolve })
      }
    })
    await write('メモ', '送信中の文')
    navigate(tasks.b.id)
    await untilDOM(() => !!window.finishMemo, 'First memo not pending')
    await write('メモ', '移動するので破棄')
    await untilDOM(() => window.confirmCount === 1 && Array.from(document.querySelectorAll('h2')).some(e => e.textContent === '別メンバーの変更'), 'Discard did not leave detail')
    await runDOM(() => { window.finishMemo(); window.setTimeout = window.realTimer })
    await delay(150)
    assert.deepEqual(await js('window.memoWrites'), ['送信中の文'])
    await runDOM(() => { window.api.todoUpdate = window.realUpdate })
    await answerConfirm(false)

    // 保存できないときは移る前に聞き、やめれば書いた内容が残る。つながったら「再試行」で保存できる
    await js('void(window.fetch=window.originalFetch)')
    await currentTask(tasks.a.id, titleA)
    await js('window.fetch=(...args)=>String(args[0]).endsWith("/todos/"+window.tasks.a.id)&&args[1]?.method==="PUT"?Promise.resolve(new Response(JSON.stringify({error:"テスト:保存できません"}),{status:500,headers:{"Content-Type":"application/json"}})):window.originalFetch(...args);void 0;')
    await write('メモ', '保存できないメモ')
    navigate(tasks.b.id)
    await until('window.confirmCount===1', 'A failed save did not ask before leaving')
    await delay(100)
    assert.equal(await js('document.querySelector("textarea[aria-label=メモ]").value'), '保存できないメモ')
    await js('void(window.fetch=window.originalFetch)')
    await js('document.querySelector("textarea[aria-label=メモ]").closest("div").querySelector("button").click();void 0')
    await until('window.api.todoGetAll().then(rows=>rows.find(row=>row.id===window.tasks.a.id).memo==="保存できないメモ")', 'Retry did not save the memo')

    // Same-ID navigation from a Gantt side editor changes the mounted detail too.
    await click('ガント')
    // ガントとタスクの URL（ブラウザの「戻る」と同じ通り道）で、右に詳細が開く
    await js('history.pushState(null,"","?view=gantt&task="+window.tasks.a.id);window.dispatchEvent(new PopStateEvent("popstate"));void 0')
    await until('Boolean(document.getElementById("hakobi-side-panel"))', 'Gantt side panel did not open')
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="失敗しても残すA")', 'Gantt side detail did not open')
    await js('window.tasks.currentTitle="失敗しても残すA"')
    await editTitle('ガントの未保存下書き')
    await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(false?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return false};void 0;')
    navigate(tasks.a.id)
    await delay(250)
    assert.equal(await js('window.confirmCount'), 1, 'Same-ID Gantt navigation skipped dirty confirmation')
    assert.equal(await js('Array.from(document.querySelectorAll("input")).some(e=>e.value==="ガントの未保存下書き")'), true)

    // どの画面でも、画面を移らずに右のパネルで詳細を開く
    const opener = (id) => 'document.querySelector("#hakobi-main [data-open-task=\\"' + id + '\\"]")'
    const panelTitle = 'document.querySelector("#hakobi-side-panel h2")?.textContent'
    const panelShows = (title) => panelTitle + '===' + JSON.stringify(title)
    const noPanel = '!document.getElementById("hakobi-side-panel")'
    const place = () => js('(()=>{const p=new URLSearchParams(location.search);return [p.get("view"),p.get("task")].join("/")})()')
    const press = (key) => js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:' + JSON.stringify(key) + ',bubbles:true,cancelable:true}));void 0')
    const panelButton = (label) => js('document.querySelector("#hakobi-side-panel button[aria-label=' + label + ']").click();void 0')
    await answerConfirm(true)
    navigate(tasks.a.id)
    await until('Array.from(document.querySelectorAll("#hakobi-main h2")).some(e=>e.textContent===' + JSON.stringify(titleA) + ')', 'Could not leave the Gantt editor')

    await click('カンバン')
    // 試験のタスクには担当がないので、全員分を表示する
    const assigneeButton = 'document.querySelector("#hakobi-main .hakobi-view-header [aria-label^=担当]")'
    await until('Boolean(' + assigneeButton + ')', 'Kanban did not render')
    await js(assigneeButton + '.click();void 0')
    await until('Boolean(document.querySelector(".hakobi-head-popover:popover-open"))', 'Assignee list did not open')
    await js('Array.from(document.querySelectorAll(".hakobi-head-popover:popover-open button")).find(b=>b.textContent==="全員").click();void 0')
    await until('Boolean(' + opener(tasks.a.id) + ')', 'Kanban card did not render')
    await js(opener(tasks.a.id) + '.focus();void 0')
    await press('Enter')
    await until(panelShows(titleA), 'Kanban card did not open the side panel')
    assert.equal(await place(), 'kanban/' + tasks.a.id)
    const cardColor = (id) => js('getComputedStyle(' + opener(id) + ').backgroundColor')
    assert.notEqual(await cardColor(tasks.a.id), await cardColor(tasks.b.id), 'The open card is not marked')
    await js(opener(tasks.b.id) + '.focus();' + opener(tasks.b.id) + '.click();void 0')
    await until(panelShows(titleB), 'Another card did not replace the open task')
    // カードにフォーカスがあるままでも Esc で閉じ、フォーカスはそのカードに残る
    await press('Escape')
    await until(noPanel, 'Escape on the card did not close the panel')
    await until('document.activeElement===' + opener(tasks.b.id), 'Focus did not stay on the card')
    // パネルの中にいるときも Esc で閉じ、フォーカスは開いたカードへ戻る（× で閉じたときも同じ）
    for (const [how, close] of [['Escape', () => press('Escape')], ['close button', () => panelButton('詳細を閉じる')]]) {
      await js(opener(tasks.b.id) + '.click();void 0')
      await until(panelShows(titleB), 'Panel did not reopen')
      await js('document.querySelector("#hakobi-side-panel button[aria-label=全画面で開く]").focus();void 0')
      await close()
      await until(noPanel, how + ' inside the panel did not close it')
      await until('document.activeElement===' + opener(tasks.b.id), how + ' did not return the focus to the card')
    }
    await press('Enter')
    await until(panelShows(titleB), 'Panel did not reopen')
    // 開いたときの並びの前後へ移る。何件見ても履歴は増えず、戻る1回で閉じる
    const position = () => js('document.querySelector("#hakobi-side-panel [aria-live=polite]").textContent.trim()')
    const cards = await js('Array.from(document.querySelectorAll("#hakobi-main [data-open-task]")).map(e=>e.dataset.openTask)')
    const at = cards.indexOf(tasks.b.id)
    const forward = at + 1 < cards.length
    assert.equal(await position(), (at + 1) + ' / ' + cards.length)
    const entries = await js('history.length')
    await panelButton(forward ? '次のタスク' : '前のタスク')
    await until('new URLSearchParams(location.search).get("task")===' + JSON.stringify(cards[at + (forward ? 1 : -1)]), 'Neighbor did not open')
    assert.equal(await position(), (at + (forward ? 2 : 0)) + ' / ' + cards.length)
    assert.equal(await js('history.length'), entries, 'Moving between tasks must not add history entries')
    await panelButton(forward ? '前のタスク' : '次のタスク')
    await until(panelShows(titleB), 'Could not move back')
    await panelButton('全画面で開く')
    await until(noPanel + '&&Array.from(document.querySelectorAll("#hakobi-main h2")).some(e=>e.textContent===' + JSON.stringify(titleB) + ')', 'Full detail did not open')
    await click('← カンバンへ戻る')
    await until('Boolean(' + opener(tasks.b.id) + ')&&' + noPanel, 'Did not return to the board')
    // ブラウザの「戻る」では、パネルを開いた状態に戻る
    await js('history.go(-2);void 0')
    await until(panelShows(titleB) + '&&Boolean(' + opener(tasks.b.id) + ')', 'History did not restore the panel')
    // 依存関係の相手は同じパネルで開き、元のタスクへ戻れる。狭いパネルでは、説明→最新の進捗ログ→進捗の順に並ぶ
    await runDOM(async () => {
      const linked = await window.api.todoCreate({ title: '依存の相手' })
      window.linkedId = linked.id
      await window.api.todoDependencyCreate(linked.id, window.tasks.b.id, 0)
      window.linkedNote = await window.api.progressNoteCreate(window.tasks.b.id, Array.from({ length: 9 }, (_, i) => (i + 1) + '行目').join(String.fromCharCode(10)))
    })
    const linkButton = (text) => 'Array.from(document.querySelectorAll("#hakobi-side-panel button")).find(b=>b.textContent.includes(' + JSON.stringify(text) + '))'
    await until('Boolean(' + linkButton('依存の相手') + ')&&Boolean(' + linkButton('すべて見る') + ')', 'The panel did not show the link and the latest log')
    assert.equal(await runDOM(() => {
      const top = (selector) => document.querySelector('#hakobi-side-panel ' + selector).getBoundingClientRect().top
      const latest = document.querySelector('#hakobi-side-panel [aria-label="最新の進捗ログ"]')
      const body = latest.querySelector('.hakobi-detail-clamp')
      return top('textarea[aria-label=説明]') < top('textarea[aria-label=メモ]') && top('textarea[aria-label=メモ]') < latest.getBoundingClientRect().top &&
        latest.getBoundingClientRect().top < top('[role=slider]') && body.scrollHeight > body.clientHeight * 2
    }), true, 'The first sections are out of order or the latest log is not cut to three lines')
    await js(linkButton('すべて見る') + '.click();void 0')
    await until('document.activeElement?.textContent.startsWith("進捗ログ")&&document.activeElement.tagName==="H3"', 'The full log did not take the focus')
    await js(linkButton('依存の相手') + '.click();void 0')
    await until(panelShows('依存の相手'), 'The linked task did not open in the same panel')
    assert.equal(await place(), 'kanban/' + await js('window.linkedId'))
    await js(linkButton('← 元のタスク') + '.click();void 0')
    await until(panelShows(titleB), 'Could not go back to the original task')
    assert.equal(await js('Boolean(' + linkButton('← 元のタスク') + ')'), false, 'The trail did not end')
    await runDOM(async () => {
      await window.api.progressNoteDelete(window.linkedNote.id)
      await window.api.todoDelete(window.linkedId)
    })
    await until('!' + linkButton('依存の相手'), 'The deleted link remained')
    // 途中で並びが変わっても、開いたときの順で移る
    const extras = await js('Promise.all(["並びA","並びB","並びC"].map(title=>window.api.todoCreate({title}))).then(rows=>rows.map(row=>row.id))')
    const listed = () => js('Array.from(document.querySelectorAll("#hakobi-main [data-open-task]")).map(e=>e.dataset.openTask)')
    await until(extras.map((id) => 'Boolean(' + opener(id) + ')').join('&&'), 'New cards did not render')
    const order = await listed()
    const openCard = async (id) => {
      await js(opener(id) + '.focus();' + opener(id) + '.click();void 0')
      await until('new URLSearchParams(location.search).get("task")===' + JSON.stringify(id) + '&&Boolean(' + panelTitle + ')', 'Card did not open')
    }
    await openCard(order[0])
    // 2つ先のカードを、列のいちばん上へ動かす
    await js('window.api.todoUpdate(' + JSON.stringify(order[2]) + ',{priority:5})')
    await until('document.querySelector("#hakobi-main [data-open-task]").dataset.openTask===' + JSON.stringify(order[2]), 'The board did not reorder')
    for (const index of [1, 2]) {
      await panelButton('次のタスク')
      await until('new URLSearchParams(location.search).get("task")===' + JSON.stringify(order[index]), 'Moving did not follow the order the panel was opened with')
      assert.equal(await position(), (index + 1) + ' / ' + order.length)
    }
    // 前後へ移って元のタスクに戻ると、「戻る」1回では何も変わらない。そのあとの移動も履歴に積む
    await openCard(order[1])
    await openCard(order[0])
    await panelButton('次のタスク')
    await until('new URLSearchParams(location.search).get("task")===' + JSON.stringify(order[1]), 'Could not move to the next task')
    await js('history.back();void 0')
    await delay(300)
    await openView('今日')
    await until(noPanel + '&&new URLSearchParams(location.search).get("view")==="todo"', 'Today did not return to the ToDo list')
    await js('history.back();void 0')
    await until('Boolean(' + panelTitle + ')', 'Going back skipped the open task')
    assert.equal(await place(), 'kanban/' + order[1])
    // どの操作で離れても、書いたばかりの文を保存してから移る
    const leaves = [
      ['別のカード', () => js(opener(tasks.b.id) + '.click();void 0'), panelShows(titleB)],
      ['前後のタスク', () => js('Array.from(document.querySelectorAll("#hakobi-side-panel button")).find(e=>/^(次|前)のタスク$/.test(e.getAttribute("aria-label"))&&!e.hasAttribute("aria-disabled")).click();void 0'), 'Boolean(' + panelTitle + ')&&' + panelTitle + '!==' + JSON.stringify(titleA)],
      ['タブ', () => openView('今日', '予定'), 'new URLSearchParams(location.search).get("view")==="plan"'],
      ['閉じる', () => panelButton('詳細を閉じる'), noPanel],
      ['全画面', () => panelButton('全画面で開く'), noPanel],
      ['戻る', () => js('history.back();void 0'), noPanel]
    ]
    const backToBoard = async () => {
      if (!await js(noPanel)) await panelButton('詳細を閉じる')
      await until(noPanel, 'The panel did not close')
      await click('カンバン')
      await until('Boolean(' + opener(tasks.a.id) + ')', 'Did not return to the board')
    }
    for (const [name, leave, left] of leaves) {
      await backToBoard()
      await openCard(tasks.a.id)
      await write('メモ', '離れる直前に書いた（' + name + '）')
      await leave()
      await until(left, 'Did not leave by: ' + name)
      assert.equal((await stored(tasks.a.id)).memo, '離れる直前に書いた（' + name + '）', 'Text was lost when leaving by: ' + name)
    }
    await backToBoard()
    // 片付けると、隣のタスクへ移る（端なら1つ前）
    const throwaway = await js('window.api.todoCreate({title:"片付けるタスク"})')
    await until('Boolean(' + opener(throwaway.id) + ')', 'New card did not render')
    const around = await listed()
    const place0 = around.indexOf(throwaway.id)
    const neighbor = around[place0 + 1] ?? around[place0 - 1]
    assert.notEqual(neighbor, around[0], 'The archive check needs a neighbor other than the first card')
    await openCard(throwaway.id)
    await js('document.querySelector("#hakobi-side-panel button[aria-label=その他の操作]").click();void 0')
    await until('Boolean(document.querySelector("[role=menu]"))', 'Detail menu did not open')
    // 狭いパネルでは、たまに使う操作を「⋯」に入れる
    assert.equal(await js('Array.from(document.querySelectorAll("[role=menuitem]")).filter(e=>/今日の予定に入れる|更新通知をオンにする/.test(e.textContent)).length'), 2)
    await js('Array.from(document.querySelectorAll("[role=menuitem]")).find(e=>e.textContent.startsWith("アーカイブする")).click();void 0')
    await until('!!document.getElementById("hakobi-side-panel")&&new URLSearchParams(location.search).get("task")===' + JSON.stringify(neighbor), 'Archiving did not move to the neighbor')
    await js('Promise.all(' + JSON.stringify([throwaway.id, ...extras]) + '.map(id=>window.api.todoDelete(id))).then(()=>undefined)')
    await panelButton('詳細を閉じる')
    await until(noPanel, 'Close button did not close the panel')

    // 報告: 押した行は画面の同じ高さに残る。全画面で開いて戻ると、前の位置から続けられる
    await click('報告')
    await until('Boolean(' + opener(tasks.a.id) + ')', 'Report row did not render')
    // 送れる長さの報告にする
    await js('Promise.all(Array.from({length:14},(_,i)=>window.api.todoCreate({title:"並びを長くするタスク"+(i+1),start_date:"2026-10-09",due_date:"2026-10-20"}))).then(rows=>{window.extraTodos=rows.map(row=>row.id)})')
    main.setContentSize(1400, 420)
    await until('window.innerHeight===420&&document.querySelectorAll("#hakobi-main [data-open-task]").length>14', 'Report did not grow')
    await js(opener(tasks.a.id) + '.scrollIntoView({block:"center"});void 0')
    await delay(100)
    const rowTop = () => js('Math.round(' + opener(tasks.a.id) + '.getBoundingClientRect().top)')
    const before = await rowTop()
    await js(opener(tasks.a.id) + '.focus({preventScroll:true});' + opener(tasks.a.id) + '.click();void 0')
    await until(panelShows(titleA), 'Report row did not open the side panel')
    await delay(300)
    const moved = await rowTop() - before
    assert.ok(Math.abs(moved) <= 2, 'The report row moved by ' + moved + 'px when the panel opened: ' + await js('(()=>{let e=' + opener(tasks.a.id) + ';while(e&&!/auto|scroll/.test(getComputedStyle(e).overflowY))e=e.parentElement;return JSON.stringify([e.scrollTop,e.clientHeight,e.scrollHeight])})()'))
    assert.equal(await place(), 'report/' + tasks.a.id)
    assert.equal(await js('sessionStorage.getItem("report.return")'), null, 'Opening the panel must not schedule a scroll restore')
    const rowToggle = (state) => 'document.querySelector("#hakobi-main button[aria-label=\\"' + titleA + 'の報告を' + state + '\\"]")'
    await js(rowToggle('開く') + '.click();void 0')
    await until('Boolean(' + rowToggle('閉じる') + ')', 'Report row did not expand')
    await js(opener(tasks.a.id) + '.scrollIntoView({block:"center"});void 0')
    await delay(150)
    const leftAt = await rowTop()
    await panelButton('全画面で開く')
    const backToReport = 'Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="← 報告へ戻る")'
    await until(backToReport, 'Full detail did not offer a way back to the report')
    await click('← 報告へ戻る')
    await until('Boolean(' + opener(tasks.a.id) + ')&&' + noPanel, 'Did not return to the report')
    await until('Boolean(' + rowToggle('閉じる') + ')', 'The expanded row was closed on the way back')
    await delay(300)
    const returned = await rowTop() - leftAt
    assert.ok(Math.abs(returned) <= 2, 'The report row came back ' + returned + 'px away')
    // 画面の外にあるタスクを Ctrl+K で開いても、見ている所は動かない
    const inView = 'Array.from(document.querySelectorAll("#hakobi-main [data-open-task]")).map(e=>[e,e.getBoundingClientRect()]).map(([e,r])=>[e,Math.abs(r.top+r.bottom-innerHeight)]).sort((a,b)=>a[1]-b[1])[0][0]'
    const watchRow = () => js('window.watched=' + inView + ';window.watchedTop=Math.round(window.watched.getBoundingClientRect().top);void 0')
    const watchedMove = () => js('Math.round(window.watched.getBoundingClientRect().top)-window.watchedTop')
    const fromPalette = async (text, choice) => {
      await js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true,bubbles:true,cancelable:true}));void 0')
      await until('Boolean(document.querySelector("[role=dialog] input[role=combobox]"))', 'The palette did not open')
      await js('(()=>{const i=document.querySelector("[role=dialog] input[role=combobox]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,' + JSON.stringify(text) + ');i.dispatchEvent(new Event("input",{bubbles:true}))})()')
      const option = 'Array.from(document.querySelectorAll("[role=dialog] [role=option]")).find(e=>e.textContent.includes(' + JSON.stringify(choice) + '))'
      await until('Boolean(' + option + ')', 'The palette did not offer: ' + choice)
      await js(option + '.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true}));void 0')
    }
    const scroller = 'document.querySelector("[data-report-scroll]")'
    await js(scroller + '.scrollTop=180;void 0')
    await delay(100)
    const farRow = await js('Array.from(document.querySelectorAll("#hakobi-main [data-open-task]")).at(-1).textContent.trim()')
    await watchRow()
    await fromPalette(farRow, farRow)
    await until(panelShows(farRow), 'The palette did not open the task beside the report')
    await delay(300)
    assert.ok(Math.abs(await watchedMove()) <= 2, 'Opening a task that is off screen moved the report by ' + await watchedMove() + 'px')
    // 本文を送ってから閉じても、見ている所は動かず、フォーカスは見えている行に移る
    for (const [how, close] of [['close button', () => panelButton('詳細を閉じる')], ['Escape', () => press('Escape')]]) {
      await js(scroller + '.scrollTop=' + scroller + '.scrollHeight;void 0')
      await delay(100)
      if (await js(noPanel)) {
        const last = 'Array.from(document.querySelectorAll("#hakobi-main [data-open-task]")).at(-1)'
        await js(last + '.focus({preventScroll:true});' + last + '.click();void 0')
        await until('Boolean(' + panelTitle + ')', 'The last row did not open')
        await delay(300)
      }
      await js(scroller + '.scrollTop=180;void 0')
      await delay(100)
      await watchRow()
      await close()
      await until(noPanel, how + ' did not close the panel after scrolling')
      await delay(300)
      assert.ok(Math.abs(await watchedMove()) <= 2, how + ' moved the report by ' + await watchedMove() + 'px')
      const focusTop = await js('document.activeElement.matches("[data-open-task]")?document.activeElement.getBoundingClientRect().top:-1')
      assert.ok(focusTop > 0 && focusTop < 420, how + ' left the focus off screen (' + focusTop + ')')
    }

    // カテゴリ順では、要相談のタスクが上の枠とカードの2か所に出る。全画面から戻ると、押したほうが元の高さに来る
    const cards2 = 'document.querySelectorAll("#hakobi-main [data-open-task=\\"' + tasks.a.id + '\\"]")'
    await js('(async()=>{const text="一行目の報告です。二行目に続く、折り返しが起きるくらいに長い文を書いておきます。幅が変わると行の数も変わります。";for(const id of window.extraTodos)await window.api.progressNoteCreate(id,text+text);const note=await window.api.progressNoteCreate(window.tasks.a.id,"相談したいことがあります");await window.api.progressNoteSetNeedsDiscussion(note.id,true)})()')
    const chooseOrder = async (label) => {
      await js('document.querySelector("[aria-controls=report-view-settings]").click();void 0')
      await until('Array.from(document.querySelectorAll("[aria-label=並び] button")).some(b=>b.textContent===' + JSON.stringify(label) + ')', 'Report orders are not visible')
      await click(label)
      await js('document.querySelector("#report-view-settings:popover-open")?.hidePopover()')
    }
    await chooseOrder('カテゴリ順')
    await until(cards2 + '.length>=2', 'The discussion and the card did not both render')
    await js(scroller + '.scrollTop=0;' + cards2 + '[1].scrollIntoView({block:"center"});void 0')
    await delay(150)
    const cardTop = () => js('Math.round(' + cards2 + '[1].getBoundingClientRect().top)')
    const cardAt = await cardTop()
    await js(cards2 + '[1].focus({preventScroll:true});' + cards2 + '[1].click();void 0')
    await until(panelShows(titleA), 'The card did not open the side panel')
    await panelButton('全画面で開く')
    await until(backToReport, 'Full detail did not open from the card')
    await click('← 報告へ戻る')
    await until(cards2 + '.length>=2', 'Did not return to the cards')
    await delay(400)
    assert.ok(Math.abs(await cardTop() - cardAt) <= 2, 'The card came back ' + (await cardTop() - cardAt) + 'px away')

    // 裏のパネルに日程の書きかけがあるまま、定例のカードで完了にしても、見えない欄は保存もせず、完了も止めない
    await js(cards2 + '[1].click();void 0')
    await until(panelShows(titleA), 'The card did not open again')
    const scheduleField = (label) => 'document.querySelector("#hakobi-side-panel form input[aria-label=' + label + ']")'
    await js('document.querySelector("#hakobi-side-panel [aria-label=日程を変更]").click();void 0')
    await until('Boolean(' + scheduleField('開始日') + ')', 'The schedule fields did not open')
    for (const [label, value] of [['開始日', '2027-02-10'], ['期限', '2027-02-01']]) {
      await js('(()=>{const i=' + scheduleField(label) + ';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,"' + value + '");i.dispatchEvent(new Event("input",{bubbles:true}))})()')
    }
    const statusBefore = (await stored(tasks.a.id)).status
    await js('Array.from(document.querySelectorAll("[data-meeting-open]")).find(b=>!b.disabled).click();void 0')
    await until('Boolean(document.querySelector("[role=dialog][aria-label=定例モード]"))', 'Meeting mode did not open')
    const meetingTask = 'document.querySelector("[role=dialog][aria-label=定例モード] [data-open-task]")'
    await js('Array.from(document.querySelectorAll("[role=dialog][aria-label=定例モード] button")).find(b=>b.textContent==="1人目へ").click();void 0')
    await until('Boolean(' + meetingTask + ')', 'The first page of the meeting did not open')
    const meetingStatus = 'Array.from(document.querySelectorAll("[role=dialog][aria-label=定例モード] select[aria-label=状態]")).find(e=>e.closest("article").querySelector("[data-open-task=\\"' + tasks.a.id + '\\"]"))'
    await until('Boolean(' + meetingStatus + ')', 'The card is not on the first page of the meeting')
    // 非表示の Electron 窓にも、保存中の disabled に伴う focusout を届ける。
    const focusEmulation = main.webContents.debugger
    focusEmulation.attach('1.3')
    await focusEmulation.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    const otherStatus = statusBefore === 'on_hold' ? 'active' : 'on_hold'
    await js('(()=>{const s=' + meetingStatus + ';s.focus();Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,' + JSON.stringify(otherStatus) + ');s.dispatchEvent(new Event("change",{bubbles:true}))})()')
    await until(meetingStatus + '?.value===' + JSON.stringify(otherStatus) + '&&!(' + meetingStatus + ').disabled&&document.activeElement===' + meetingStatus, 'Focus did not return to the saved status in the meeting')
    await js('(()=>{const s=' + meetingStatus + ';s.focus();Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(s,"done");s.dispatchEvent(new Event("change",{bubbles:true}))})()')
    await until('Boolean(document.querySelector("dialog.hakobi-flow[open]"))', 'The remaining checklist was not confirmed')
    await js('Array.from(document.querySelectorAll("dialog.hakobi-flow button")).find(b=>b.textContent==="そのまま完了").click();void 0')
    await until('Array.from(document.querySelectorAll("[role=status]")).some(e=>e.innerText.includes("を完了にしました"))', 'The draft behind the meeting blocked the completion')
    assert.equal(await js('Boolean(document.activeElement.closest("[role=dialog][aria-label=定例モード]"))'), true, 'The focus went behind the meeting')
    focusEmulation.detach()
    assert.equal((await stored(tasks.a.id)).status, 'done')
    assert.deepEqual(await js('[' + scheduleField('開始日') + '.value,' + scheduleField('期限') + '.value]'), ['2027-02-10', '2027-02-01'], 'The draft behind the meeting was lost')
    await js('window.api.todoUpdate(window.tasks.a.id,{status:"' + statusBefore + '"}).then(()=>undefined)')
    await until(meetingStatus + '?.value==="' + statusBefore + '"', 'The card did not come back')
    await js('Array.from(document.querySelectorAll("#hakobi-side-panel form button")).find(b=>b.textContent==="取消").click();void 0')
    await until('!' + scheduleField('開始日'), 'The schedule fields did not close')
    // パネルを開いたまま定例モードに入ったら、Ctrl+K の「進捗ログを書く」は、裏のパネルではなく、選んでいるカードの全画面の詳細に書く
    await js(meetingTask + '.focus();void 0')
    await fromPalette('進捗ログ', '進捗ログを書く')
    await until('new URLSearchParams(location.search).get("view")==="detail"&&document.activeElement?.getAttribute("aria-label")==="進捗ログを書く"', 'The palette wrote behind the meeting')
    await click('← 報告へ戻る')
    await until('Boolean(document.querySelector("[role=dialog][aria-label=定例モード]"))', 'Did not return to the meeting')
    await js('Array.from(document.querySelectorAll("[role=dialog][aria-label=定例モード] button")).find(b=>b.textContent==="閉じる").click();void 0')
    await until('!document.querySelector("[role=dialog][aria-label=定例モード]")', 'Meeting mode did not close')
    await chooseOrder('気になる順')
    await until('Boolean(' + rowToggle('開く') + ')||Boolean(' + rowToggle('閉じる') + ')', 'The attention order did not come back')
    await js(opener(tasks.a.id) + '.scrollIntoView({block:"center"});void 0')
    await delay(100)

    // 全画面の詳細から別の画面へ寄ったら、次に開く報告は先頭から
    const reportScroll = () => js('document.querySelector("[data-report-scroll]").scrollTop')
    assert.ok(await reportScroll() > 0, 'The report must be scrolled for this check')
    await js(opener(tasks.a.id) + '.click();void 0')
    await until(panelShows(titleA), 'Report row did not open again')
    await panelButton('全画面で開く')
    await until(backToReport, 'Full detail did not open again')
    await click('カンバン')
    await until('Boolean(' + opener(tasks.a.id) + ')', 'Kanban did not open from the full detail')
    await click('報告')
    await until('Boolean(document.querySelector("[data-report-scroll]"))&&Boolean(' + opener(tasks.a.id) + ')', 'Report did not open')
    await delay(300)
    assert.equal(await reportScroll(), 0, 'A fresh visit to the report must start at the top')
    main.setContentSize(1400, 900)
    await js('Promise.all(window.extraTodos.map(id=>window.api.todoDelete(id))).then(()=>undefined)')

    // ほかの画面でも同じ。別の画面へ移ると閉じる
    await js('(async()=>{const d=new Date(),p=n=>String(n).padStart(2,"0");await window.api.dailyPlanAdd(d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate()),window.tasks.a.id);await window.api.progressNoteCreate(window.tasks.a.id,"右のパネルの確認")})()')
    for (const [tab, view, choice] of [['進捗', 'progress'], ['報告', 'team', 'メンバー'], ['今日', 'plan', '予定']]) {
      await openView(tab, choice)
      await until('Boolean(' + opener(tasks.a.id) + ')&&' + noPanel, tab + ' did not list the task')
      await js(opener(tasks.a.id) + '.focus();' + opener(tasks.a.id) + '.click();void 0')
      await until(panelShows(titleA), tab + ' did not open the side panel')
      assert.equal(await place(), view + '/' + tasks.a.id)
    }
    // 窓が狭くて本文が細くなるときは、並べずに全画面で開く
    main.setContentSize(1000, 900)
    await click('カンバン')
    await until('window.innerWidth===1000&&Boolean(' + opener(tasks.a.id) + ')', 'Narrow board did not render')
    await js('window.resizedSide=localStorage.getItem("app-pane-widths");void 0')
    await js(opener(tasks.a.id) + '.click();void 0')
    await until(panelShows(titleA), 'The board is still wide enough for the panel')
    main.setContentSize(900, 900)
    await panelButton('詳細を閉じる')
    await until('window.innerWidth===900&&' + noPanel, 'Panel did not close in the narrow window')
    await js(opener(tasks.a.id) + '.click();void 0')
    await until(noPanel + '&&Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="← カンバンへ戻る")', 'A narrow window must open the full detail')
    // Ctrl+K の「進捗ログを書く」は、全画面で開いたときも入力欄にフォーカスを移す
    await click('← カンバンへ戻る')
    await until('Boolean(' + opener(tasks.a.id) + ')', 'Did not return to the narrow board')
    await js(opener(tasks.a.id) + '.focus();void 0')
    await js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true,bubbles:true,cancelable:true}));void 0')
    const writeLog = 'Array.from(document.querySelectorAll("[role=dialog] [role=option]")).find(e=>e.textContent.includes("進捗ログを書く"))'
    await until('Boolean(' + writeLog + ')', 'The palette did not offer to write a progress log')
    await js(writeLog + '.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true}));void 0')
    await until('document.activeElement?.getAttribute("aria-label")==="進捗ログを書く"', 'The progress log field did not receive the focus')
    await delay(200)
    assert.equal(await js('document.activeElement?.getAttribute("aria-label")'), '進捗ログを書く', 'The focus left the progress log field')
    main.setContentSize(1400, 900)
    await until('window.innerWidth===1400', 'Window did not grow back')
    await click('ガント')
    await js('history.pushState(null,"","?view=gantt&task="+window.tasks.a.id);window.dispatchEvent(new PopStateEvent("popstate"));void 0')
    await until(panelShows(titleA), 'Gantt side panel did not reopen')

    // Inline description/memo keep their edit-start expected value across realtime updates.
    await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(true?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return true};void 0;')
    navigate(tasks.a.id)
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="失敗しても残すA")', 'Could not leave the Gantt editor')
    await js('(function(){const description=document.querySelector("textarea[aria-label=\'説明\']");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(description,"手元の説明");description.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await otherUpdate(tasks.a.id, { description: '別メンバーの説明' })
    await delay(150)
    // 説明・メモは自動で保存する。ここでは自動保存を待たずに Ctrl+Enter ですぐ保存する
    await js('document.querySelector("textarea[aria-label=\'説明\']").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))')
    await untilDOM(() => document.body.innerText.includes('両方を残す') && document.body.innerText.includes('別メンバーの説明'), 'Inline description conflict was not shown')
    assert.equal(await js('document.querySelector("textarea[aria-label=\'説明\']").value'), '手元の説明')
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).description, '別メンバーの説明')
    await click('両方を残す')
    await untilDOM(async () => {
      const saved = (await window.api.todoGetAll()).find(t => t.id === window.tasks.a.id)
      return saved.description.includes('手元の説明') && saved.description.includes('別メンバーの説明')
    }, 'Merge did not keep both texts')
    await js('(function(){const memo=document.querySelector("textarea[aria-label=\'メモ\']");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(memo,"手元のメモ");memo.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await otherUpdate(tasks.a.id, { memo: '別メンバーのメモ' })
    await delay(150)
    await js('document.querySelector("textarea[aria-label=\'メモ\']").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))')
    await untilDOM(() => document.body.innerText.includes('別メンバーのメモ') && document.body.innerText.includes('自分の内容'), 'Inline memo conflict was not shown')
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).memo, '別メンバーのメモ')

    await otherUpdate(tasks.a.id, { memo: 'さらに新しいメモ' })
    await click('自分の内容')
    await untilDOM(() => document.body.innerText.includes('さらに新しいメモ'), 'A new conflict replaced the other member’s memo')
    await click('相手の内容')
    await untilDOM(() => document.querySelector('textarea[aria-label=メモ]').value === 'さらに新しいメモ', 'Remote memo not selected')
    assert.equal((await stored(tasks.a.id)).memo, 'さらに新しいメモ')

    // 日程を開いた時点を基準に差分を作る。自分が変更していない期限を戻さない。
    const beforeEdit = await stored(tasks.a.id)
    await runDOM(() => document.querySelector('button[aria-label=日程を変更]').click())
    await untilDOM(() => !!document.querySelector('select[aria-label=繰り返し]'), 'Schedule did not open')
    assert.equal(await runDOM(() => document.activeElement?.getAttribute('aria-label')), '期限', 'The schedule must start from the due date')
    await otherUpdate(tasks.a.id, { due_date: '2031-02-17' })
    await delay(250)
    await runDOM(() => {
      const picker = document.querySelector('select[aria-label=繰り返し]')
      picker.value = 'monthly'
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('保存')
    await untilDOM(() => !document.querySelector('select[aria-label=繰り返し]'), 'Schedule did not close')
    const changed = await stored(tasks.a.id)
    assert.equal(changed.due_date, '2031-02-17')
    assert.equal(changed.recurrence, 'monthly')
    await otherUpdate(tasks.a.id, { due_date: beforeEdit.due_date, recurrence: beforeEdit.recurrence, progress: 35, status: 'active' })
    const stepProgress = () => runDOM(() => {
      const slider = document.querySelector('[role=slider][aria-label=失敗しても残すAの進捗率]')
      slider.focus()
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      slider.blur()
    })
    for (const percent of [35, 60]) {
      if (percent === 60) await otherUpdate(tasks.a.id, { progress: percent })
      await until('document.querySelector("[role=slider][aria-label=失敗しても残すAの進捗率]").getAttribute("aria-valuenow")==="' + percent + '"', 'Progress did not refresh')
      await stepProgress()
      await until('window.api.todoGetAll().then(rows=>rows.find(row=>row.id===window.tasks.a.id).progress===' + (percent + 5) + ')', 'Keyboard after a peer update was lost')
    }
    await otherUpdate(tasks.a.id, { progress: beforeEdit.progress, status: beforeEdit.status })

    // A failed timer stop keeps its memo, reports the failure and allows one retry.
    await js('window.api.todoUpdate(window.tasks.b.id,{status:"active"})')
    const timerTitle = (await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.b.id).title
    await currentTask(tasks.b.id, timerTitle)
    await click('計測開始')
    await until('Boolean(document.querySelector("input[aria-label=停止メモ]"))', 'Timer did not start')
    assert.equal(await runDOM(() => {
      const field = document.querySelector('input[aria-label=停止メモ]')
      const style = getComputedStyle(field)
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.font = style.fontSize + ' ' + style.fontFamily
      return !!field.placeholder && ctx.measureText(field.placeholder).width <=
        field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    }), true, 'Timer note hint is clipped')
    await js('(function(){const input=document.querySelector("input[aria-label=停止メモ]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"失敗しても残す停止メモ");input.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await delay(75)
    await js('window.stopRequests=0;window.fetch=async(...args)=>{if(String(args[0])==="/api/timer/stop"){window.stopRequests++;await new Promise(resolve=>setTimeout(resolve,100));return new Response(JSON.stringify({error:"停止テスト失敗"}),{status:500,headers:{"Content-Type":"application/json"}});}return window.originalFetch(...args);};const stop=Array.from(document.querySelectorAll("button")).find(e=>e.textContent==="停止");stop.click();stop.click();void 0;')
    await until('document.body.innerText.includes("停止テスト失敗")', 'Stop failure was not shown')
    assert.equal(await js('window.stopRequests'), 1, 'Pending stop can be submitted only once')
    assert.equal(await js('document.querySelector("input[aria-label=停止メモ]").value'), '失敗しても残す停止メモ')
    assert.equal((await js('window.api.timerGetRunning()')).todo_id, tasks.b.id)
    await js('void(window.fetch=window.originalFetch)')
    await js('document.querySelector("input[aria-label=停止メモ]").focus()')
    main.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    main.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
    main.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await until('!document.querySelector("input[aria-label=停止メモ]")', 'Timer stop retry did not finish')
    const timerLogs = await js('window.api.worklogGetByTodo(window.tasks.b.id)')
    assert.equal(timerLogs.length, 1)
    assert.equal(timerLogs[0].note, '失敗しても残す停止メモ')
    // 詳細から止めたときも、知らせからその記録の時刻を直せる
    await click('時刻を直す')
    await untilDOM(() => document.querySelector('dialog[aria-label=作業時間を直す]')?.textContent.includes('別メンバーの変更'), 'Stopped record did not open')
    await runDOM(() => document.querySelector('dialog[aria-label=作業時間を直す] header button').click())
    await untilDOM(() => !document.querySelector('dialog[open]'), 'Stopped record did not close')

    // 追加の途中でカテゴリを作り、Ctrl+Enter で追加して計測する。切り替えた知らせから元のタスクに戻れる
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-category'), 'Quick add did not open for the category')
    await runDOM(() => {
      const type = (field, value) => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value)
        field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      }
      window.typeInto = type
      type(document.querySelector('#quick-add-input'), '追加して計測するタスク')
      type(document.querySelector('#quick-add-category'), '__new__')
    })
    await untilDOM(() => document.activeElement?.getAttribute('aria-label') === 'カテゴリ名', 'Category name was not focused')
    await runDOM(() => {
      const field = document.querySelector('input[aria-label=カテゴリ名]')
      window.typeInto(field, '追加の途中で作る')
      field.form.requestSubmit()
    })
    await untilDOM(() => document.querySelector('#quick-add-category')?.selectedOptions[0].textContent === '追加の途中で作る' && !document.querySelector('dialog[open]'), 'New category was not selected')
    assert.equal(await runDOM(() => document.querySelector('#quick-add-input').value), '追加して計測するタスク', 'Creating a category submitted the task')
    await runDOM(() => document.querySelector('#quick-add-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })))
    await untilDOM(() => !document.querySelector('#quick-add-input') && !!document.querySelector('[title^="計測中: 追加して計測するタスク"]'), 'Ctrl+Enter did not add and start')
    const timed = (await js('window.api.todoGetAll()')).filter(todo => todo.title === '追加して計測するタスク')
    assert.deepEqual(timed.map(todo => todo.category_name), ['追加の途中で作る'])
    await click('計測開始')
    await untilDOM(() => Array.from(document.querySelectorAll('[data-toast] button')).some(e => e.textContent.endsWith('に戻る')), 'Switching did not offer a way back')
    assert.equal((await js('window.api.timerGetRunning()')).todo_id, tasks.b.id)
    await runDOM(() => Array.from(document.querySelectorAll('[data-toast] button')).find(e => e.textContent.endsWith('に戻る')).click())
    await until('window.api.timerGetRunning().then(running=>running.todo_id===' + JSON.stringify(timed[0].id) + ')', 'Could not go back to the previous task')
    await runDOM(() => document.querySelector('button[aria-label="計測を止める"]').click())
    await until('window.api.timerGetRunning().then(running=>!running)', 'Timer did not stop')
    await js('window.api.todoDelete(' + JSON.stringify(timed[0].id) + ')')

    // カテゴリの編集中に別のカテゴリの「編集」を押すと、その名前の欄へ移る
    const toggleCategories = async () => {
      // 印を切り替えても、メニューは開いたまま
      await runDOM(() => { if (!document.querySelector('[role=menuitemcheckbox]')) document.querySelector('button[aria-label="表示"]').click() })
      await untilDOM(() => Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).some(e => e.textContent.includes('カテゴリ一覧')), 'Category pane menu missing')
      await runDOM(() => Array.from(document.querySelectorAll('[role=menuitemcheckbox]')).find(e => e.textContent.includes('カテゴリ一覧')).click())
    }
    await js('(async()=>{window.editCategories=[];for(const name of ["編集の分類1","編集の分類2"])window.editCategories.push(await window.api.categoryCreate(name,"#123456",false))})()')
    await toggleCategories()
    for (const name of ['編集の分類1', '編集の分類2']) {
      const button = 'document.querySelector("button[aria-label=' + name + 'を編集]")'
      await until('Boolean(' + button + ')', 'Category edit button missing')
      await js(button + '.click()')
      await until('document.activeElement?.value===' + JSON.stringify(name), 'Category name is not focused')
    }
    const typeCategory = (text) => withText((value) => {
      const input = document.querySelector('input[placeholder="カテゴリ名"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, text)
    const saveCategory = () => runDOM(() => document.querySelector('input[placeholder="カテゴリ名"]').form.requestSubmit())
    const editCategory = (name) => js('document.querySelector("button[aria-label=' + name + 'を編集]").click()')
    const answerQuestion = async (label) => {
      await untilDOM(() => document.querySelector('[role=alertdialog]')?.textContent.includes('編集中の変更を破棄しますか'), 'Unsaved category change was dropped without asking')
      await withText((text) => Array.from(document.querySelectorAll('[role=alertdialog] button')).find(button => button.textContent === text).click(), label)
    }
    await js('window.__autoConfirm?.disconnect()')
    // 開いただけなら、ほかの人が同じカテゴリを変えても、確かめずに移る。そのまま Enter を押しても送らない（ほかの人の変更を前の中身に戻さない）
    await js('(async()=>{const [a,b]=window.editCategories;for(const c of [b,a])await window.api.categoryUpdate(c.id,{description:c.name+"の説明"})})()')
    await until('document.body.innerText.includes("編集の分類1の説明")', 'Category change was not reloaded')
    await editCategory('編集の分類1')
    await until('document.activeElement?.value==="編集の分類1"', 'Could not leave an unchanged category')
    assert.equal(await js('document.querySelector("[role=alertdialog]")===null'), true)
    await js('void(window.realCategoryUpdate=window.api.categoryUpdate,window.api.categoryUpdate=(...args)=>{window.categorySent=true;return new Promise((resolve,reject)=>{window.acceptCategory=()=>resolve(window.realCategoryUpdate(...args));window.refuseCategory=()=>reject(new Error("同じ名前のカテゴリがあります"))})})')
    await saveCategory()
    await until('!document.querySelector("input[placeholder=カテゴリ名]")', 'Unchanged category did not close')
    assert.equal(await js('window.categorySent===undefined'), true)
    // 変えた内容を保存せずに移るときは確かめる
    await editCategory('編集の分類2')
    await typeCategory('書きかけの分類')
    await editCategory('編集の分類1')
    await answerQuestion('編集を続ける')
    await until('document.activeElement?.value==="書きかけの分類"', 'Kept category change lost focus')
    await editCategory('編集の分類1')
    await answerQuestion('破棄する')
    await until('document.activeElement?.value==="編集の分類1"', 'Could not move to the other category')
    // 保存の応答を待っているあいだは欄を閉じず、別のカテゴリの編集へも移らない。断られたら、理由と書いた名前が残る
    await typeCategory('編集の分類1改')
    await saveCategory()
    await editCategory('編集の分類2')
    await runDOM(() => document.querySelector('input[placeholder="カテゴリ名"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    assert.deepEqual(await runDOM(() => {
      const { value, readOnly, form } = document.querySelector('input[placeholder="カテゴリ名"]')
      return [value, readOnly, form.querySelector('button[type=submit]').textContent]
    }), ['編集の分類1改', true, '保存中…'])
    await js('window.refuseCategory()')
    await untilDOM(() => {
      const { value, readOnly, form } = document.querySelector('input[placeholder="カテゴリ名"]')
      return value === '編集の分類1改' && !readOnly && form.textContent.includes('同じ名前のカテゴリがあります')
    }, 'Refused category save did not stay open')
    await saveCategory()
    await js('void(window.acceptCategory(),window.api.categoryUpdate=window.realCategoryUpdate)')
    await until('Boolean(document.querySelector("button[aria-label=編集の分類1改を編集]"))', 'Category was not renamed')
    // 変えた欄だけを送るので、編集中にほかの人が変えた色と説明は残る。同じ欄を先に変えられていたら、上書きせずに知らせる
    const changeSecond = (data) => js('window.api.categoryUpdate(window.editCategories[1].id,' + JSON.stringify(data) + ').then(({name,color,description})=>[name,color,description])')
    await editCategory('編集の分類2')
    await changeSecond({ color: '#ef4444', description: 'ほかの人の説明' })
    await typeCategory('編集の分類2改')
    await saveCategory()
    await until('Boolean(document.querySelector("button[aria-label=編集の分類2改を編集]"))', 'Second category was not renamed')
    assert.deepEqual(await changeSecond({}), ['編集の分類2改', '#ef4444', 'ほかの人の説明'])
    await editCategory('編集の分類2改')
    await changeSecond({ name: '編集の分類2' })
    await typeCategory('自分が付けた名前')
    await saveCategory()
    await until('document.querySelector("input[placeholder=カテゴリ名]")?.form.textContent.includes("今は、カテゴリ名が「編集の分類2」です")', 'Conflicting category name was not reported')
    assert.equal((await changeSecond({}))[0], '編集の分類2')
    // 同じ名前に直したときは、ぶつかりにしないで閉じる
    await typeCategory('編集の分類2')
    await saveCategory()
    await until('Boolean(document.querySelector("button[aria-label=編集の分類2を編集]"))', 'Latest category name is not shown')
    // 編集中のカテゴリをほかの人が削除して元に戻しても、そのとき使っている所からフォーカスを取らない
    await editCategory('編集の分類2')
    await js('window.api.categoryDelete(window.editCategories[1].id)')
    await until('!document.querySelector("input[placeholder=カテゴリ名]")', 'Deleted category stayed in the list')
    await runDOM(() => document.querySelector('button[aria-label="表示"]').focus())
    await js('window.api.categoryRestore(window.editCategories[1].id)')
    await until('Boolean(document.querySelector("input[placeholder=カテゴリ名]"))', 'Restored category did not come back')
    await delay(50)
    assert.equal(await runDOM(() => document.activeElement.getAttribute('aria-label')), '表示')
    await runDOM(() => document.querySelector('button[aria-label="編集をやめる"]').click())
    await toggleCategories()
    await js('Promise.all(window.editCategories.map(({id})=>window.api.categoryDelete(id)))')

    // Background category/plan refresh failures must be visible and handled too.
    await js('window.fetch=async(...args)=>{if(String(args[0])==="/api/categories"&&args[1]?.method==="GET")return new Response(JSON.stringify({error:"カテゴリ同期テスト失敗"}),{status:500,headers:{"Content-Type":"application/json"}});return window.originalFetch(...args);};void 0;')
    await js('window.api.categoryCreate("同期失敗テスト","#6366f1",false)')
    await until('document.body.innerText.includes("カテゴリ同期テスト失敗")', 'Category background failure was not shown')
    await js('window.fetch=async(...args)=>{if(String(args[0]).startsWith("/api/plan?")&&args[1]?.method==="GET")return new Response(JSON.stringify({error:"計画同期テスト失敗"}),{status:500,headers:{"Content-Type":"application/json"}});return window.originalFetch(...args);};void 0;')
    await js('window.api.dailyPlanAdd("2026-10-09",window.tasks.b.id)')
    await until('document.body.innerText.includes("計画同期テスト失敗")', 'Plan background failure was not shown')
    await js('void(window.fetch=window.originalFetch)')

    // Notifications also obey the unsaved-detail confirmation before opening progress.
    await editTitle('通知から移動しても残す下書き')
    await js('window.originalNotificationList=window.api.notificationList;window.originalUnread=window.api.notificationUnreadCount;window.api.notificationList=async()=>[{id:"dirty-notification",user_id:"fixture",type:"mention",actor_user_id:null,actor_name:null,actor_color:null,todo_id:window.tasks.a.id,todo_title:window.tasks.a.title,progress_note_id:"fixture-note",progress_comment_id:null,title:"未保存確認テスト通知",body:"進捗へ移動",created_at:"2026-10-09T03:00:00Z",read_at:"2026-10-09T03:00:01Z"}];window.api.notificationUnreadCount=async()=>0;window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(false?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return false};Array.from(document.querySelectorAll("button")).find(e=>e.textContent.trim().startsWith("通知")&&!e.textContent.includes("設定")).click();void 0;')
    await until('Boolean(document.querySelector("section[aria-labelledby=notification-title]"))', 'Notification panel did not open')
    await js('Array.from(document.querySelectorAll("section[aria-labelledby=notification-title] button")).find(e=>e.textContent==="すべて").click();void 0;')
    const mentionButton = 'Array.from(document.querySelectorAll("section[aria-labelledby=notification-title] button")).find(e=>e.querySelector("strong")?.textContent===window.tasks.a.title && e.textContent.includes("メンション") && e.querySelector("svg"))'
    await until('Boolean(' + mentionButton + ')', 'Notification did not show the task title and mention icon')
    await js(mentionButton + '.click();void 0;')
    await until('window.confirmCount===1', 'Notification skipped dirty confirmation')
    assert.equal(await js('Array.from(document.querySelectorAll("input")).some(e=>e.value==="通知から移動しても残す下書き")'), true)
    await js('window.api.notificationList=window.originalNotificationList;window.api.notificationUnreadCount=window.originalUnread;Array.from(document.querySelectorAll("section[aria-labelledby=notification-title] button")).find(e=>e.getAttribute("aria-label")==="閉じる").click();void 0;')
    assert.deepEqual(await js('window.unhandled'), [])
    await runDOM(async () => {
      await fetch('/api/auth/logout', { method: 'POST' })
      await window.api.todoGetAll().catch(() => {})
    })
    await untilDOM(() => !!document.querySelector('dialog[aria-label="再ログイン"]'), 'Session expired without a login dialog')
    await main.webContents.executeJavaScript('(async()=>{const response=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(' + JSON.stringify({ username: fixture.username, password: fixture.password }) + ')});if(!response.ok)throw new Error("Fixture login"); window.dispatchEvent(new Event("focus"))})()')
    await untilDOM(() => !document.querySelector('dialog[aria-label="再ログイン"]'), 'Same account could not resume')
    assert.equal(await runDOM(() => Array.from(document.querySelectorAll('input')).some(e => e.value === '通知から移動しても残す下書き')), true)
    assert.equal(await runDOM(async () => {
      const headers = { 'Content-Type': 'application/json' }
      const credentials = { username: 'privacy_member', password: 'fixture-privacy-member-only' }
      const created = await fetch('/api/users', { method: 'POST', headers, body: JSON.stringify({ ...credentials, display_name: '別アカウント確認' }) })
      if (!created.ok) return created.status
      await fetch('/api/auth/logout', { method: 'POST' })
      return (await fetch('/api/auth/login', { method: 'POST', headers, body: JSON.stringify(credentials) })).status
    }), 200)
    // この試験の窓にはアプリ本体の終了確認がない。ここでは明示的に破棄する。
    await main.webContents.executeJavaScript('void 0', true) // Chromium はユーザー操作のない画面では再読み込みを止めない
    let prevented = false
    main.webContents.once('will-prevent-unload', event => { prevented = true; event.preventDefault() })
    main.reload()
    await untilDOM(() => document.body.innerText.includes('別アカウント確認'), 'Second account did not start')
    assert.equal(prevented, true, 'the pending edit must prevent a silent reload')
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-input'), 'Second account quick add did not open')
    assert.equal(await runDOM(() => document.querySelector('#quick-add-input').value), '', 'Second account saw the previous account draft')
    await click('メールから1件')
    await runDOM(() => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', '差出人: 担当者\n件名：型番の確認\n\n社外秘の本文\n> 返信の引用')
      document.querySelector('#quick-add-input').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })
    await untilDOM(() => document.querySelector('#quick-add-input')?.value === '型番の確認', 'Subject was not extracted')
    assert.equal(await runDOM(() => JSON.stringify(localStorage).includes('社外秘の本文')), false)
    const enterTitle = () => runDOM(() => document.querySelector('#quick-add-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await enterTitle()
    await untilDOM(() => !document.querySelector('#quick-add-input'), 'Mail capture did not finish')
    const captured = await runDOM(async () => (await window.api.todoGetAll()).filter(todo => todo.title === '型番の確認'))
    assert.equal(captured.length, 1)
    assert.equal(captured[0].is_personal, 1)
    assert.ok(!captured[0].description)

    // 似た名前のタスクを右で見ても書きかけは残り、表を貼ると行ごとに確かめて追加・取り消しができる
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-input'), 'Quick add did not open for a similar name')
    await runDOM(() => {
      const input = document.querySelector('#quick-add-input')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '型番を確認する')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await untilDOM(() => !!document.querySelector('[aria-label="似た名前のタスク"] button'), 'Similar task missing')
    await runDOM(() => document.querySelector('[aria-label="似た名前のタスク"] button').click())
    await untilDOM(() => !document.querySelector('#quick-add-input').offsetWidth && document.querySelector('#hakobi-main, #hakobi-side-panel') && [...document.querySelectorAll('h2')].some(e => e.offsetWidth && e.textContent.includes('型番の確認')), 'Similar task did not open')
    assert.equal(await runDOM(() => document.querySelector('[aria-modal="true"]')), null, '隠した小窓が画面の操作を止めない')
    await untilDOM(() => document.activeElement?.tagName === 'H2', 'Similar task did not take focus')
    await click('追加に戻る')
    await untilDOM(() => document.activeElement?.id === 'quick-add-input', 'Draft did not come back')
    await delay(50)
    assert.deepEqual(await runDOM(() => [document.activeElement.id, document.querySelector('#quick-add-input').value]), ['quick-add-input', '型番を確認する'])
    await runDOM(() => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', 'タスク名\t担当\t開始\t期限\n表の1行目\t別アカウント確認\t2027/1/8\t2027/1/9\n表の2行目\tいない人\t\t来週\n\t\t\t2027/1/9\n')
      document.querySelector('#quick-add-input').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })
    await untilDOM(() => document.querySelectorAll('.paste-table tbody tr').length === 3, 'Table was not read')
    assert.deepEqual(await runDOM(() => [...document.querySelectorAll('.paste-table-note')].map(e => e.textContent)), ['「いない人」はメンバーから1人に決められません', '「来週」は日付として読めません', '名前を入れてください'])
    assert.equal(await runDOM(() => document.querySelector('.paste-table [type=submit]').disabled), true, '名前のない行を残したまま追加しない')
    await runDOM(() => document.querySelector('.paste-table tbody tr:last-child input[type=checkbox]').click())
    await runDOM(() => {
      window.realCreate = window.api.todoCreate
      window.api.todoCreate = data => data.title === '表の1行目' ? Promise.reject(new Error('保存できない')) : window.realCreate(data)
    })
    await click('2件を追加')
    await untilDOM(() => document.querySelector('.paste-table-error')?.textContent.includes('1件は追加済みです'), 'Partial failure not shown')
    assert.deepEqual(await runDOM(() => [...document.querySelectorAll('.paste-table tbody input[type=text]')].map(e => e.value)), ['表の1行目', ''], '追加した行だけが消える')
    await runDOM(() => { window.api.todoCreate = window.realCreate })
    await click('1件を追加')
    await untilDOM(() => !document.querySelector('.paste-table'), 'Table did not finish')
    const fromTable = await runDOM(async () => (await window.api.todoGetAll()).filter(todo => /^表の/.test(todo.title)).map(todo => [todo.title, todo.assignee_name, todo.start_date, todo.due_date, todo.status]))
    assert.deepEqual(fromTable.sort(), [['表の1行目', '別アカウント確認', '2027-01-08', '2027-01-09', 'not_started'], ['表の2行目', null, null, null, 'not_started']])
    for (const button of [0, 1]) {
      await click('元に戻す')
      await untilDOM(() => document.body.innerText.includes('元に戻しました'), 'Undo ' + button + ' not reported')
    }
    await untilDOM(async () => (await window.api.todoGetAll()).filter(todo => /^表の/.test(todo.title) && todo.status !== 'archived').length === 0, 'Undo did not archive the rows')
    await runDOM(() => Object.keys(localStorage).filter(key => key.startsWith('quick-add-draft')).forEach(key => localStorage.removeItem(key)))
    const list = await runDOM(async () => window.api.todoCreate({
      title: '追記テスト', list_mode: 1, status: 'active', assignee_id: (await window.api.authGetCurrentUser()).id
    }))
    main.reload()
    await untilDOM(() => document.body.innerText.includes('別アカウント確認'), 'List owner not loaded')
    await openQuickAdd()
    await untilDOM(() => Array.from(document.querySelectorAll('[role=radio]')).some(e => e.textContent === 'リストに追加'), 'Missing list target')
    await click('リストに追加')
    await untilDOM(() => !!document.querySelector('#quick-add-list'), 'No destination picker')
    await js('document.querySelector("#quick-add-list").value=' + JSON.stringify('shared:' + list.id) + ';document.querySelector("#quick-add-list").dispatchEvent(new Event("change",{bubbles:true}))')
    await runDOM(() => {
      Array.from(document.querySelectorAll('[role=dialog] label')).find(e => e.textContent.includes('次回もここへ')).querySelector('input').click()
      const input = document.querySelector('#quick-add-input')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '品番を聞く\n\n仕様を確認する')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    })
    await click('今日から')
    await enterTitle()
    await untilDOM(() => !document.querySelector('#quick-add-input'), 'Append did not finish')
    const items = await js('window.api.subtaskGetByTodo(' + JSON.stringify(list.id) + ')')
    assert.deepEqual(items.map(item => item.title).sort(), ['仕様を確認する', '品番を聞く'].sort())
    assert.ok(items.every(item => item.start_date && !item.due_date))
    navigate(list.id)
    await untilDOM(() => !!document.querySelector('button[aria-label="チェックリスト 品番を聞く"]'), 'Missing checklist for list item')
    await click('品番を聞く')
    await untilDOM(() => !!document.querySelector('input[aria-label=項目名]'), 'List item editor missing')
    await runDOM(() => {
      const input = document.querySelector('input[aria-label=項目名]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '変更中の品番')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('仕様を確認する')
    await untilDOM(() => !!document.querySelector('[role=alertdialog]'), 'Item switch did not ask')
    await click('編集を続ける')
    assert.equal(await runDOM(() => document.querySelector('input[aria-label=項目名]').value), '変更中の品番')
    await runDOM(() => document.querySelector('input[aria-label=項目名]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await untilDOM(() => !!document.querySelector('[role=alertdialog]'), 'Item Escape did not ask')
    await click('破棄する')
    await untilDOM(() => !document.querySelector('input[aria-label=項目名]'), 'Discard did not close item')
    // 編集中の項目をほかの人が消しても、書いた名前は閉じるまで残す
    await js('window.api.subtaskCreate(' + JSON.stringify(list.id) + ',{title:"消される項目"}).then(item=>{window.goneItem=item.id})')
    await untilDOM(() => Array.from(document.querySelectorAll('button')).some(e => e.textContent === '消される項目'), 'New item is not listed')
    await click('消される項目')
    await untilDOM(() => !!document.querySelector('input[aria-label=項目名]'), 'New item editor missing')
    await runDOM(() => {
      const input = document.querySelector('input[aria-label=項目名]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '書きかけの名前')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await js('window.api.subtaskDelete(window.goneItem)')
    await untilDOM(() => document.body.innerText.includes('編集中の項目「消される項目」は、ほかの人が削除しました'), 'Removed item is not explained')
    assert.equal(await runDOM(() => document.querySelector('input[aria-label=項目名]')?.value), '書きかけの名前')
    await runDOM(() => document.querySelector('input[aria-label=項目名]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await untilDOM(() => !!document.querySelector('[role=alertdialog]'), 'Removed item Escape did not ask')
    await click('破棄する')
    await untilDOM(() => !document.querySelector('input[aria-label=項目名]') && !document.body.innerText.includes('消される項目を'), 'Removed item stayed')
    // 済みの項目を編集中に、ほかの人がチェックを外しても、書いた名前は消えない。保存の応答を待つあいだに書き足した分も残る
    const writeItemName = (value) => js('(()=>{const input=document.querySelector("input[aria-label=項目名]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,' + JSON.stringify(value) + ');input.dispatchEvent(new Event("input",{bubbles:true}))})()')
    const itemShown = (title) => 'Array.from(document.querySelectorAll("button")).some(e=>e.textContent===' + JSON.stringify(title) + ')'
    await js('window.api.subtaskCreate(' + JSON.stringify(list.id) + ',{title:"済んだ項目"}).then(item=>{window.doneItem=item.id;return window.api.subtaskUpdate(item.id,{done:true})})')
    await until(itemShown('済んだ項目'), 'Done item is not listed')
    await click('済んだ項目')
    await untilDOM(() => !!document.querySelector('input[aria-label=項目名]'), 'Done item editor missing')
    await writeItemName('済んだ項目を直す')
    await js('window.api.subtaskUpdate(window.doneItem,{done:false}).then(()=>window.api.subtaskCreate(' + JSON.stringify(list.id) + ',{title:"目印の項目"})).then(item=>{window.markItem=item.id})')
    await until(itemShown('目印の項目'), 'Change by someone else did not arrive')
    assert.equal(await js('document.querySelector("input[aria-label=項目名]")?.value'), '済んだ項目を直す')
    await js('window.originalSubtaskUpdate=window.api.subtaskUpdate;window.api.subtaskUpdate=async(...args)=>{await new Promise(r=>setTimeout(r,200));return window.originalSubtaskUpdate(...args)};document.querySelector("input[aria-label=項目名]").form.requestSubmit();void 0')
    await delay(50)
    await writeItemName('済んだ項目を直す（続き）')
    await until('window.api.subtaskGetByTodo(' + JSON.stringify(list.id) + ').then(items=>items.some(item=>item.title==="済んだ項目を直す"))', 'First name was not saved')
    await untilDOM(() => !document.querySelector('input[aria-label=項目名]').form.querySelector('[type=submit]').disabled, 'Saving did not finish')
    assert.equal(await js('document.querySelector("input[aria-label=項目名]").value'), '済んだ項目を直す（続き）')
    await js('document.querySelector("input[aria-label=項目名]").form.requestSubmit();void 0')
    await until('!document.querySelector("input[aria-label=項目名]")&&' + itemShown('済んだ項目を直す（続き）'), 'Second name was not saved')
    await js('window.api.subtaskUpdate=window.originalSubtaskUpdate;Promise.all([window.doneItem,window.markItem].map(id=>window.api.subtaskDelete(id))).then(()=>undefined)')
    await until('!(' + itemShown('目印の項目') + ')', 'Extra items stayed')
    await runDOM(() => document.querySelector('button[aria-label="チェックリスト 品番を聞く"]').click())
    await untilDOM(() => !!document.querySelector('dialog.hakobi-flow textarea'), 'Missing list step input')
    await runDOM(() => {
      const field = document.querySelector('dialog.hakobi-flow textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field, '担当を確認')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await runDOM(() => document.querySelector('dialog.hakobi-flow').dispatchEvent(new Event('cancel', { cancelable: true })))
    await untilDOM(() => {
      const button = [...document.querySelectorAll('dialog button')].find(el => el.textContent === '編集を続ける')
      if (!button) return false
      const rect = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(rect.left + 5, rect.top + 5))
    }, 'Step confirmation is behind its dialog')
    await click('編集を続ける')
    assert.equal(await runDOM(() => document.querySelector('dialog.hakobi-flow textarea').value), '担当を確認')
    await runDOM(() => document.querySelector('dialog.hakobi-flow .primary').click())
    await untilDOM(() => document.querySelector('dialog.hakobi-flow')?.innerText.includes('0/1 完了'), 'List step not saved')
    assert.equal(await runDOM(() => document.querySelector('dialog.hakobi-flow').innerText.includes('進捗率を自動計算')), false)
    await runDOM(() => document.querySelector('dialog.hakobi-flow header button').click())
    await openView('今日', 'ToDoリスト')
    await untilDOM(() => Array.from(document.querySelectorAll('button[aria-label="チェックリスト 品番を聞く"]'))
      .some(button => button.offsetWidth && button.textContent.includes('0/1')), 'Saved step missing from ToDo tab')
    assert.equal(await runDOM(() => document.querySelectorAll('input[aria-label="品番を聞くをチェックする"]').length), 1, '管理欄だけに表示')
    await openView('今日', '予定')
    await untilDOM(() => document.querySelector('input[aria-label="品番を聞くをチェックする"][data-quick-check-id]')?.offsetWidth > 0, '予定の今日のToDoに項目がない')
    await runDOM(() => document.querySelector('input[aria-label="品番を聞くをチェックする"][data-quick-check-id]').click())
    await untilDOM(() => document.querySelector('dialog.hakobi-flow')?.innerText.includes('未完了のチェック項目'), 'No confirmation for unfinished steps')
    await click('まとめて完了')
    await untilDOM(() => Array.from(document.querySelectorAll('button[aria-label="チェックリスト 品番を聞く"]'))
      .some(button => button.textContent.includes('1/1')), 'List step did not finish with parent')
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-list'), 'Pinned list not restored')
    assert.equal(await js('document.querySelector("#quick-add-list").value'), 'shared:' + list.id)
    assert.equal(await js('document.activeElement.id'), 'quick-add-input')
    await click('キャンセル')
    await untilDOM(() => !document.querySelector('#quick-add-input'), 'Pinned list did not close')

    // 各一覧の先頭にいる間も、末尾まで送らずに追加できることを実際の描画位置で確かめる。
    main.setContentSize(1400, 520)
    const parents = await runDOM(async () => {
      const me = await window.api.authGetCurrentUser()
      const tasks = []
      for (const list_mode of [0, 1]) {
        const title = list_mode ? '長いToDoリスト' : '長いサブタスク一覧'
        const parent = await window.api.todoCreate({ title, list_mode, status: 'active', assignee_id: me.id })
        for (let i = 1; i <= 18; i++) await window.api.subtaskCreate(parent.id, { title: '既存の項目' + i, progress: 0 })
        tasks.push(parent)
      }
      return tasks
    })
    for (const parent of parents) {
      navigate(parent.id)
      const row = parent.list_mode ? '[data-item-row]' : '[data-subtask-row]'
      await until('document.querySelectorAll("#hakobi-main ' + row + '").length === 18 && document.querySelector("#hakobi-main h2")?.textContent === ' + JSON.stringify(parent.title), parent.title + 'を開けません')
      await runDOM(() => {
        const area = document.querySelector('#hakobi-main .hakobi-add-area')
        const form = area.querySelector('.hakobi-add-bar')
        const input = form.querySelector('textarea')
        let scroller = area.parentElement
        while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
        scroller.scrollTop += area.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        const rows = () => area.querySelectorAll('[data-subtask-row], [data-item-row]')
        const type = (value) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, value)
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        const enter = (options) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }))
        window.barTest = { form, input, scroller, rows, type, enter }
      })
      await untilDOM(() => {
        const { form, input, scroller, rows } = window.barTest
        const rect = input.getBoundingClientRect()
        const bottom = scroller.getBoundingClientRect().bottom
        return rows()[17].getBoundingClientRect().top > bottom && Math.abs(form.getBoundingClientRect().bottom - bottom) < 2
          && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === input
      }, parent.title + 'の18件目が画面外でも追加欄を押せること')
      const isCompact = () => window.barTest.input.rows === 1 && !window.barTest.form.querySelector('select, input, button')
      assert.ok(await runDOM(isCompact), parent.title + 'の初期表示は名前1行')
      await runDOM(() => {
        const { input } = window.barTest
        input.focus()
        // 非表示の Electron 窓では activeElement だけが変わり、focusin / focusout が届かない。
        if (!document.hasFocus()) input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      })
      await untilDOM(() => {
        const { form, input } = window.barTest
        return document.activeElement === input && !!form.querySelector('[aria-label$="の担当"]')
          && !!form.querySelector('[aria-label$="の期限"]') && !!form.querySelector('button[type=submit]')
      }, parent.title + 'の担当・期限が開きません')
      // 1件目の応答を止め、保存中にも2件目を入力・送信できることを確かめる。
      await runDOM(() => {
        const bar = window.barTest
        const wait = new Promise(resolve => { bar.release = resolve })
        bar.create = window.api.subtaskCreate
        bar.sent = []
        window.api.subtaskCreate = async (id, data) => {
          bar.sent.push(data.title)
          await wait
          return bar.create(id, data)
        }
        bar.type('連続追加その一')
      })
      await runDOM(() => {
        window.barTest.enter({ isComposing: true })
        window.barTest.enter({ shiftKey: true })
      })
      assert.deepEqual(await runDOM(() => window.barTest.sent), [], '変換中と改行用のEnterでは送信しない')
      assert.equal(await runDOM(() => window.barTest.input.value), '連続追加その一')
      await runDOM(() => window.barTest.enter())
      await untilDOM(() => window.barTest.sent.length === 1 && window.barTest.input.value === '' && document.activeElement === window.barTest.input, '応答前に次を入力できない')
      await runDOM(() => window.barTest.type('連続追加その二'))
      await runDOM(() => window.barTest.enter())
      await untilDOM(() => window.barTest.input.value === '' && document.activeElement === window.barTest.input, '続けてEnterを押すとフォーカスが外れた')
      await runDOM(() => window.barTest.release())
      await untilDOM(() => {
        const { rows, form, input, scroller } = window.barTest
        if (rows().length !== 20 || document.activeElement !== input) return false
        const last = rows()[19]
        const rect = last.getBoundingClientRect()
        const bar = form.getBoundingClientRect()
        const box = scroller.getBoundingClientRect()
        return last.textContent.includes('連続追加その二') && rect.top >= box.top && bar.bottom <= box.bottom + 1
          && bar.top >= rect.bottom - 1 && bar.top - rect.bottom <= 20
      }, parent.title + 'の末尾に足した行が追加欄のすぐ上に見えません')
      const saved = await js('window.api.subtaskGetByTodo(' + JSON.stringify(parent.id) + ')')
      assert.equal(saved.length, 20)
      assert.deepEqual(saved.slice(-2).map(item => item.title), ['連続追加その一', '連続追加その二'])
      await runDOM(() => {
        window.api.subtaskCreate = window.barTest.create
        const main = document.getElementById('hakobi-main')
        main.focus({ preventScroll: true })
        if (!document.hasFocus()) window.barTest.input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: main }))
      })
      await untilDOM(isCompact, parent.title + 'の追加欄から離れても1行に戻りません')
      if (!parent.list_mode) {
        await runDOM(() => document.querySelector('[data-subtask-row] .steps').click())
        await untilDOM(() => !!document.querySelector('dialog.hakobi-flow textarea'), 'チェック項目の入力欄')
        await runDOM(() => {
          const field = document.querySelector('dialog.hakobi-flow textarea')
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, Array.from({ length: 18 }, (_, i) => '手順' + i).join('\n'))
          field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await runDOM(() => document.querySelector('dialog.hakobi-flow .primary').click())
        await untilDOM(() => document.querySelectorAll('dialog.hakobi-flow .flow-item').length === 18, '手順の一括追加')
        await runDOM(() => { document.querySelector('dialog.hakobi-flow').scrollTop = 0 })
        await untilDOM(() => {
          const dialog = document.querySelector('dialog.hakobi-flow')
          const input = dialog.querySelector('textarea')
          const r = input.getBoundingClientRect()
          return document.elementFromPoint(r.left + 8, r.top + 8) === input && r.bottom <= dialog.getBoundingClientRect().bottom
            && dialog.querySelectorAll('.flow-item')[17].getBoundingClientRect().top > r.bottom
        }, '長い手順の先頭でも追加できる')
        await runDOM(() => document.querySelector('dialog.hakobi-flow header button').click())
      }
      // 追加中なら応答を待つ。保存できた項目を未保存扱いして破棄を尋ねない。
      await runDOM(() => {
        const bar = window.barTest
        const wait = new Promise(resolve => { bar.release = resolve })
        window.api.subtaskCreate = async (...args) => {
          bar.pending = true
          await wait
          return bar.create(...args)
        }
        bar.type('移る直前の追加')
      })
      await runDOM(() => window.barTest.enter())
      await untilDOM(() => window.barTest.pending, '追加の応答待ちになりません')
      navigate(list.id)
      await delay(120)
      assert.equal(await runDOM(() => !!document.querySelector('[role=alertdialog]')), false)
      await runDOM(() => { window.barTest.release(); window.api.subtaskCreate = window.barTest.create })
      await untilDOM(() => !!document.querySelector('button[aria-label="チェックリスト 品番を聞く"]'), '追加完了後に詳細を移動できません')
      const afterLeave = await js('window.api.subtaskGetByTodo(' + JSON.stringify(parent.id) + ')')
      assert.equal(afterLeave.filter(item => item.title === '移る直前の追加').length, 1)
      await runDOM(() => { delete window.barTest })
    }
    console.log('サブタスクとToDoリストの追加欄で18件・IME・連続入力・表示位置・フォーカスの確認に合格')
    // 状態・依存関係・日程・複製・書きかけ（詳細の中の操作と、その知らせ）
    {
      await runDOM(() => {
        window.dt = {
          toast: () => [...document.querySelectorAll('[role=status],[role=alert]')].map(e => e.innerText.replace(/\s+/g, ' ')).join(' | '),
          press: (text) => [...document.querySelectorAll('button,[role=menuitem]')].filter(e => e.textContent === text).at(-1).click(),
          pick: (selector, value) => {
            const field = document.querySelector(selector)
            const type = field.tagName === 'SELECT' ? HTMLSelectElement : field.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement
            Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(field, value)
            field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
          },
          get: async (id) => (await window.api.todoGetAll()).find(todo => todo.id === id),
          blocks: () => !window.dispatchEvent(new Event('hakobi-check-drafts', { cancelable: true }))
        }
      })
      const make = async (data) => {
        const todo = await js('window.api.todoCreate(' + JSON.stringify(data) + ').then(t=>(window.dt.id=t.id,t))')
        await until('window.dt.get(' + JSON.stringify(todo.id) + ').then(Boolean)', '作ったタスクがありません')
        return todo
      }
      const show = async (todo) => {
        navigate(todo.id)
        await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent===' + JSON.stringify(todo.title) + ')', todo.title + 'が開きません')
      }
      const shows = (text, label) => until('window.dt.toast().includes(' + JSON.stringify(text) + ')', label + '「' + text + '」')
      const row = (id) => js('window.dt.get(' + JSON.stringify(id) + ')')
      const pick = (selector, value) => js('window.dt.pick(' + JSON.stringify(selector) + ',' + JSON.stringify(value) + ')')
      const press = (text) => js('window.dt.press(' + JSON.stringify(text) + ')')

      // 「状態」の欄も「✓ 完了にする」と同じ知らせを出し、戻すと次回分を片付けられる
      const repeat = await make({ title: '毎週のくり返し', status: 'active', start_date: '2027-02-01', due_date: '2027-02-01', recurrence: 'weekly' })
      await show(repeat)
      await pick('select[aria-label=状態]', 'done')
      await shows('「毎週のくり返し」を完了にしました。毎週の次回分', '状態の欄')
      await press('元に戻す')
      await shows('次回分をアーカイブ', '状態の欄の取り消し')
      assert.equal((await row(repeat.id)).status, 'active')
      // 完了していたものを動かして戻すと、前に完了した日時のまま。ほかの人があとから変えた状態は消さない
      const finished = await make({ title: '完了していたタスク', status: 'active' })
      const completedAt = await runDOM(async () => (await window.api.todoUpdate(window.dt.id, { status: 'done' })).completed_at)
      await show(finished)
      await until('document.querySelector("select[aria-label=状態]").value==="done"', '完了が届きません')
      await pick('select[aria-label=状態]', 'active')
      await shows('状態を「進行中」にしました', '状態の欄')
      await press('元に戻す')
      await until('window.dt.get(window.dt.id).then(t=>t.status==="done")', '完了に戻りません')
      assert.equal((await row(finished.id)).completed_at, completedAt)
      await until('document.querySelector("select[aria-label=状態]").value==="done"&&!document.querySelector("select[aria-label=状態]").disabled', '完了の表示に戻りません')
      await pick('select[aria-label=状態]', 'on_hold')
      await shows('状態を「保留中」にしました', '状態の欄')
      await runDOM(async () => { await window.api.todoUpdate(window.dt.id, { status: 'not_started' }) })
      await press('元に戻す')
      await shows('「状態」が変更されています', 'あとからの変更')
      assert.equal((await row(finished.id)).status, 'not_started')
      // 応答が遅いあいだに続けて押しても、1回だけ送る
      const twice = await make({ title: '続けて押すタスク', status: 'active' })
      await show(twice)
      await runDOM(() => {
        window.dt.update = window.api.todoUpdate
        window.dt.sent = 0
        window.api.todoUpdate = async (...args) => { window.dt.sent++; await new Promise(resolve => setTimeout(resolve, 250)); return window.dt.update(...args) }
      })
      await press('✓ 完了にする')
      await delay(60)
      await press('✓ 完了にする')
      await shows('「続けて押すタスク」を完了にしました', '完了')
      assert.equal(await runDOM(() => { window.api.todoUpdate = window.dt.update; return window.dt.sent }), 1)

      // 選ぶとすぐ保存する欄は、矢印や文字のキーでは値を変えずに一覧を開く（通り過ぎた項目を保存しない）
      assert.deepEqual(await runDOM(() => {
        const { showPicker } = HTMLSelectElement.prototype
        let opened = 0
        HTMLSelectElement.prototype.showPicker = () => { opened++ }
        const stopped = ['状態', '優先度', 'カテゴリ', '担当'].map(label => ['ArrowDown', 'End', 'a', '2', 'Tab', ' '].map(key =>
          !document.querySelector('select[aria-label=' + label + ']').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))))
        HTMLSelectElement.prototype.showPicker = showPicker
        return { opened, stopped }
      }), { opened: 16, stopped: Array(4).fill([true, true, true, true, false, false]) })

      // 日程の欄を保存しないまま完了にしたら、先に保存する（選んだ繰り返しで次回分ができる）
      const drafted = await make({ title: '日程を書きかけた作業', status: 'active', start_date: '2027-02-01', due_date: '2027-02-05' })
      await runDOM(() => window.api.stepsEdit({ todo: window.dt.id, sub: null, expected: '[]', action: { kind: 'add', titles: ['残った手順'] } }))
      await show(drafted)
      await runDOM(() => document.querySelector('[aria-label=日程を変更]').click())
      await untilDOM(() => !!document.querySelector('form select[aria-label=繰り返し]'), '日程の欄')
      await pick('form select[aria-label=繰り返し]', 'weekly')
      const finish = async (answer) => {
        await press('✓ 完了にする')
        await untilDOM(() => !!document.querySelector('dialog.hakobi-flow[open]'), '残った手順の確認')
        await press(answer)
      }
      const saved = async () => { const { status, recurrence } = await row(drafted.id); return [status, recurrence] }
      await finish('戻る')
      await delay(150)
      assert.deepEqual(await saved(), ['active', null])
      // 保存できないときは完了にせず、直せるように欄を残す
      await pick('form input[aria-label=開始日]', '2027-02-10')
      await finish('そのまま完了')
      await shows('タスクの詳細に書きかけの日程があり、保存できないため、完了にしていません', '完了')
      assert.deepEqual(await saved(), ['active', null])
      assert.equal(await runDOM(() => document.activeElement.getAttribute('aria-label')), '期限')
      await pick('form input[aria-label=開始日]', '2027-02-01')
      await finish('そのまま完了')
      await shows('「日程を書きかけた作業」を完了にしました。毎週の次回分', '完了')
      assert.deepEqual(await saved(), ['done', 'weekly'])

      // 保留中は、進捗を100%にしても完了にならない。日程の書きかけは保存せずに残す
      const held = await make({ title: '保留にした作業', status: 'on_hold', due_date: '2027-02-05' })
      await show(held)
      await runDOM(() => document.querySelector('[aria-label=日程を変更]').click())
      await untilDOM(() => !!document.querySelector('form input[aria-label=期限]'), '日程の欄')
      await pick('form input[aria-label=期限]', '2027-02-20')
      await runDOM(() => { for (const type of ['keydown', 'keyup']) document.querySelector('[role=slider]').dispatchEvent(new KeyboardEvent(type, { key: 'End', bubbles: true, cancelable: true })) })
      await shows('進捗を100%にしました', '保留中の進捗')
      assert.deepEqual(await row(held.id).then((todo) => [todo.status, todo.progress, todo.due_date]), ['on_hold', 100, '2027-02-05'])
      assert.equal(await js('document.querySelector("form input[aria-label=期限]").value'), '2027-02-20')
      // 別の画面で同じ日に変えたあとは、ぶつかりにしないで完了にできる
      await runDOM(() => window.api.todoUpdate(window.dt.id, { due_date: '2027-02-20' }))
      await until('!window.dt.blocks()', '同じ日に変えたことが届きません')
      await pick('select[aria-label=状態]', 'done')
      await shows('「保留にした作業」を完了にしました', '同じ日の書きかけ')
      await untilDOM(() => !document.querySelector('form input[aria-label=期限]'), '日程の欄が閉じません')
      assert.deepEqual(await row(held.id).then((todo) => [todo.status, todo.due_date]), ['done', '2027-02-20'])

      // 報告のカードの日程の欄も、保存しないまま完了にしたら先に保存する。次回分を作ったことも知らせる
      const nextDue = async (todo) => (await js('window.api.todoGetAll()')).filter((item) => item.title === todo.title).map((item) => [item.status, item.start_date, item.due_date].join(' ')).sort()
      const reported = await make({ title: '報告で終える作業', status: 'active', start_date: '2027-02-01', due_date: '2027-02-05', recurrence: 'weekly' })
      await click('報告')
      const toggle = 'document.querySelector("#hakobi-main button[aria-label=報告で終える作業の報告を開く]")'
      await until('Boolean(' + toggle + ')', '報告の行がありません')
      await js(toggle + '.click();void 0')
      await untilDOM(() => !!document.querySelector('button[aria-label="「報告で終える作業」の開始日・期限を変更"]'), '報告のカードが開きません')
      await runDOM(() => document.querySelector('button[aria-label="「報告で終える作業」の開始日・期限を変更"]').click())
      await untilDOM(() => !!document.querySelector('article form input[aria-label=期限]'), '報告のカードの日程の欄')
      // 開いているあいだに別の画面で変わった期限は、書きかけていなければ前の値に戻さない
      await pick('article form input[aria-label=開始日]', '2027-02-02')
      await runDOM(() => window.api.todoUpdate(window.dt.id, { due_date: '2027-02-09' }))
      await until('document.querySelector("#hakobi-main").innerText.includes("2/9")', '別の画面で変えた期限が届きません')
      await runDOM(() => {
        const status = document.querySelector('article form input[aria-label=期限]').closest('article').querySelector('select[aria-label=状態]')
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(status, 'done')
        status.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await shows('「報告で終える作業」を完了にしました。毎週の次回分', '報告のカード')
      assert.deepEqual(await nextDue(reported), ['done 2027-02-02 2027-02-09', 'not_started 2027-02-09 2027-02-16'])

      // カンバンでは、保存しているあいだに続けて押しても1回だけ送る（2回送ると、次回分を作った知らせが消える）
      await make({ title: 'カンバンで終える作業', status: 'on_hold', due_date: '2027-02-05', recurrence: 'weekly',
        assignee_id: await js('window.api.authGetCurrentUser().then(user=>user.id)') })
      await click('カンバン')
      await untilDOM(() => !!document.querySelector('#hakobi-main [data-open-task="' + window.dt.id + '"]'), 'カードがありません')
      await runDOM(() => {
        const send = window.api.todoUpdate
        window.dt.sent = 0
        window.api.todoUpdate = (...args) => { window.dt.sent++; return send(...args).finally(() => { window.api.todoUpdate = send }) }
        const card = document.querySelector('#hakobi-main [data-open-task="' + window.dt.id + '"]')
        for (let count = 0; count < 2; count++) card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }))
      })
      await shows('「カンバンで終える作業」を完了にしました。毎週の次回分', 'カンバン')
      assert.equal(await js('window.dt.sent'), 1)

      // 依存関係は今の間隔のまま足し、日数を打って後続が動いたら件数を知らせて元に戻せる
      const before = await make({ title: '先に終える作業', start_date: '2027-02-01', due_date: '2027-02-03' })
      const after = await make({ title: 'あとに続く作業', start_date: '2027-02-10', due_date: '2027-02-12' })
      const link = async (days) => {
        await untilDOM(() => !!document.querySelector('button[aria-label="依存させるタスク"]'), '依存関係の欄')
        await pick('select[aria-label=依存の向き]', 'successor')
        await runDOM(() => document.querySelector('button[aria-label="依存させるタスク"]').click())
        await untilDOM(() => [...document.querySelectorAll('.dependency-options [role=option]')].some(e => e.textContent.includes('あとに続く作業')), '依存先の候補')
        await runDOM(() => [...document.querySelectorAll('.dependency-options [role=option]')].find(e => e.textContent.includes('あとに続く作業')).click())
        await until('document.querySelector("input[aria-label=待機日数]").value==="6"', '待機日数の初期値が今の間隔ではありません')
        if (days) await pick('input[aria-label=待機日数]', days)
        await delay(50)
        await press('追加')
      }
      await show(before)
      await runDOM(() => document.querySelector('[aria-label="依存関係を追加"]').click())
      await link()
      await shows('依存関係を追加しました（待機6日） 元に戻す', '依存関係')
      assert.equal((await row(after.id)).start_date, '2027-02-10')
      await runDOM(() => document.querySelector('button[aria-label$="との依存関係を外す"]').click())
      await shows('との依存関係を外しました', '依存関係')
      await link('1')
      await shows('依存関係を追加しました（待機1日）。後続の1件（「あとに続く作業」）の日程も動きました', '依存関係')
      assert.equal((await row(after.id)).start_date, '2027-02-05')
      await press('元に戻す')
      await shows('依存関係の追加を取り消しました', '依存関係')
      assert.equal((await row(after.id)).start_date, '2027-02-10')

      // 期限はサブタスクの期限より前にならない。保存された日付で知らせ、変わっていなければ「元に戻す」を出さない
      const parentTask = await make({ title: '子の期限がある作業', start_date: '2027-02-01', due_date: '2027-02-20' })
      await runDOM(async () => { await window.api.subtaskCreate(window.dt.id, { title: '長い子', due_date: '2027-02-20' }) })
      const setDue = async (value) => {
        await runDOM(() => document.querySelector('[aria-label=日程を変更]').click())
        await untilDOM(() => !!document.querySelector('form input[aria-label=期限]'), '日程の欄')
        await pick('form input[aria-label=期限]', value)
        await delay(50)
        await runDOM(() => document.querySelector('form input[aria-label=期限]').form.requestSubmit())
      }
      await show(parentTask)
      await untilDOM(() => document.body.innerText.includes('長い子'), '子が出ません')
      await setDue('2027-02-05')
      await untilDOM(() => /期限は(2027\/)?2\/20のままです（サブタスクの期限に合わせました）/.test(window.dt.toast()), '変わらなかった日程の知らせ')
      assert.doesNotMatch(await js('[...document.querySelectorAll("[role=status]")].find(e=>e.innerText.includes("のままです")).innerText'), /元に戻す/)
      // 編集中に相手が期限を変えていたら、今の値を添える
      await runDOM(() => document.querySelector('[aria-label=日程を変更]').click())
      await runDOM(async () => { await window.api.todoUpdate(window.dt.id, { due_date: '2027-02-25' }) })
      await pick('form input[aria-label=期限]', '2027-03-10')
      await delay(50)
      await runDOM(() => document.querySelector('form input[aria-label=期限]').form.requestSubmit())
      await untilDOM(() => /今は 期限 (2027\/)?2\/25 です/.test(document.querySelector('form input[aria-label=期限]')?.form.innerText ?? ''), '今の期限が出ません')
      await press('取消')
      // 欄の中では合っていても、相手が早めた期限と逆さになるなら、今の期限を出して保存しない（日程の欄と「編集」の欄）
      await runDOM(() => document.querySelector('[aria-label=日程を変更]').click())
      await untilDOM(() => !!document.querySelector('form input[aria-label=開始日]'), '日程の欄')
      await runDOM(async () => { await window.api.todoUpdate(window.dt.id, { due_date: '2027-02-22' }) })
      await pick('form input[aria-label=開始日]', '2027-02-24')
      await untilDOM(() => {
        const form = document.querySelector('form input[aria-label=開始日]').form
        return /今は 期限 (2027\/)?2\/22 です/.test(form.innerText) && form.querySelector('button[type=submit]').disabled
      }, '逆さになる日程の欄に、今の期限が出ません')
      await press('取消')
      await press('編集')
      await untilDOM(() => document.querySelector('input[aria-label=期限]')?.value === '2027-02-22', '「編集」の欄')
      await runDOM(async () => { await window.api.todoUpdate(window.dt.id, { due_date: '2027-02-21' }) })
      await pick('input[aria-label=開始日]', '2027-02-22')
      await delay(50)
      await press('変更を保存')
      await untilDOM(() => /今は 期限 (2027\/)?2\/21 です/.test(document.querySelector('#detail-dates-error')?.innerText ?? ''), '逆さになる「編集」の欄に、今の期限が出ません')
      assert.equal((await row(parentTask.id)).start_date, '2027-02-01')
      await pick('input[aria-label=開始日]', '2027-02-19')
      await delay(50)
      await press('変更を保存')
      await until('window.dt.get(window.dt.id).then(t=>t.start_date==="2027-02-19"&&t.due_date==="2027-02-21")', '今の期限に合わせて直しても保存できません')
      await untilDOM(() => ![...document.querySelectorAll('button')].some(e => e.textContent === '編集をやめる'), '「編集」の欄が閉じません')

      // 複製はサブ担当とチェック項目も写し、知らせから開ける
      const source = await make({ title: '複製する作業', due_date: '2027-02-20', recurrence: 'weekly',
        co_assignee_ids: [await js('window.api.authGetCurrentUser().then(user=>user.id)')] })
      await runDOM(async () => {
        const todo = window.dt.id
        const child = await window.api.subtaskCreate(todo, { title: '複製する子' })
        const steps = await window.api.stepsEdit({ todo, sub: null, expected: '[]', action: { kind: 'add', titles: ['親の手順'] } })
        const all = await window.api.stepsEdit({ todo, sub: child.id, expected: JSON.stringify(steps), action: { kind: 'add', titles: ['子の手順'] } })
        await window.api.stepsEdit({ todo, sub: null, expected: JSON.stringify(all), action: { kind: 'check', id: all[0].id, done: true } })
      })
      await show(source)
      await untilDOM(() => document.body.innerText.includes('複製する子'), '子が出ません')
      await runDOM(() => document.querySelector('button[aria-label="その他の操作"]').click())
      await untilDOM(() => !!document.querySelector('[role=menuitem]'), 'メニューが開きません')
      await press('複製する（サブタスクも一緒に）')
      await shows('「複製する作業（コピー）」を作成しました（繰り返しは付けていません）', '複製')
      await press('開く')
      await untilDOM(() => [...document.querySelectorAll('h2')].some(e => e.textContent === '複製する作業（コピー）'), '複製したタスクが開きません')
      assert.deepEqual(await runDOM(async () => {
        const copy = (await window.api.todoGetAll()).find(todo => todo.title === '複製する作業（コピー）')
        const steps = await window.api.stepsGet(copy.id)
        return [copy.co_assignees.length, steps.map(step => [step.title, Boolean(step.subtask_id), step.done])]
      }), [1, [['親の手順', false, 0], ['子の手順', true, 0]]])

      // 保存できなかったメモは、サーバーにつながり直したら1回だけ送り直す
      const offline = await make({ title: 'つなぎ直す作業' })
      await runDOM(() => {
        window.dt.connection = window.api.onConnectionChange
        window.dt.listeners = []
        window.api.onConnectionChange = (listener) => { window.dt.listeners.push(listener); listener(true); return () => {} }
      })
      await show(offline)
      await runDOM(() => {
        window.api.onConnectionChange = window.dt.connection
        window.dt.update = window.api.todoUpdate
        window.dt.sent = 0
        window.api.todoUpdate = async () => { window.dt.sent++; throw new Error('サーバーに接続できませんでした') }
        window.dt.listeners.forEach(listener => listener(false))
      })
      await pick('textarea[aria-label=メモ]', '切れているあいだのメモ')
      await untilDOM(() => document.body.innerText.includes('保存できませんでした'), '保存の失敗が出ません')
      await delay(1800)
      assert.equal(await js('window.dt.sent'), 1, 'つながる前に送り直しています')
      await runDOM(() => { window.api.todoUpdate = window.dt.update; window.dt.listeners.forEach(listener => listener(true)) })
      await until('window.dt.get(window.dt.id).then(t=>t.memo==="切れているあいだのメモ")', 'つながり直しても送りません')
      await untilDOM(() => !document.body.innerText.includes('保存できませんでした'), '失敗の表示が残っています')

      // 端末に残せた書きかけでは引き止めない。残せなかったときと、残らない入力では引き止める
      await pick('textarea[aria-label=進捗ログを書く]', '途中の文')
      await delay(80)
      assert.equal(await js('window.dt.blocks()'), false, '残っている書きかけで引き止めています')
      await runDOM(() => { window.dt.setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('full') } })
      await pick('textarea[aria-label=進捗ログを書く]', '残せない文')
      await delay(80)
      assert.equal(await js('window.dt.blocks()'), true, '残せなかった書きかけを引き止めません')
      await runDOM(() => { Storage.prototype.setItem = window.dt.setItem })
      await pick('textarea[aria-label=進捗ログを書く]', '')
      await pick('textarea[aria-label=追加するサブタスク名]', '未送信の名前')
      await delay(80)
      assert.equal(await js('window.dt.blocks()'), true, '未送信のサブタスク名を引き止めません')
      await pick('textarea[aria-label=追加するサブタスク名]', '')

      // 離れた画面に残した編集の書きかけは、窓を作り直すと消えるので引き止める。別の人の分・元と同じ文・空の文では引き止めない
      await runDOM(() => {
        window.dt.kept = (owner, text) => {
          const key = 'hakobi-edit:' + JSON.stringify([owner, 'note', '離れた投稿'])
          sessionStorage.setItem(key, JSON.stringify({ text, base: '元の文', discussion: false }))
          const held = window.dt.blocks()
          sessionStorage.removeItem(key)
          return held
        }
      })
      assert.deepEqual(await js('window.api.authGetCurrentUser().then(user=>[[user.id,"直した文"],["ほかの人","直した文"],[user.id,"元の文"],[user.id,""]].map(([owner,text])=>window.dt.kept(owner,text)))'), [true, false, false, false])
      // 保存は届いて返事だけが途切れても、押し直せば残りまで保存して終わる（自分の変更とぶつからない）
      const loseReply = (name) => withText((method) => {
        const send = window.api[method]
        window.api[method] = async (...args) => { window.api[method] = send; await send(...args); throw new Error('サーバーに接続できませんでした') }
      }, name)
      const children = () => runDOM(async () => (await window.api.subtaskGetByTodo(window.dt.id)).map(item => [item.title, item.progress, Boolean(item.done), item.start_date]))
      const lost = await make({ title: '返事が途切れる作業', description: '前の説明', due_date: '2027-02-20' })
      await runDOM(async () => {
        const first = await window.api.subtaskCreate(window.dt.id, { title: '済んだ子', progress: 30 })
        await window.api.subtaskUpdate(first.id, { done: true })
        window.dt.child = (await window.api.subtaskCreate(window.dt.id, { title: '残る子' })).id
      })
      await show(lost)
      await untilDOM(() => document.querySelectorAll('[data-subtask-row]').length === 2, '子が出ません')
      await press('編集')
      await untilDOM(() => !!document.querySelector('input[aria-label=タスク名]'), '「編集」の欄')
      await loseReply('todoUpdate')
      await pick('input[aria-label=タスク名]', '届いていた名前')
      await pick('textarea[aria-label=説明]', '届いていた説明')
      await pick('[data-subtask-row]:last-child input[placeholder=サブタスク名]', '残る子を直す')
      await runDOM(() => document.querySelector('.hakobi-detail-check').click())
      await delay(50)
      await press('変更を保存')
      await shows('サーバーに接続できませんでした 編集内容は保持しています', '返事が途切れた保存')
      // 続けて、チェックを外した子だけが保存できて、次の子が失敗する
      await runDOM(() => {
        const send = window.api.subtaskUpdate
        window.api.subtaskUpdate = async (id, data) => { if (id !== window.dt.child) return send(id, data); window.api.subtaskUpdate = send; throw new Error('次の子の保存失敗') }
      })
      await press('変更を保存')
      await shows('次の子の保存失敗', '途中までの保存')
      await untilDOM(() => document.querySelector('[data-subtask-row] input[type=range]').value === '30', '保存された進捗が欄に出ません')
      await pick('[data-subtask-row] input[type=range]', '70')
      await delay(50)
      await press('変更を保存')
      await untilDOM(() => !document.querySelector('input[aria-label=タスク名]'), '押し直しても「編集」が終わりません')
      assert.deepEqual(await row(lost.id).then((todo) => [todo.title, todo.description]), ['届いていた名前', '届いていた説明'])
      assert.deepEqual((await children()).map(item => item.slice(0, 3)), [['済んだ子', 70, false], ['残る子を直す', 0, false]])
      // サブタスクより早い期限と空の期限は、サブタスクの期限で保存される。その返事が途切れても、押し直せば終わる
      await runDOM(() => window.api.subtaskUpdate(window.dt.child, { due_date: '2027-02-18' }))
      for (const [title, due] of [['早めた作業', '2027-02-10'], ['期限を消した作業', '']]) {
        await runDOM(() => window.api.todoUpdate(window.dt.id, { due_date: '2027-02-20' }))
        await delay(150)
        await press('編集')
        await untilDOM(() => !!document.querySelector('input[aria-label=タスク名]'), '「編集」の欄（期限）')
        await loseReply('todoUpdate')
        await pick('input[aria-label=タスク名]', title)
        await pick('fieldset input[aria-label=期限]', due)
        await delay(50)
        await press('変更を保存')
        await shows('サーバーに接続できませんでした 編集内容は保持しています', '返事が途切れた期限の保存')
        await press('変更を保存')
        await untilDOM(() => !document.querySelector('input[aria-label=タスク名]'), '押し直しても期限の「編集」が終わりません')
        assert.deepEqual(await row(lost.id).then((todo) => [todo.title, todo.due_date]), [title, '2027-02-18'])
      }
      // 完了のタスクの進捗は、下げてから 100% に戻せば完了のまま。0% を通っても、進行中として保存する
      for (const [steps, expected] of [[['80', '100'], ['done', 100]], [['0', '40'], ['active', 40]]]) {
        await runDOM(async () => { await window.api.todoUpdate(window.dt.id, { status: 'active', progress: 60 }); await window.api.todoUpdate(window.dt.id, { status: 'done' }) })
        await delay(150)
        await press('編集')
        await untilDOM(() => !!document.querySelector('input[type=range][aria-label=進捗率]'), '「編集」の進捗')
        for (const step of steps) { await pick('input[type=range][aria-label=進捗率]', step); await delay(50) }
        await press('変更を保存')
        await untilDOM(() => !document.querySelector('input[type=range][aria-label=進捗率]'), '進捗の保存')
        assert.deepEqual(await row(lost.id).then((todo) => [todo.status, todo.progress, Boolean(todo.completed_at)]), [...expected, expected[0] === 'done'])
      }
      // サブタスク1件の編集も同じ。ほかの人が変えた名前には上書きしない
      const openChild = async () => {
        await untilDOM(() => !!document.querySelector('[data-subtask-row]:last-child button[title=編集]'), '子の編集ボタン')
        await runDOM(() => document.querySelector('[data-subtask-row]:last-child button[title=編集]').click())
        await untilDOM(() => !!document.querySelector('input[aria-label=サブタスク名]'), '子の編集欄')
      }
      const saveChild = async () => { await delay(50); await press('保存') }
      await openChild()
      await loseReply('subtaskUpdate')
      await pick('input[aria-label=サブタスク名]', '届いていた子')
      await saveChild()
      await until('window.dt.toast().includes("サーバーに接続できませんでした")&&!document.querySelector("input[aria-label=サブタスク名]").closest("fieldset").disabled', '子の保存の失敗')
      await saveChild()
      await untilDOM(() => !document.querySelector('input[aria-label=サブタスク名]'), '押し直しても子の編集が終わりません')
      await openChild()
      await loseReply('subtaskUpdate')
      await pick('input[aria-label=サブタスク名]', '自分の名前')
      await saveChild()
      await delay(150)
      await runDOM(() => window.api.subtaskUpdate(window.dt.child, { title: 'ほかの人の名前' }))
      await saveChild()
      await shows('「サブタスク名」が変更されています', 'ほかの人の変更')
      assert.equal((await children())[1][0], 'ほかの人の名前')
      await press('キャンセル')

      // 消したサブタスクを戻せなかったら、もう一度押せる
      await runDOM(() => document.querySelector('[data-subtask-row]:last-child button[title=サブタスクを削除]').click())
      await untilDOM(() => !!document.querySelector('[role=alertdialog]'), '削除の確認')
      // 確認には自動で答える仕掛けが残っていることがある
      await runDOM(() => { const button = [...document.querySelectorAll('[role=alertdialog] button')].find(e => e.textContent === '削除する'); if (button) button.click() })
      await shows('「ほかの人の名前」を削除しました', '子の削除')
      await runDOM(() => {
        const send = window.api.subtaskRestore
        window.api.subtaskRestore = async () => { window.api.subtaskRestore = send; throw new Error('つながりません') }
      })
      await press('元に戻す')
      await shows('サブタスクを元に戻せませんでした: つながりません', '戻せない知らせ')
      await press('もう一度')
      await until('window.api.subtaskGetByTodo(window.dt.id).then(items=>items.length===2)', 'もう一度押しても戻りません')

      // 開いたまま日付が変わっても、足すサブタスクの開始日は今日（自分で変えた開始日はそのまま）
      await runDOM(() => {
        window.dt.Date = Date
        window.Date = class extends window.dt.Date {
          constructor(...args) { if (args.length) super(...args); else super(window.dt.Date.now() + 3 * 86400000) }
          static now() { return window.dt.Date.now() + 3 * 86400000 }
        }
        const later = new Date()
        window.dt.later = [later.getFullYear(), later.getMonth() + 1, later.getDate()].map(part => String(part).padStart(2, '0')).join('-')
      })
      const addChild = async (title) => {
        await pick('textarea[aria-label=追加するサブタスク名]', title)
        await delay(50)
        await runDOM(() => document.querySelector('textarea[aria-label=追加するサブタスク名]').form.requestSubmit())
        await until('window.api.subtaskGetByTodo(window.dt.id).then(items=>items.some(item=>item.title===' + JSON.stringify(title) + '))', 'サブタスクが足せません')
      }
      await addChild('日付が変わって足した子')
      const startOf = async (title) => (await children()).find(item => item[0] === title)[3]
      assert.equal(await startOf('日付が変わって足した子'), await js('window.dt.later'))
      await runDOM(() => { window.Date = window.dt.Date })

      // 繰り返すタスクを、子のあるテンプレートから「完了」で作っても、次回分に子とチェック項目が付く
      await setTemplates([{ name: '週の点検', todo: { title: '週の点検', recurrence: 'weekly', recurrence_copy_subtasks: 1, due_date: '2027-02-05' }, steps: ['記録'], subTasks: [{ title: '集計' }] }])
      await openQuickAdd()
      await untilDOM(() => !!document.querySelector('#quick-add-input'), 'タスク追加が開きません')
      await press('タスク')
      await untilDOM(() => !!document.querySelector('#quick-add-template'), 'テンプレートの欄')
      await pickTemplate('週の点検')
      await untilDOM(() => document.querySelector('#quick-add-input').value === '週の点検', 'テンプレートが入りません')
      await runDOM(() => { if (!document.querySelector('#quick-add-status')) [...document.querySelectorAll('button')].find(e => e.textContent.includes('詳しく設定')).click() })
      await untilDOM(() => !!document.querySelector('#quick-add-status'), '状態の欄')
      await pick('#quick-add-status', 'done')
      await delay(50)
      await runDOM(() => document.querySelector('#quick-add-input').form.requestSubmit())
      await shows('「週の点検」を追加しました。毎週の次回分', '完了で作ったテンプレート')
      assert.deepEqual(await runDOM(async () => {
        const made = (await window.api.todoGetAll()).filter(todo => todo.title === '週の点検').sort((a, b) => a.due_date.localeCompare(b.due_date))
        return Promise.all(made.map(async ({ id, status }) => [status, (await window.api.subtaskGetByTodo(id)).map(item => item.title), (await window.api.stepsGet(id)).map(step => step.title)]))
      }), [['done', ['集計'], ['記録']], ['not_started', ['集計'], ['記録']]])

      // ToDoリストの項目: 削除をやめても書きかけは残る。保存の返事が途切れても、押し直せば終わる
      const checklist = await make({ title: '書きかけのリスト', list_mode: 1 })
      await runDOM(() => window.api.subtaskCreate(window.dt.id, { title: '直す項目' }))
      await show(checklist)
      await untilDOM(() => [...document.querySelectorAll('button')].some(e => e.textContent === '直す項目'), '項目が出ません')
      await press('直す項目')
      await untilDOM(() => !!document.querySelector('input[aria-label=項目名]'), '項目の編集欄')
      await pick('input[aria-label=項目名]', '長い書きかけ')
      await answerConfirm(false)
      await press('削除')
      await until('window.confirmCount===1', '削除を確かめません')
      await delay(150)
      assert.equal(await js('document.querySelector("input[aria-label=項目名]")?.value'), '長い書きかけ', '削除をやめると書きかけが消えます')
      await loseReply('subtaskUpdate')
      await press('保存')
      await delay(300)
      await press('保存')
      await untilDOM(() => !document.querySelector('input[aria-label=項目名]'), '押し直しても項目の編集が終わりません')
      assert.equal((await children())[0][0], '長い書きかけ')

      // サブタスクのチェックは、ダブルクリックでも1回だけ。親の期限が延びたら知らせる
      const checked = await make({ title: 'チェックする作業', due_date: '2027-02-10' })
      await runDOM(async () => { await window.api.subtaskCreate(window.dt.id, { title: '押す子', due_date: '2027-02-10' }) })
      await show(checked)
      await untilDOM(() => !!document.querySelector('.hakobi-detail-check'), '子のチェック')
      const checkWith = (detail) => withText((value) => document.querySelector('.hakobi-detail-check').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: value })), detail)
      await runDOM(() => {
        const send = window.api.subtaskUpdate
        window.api.subtaskUpdate = async (...args) => { window.api.subtaskUpdate = send; return { ...await send(...args), parent_due_date_extended_to: '2027-02-12' } }
      })
      await checkWith(1)
      await shows('サブタスク「押す子」を完了にしました。親タスクの期限を2027-02-12まで延長しました', 'チェックの知らせ')
      await checkWith(2)
      await delay(200)
      assert.equal((await children())[0][2], true, 'ダブルクリックの2回目でチェックが外れます')
      // キーで押したときの detail は 0
      await checkWith(0)
      await until('window.api.subtaskGetByTodo(window.dt.id).then(items=>!items[0].done)', 'キーでチェックを外せません')

      // 読み込めなかった知らせは、あとから読み直せたら消える
      await runDOM(() => {
        const load = window.api.subtaskGetByTodo
        window.api.subtaskGetByTodo = async () => { window.api.subtaskGetByTodo = load; throw new Error('つながりません') }
        return load(window.dt.id).then(items => window.api.subtaskUpdate(items[0].id, { description: '1回目' }))
      })
      await untilDOM(() => document.body.innerText.includes('サブタスクを読み込めませんでした'), '読み込みの失敗が出ません')
      await runDOM(async () => { await window.api.subtaskUpdate((await window.api.subtaskGetByTodo(window.dt.id))[0].id, { description: '2回目' }) })
      await untilDOM(() => !document.body.innerText.includes('サブタスクを読み込めませんでした'), '読み直せたのに失敗の知らせが残っています')

      // 開いていたタスクが消えたら、理由を出す
      const gone = await make({ title: '消される作業' })
      await show(gone)
      await runDOM(async () => { await window.api.todoArchive(window.dt.id); await window.api.todoDelete(window.dt.id) })
      await shows('「消される作業」は、削除されたか', '消えた理由')
      await runDOM(() => { delete window.dt })
    }
    console.log('HAKOBI detail Electron checks passed: progress menu visibility/light-theme colors/dismissal and delete cancel/failure/retry, target/same-task/global response ordering, subscription ordering, concurrent member edits, inline conflicts, native dirty navigation, drag cleanup, failed/partial save, stop retry and background sync failures')
    main.destroy()
    app.exit(0)
  } catch (error) {
    console.error(error.stack || error.message)
    if (main && !main.isDestroyed()) main.destroy()
    app.exit(1)
  }
}

async function runHost() {
  const { pathToFileURL } = require('node:url')
  const net = require('node:net')
  const modulesDir = path.join(root, 'node_modules')
  const temporaryDir = fs.mkdtempSync(path.join(modulesDir, '.hakobi-detail-test-'))
  let server
  let electron
  async function stop(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const ended = new Promise((resolve) => child.once('exit', resolve))
    child.kill()
    await Promise.race([ended, delay(5000)])
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'Fixture child did not stop')
  }
  try {
    const probe = net.createServer()
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve) })
    const port = probe.address().port
    await new Promise((resolve) => probe.close(resolve))
    const fixture = { root, temporaryDir, origin: 'http://127.0.0.1:' + port, username: 'detail_admin', password: 'detail-only-test-password' }
    const envFile = path.join(temporaryDir, 'empty.env')
    fs.writeFileSync(envFile, '')
    const fixturePath = path.join(temporaryDir, 'fixture.json')
    fs.writeFileSync(fixturePath, JSON.stringify(fixture))
    let serverOutput = ''
    server = spawn(process.execPath, ['--import', pathToFileURL(path.join(root, 'server/node_modules/tsx/dist/loader.mjs')).href, path.join(root, 'server/src/index.ts')], {
      cwd: path.join(root, 'server'), windowsHide: true,
      env: { ...process.env, TODO_ENV_FILE: envFile, PORT: String(port), TODO_DATA_DIR: path.join(temporaryDir, 'db'),
        TODO_WEB_DIST: path.join(root, 'dist-web'), ADMIN_USERNAME: fixture.username, ADMIN_PASSWORD: fixture.password, SESSION_COOKIE: 'detail_fixture_session' }
    })
    server.stdout.on('data', (chunk) => { serverOutput += chunk })
    server.stderr.on('data', (chunk) => { serverOutput += chunk })
    let ready = false
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      try { const response = await fetch(fixture.origin + '/api/health', { signal: AbortSignal.timeout(1000) }); const data = await response.json(); if (response.ok && data.webReady) { ready = true; break } } catch {}
      await delay(100)
    }
    assert.ok(ready, 'Fixture server failed: ' + serverOutput.replaceAll(fixture.password, '[test password]'))
    const environment = { ...process.env }
    delete environment.ELECTRON_RUN_AS_NODE
    electron = spawn(require('electron'), [__filename, fixturePath], { cwd: root, windowsHide: true, env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    electron.stdout.on('data', (chunk) => { output += chunk })
    electron.stderr.on('data', (chunk) => { output += chunk })
    const timeout = setTimeout(() => electron.kill(), 90000)
    const result = await new Promise((resolve, reject) => { electron.once('error', reject); electron.once('exit', (code, signal) => resolve({ code, signal })) })
    clearTimeout(timeout)
    const cleanOutput = output.replaceAll(fixture.password, '[test password]')
    process.stdout.write(cleanOutput)
    assert.equal(result.code, 0, 'Detail Electron fixture exited ' + (result.code ?? result.signal))
    assert.ok(cleanOutput.includes('HAKOBI detail Electron checks passed:'), 'Fixture did not reach its assertions')
  } finally {
    await stop(electron)
    await stop(server)
    assert.equal(path.dirname(path.resolve(temporaryDir)), path.resolve(modulesDir))
    assert.ok(path.basename(temporaryDir).startsWith('.hakobi-detail-test-'))
    fs.rmSync(temporaryDir, { recursive: true, force: true })
  }
}
if (process.versions.electron) void runElectron()
else runHost().catch(error => { console.error(error.stack || error.message); process.exitCode = 1 })
