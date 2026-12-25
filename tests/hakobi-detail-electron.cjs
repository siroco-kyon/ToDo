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
    await js(`(()=>{
      const field=document.querySelector('dialog.hakobi-flow textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,['資料準備','確認'].join(String.fromCharCode(10)))
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await js('document.querySelector("dialog.hakobi-flow .primary").click()')
    await until('document.querySelector("dialog.hakobi-flow")?.innerText.includes("0/2 完了")','Checklist paste failed')
    await js('document.querySelector("dialog.hakobi-flow .flow-item input").click()')
    await until('document.querySelector("dialog.hakobi-flow")?.innerText.includes("1/2 完了")','Checklist toggle failed')
    await js('document.querySelector("dialog.hakobi-flow header button").click()')
    assert.equal((await js('window.api.stepsGet(window.tasks.a.id)')).length,2)
    await click('進捗')
    await until('Array.from(document.querySelectorAll("summary")).some(e=>e.textContent.startsWith("進捗ログを書く"))', 'Progress composer did not render')
    await js('Array.from(document.querySelectorAll("summary")).find(e=>e.textContent.startsWith("進捗ログを書く")).click()')
    await until('Array.from(document.querySelectorAll("details select option")).some(e=>e.value===window.tasks.b.id)', 'Progress task choices did not load')
    await js(`(() => {
      const details = Array.from(document.querySelectorAll('details')).find(e => e.querySelector('summary')?.textContent.startsWith('進捗ログを書く'))
      const select = details.querySelector('select')
      select.value = window.tasks.b.id
      select.dispatchEvent(new Event('change', { bubbles: true }))
      window.composerDetails = details
    })()`)
    await until('window.composerDetails.querySelector("select").value === window.tasks.b.id', 'Progress task was not selected')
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
    await until('window.composerInput.closest("details").querySelector("summary").textContent.includes("書きかけ")', 'Progress draft did not update')
    await js('window.setComposerText("")')
    await until('window.composerInput.closest("details").open && document.activeElement === window.composerInput && window.composerInput.value === ""', 'Clearing a progress draft closed the editor or moved focus')
    await js('window.setComposerText("書き直し")')
    await until('window.composerInput.value === "書き直し" && document.activeElement === window.composerInput', 'Progress draft could not be typed again')
    await js('window.setComposerText("")')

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

    await click('ToDo')
    await untilDOM(() => !!document.querySelector('input[aria-label="新しい ToDoリストの名前"]'), 'ToDo quick create did not open')
    await runDOM(() => {
      const input = document.querySelector('input[aria-label="新しい ToDoリストの名前"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '簡易作成した個人ToDo')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form.querySelector('input[type=checkbox]').click()
    })
    await click('作る')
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
    await click('自分だけを非表示 ×')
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
    await js('(async()=>{window.deletionNote=await window.api.progressNoteCreate(window.tasks.b.id,"削除確認用の進捗ログ");await window.api.progressNoteCommentCreate(window.deletionNote.id,"一緒に削除する返信",null);await window.api.progressNoteReactionToggle(window.deletionNote.id,"👍");})()')
    await until('Array.from(document.querySelectorAll("article")).some(e=>e.textContent.includes("削除確認用の進捗ログ")&&e.textContent.includes("一緒に削除する返信"))', 'Progress deletion fixture did not render')
    async function openProgressMenu() {
      await js('(function(){const note=Array.from(document.querySelectorAll("article")).find(e=>e.textContent.includes("削除確認用の進捗ログ"));note.querySelector("button[aria-label=\'その他の操作\']").scrollIntoView({block:"end"});})()')
      await delay(75)
      await js('Array.from(document.querySelectorAll("article")).find(e=>e.textContent.includes("削除確認用の進捗ログ")).querySelector("button[aria-label=\'その他の操作\']").click()')
      await until('Array.from(document.querySelectorAll("[role=menuitem]")).some(e=>e.textContent==="削除")', 'Progress menu did not open')
    }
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
    await click('🔕 更新通知: オフ')
    await until('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="🔔 更新通知: オン")', 'Subscription POST did not update UI')
    await js('window.held.splice(0).forEach(release=>release());void(window.fetch=window.originalFetch)')
    await delay(150)
    assert.equal(await js('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="🔔 更新通知: オン")'), true, 'Old GET reset the subscription toggle')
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

    // Inline description/memo keep their edit-start expected value across realtime updates.
    await js('window.confirmCount=0;if(window.__autoConfirm)window.__autoConfirm.disconnect();window.__autoConfirm=new MutationObserver(()=>{const d=document.querySelector("[role=alertdialog]");if(!d||d.dataset.answered)return;d.dataset.answered="1";window.confirmCount++;const b=d.querySelectorAll("button");(true?b[b.length-1]:b[0]).click()});window.__autoConfirm.observe(document.body,{childList:true,subtree:true});window.confirm=()=>{window.confirmCount++;return true};void 0;')
    navigate(tasks.a.id)
    await until('Array.from(document.querySelectorAll("h2")).some(e=>e.textContent==="失敗しても残すA")', 'Could not leave the Gantt editor')
    await js('(function(){const description=document.querySelector("textarea[aria-label=\'説明\']");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(description,"手元の説明");description.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await otherUpdate(tasks.a.id, { description: '別メンバーの説明' })
    await delay(150)
    // 説明・メモは自動で保存する。ここでは自動保存を待たずに Ctrl+Enter ですぐ保存する
    await js('document.querySelector("textarea[aria-label=\'説明\']").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))')
    await until('document.body.innerText.includes("「説明」が変更されています")', 'Inline description conflict was not shown')
    assert.equal(await js('document.querySelector("textarea[aria-label=\'説明\']").value'), '手元の説明')
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).description, '別メンバーの説明')
    await js('(function(){const memo=document.querySelector("textarea[aria-label=\'メモ\']");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(memo,"手元のメモ");memo.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await otherUpdate(tasks.a.id, { memo: '別メンバーのメモ' })
    await delay(150)
    await js('document.querySelector("textarea[aria-label=\'メモ\']").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true}))')
    await until('document.body.innerText.includes("「メモ」が変更されています")', 'Inline memo conflict was not shown')
    assert.equal((await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.a.id).memo, '別メンバーのメモ')

    // A failed timer stop keeps its memo, reports the failure and allows one retry.
    await js('window.api.todoUpdate(window.tasks.b.id,{status:"active"})')
    const timerTitle = (await js('window.api.todoGetAll()')).find(todo => todo.id === tasks.b.id).title
    await currentTask(tasks.b.id, timerTitle)
    await click('計測開始')
    await until('Boolean(document.querySelector("input[placeholder=停止メモ]"))', 'Timer did not start')
    await js('(function(){const input=document.querySelector("input[placeholder=停止メモ]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"失敗しても残す停止メモ");input.dispatchEvent(new Event("input",{bubbles:true}));})()')
    await delay(75)
    await js('window.stopRequests=0;window.fetch=async(...args)=>{if(String(args[0])==="/api/timer/stop"){window.stopRequests++;await new Promise(resolve=>setTimeout(resolve,100));return new Response(JSON.stringify({error:"停止テスト失敗"}),{status:500,headers:{"Content-Type":"application/json"}});}return window.originalFetch(...args);};const stop=Array.from(document.querySelectorAll("button")).find(e=>e.textContent==="停止");stop.click();stop.click();void 0;')
    await until('document.body.innerText.includes("停止テスト失敗")', 'Stop failure was not shown')
    assert.equal(await js('window.stopRequests'), 1, 'Pending stop can be submitted only once')
    assert.equal(await js('document.querySelector("input[placeholder=停止メモ]").value'), '失敗しても残す停止メモ')
    assert.equal((await js('window.api.timerGetRunning()')).todo_id, tasks.b.id)
    await js('void(window.fetch=window.originalFetch)')
    await click('停止')
    await until('!document.querySelector("input[placeholder=停止メモ]")', 'Timer stop retry did not finish')
    const timerLogs = await js('window.api.worklogGetByTodo(window.tasks.b.id)')
    assert.equal(timerLogs.length, 1)
    assert.equal(timerLogs[0].note, '失敗しても残す停止メモ')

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
    await until('document.body.innerText.includes("未保存確認テスト通知")', 'Controlled notification did not load')
    await js('Array.from(document.querySelectorAll("section[aria-labelledby=notification-title] button")).find(e=>e.textContent.includes("未保存確認テスト通知")).click();void 0;')
    await until('window.confirmCount===1', 'Notification skipped dirty confirmation')
    assert.equal(await js('Array.from(document.querySelectorAll("input")).some(e=>e.value==="通知から移動しても残す下書き")'), true)
    await js('window.api.notificationList=window.originalNotificationList;window.api.notificationUnreadCount=window.originalUnread;Array.from(document.querySelectorAll("section[aria-labelledby=notification-title] button")).find(e=>e.getAttribute("aria-label")==="閉じる").click();void 0;')
    assert.deepEqual(await js('window.unhandled'), [])
    assert.equal(await runDOM(async () => {
      const headers = { 'Content-Type': 'application/json' }
      const credentials = { username: 'privacy_member', password: 'fixture-privacy-member-only' }
      const created = await fetch('/api/users', { method: 'POST', headers, body: JSON.stringify({ ...credentials, display_name: '別アカウント確認' }) })
      if (!created.ok) return created.status
      await fetch('/api/auth/logout', { method: 'POST' })
      return (await fetch('/api/auth/login', { method: 'POST', headers, body: JSON.stringify(credentials) })).status
    }), 200)
    main.reload()
    await untilDOM(() => document.body.innerText.includes('別アカウント確認'), 'Second account did not start')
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
    await runDOM(() => document.querySelector('button[aria-label="チェックリスト 品番を聞く"]').click())
    await untilDOM(() => !!document.querySelector('dialog.hakobi-flow textarea'), 'Missing list step input')
    await runDOM(() => {
      const field = document.querySelector('dialog.hakobi-flow textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field, '担当を確認')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await runDOM(() => document.querySelector('dialog.hakobi-flow .primary').click())
    await untilDOM(() => document.querySelector('dialog.hakobi-flow')?.innerText.includes('0/1 完了'), 'List step not saved')
    assert.equal(await runDOM(() => document.querySelector('dialog.hakobi-flow').innerText.includes('進捗率を自動計算')), false)
    await runDOM(() => document.querySelector('dialog.hakobi-flow header button').click())
    await runDOM(() => document.querySelector('button[title^="ToDoリストの今日やること"]').click())
    await untilDOM(() => Array.from(document.querySelectorAll('button[aria-label="チェックリスト 品番を聞く"]'))
      .some(button => button.offsetWidth && button.textContent.includes('0/1')), 'Saved step missing from ToDo tab')
    await runDOM(() => document.querySelector('input[aria-label="品番を聞くをチェックする"][data-quick-check-id]').click())
    await untilDOM(() => document.querySelector('dialog.hakobi-flow')?.innerText.includes('未完了のチェック項目'), 'No confirmation for unfinished steps')
    await click('まとめて完了')
    await untilDOM(() => Array.from(document.querySelectorAll('button[aria-label="チェックリスト 品番を聞く"]'))
      .some(button => button.textContent.includes('1/1')), 'List step did not finish with parent')
    await openQuickAdd()
    await untilDOM(() => !!document.querySelector('#quick-add-list'), 'Pinned list not restored')
    assert.equal(await js('document.querySelector("#quick-add-list").value'), 'shared:' + list.id)
    assert.equal(await js('document.activeElement.id'), 'quick-add-input')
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
