// Exercise the shared Gantt in an actual hidden Chromium renderer; no user DB or server is touched.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { build } = require('esbuild')
const root = path.resolve(__dirname, '..')
const parent = path.join(root, 'node_modules')
const temporary = fs.mkdtempSync(path.join(parent, '.gantt-scroll-test-'))
let child

async function main() {
  await build({
    stdin: { contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      import { GanttView } from './src/renderer/src/components/GanttView'
      import './src/renderer/src/styles/theme.css'
      import './src/renderer/src/styles/gantt-neumorphic.css'
      const RealDate = Date
      window.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : ['2026-10-09T03:00:00Z'])) } static now() { return RealDate.parse('2026-10-09T03:00:00Z') } }
      const makeTodo = (id, title, start_date, due_date, sort_order) => ({id,title,start_date,due_date,sort_order,
        description:'',memo:'',category_id:null,category_name:null,category_color:null,assignee_id:null,
        assignee_name:null,assignee_color:null,status:'active',priority:0,progress:0,recurrence:null,
        recurrence_copy_subtasks:0,created_at:'2026-10-01T00:00:00Z',updated_at:'2026-10-01T00:00:00Z'})
      window.makeTodo = makeTodo
      window.rows = [makeTodo('A','バー検査','2026-01-01','2027-12-31',0), makeTodo('B','他の予定','2026-10-01','2026-10-10',1)]
      window.listeners = new Set(); window.updates = []; window.held = []; window.holdSubtasks = false
      window.api = { stepsGet: async () => [], companyDayList: async () => window.companyDays ?? [], subtaskGetAll: () => window.holdSubtasks ? new Promise(resolve => window.held.push(resolve)) : Promise.resolve(window.childrenForTest ?? []),
        todoDependencyGetAll: async () => window.edges ?? [], progressNoteGetByRange: async () => [],
        progressNoteGetOpenDiscussions: async () => [], progressNoteGetLastActivity: async () => [],
        todoGetAll: async () => window.rows,
        settingsGet: async () => null, // チェックリストのひな形はまだ保存していない
        onDataChanged: (callback) => { window.listeners.add(callback); return () => window.listeners.delete(callback) } }
      window.unhandled = []; window.addEventListener('unhandledrejection', event => { window.unhandled.push(String(event.reason)); event.preventDefault() })
      const filters = { assignee: null, fields: null, labels: [], categoryIds: [], query: '', showArchived: false, apply() {}, clear() {} }
      let activeRoot
      function Probe() {
        const [rows, setRows] = useState(window.rows)
        window.update = (id, data, notify = false) => {
          const before = window.rows
          const { expected_values, gantt_schedule, restore_completed_at, ...values } = data
          const old = before.find(todo => todo.id === id)
          for (const [field, value] of Object.entries(notify && expected_values || {})) if ((old[field] ?? null) !== (value ?? null)) throw new Error('ほかの人が変えています')
          if (values.progress === 100 && !values.status) values.status = 'done'
          window.rows = before.map(todo => todo.id === id ? {...todo,...values} : todo)
          window.updates.push({id,data}); flushSync(() => setRows(window.rows))
          if (notify) for (const callback of window.listeners) callback('todo')
          const saved = {...window.rows.find(todo => todo.id === id)}
          if ('start_date' in values || 'due_date' in values) {
            saved.gantt_undo_id = 'undo-' + window.updates.length
            window.api.ganttChange = async ({ kind, id: undoId }) => {
              if (kind !== 'undo' || undoId !== saved.gantt_undo_id) throw new Error('控えがありません')
              window.rows = window.rows.map(todo => todo.id === id ? {...todo,start_date:old.start_date,due_date:old.due_date} : todo)
              flushSync(() => setRows(window.rows))
            }
          }
          if (saved.status === 'done' && old.status !== 'done' && old.recurrence && !before.some(todo => todo.recurrence_source_id === id)) {
            window.rows = [...window.rows, {...old,id:id+'-next',recurrence_source_id:id}]
            flushSync(() => setRows(window.rows))
            saved.recurrence_created_id = id+'-next'
          }
          return saved
        }
        return <GanttView todos={rows} categories={[]} currentUserId={null} onSelectTodo={id => { window.selected=id }} filters={filters} assigneeFilter={null} onApplyAssignee={() => {}}
          onShowToast={(message,type='success',action) => { window.toast={message,type,key:action?.key,label:action?.label,undo:action?.run} }}
          onUpdateTodo={async (id,data) => { await window.saving; return window.update(id,data,true) }} users={window.users}/>
      }
      window.mount = (snapshot, restoreSettings = false) => {
        if (!restoreSettings) window.localStorage.setItem('gantt-view-settings', JSON.stringify({zoom:'detail',timeScale:'day',statusFilter:'all',rangeMode:'auto'}))
        if (snapshot === null) window.localStorage.removeItem('gantt-scroll-state')
        else if (snapshot) window.localStorage.setItem('gantt-scroll-state',JSON.stringify(snapshot))
        activeRoot = createRoot(document.getElementById('root')); flushSync(() => activeRoot.render(<React.StrictMode><Probe/></React.StrictMode>))
      }
      window.unmount = () => flushSync(() => activeRoot.unmount())
      window.chart = () => Array.from(document.querySelectorAll('div')).find(e => e.style.overflow === 'auto' && e.style.height === '100%' && !e.classList.contains('tarbo-gantt'))
      window.snapshot = () => JSON.parse(window.localStorage.getItem('gantt-scroll-state'))
      window.scrollChart = (left) => { const e=window.chart(); e.scrollLeft=left; e.dispatchEvent(new Event('scroll')); }
      window.click = text => { const e=Array.from(document.querySelectorAll('button')).find(e=>e.textContent===text); if(!e) throw new Error('Missing button '+text);e.click() }
      // 上の段の小さな枠を開く・Esc で閉じる
      window.openPanel = name => {
        const e = Array.from(document.querySelectorAll('.hakobi-head-button')).find(e => e.getAttribute('aria-label')?.startsWith(name))
        if (!e) throw new Error('Missing panel '+name)
        e.focus()
        e.click()
      }
      window.closePanel = () => { const e=document.querySelector('.hakobi-head-popover:popover-open'); e.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})) }
      window.rangeInput = label => document.querySelector('#gantt-view-settings input[aria-label="期間の'+label+'"]')
      window.typeDate = (label, value) => {
        const field = window.rangeInput(label)
        field.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles:true }))
      }
      window.flush = () => flushSync(() => {})
      window.inspectGrip = () => {
        const el=window.grip=document.querySelector('.hakobi-column-resize')
        const rect=el.getBoundingClientRect()
        const x=rect.left+1, y=rect.top+rect.height/2
        return {width:rect.width, x, hit:document.elementFromPoint(x,y)===el,
          background:getComputedStyle(el).backgroundColor, line:getComputedStyle(el,'::before').width,
          column:Number(el.getAttribute('aria-valuenow'))}
      }
      window.resizeBar = (edge, delta) => {
        const bar=Array.from(document.querySelectorAll('div')).find(e=>e.title.includes('バー検査')&&e.style.cursor==='grab')
        if (!bar) throw new Error('Missing task bar')
        const handles=Array.from(bar.querySelectorAll('div')).filter(e=>e.style.cursor==='ew-resize')
        const handle=handles[edge==='start'?0:handles.length-1]
        handle.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:100}))
        window.pendingDelta=delta
      }
    `, resolveDir: root, loader: 'tsx' },
    outfile: path.join(temporary, 'renderer.js'), bundle: true, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"development"' },
    // Vite の ?raw（CSS の中身を文字列で読む）と同じにする
    plugins: [{ name: 'raw', setup(builder) {
      builder.onResolve({ filter: /\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw' }))
      builder.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }))
    } }]
  })
  fs.writeFileSync(path.join(temporary, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="renderer.css"></head><body style="margin:0"><div id="root"></div><script src="renderer.js"></script></body></html>')
  const runner = path.join(temporary, 'run.cjs')
  fs.writeFileSync(runner, `
    const assert = require('node:assert/strict')
    const path = require('node:path')
    const { app, BrowserWindow } = require('electron')
    const temporary = ${JSON.stringify(temporary)}
    app.setPath('userData',path.join(temporary,'user-data'))
    app.commandLine.appendSwitch('disable-gpu'); app.on('window-all-closed',()=>{})
    let win
    const js = code => win.webContents.executeJavaScript(code)
    const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
    const settle = async () => { await delay(80);await js('window.flush()');await delay(80) }
    const until = async (expression, label) => {
      const deadline=Date.now()+8000
      while (!await js(expression)) { if(Date.now()>deadline) throw new Error(label+': '+await js('document.body.innerText.slice(0,500)'));await delay(30) }
    }
    const snapshot = () => js('window.snapshot()')
    const click = async text => { await js('window.click('+JSON.stringify(text)+')');await settle() }
    async function drag(edge, days) {
      const width=(await snapshot()).unitWidth
      const before=await js('window.updates.length')
      await js('window.resizeBar('+JSON.stringify(edge)+','+days*width+')');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointermove",{clientX:100+window.pendingDelta}));window.flush()');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointerup",{clientX:100+window.pendingDelta}))')
      await until('window.updates.length>'+before,'Task bar resize did not commit');await settle()
    }
    async function run() {
      await app.whenReady()
      win=new BrowserWindow({show:false,width:1150,height:850,webPreferences:{contextIsolation:false,nodeIntegration:false,sandbox:true,offscreen:true,backgroundThrottling:false}})
      win.webContents.on('console-message',(_event,level,message)=>{ if(level>=3) console.error(message) })
      await win.loadFile(path.join(temporary,'index.html'))
      await js('localStorage.setItem("gantt-baseline-snapshot",JSON.stringify({capturedAt:"2026-12-31T15:03:00Z",todos:{},subTasks:{}}))')
      await js('window.mount(null)')
      await until('Boolean(window.chart())&&window.snapshot()?.unitWidth','Gantt did not load');await settle()
      await js('window.update("B",{list_mode:1})')
      win.setContentSize(920,800);await settle()
      const kinds=await js(\`Array.from(document.querySelectorAll('[data-gantt-row-title] .gantt-kind')).map(kind=>{
        const button=kind.closest('button'), text=button.querySelector('.gantt-name-text')
        return [kind.getAttribute('aria-label'), kind.offsetWidth>0 && kind.getBoundingClientRect().right<=button.getBoundingClientRect().right+1 && text.offsetWidth>0]
      })\`)
      assert.deepEqual(kinds, [['タスク（進行中）',true],['ToDoリスト',true]])
      // 名前は左の表だけに出し、ToDoリストは細い線にする。バーの名前は表示設定で足せる
      const barText='Array.from(document.querySelectorAll("div")).find(e=>e.title.startsWith("バー検査")&&e.style.position==="absolute").textContent'
      assert.match(await js(barText),/^[0-9]+日遅れ$/)
      assert.equal(await js('document.querySelectorAll("[data-gantt-list-line]").length'),1)
      // 行のボタンは選んだ行だけに出す。隠している間もフォーカスは受け取れる（手順の画面を閉じたときに戻れる）
      win.webContents.focus()
      const titleBox=()=>js('(()=>{const name=document.querySelector("[data-gantt-todo-id=A] .gantt-name-text").getBoundingClientRect();return [name.left,name.width]})()')
      const idleTitle=await titleBox()
      const toolOpacity='Array.from(document.querySelectorAll(".tarbo-gantt-row-tool,.flow-step-empty")).filter(e=>e.closest("[data-gantt-todo-id=A]")).map(e=>getComputedStyle(e).opacity)'
      assert.deepEqual(await js(toolOpacity),['0','0','0'])
      await js('document.querySelector("[data-gantt-todo-id=A] .flow-step-empty").focus()');await settle()
      assert.equal(await js('document.activeElement.classList.contains("flow-step-empty")'),true,'A hidden row button must accept focus')
      assert.deepEqual(await js(toolOpacity),['1','1','1'])
      assert.deepEqual(await titleBox(),idleTitle,'Revealing controls must not replace the end of the title with a hold button')
      await js('document.activeElement.blur()');await settle()
      await js('window.childrenForTest=[{id:"child",todo_id:"B",title:"日次点検",start_date:"2026-10-09",done:0}];window.listeners.forEach(cb=>cb("subtask"))')
      await until('document.body.innerText.includes("日次点検")','List child missing before hiding')
      await click('表示設定')
      assert.equal(await js('document.querySelectorAll("#gantt-view-settings details[open]").length'),0)
      const legendOpen = 'document.querySelector("#gantt-view-settings [aria-label=凡例]").closest("details").open'
      assert.equal(await js(legendOpen),false)
      const settingsGroup = title => js('Array.from(document.querySelectorAll("#gantt-view-settings summary")).find(e=>e.textContent==='+JSON.stringify(title)+').click()')
      await settingsGroup('凡例と今の表示')
      assert.equal(await js(legendOpen),true)
      await settingsGroup('凡例と今の表示')
      await settingsGroup('基準線')
      assert.ok(await js('document.getElementById("gantt-view-settings").innerText.includes("保存日時 2027-01-01 00:03")'),'Baseline date and time use JST')
      await settingsGroup('基準線')
      await settingsGroup('表示するもの')
      const listToggle='Array.from(document.querySelectorAll("#gantt-view-settings label")).find(e=>e.textContent==="ToDoリストを表示").querySelector("input")'
      assert.equal(await js(listToggle+'.checked'),true,'Old settings must keep lists visible')
      const nameToggle='Array.from(document.querySelectorAll("#gantt-view-settings label")).find(e=>e.textContent==="バーにもタスク名を出す").querySelector("input")'
      assert.equal(await js(nameToggle+'.checked'),false)
      await js(nameToggle+'.click()');await settle()
      assert.match(await js(barText),/^バー検査[0-9]+日遅れ$/)
      assert.equal(await js('JSON.parse(localStorage.getItem("gantt-view-settings")).showBarNames'),true)
      await js(nameToggle+'.click()');await settle()
      const dateBeforeHiding=(await snapshot()).leftDate
      await js(listToggle+'.click()');await settle()
      assert.equal((await snapshot()).leftDate,dateBeforeHiding)
      assert.equal(await js('document.querySelectorAll("[data-gantt-row-title]").length'),1)
      assert.equal(await js('document.body.innerText.includes("日次点検") || document.body.innerText.includes("他の予定")'),false)
      assert.equal(await js('JSON.parse(localStorage.getItem("gantt-view-settings")).showTodoLists'),false)
      await js('window.unmount();window.mount(null,true)')
      await until('!!document.querySelector("[data-gantt-row-title]")','No normal task after remount')
      await js("window.openPanel('表示設定')");await settle()
      assert.equal(await js(listToggle+'.checked'),false)
      assert.equal(await js('!!document.querySelector(".gantt-kind.list")'),false)
      await js('window.closePanel()');await settle()
      assert.equal(await js('!!document.getElementById("gantt-view-settings")'),false,'Escape closes the settings')
      await js("window.openPanel('ほかの操作')");await settle()
      await click('一括変更');await click('表示中をすべて選択')
      assert.ok(await js('document.querySelector("dialog.hakobi-flow").innerText.includes("1件選択中")'))
      await js('document.querySelector("dialog.hakobi-flow header button").click()')
      await js('window.update("A",{list_mode:1})')
      await until('document.body.innerText.includes("ToDoリストを再表示")','Missing recovery for list-only view')
      await click('ToDoリストを再表示')
      await until('document.querySelectorAll(".gantt-kind.list").length===2 && document.body.innerText.includes("日次点検")','Missing restored lists')
      await js('window.childrenForTest=[];window.update("A",{list_mode:0});window.update("B",{list_mode:0},true)')
      await settle()
      win.setContentSize(1300,850);await settle()
      await js("window.openPanel('ほかの操作')");await settle()
      await js("window.click('一括変更')")
      await until('!!document.querySelector("dialog.hakobi-flow")','Missing batch panel')
      await js("window.click('表示中をすべて選択')")
      await until('document.querySelector("dialog.hakobi-flow")?.innerText.includes("2件選択中")','Missing selected tasks')
      await js("document.querySelector('dialog.hakobi-flow header button').click()")
      // 状態は名前を押すとそれだけになり、条件の名前がボタンに出て、× で未完了に戻る
      await js("window.openPanel('絞り込み')")
      await until('!!document.activeElement.closest(".hakobi-filter-fields")','Missing focused filter panel')
      // チェックはほかの状態も続けて選べる。名前を押したらその状態だけに絞って、ボタンに戻る
      const doneToggle = 'document.querySelector(".hakobi-filter-fields [aria-label=完了も出す]")'
      await js(doneToggle+'.click()');await settle()
      assert.equal(await js('!!document.querySelector(".hakobi-head-popover:popover-open")'),true)
      assert.deepEqual(await js('JSON.parse(localStorage.getItem("gantt-view-settings")).states'),['not_started','active','on_hold'])
      await js("window.click('進行中 2')");await settle()
      assert.deepEqual(await js('JSON.parse(localStorage.getItem("gantt-view-settings")).states'),['active'])
      assert.equal(await js('!!document.querySelector(".hakobi-head-popover:popover-open")'),false,'Choosing one state closes the panel')
      assert.equal(await js('document.activeElement === document.querySelector(".hakobi-head-pair .hakobi-head-button")'),true,'The filter button regains focus')
      assert.equal(await js('document.querySelector(".hakobi-head-button[data-active]").getAttribute("aria-label")'),'絞り込み: 進行中')
      await js("document.querySelector('[aria-label=絞り込みを外す]').click()");await settle()
      assert.deepEqual(await js('JSON.parse(localStorage.getItem("gantt-view-settings")).states'),['not_started','active','on_hold'])
      assert.equal(await js('!!document.querySelector("[aria-label=絞り込みを外す]")'),false)
      assert.equal(await js('document.activeElement.getAttribute("aria-label")'),'絞り込み','Clearing the filter keeps focus on its button')
      await settle()
      const initial=await snapshot()
      assert.ok(initial.leftDate>='2026-09-20'&&initial.leftDate<='2026-10-09','Initial view opens around today')
      await js('window.scrollChart(410*window.snapshot().unitWidth+11);void(window.originalChart=window.chart())');await settle()
      const future=await snapshot()
      assert.ok(future.leftDate>'2027-01-01','Fixture must view a future date away from today: '+JSON.stringify(future)+' geometry '+await js('JSON.stringify({left:window.chart().scrollLeft,width:window.chart().scrollWidth,client:window.chart().clientWidth})'))
      // The visible divider is thin, but even the outer edge of the transparent hit area must resize the column.
      const grip=await js('window.inspectGrip()')
      assert.equal(grip.width,24)
      assert.equal(grip.background,'rgba(0, 0, 0, 0)')
      assert.equal(await js('getComputedStyle(window.grip,"::before").opacity'),'0')
      assert.ok(grip.hit)
      // Forced colors previously painted the full hit area white over the adjacent label.
      const debuggerClient=win.webContents.debugger
      debuggerClient.attach('1.3')
      try {
        // 画面外のウィンドウでも CSS の :focus を実際に切り替える。
        await debuggerClient.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
        await js('window.grip.focus()')
        assert.equal(await js('getComputedStyle(window.grip,"::before").opacity'),'1')
        assert.equal(await js('getComputedStyle(window.grip,"::before").width'),'4px')
        await js('window.grip.blur()')
        await debuggerClient.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:false})
        await debuggerClient.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]})
        assert.ok(await js('matchMedia("(forced-colors: active)").matches'))
        const forced=await js('window.inspectGrip()')
        assert.match(forced.background,/, 0[)]$/) // 透明の書き方は OS で違う
        assert.equal(forced.line,grip.line)
      } finally {
        await debuggerClient.sendCommand('Emulation.setEmulatedMedia',{features:[]})
        debuggerClient.detach()
      }
      const columnWidth=()=>js('Number(window.grip.getAttribute("aria-valuenow"))')
      await js('window.grip.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,clientX:'+grip.x+'}))');await settle()
      assert.equal(await js('getComputedStyle(window.grip,"::before").width'),'4px')
      await js('window.dispatchEvent(new PointerEvent("pointermove",{clientX:'+(grip.x+10)+'}))');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointerup"))');await settle()
      assert.equal(await columnWidth(),grip.column+10)
      assert.equal((await snapshot()).leftDate,future.leftDate,'Resizing a column preserves the date')
      await js('window.grip.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))');await settle()
      assert.equal(await columnWidth(),grip.column,'Keyboard resizing restores the original width')
      await drag('end',5)
      // バーを動かしたら知らせ、知らせの「元に戻す」と Ctrl+Z のどちらでも戻せる
      const toast=()=>js('window.toast&&[window.toast.message,window.toast.key]')
      assert.deepEqual(await toast(),['「バー検査」を 2026/1/1〜2028/1/5 にしました','gantt-schedule'])
      await js('window.toast.undo()');await settle()
      assert.equal(await js('window.rows[0].due_date'),'2027-12-31')
      assert.deepEqual(await toast(),['元に戻しました（日程の変更　バー検査）','gantt-schedule'])
      await drag('end',5)
      await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true}))');await settle()
      assert.equal(await js('window.rows[0].due_date'),'2027-12-31')
      await drag('end',5)
      assert.equal((await snapshot()).leftDate,future.leftDate,'Extending the final task cannot return to today')
      assert.equal((await snapshot()).scrollLeft,future.scrollLeft,'Extending right range preserves horizontal offset')
      assert.equal(await js('window.chart()===window.originalChart'),true,'Task updates retain the same scroll container')
      await drag('start',-14)
      const afterStart=await snapshot()
      assert.equal(afterStart.leftDate,future.leftDate,'Extending the first task preserves the viewed date')
      assert.equal(afterStart.scrollLeft,future.scrollLeft+14*future.unitWidth,'Start range change compensates by its day offset')

      // Hold a realtime refresh to verify there is no unmount/reset while it is pending.
      await js('window.holdSubtasks=true;for(const callback of window.listeners)callback("todo")');await settle()
      assert.equal(await js('window.chart()===window.originalChart'),true,'Pending realtime refresh retains the chart')
      assert.equal((await snapshot()).leftDate,future.leftDate)
      await js('window.holdSubtasks=false;window.held.splice(0).forEach(resolve=>resolve([]))');await settle()

      win.setContentSize(1300,850);await settle()
      assert.equal((await snapshot()).leftDate,future.leftDate,'Window stretching cannot return to today')
      await click('表示設定');await click('コンパクト')
      assert.equal((await snapshot()).leftDate,future.leftDate,'Zoom preserves the viewed date')
      const scaled=await snapshot()
      assert.ok(Math.abs(scaled.leftOffset/scaled.unitWidth-future.leftOffset/future.unitWidth)<0.04,'Zoom retains the position within the day')
      await click('週')
      const week=await snapshot()
      assert.ok(week.leftDate<='2027-03-01'&&week.leftDate>'2027-01-01','Changing the display unit stays near the future viewport')
      await click('日')
      const day=await snapshot()
      assert.ok(Math.abs(Date.parse(day.leftDate)-Date.parse(future.leftDate))<=86400000,'Changing units back retains the future date')
      await click('今日');await delay(600)
      const today=await snapshot()
      assert.ok(today.leftDate<='2026-10-09'&&today.leftDate>='2026-09-01','Explicit today button still jumps to today')

      // 日→週→日でも今日を見失わない
      await click('週');await click('日')
      assert.ok(Math.abs((await snapshot()).scrollLeft-today.scrollLeft)<=today.unitWidth,'Changing units back keeps today where it was: '+JSON.stringify([today,await snapshot()]))
      // ◀▶ は1週間ずつ横へ送るだけで、期間の設定は変えない。端では期間を伸ばす
      const daysBetween=(from,to)=>Math.round((Date.parse(to)-Date.parse(from))/86400000)
      const stepBy=async (label,times)=>{ const from=await snapshot();for(let i=0;i<times;i++) await js('Array.from(document.querySelectorAll("button")).find(e=>e.ariaLabel==='+JSON.stringify(label)+').click()');await delay(700);return daysBetween(from.leftDate,(await snapshot()).leftDate) }
      assert.equal(await stepBy('1週間先へ',1),7)
      assert.equal(await stepBy('1週間先へ',3),21,'Quick presses add up')
      assert.equal(await stepBy('1週間前へ',4),-28)
      await js('window.scrollChart(window.chart().scrollWidth)');await settle()
      assert.equal(await stepBy('1週間先へ',1),7,'The range grows past its end')
      assert.equal(await js('JSON.parse(localStorage.getItem("gantt-view-settings")).rangeMode'),'auto')
      await click('今日');await delay(600)

      // A custom range excluding today must expand and then honor the explicit jump.
      await js('window.click("カスタム")');await settle()
      await js('Array.from(document.querySelectorAll("input[type=date]")).forEach((input,index)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,index?"2027-08-31":"2027-01-01");input.dispatchEvent(new Event("input",{bubbles:true}));input.dispatchEvent(new Event("change",{bubbles:true}));})');await settle()
      assert.ok((await snapshot()).leftDate>='2027-01-01')
      await click('今日');await delay(600)
      assert.ok((await snapshot()).leftDate<='2026-10-09','Today outside the range is restored by explicit request')

      const stored={timeScale:'day',leftDate:'2027-03-12',leftOffset:11,scrollLeft:0,scrollTop:0,unitWidth:96}
      await js('window.unmount();window.mount('+JSON.stringify(stored)+')')
      await until('Boolean(window.chart())&&window.snapshot()?.leftDate==="2027-03-12"','Saved viewport was not restored')
      assert.equal((await snapshot()).leftDate,stored.leftDate,'Reopening restores saved dates')
      await js('window.unmount();window.mount('+JSON.stringify({...stored,unitWidth:undefined})+')')
      await until('Boolean(window.chart())&&window.snapshot()?.leftDate==="2027-03-12"','Legacy saved viewport was not restored')
      // 日が変わって初めて開いたときは、前に見ていた日付ではなく今日から始める
      await js('window.unmount();window.mount('+JSON.stringify({...stored,savedOn:'2026-10-08'})+')')
      await until('Boolean(window.chart())&&window.snapshot()?.savedOn==="2026-10-09"','The first view of the day was not saved');await settle()
      assert.ok((await snapshot()).leftDate<='2026-10-09'&&(await snapshot()).leftDate>='2026-09-01','A new day starts from today')
      await js('window.unmount(); window.edges=[{id:"AB",predecessor_todo_id:"A",successor_todo_id:"B",lag_days:0}];window.mount(null)')
      await until('!!document.querySelector("[data-gantt-row-title]")','Task row not visible')
      await js('document.querySelector("[data-gantt-row-title]").dispatchEvent(new FocusEvent("focusin",{bubbles:true}))')
      await until('document.querySelectorAll("[data-related]").length===2','Related tasks not highlighted')
      // 選んだ行につながる線だけを目立たせる。マウスを乗せた行でも同じ
      const relatedLines=()=>js('document.querySelectorAll("[data-dependency-related]").length')
      await until('document.querySelectorAll("[data-dependency-related]").length===1','Selected dependency line not highlighted')
      await js('document.querySelector("[data-gantt-row-title]").dispatchEvent(new FocusEvent("focusout",{bubbles:true}))');await settle()
      assert.equal(await relatedLines(),0,'Dependency lines stay quiet without a selected row')
      await js('document.querySelector("[data-gantt-todo-id=B]").dispatchEvent(new PointerEvent("pointerover",{bubbles:true}))');await settle()
      assert.equal(await relatedLines(),1,'Hovering a row highlights its dependency line')
      // バーが画面の外にあるときだけ矢印を出し、押すとバーの見える所まで動く
      const arrows=()=>js('Array.from(document.querySelectorAll(".tarbo-gantt-offscreen")).map(e=>{const r=e.getBoundingClientRect(),c=window.chart().getBoundingClientRect();return [e.textContent,e.tabIndex,r.left>=c.left&&r.right<=c.right]})')
      assert.deepEqual(await arrows(),[],'A visible bar needs no arrow')
      const opened=(await snapshot()).scrollLeft
      // 横へ送ると、依存関係の丸は左の列の後ろへ隠れる（タスク名の上に重なって、先に押されていた）
      const handleCovered=await js(\`(()=>{
        const chart=window.chart(), handle=()=>document.querySelector('[data-gantt-todo-id=B] [title="ドラッグして依存関係を追加"]').getBoundingClientRect(), box=chart.getBoundingClientRect()
        chart.scrollLeft+=handle().left-box.left-60
        const r=handle(), hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
        return [Math.round(r.left-box.left), !!hit.closest('.tarbo-gantt-left-grid')||hit.title!=='ドラッグして依存関係を追加']
      })()\`)
      assert.deepEqual(handleCovered,[60,true],'The left column stays above the timeline')
      await js('window.scrollChart('+opened+'+20*window.snapshot().unitWidth)');await delay(250);await settle()
      assert.deepEqual(await arrows(),[['← 10/10 まで',-1,true]])
      await js('document.querySelector(".tarbo-gantt-offscreen").click()')
      await until('document.querySelectorAll(".tarbo-gantt-offscreen").length===0','The arrow must bring the bar into view')
      await js('window.scrollChart('+opened+'-40*window.snapshot().unitWidth)');await delay(250);await settle()
      assert.deepEqual(await arrows(),[['10/1 から →',-1,true]])
      await js('window.scrollChart('+opened+')');await delay(250);await settle()
      const beforeCancel=await js('window.updates.length')
      await js('window.resizeBar("end",window.snapshot().unitWidth)');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointermove",{clientX:100+window.pendingDelta}))')
      await until('document.querySelector("[data-schedule-preview]")?.textContent.includes("後続1件")','Expected successor preview')
      assert.match(await js('document.querySelector("[data-schedule-preview] strong").textContent'),/^[0-9]+[/][0-9]+ → [0-9]+[/][0-9]+（[+]1日）$/)
      assert.equal(await js('document.querySelectorAll("[data-previous-schedule]").length'),2)
      await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointerup"))')
      assert.equal(await js('window.updates.length'),beforeCancel)
      assert.equal(await js('document.querySelectorAll("[data-previous-schedule]").length'),0)
      await js('window.update("A",{status:"on_hold",on_hold_since:"2026-10-09T00:00:00Z"})')
      await until('!!document.querySelector("button[title=再確認日を設定]")','Missing hold review action')
      await js('document.querySelector("button[title=再確認日を設定]").click()')
      await until('!!document.querySelector("dialog[open]")','Hold review dialog not visible')
      await js('Array.from(document.querySelectorAll("dialog button")).find(e=>e.innerText==="明日").click()')
      await until('document.querySelector("dialog input").value==="2026-10-10"','Reminder date was not saved')
      await js('document.querySelector("dialog").close()')
      assert.equal(await js('window.rows.find(row=>row.id==="A").status'),'on_hold')
      // いつも出ている「再開」は、行を選んでほかのボタンが出ても同じ場所に留まる（ずれると、隣の「＋」を押してしまう）
      const resumeLeft=()=>js('(()=>{const row=document.querySelector("[data-gantt-todo-id=A]"),resume=row.querySelector("button[aria-label$=進行中に戻す]").getBoundingClientRect();return [Math.round(resume.left),Array.from(row.querySelectorAll(".tarbo-gantt-row-tool")).every(e=>e.getBoundingClientRect().right<=resume.left+1)]})()')
      await js('document.activeElement.blur()');await settle()
      const [resting]=await resumeLeft()
      await js('document.querySelector("[data-gantt-todo-id=A] [data-gantt-row-title]").focus()');await settle()
      assert.deepEqual(await resumeLeft(),[resting,true],'Showing the row tools must not move the resume button')
      // 完了を取り消して 100% のまま進行中に戻ったタスクを、0% と見間違えない
      await js('document.activeElement.blur();window.update("A",{status:"active",progress:100})');await settle()
      assert.equal(await js('document.querySelector("[data-gantt-todo-id=A] .gantt-kind").getAttribute("aria-label")'),'タスク（進行中 100%）')
      assert.match(await js(barText),/^100%/)
      // 期限を大きく過ぎてバーが画面の左に隠れ、斜線だけが見えているときも、進捗と超過日数が読める
      await js('window.update("A",{progress:40,start_date:"2026-08-01",due_date:"2026-09-20"})');await settle()
      await click('今日');await delay(250);await settle()
      await until('Array.from(document.querySelectorAll("[data-gantt-todo-id=A] span")).some(e=>/^40% [0-9]+日超過$/.test(e.textContent)&&e.getBoundingClientRect().left>window.chart().getBoundingClientRect().left+300&&e.getBoundingClientRect().right<window.innerWidth)','An overdue bar left of the view must keep its label readable')
      // 「自動」で片端だけ変更したとき、もう一方には今の表示期間を使う。遠い日付は年表示で検査する
      await click('年')
      await js("window.openPanel('表示設定')");await settle()
      await settingsGroup('期間')
      const rangeFields = () => js('[window.rangeInput("開始日").value,window.rangeInput("終了日").value]')
      const savedRange = () => js('(({rangeMode,manualStart,manualEnd}) => [rangeMode,manualStart,manualEnd])(JSON.parse(localStorage.getItem("gantt-view-settings")))')
      const [autoStart, autoEnd] = await rangeFields()
      assert.ok(autoStart && autoEnd)
      const typeDate = async (label, value) => {
        await js('window.typeDate('+JSON.stringify(label)+','+JSON.stringify(value)+')')
        await settle()
      }
      await typeDate('開始日','2026-09-01')
      assert.deepEqual(await rangeFields(),['2026-09-01',autoEnd])
      assert.deepEqual(await savedRange(),['manual','2026-09-01',autoEnd])
      await click('自動')
      await typeDate('終了日','2099-12-31')
      assert.deepEqual(await rangeFields(),[autoStart,'2099-12-31'])
      assert.deepEqual(await savedRange(),['manual',autoStart,'2099-12-31'])
      // 入力途中と範囲外の年は反映せず、欄を離れたら最後に確定した値へ戻す
      for (const invalid of ['','0202-12-31','1999-12-31','2100-01-01','20270-01-01']) {
        await typeDate('終了日',invalid)
        assert.deepEqual(await savedRange(),['manual',autoStart,'2099-12-31'],'Invalid year was applied: '+invalid)
        // 隠れた窓では、フォーカスを移しても focusout が起きないので自分で送る
        await js('window.rangeInput("終了日").dispatchEvent(new FocusEvent("focusout",{bubbles:true}))');await settle()
        assert.deepEqual(await rangeFields(),[autoStart,'2099-12-31'],'Invalid date remained after blur: '+invalid)
      }
      await typeDate('開始日','2000-01-01')
      assert.deepEqual(await savedRange(),['manual','2000-01-01','2099-12-31'])
      // 枠の中の日付の欄は、Tab で年・月・日と進んでから次の欄へ移る（popovertarget で開いた枠では、年から枠の外へ飛ぶ）
      debuggerClient.attach('1.3')
      await debuggerClient.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
      await js('window.rangeInput("終了日").focus();window.rangeInput("開始日").focus()')
      const tabbed = []
      for (let i = 0; i < 3; i++) {
        for (const type of ['rawKeyDown','keyUp']) await debuggerClient.sendCommand('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9})
        await settle()
        tabbed.push(await js('document.activeElement.getAttribute("aria-label")'))
      }
      assert.deepEqual(tabbed,['期間の開始日','期間の開始日','期間の終了日'],'Tab inside the panel must step through the date fields')
      assert.equal(await js('!!document.querySelector(".hakobi-head-popover:popover-open")'),true)
      // キーで打つあいだの日付（1日の「1」など）では期間を動かさず、手が止まってから反映する
      const beforeTyping = await savedRange()
      await js('window.rangeInput("開始日").focus()')
      for (const key of '2026/9/12') for (const type of ['keyDown','keyUp']) await debuggerClient.sendCommand('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:key==='/'?191:key.charCodeAt(0),...(type==='keyDown'?{text:key}:{})})
      assert.deepEqual([(await rangeFields())[0],await savedRange()],['2026-09-12',beforeTyping],'A date being typed must not move the range')
      await until('JSON.parse(localStorage.getItem("gantt-view-settings")).manualStart==="2026-09-12"','The typed date was not applied after a pause')
      debuggerClient.detach()
      await js('window.closePanel()');await settle()
      // 変換のEnterは送らず、応答待ちに続けて書いた名前は同じ日程で1件ずつ送る。
      await js(\`(() => {
        window.sent = []
        window.api.subtaskCreate = async (todo_id, input) => {
          window.sent.push(input)
          if (window.sent.length === 1) await new Promise(resolve => { window.releaseAdd = resolve })
          return { ...input, todo_id, id:'added'+window.sent.length, done:0, progress:0, sort_order:window.sent.length }
        }
        document.querySelector('[data-gantt-todo-id=A] [aria-label$="にサブタスクを追加"]').click()
      })()\`)
      await until('document.activeElement.placeholder==="サブタスク名"', 'Focus missing in gantt add row')
      await js(\`(() => {
        window.field = document.activeElement
        window.typeTitle = title => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(window.field, title)
          window.field.dispatchEvent(new Event('input',{bubbles:true}))
        }
        window.addKey = (key='Enter', isComposing=false) => window.field.dispatchEvent(new KeyboardEvent('keydown',{key,isComposing,bubbles:true,cancelable:true}))
        window.typeTitle('確認')
      })()\`)
      await js('window.addKey("Enter",true)')
      assert.equal(await js('window.sent.length'),0)
      await js('window.addKey()')
      await until('window.sent.length===1 && window.field.value===""','First submit not queued')
      await js('window.typeTitle("共有")')
      await js('window.addKey()')
      await js('window.releaseAdd()')
      await until('window.sent.length===2 && document.querySelector(".gantt-add-fields").getAttribute("aria-busy")==="false"','Gantt queue not drained')
      const submitted = await js('window.sent')
      assert.deepEqual(submitted.map(item=>item.title), ['確認','共有'])
      assert.equal(submitted[1].due_date,submitted[0].due_date)
      assert.equal(await js('document.activeElement===window.field && window.field.value===""'),true)
      await js('window.addKey("Escape")')
      await until('!document.querySelector("[data-gantt-add]")','Gantt add row not closed')
      await js('window.unmount()')
      // 並び順の最後に最古の予定がある場合も1年前で止め、「期間前」を残す。
      await js(\`(() => {
        window.rows = [window.makeTodo('A','バー検査','2027-01-30','2027-01-31',0), window.makeTodo('B','旧予定','2024-01-01','2024-02-01',1)]
        window.edges = []
        localStorage.setItem('gantt-left-visible-columns', '["start","due"]')
        window.childrenForTest = [{ id:'C', todo_id:'A', title:'子の予定', start_date:'2026-10-08', due_date:'2026-10-09', done:0, progress:0 }]
        window.api.subtaskUpdate = async (id, data) => {
          window.childChange = data
          return { ...window.childrenForTest[0], ...data }
        }
        window.mount(null)
      })()\`)
      await until('document.body.innerText.includes("期間前") && window.snapshot()?.unitWidth','Old task must keep its marker')
      await click('表示設定')
      await settingsGroup('期間')
      assert.equal((await rangeFields())[0], '2025-10-09')
      await js('window.update("B",{start_date:"2026-06-10",due_date:"2026-06-11"})');await settle()
      assert.equal((await rangeFields())[0], '2026-06-05')
      await js('window.closePanel()');await settle()

      // 期限を越えた開始日は保存せず、入力をそのまま直せる。
      await js(\`Array.from(document.querySelectorAll('[data-gantt-todo-id=A] button')).find(e=>e.textContent==='1/30').click()\`)
      await settle()
      await js(\`(() => {
        const field = window.badDate = document.querySelector('[data-gantt-todo-id=A] input[type=date]')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field, '2027-02-01')
        field.dispatchEvent(new Event('input',{bubbles:true}))
      })()\`)
      await settle()
      await js('window.badDate.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');await settle()
      assert.equal(await js('window.badDate.isConnected && window.badDate.value'), '2027-02-01')
      assert.equal(await js('window.rows[0].start_date'),'2027-01-30')
      await js('window.badDate.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');await settle()
      // 表の期限と進捗も、変えたら同じ形で知らせて戻せる。進捗は数字の欄だけで直す
      const typeCell = async (find, value) => {
        await js('Array.from(document.querySelectorAll("[data-gantt-todo-id=A] button")).find(e=>'+find+').click()');await settle()
        await js(\`(() => {
          const field = document.querySelector('[data-gantt-todo-id=A] input')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field, \${JSON.stringify(value)})
          field.dispatchEvent(new Event('input',{bubbles:true}))
        })()\`);await settle()
        await js('document.querySelector("[data-gantt-todo-id=A] input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');await settle()
      }
      await typeCell('e.textContent==="1/31"','2027-02-03')
      assert.equal(await js('window.toast.message'),'「バー検査」を 1/30〜2/3 にしました')
      assert.deepEqual(await js('window.updates.at(-1).data.expected_values'),{due_date:'2027-01-31'})
      await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true}))');await settle()
      assert.equal(await js('window.rows[0].due_date'),'2027-01-31')
      await js('localStorage.setItem("gantt-left-visible-columns",JSON.stringify(["start","due","progress"]));window.unmount();window.mount(null)')
      await until('!!document.querySelector("[data-gantt-row-title]")','No row after showing the progress column');await settle()
      assert.equal(await js('document.querySelectorAll("[data-gantt-todo-id] input[type=range],[data-gantt-todo-id] [role=slider]").length'),0,'The table must not change progress on a single press')
      await typeCell('e.textContent==="0%"','30')
      assert.equal(await js('window.toast.message'),'「バー検査」の進捗を30%にしました（0%から）')
      await js('window.toast.undo()');await settle()
      assert.equal(await js('window.rows[0].progress'),0)
      // 数字を消して離れても 0% にしない
      await js('window.update("A",{progress:20})');await settle()
      const updatesBefore=await js('window.updates.length')
      await typeCell('e.textContent==="20%"','')
      assert.deepEqual(await js('[window.updates.length,window.rows[0].progress]'),[updatesBefore,20])
      // 繰り返しのタスクを100%にして戻すと、作った次回分が残っていることと、片付ける操作を知らせる。「1つ戻る」は残さない
      await js('window.api.todoArchive=async id=>{window.rows=window.rows.map(t=>t.id===id?{...t,status:"archived"}:t)};window.update("A",{recurrence:"weekly"})');await settle()
      await typeCell('e.textContent==="20%"','100')
      assert.match(await js('window.toast.message'),/^「バー検査」を完了にしました。毎週.*次回分.*を作りました$/)
      await js('window.toast.undo()');await settle()
      assert.deepEqual(await js('[window.rows[0].progress,window.rows[0].status]'),[20,'active'])
      assert.match(await js('window.toast.message'),/完了を取り消しました。作られた次回分（.*）は残っています$/)
      assert.equal(await js('window.toast.label'),'次回分をアーカイブ')
      assert.equal(await js('document.querySelector("[aria-label$=つ戻る]").disabled'),true)
      await js('window.toast.undo()');await settle()
      assert.equal(await js('window.rows.find(t=>t.id==="A-next").status'),'archived')
      await js('window.rows=window.rows.filter(t=>t.id!=="A-next");window.update("A",{recurrence:null,progress:0})');await settle()
      // 保留・担当の変更も、知らせと Ctrl+Z で戻せる。あとからほかの人が変えた状態は消さない
      const undoKey=()=>js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"z",ctrlKey:true,bubbles:true}))')
      const hold=()=>js('document.querySelector("[data-gantt-todo-id=A] [aria-label*=保留する]").click()')
      await hold();await settle()
      assert.deepEqual(await js('[window.rows[0].status,window.toast.message]'),['on_hold','「バー検査」を保留にしました'])
      await undoKey();await settle()
      assert.deepEqual(await js('[window.rows[0].status,window.toast.message]'),['active','元に戻しました（保留　バー検査）'])
      await hold();await settle()
      await js('window.update("A",{status:"done"})');await settle()
      await js('window.toast.undo()');await settle()
      assert.deepEqual(await js('[window.rows[0].status,window.toast.type]'),['done','error'])
      await js('window.update("A",{status:"active"});window.users=[{id:"u1",display_name:"田中 大輔",is_active:1}];localStorage.setItem("gantt-left-visible-columns",JSON.stringify(["start","due","progress","assignee"]));window.unmount();window.mount(null)')
      await until('!!document.querySelector("[data-gantt-row-title]")','No row with the assignee column');await settle()
      await js('Array.from(document.querySelectorAll("[data-gantt-todo-id=A] .tarbo-gantt-left-grid > *")).at(-1).click()');await settle()
      await js('(()=>{const e=document.querySelector("[data-gantt-todo-id=A] select");e.value="u1";e.dispatchEvent(new Event("change",{bubbles:true}))})()');await settle()
      assert.deepEqual(await js('[window.rows[0].assignee_id,window.toast.message]'),['u1','「バー検査」の担当を田中 大輔さんにしました'])
      await undoKey();await settle()
      assert.equal(await js('window.rows[0].assignee_id'),null)
      // 離したあとは、保存が終わるまで離した所に置いておく（元の位置へ一度戻って見えない）
      const barWidthNow=()=>js('Array.from(document.querySelectorAll("div")).find(e=>e.title.includes("バー検査")&&e.style.cursor==="grab").offsetWidth')
      const [dueBefore,widthBefore,unitWidth]=[await js('window.rows[0].due_date'),await barWidthNow(),await js('window.snapshot().unitWidth')]
      await js('window.saving=new Promise(resolve=>{window.finishSaving=resolve});window.resizeBar("end",0)');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointerup",{clientX:100+window.snapshot().unitWidth*2}))');await settle()
      assert.deepEqual([await js('window.rows[0].due_date'),await barWidthNow()],[dueBefore,widthBefore+unitWidth*2])
      await js('window.saving=null;window.finishSaving()');await settle()
      assert.equal(await barWidthNow(),widthBefore+unitWidth*2)
      await undoKey();await settle()
      assert.equal(await barWidthNow(),widthBefore)
      // ドラッグ中にほかの人が日程を変えたら、上書きせずに知らせる
      await js('window.resizeBar("end",0)');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointermove",{clientX:100+window.snapshot().unitWidth}));window.flush()');await settle()
      await js('window.update("A",{due_date:"2027-02-10"})');await settle()
      await js('window.dispatchEvent(new PointerEvent("pointerup",{clientX:100+window.snapshot().unitWidth}))');await settle()
      assert.deepEqual(await js('[window.rows[0].due_date,window.toast.type,window.toast.message]'),['2027-02-10','error','ほかの人が変えています'])
      await js('window.update("A",{due_date:"2027-01-31"})');await settle()
      // 動かしてから Esc で取り消したら、離しても詳細を開かない。次に押したときは開く
      const pressBar=(steps)=>js('(async()=>{const bar=Array.from(document.querySelectorAll("div")).find(e=>e.title.includes("バー検査")&&e.style.cursor==="grab").querySelector("div[style*=grab]");window.selected=null;'
        +'const at=(target,type,x)=>{target.dispatchEvent(new (type==="click"?MouseEvent:PointerEvent)(type,{bubbles:true,button:0,clientX:x}));window.flush()};const wait=()=>new Promise(r=>setTimeout(r,60));'
        +'at(bar,"pointerdown",100);await wait();'+steps+'at(window,"pointerup",180);at(bar,"click",180);await wait()})()')
      await pressBar('at(window,"pointermove",180);await wait();window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));await wait();')
      assert.deepEqual(await js('[window.selected,window.rows[0].due_date]'),[null,'2027-01-31'])
      await js('Array.from(document.querySelectorAll("div")).find(e=>e.title.includes("バー検査")&&e.style.cursor==="grab").click()');await settle()
      assert.equal(await js('window.selected'),'A')
      // 窓を狭めたら、開き直さなくても左の表の幅が縮む
      await js('localStorage.removeItem("gantt-left-visible-columns");window.unmount();window.mount(null)')
      await until('!!document.querySelector("[data-gantt-row-title]")','No row after remount')
      const titleWidth=()=>js('Number(document.querySelector(".hakobi-column-resize").getAttribute("aria-valuenow"))')
      win.setContentSize(1800,850);await settle();await settle()
      const wideTitle=await titleWidth()
      win.setContentSize(900,850);await settle();await settle()
      assert.ok(await titleWidth()<wideTitle,'The task column must shrink with the window: '+wideTitle+' -> '+await titleWidth())
      win.setContentSize(1300,850);await settle()
      await js('localStorage.setItem("gantt-left-visible-columns",JSON.stringify(["start","due","progress"]));window.unmount();window.mount(null)')
      await until('!!document.querySelector("[data-gantt-row-title]")','No row after restoring the columns');await settle()

      // 描画を待たずに、最後の移動と同時に離す。保存位置は pointerup の座標。
      const release = async (units) => {
        await js(\`(() => {
          const x = 100 + window.snapshot().unitWidth * \${units}
          window.dispatchEvent(new PointerEvent('pointermove',{clientX:x-window.snapshot().unitWidth}))
          window.dispatchEvent(new PointerEvent('pointerup',{clientX:x}))
        })()\`)
        await settle()
      }
      // 先行の日程に合わせて戻されるときは、動かなかった理由を知らせる
      const oldDates=await js('({start_date:window.rows[0].start_date,due_date:window.rows[0].due_date})')
      await js('window.edges=[{id:"e",predecessor_todo_id:"B",successor_todo_id:"A",lag_days:0}];window.update("B",{due_date:"2026-10-10"});window.update("A",{start_date:"2026-10-11",due_date:"2027-01-31"},true);void 0');await settle()
      await js('window.updates.length=0;window.toast=null;Array.from(document.querySelectorAll("div")).find(e=>e.title.includes("バー検査")&&e.style.cursor==="grab").querySelector("div[style*=grab]").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0,clientX:100}))');await settle();await release(2)
      assert.deepEqual(await js('[window.updates.length,window.toast?.message]'),[0,'先行（旧予定）の日程により動かせません'])
      await js('window.edges=[];window.update("A",'+JSON.stringify(oldDates)+',true);void 0');await settle()
      await js(\`document.querySelector('div[title*="子の予定"][style*="cursor: grab"] > div[style*="cursor: grab"]').dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,clientX:100}))\`)
      await settle(); await release(3)
      assert.equal(await js('window.childChange?.due_date'),'2026-10-12')
      assert.deepEqual(await js('window.childChange.expected_values'),{ start_date:'2026-10-08', due_date:'2026-10-09' })
      // 一度失敗しても前の行を残し、自動で読み直す。
      await js(\`(() => {
        window.attempts = 0
        window.api.todoDependencyGetAll = async () => {
          if (++window.attempts === 1) throw new Error('読み直し検査')
          return []
        }
        for (const callback of window.listeners) callback('subtask')
      })()\`)
      await settle()
      assert.equal(await js('document.body.innerText.includes("子の予定")'),true)
      await until('window.attempts >= 2', 'No retry after failed reload')
      // 休業日は「休」と名前、行事は見出しの下の名前と縦の線。登録を知らされても、見ている位置は動かさない
      const scrolledTo=await js('window.chart().scrollLeft')
      assert.equal(await js('Boolean(document.querySelector("[aria-label=行事]"))'),false,'No event row without events')
      await js('(()=>{const bar=window.rows[0].start_date.slice(0,10);window.companyDays=[{id:"c",kind:"closed",name:"休業テスト",start_date:bar,end_date:bar},{id:"e1",kind:"event",name:"監査",start_date:bar,end_date:bar},{id:"e2",kind:"event",name:"出荷日",start_date:bar,end_date:bar}];for(const callback of window.listeners)callback("calendar")})()')
      await until('Boolean(document.querySelector("[aria-label=行事]"))','Events appear when they are registered')
      assert.equal(await js('document.querySelector("[aria-label=行事]").textContent'),'監査 ほか1件')
      assert.ok((await js('document.querySelector("[title=休業テスト]").innerText')).startsWith('休'))
      assert.equal(await js('window.chart().scrollLeft'),scrolledTo)
      await js('window.companyDays=[];for(const callback of window.listeners)callback("calendar");void 0');await settle()
      assert.equal(await js('Boolean(document.querySelector("[aria-label=行事]"))'),false)
      await click('月')
      // 月の途中から始まる予定は、月の途中から描く。開始日だけのタスクは点線の枠にして「期限なし」と出す
      const barBox=()=>js('(()=>{const e=Array.from(document.querySelectorAll("[data-gantt-todo-id=A] div")).find(e=>e.title.includes("バー検査")&&e.style.cursor==="grab");return [e.offsetLeft/window.snapshot().unitWidth%1,e.offsetWidth,getComputedStyle(e).borderTopStyle]})()')
      const [startInMonth,barWidth,solid]=await barBox()
      assert.ok(Math.abs(startInMonth-29/31)<0.03,'A bar starts at its own day within the month: '+startInMonth)
      assert.ok(barWidth>=8&&barWidth<16&&solid==='solid','A two-day bar stays short: '+[barWidth,solid])
      await js('window.update("A",{due_date:null})');await settle()
      assert.equal((await barBox())[2],'dashed')
      assert.ok(await js('document.querySelector("[data-gantt-todo-id=A]").innerText.includes("期限なし")'))
      await js('window.update("A",{due_date:"2027-01-31"})');await settle()
      await js('window.resizeBar("end",0)');await settle();await release(1)
      assert.equal(await js('window.rows[0].due_date'),'2027-02-28')
      await js('window.update("A",{due_date:"2028-02-29"})');await settle()
      await click('年')
      await js('window.resizeBar("end",0)');await settle();await release(1)
      assert.equal(await js('window.rows[0].due_date'),'2029-02-28')
      // 詳細を開いたときなど、名前の列が最小幅の行。メニューからも同じ操作と取り消しを使う。
      win.setContentSize(520,760)
      await js('window.update("A",{status:"active",title:"端をクリックしても保留にならない長いタスク名"})')
      const more='document.querySelector("[data-gantt-todo-id=A] .gantt-row-more")'
      await until('!!'+more,'Expected compact row actions')
      await settle()
      const narrowTitle=await titleBox()
      assert.ok(narrowTitle[1]>=64,'Keep enough space to read the name: '+narrowTitle)
      const openActions=async()=>{
        await js(more+'.focus();'+more+'.click()')
        await until('!!document.querySelector("[data-gantt-todo-id=A] :popover-open button")','Row actions missing')
      }
      await openActions()
      assert.deepEqual(await titleBox(),narrowTitle)
      await js('window.closePanel()');await settle()
      assert.equal(await js('document.activeElement==='+more),true,'Escape must return to the row')
      await openActions()
      await js('Array.from(document.querySelectorAll(":popover-open button")).find(e=>e.innerText.trim()==="チェックリスト").click()')
      await until('!!document.querySelector("dialog[open] textarea")','Opening the checklist must keep it mounted')
      await js('document.querySelector("dialog[open] header button").click()');await settle()
      assert.equal(await js('document.activeElement==='+more),true,'Closing the checklist must return to the row')
      await openActions()
      await js('Array.from(document.querySelectorAll(":popover-open button")).find(e=>e.innerText.trim()==="チェックリスト").click()')
      await until('!!document.querySelector("dialog[open] textarea")','Checklist unavailable before resizing')
      win.setContentSize(1400,760)
      await until('!'+more,'Resizing must switch to individual controls')
      await js('document.querySelector("dialog[open] header button").click()');await settle()
      assert.equal(await js('document.activeElement===document.querySelector("[data-gantt-todo-id=A] [data-gantt-row-title]")'),true,'A removed opener must return focus to the same task')
      win.setContentSize(520,760)
      await until('!!'+more,'Expected compact row actions again')
      await openActions()
      await js('Array.from(document.querySelectorAll(":popover-open button")).find(e=>e.innerText==="保留する").click()')
      await until('window.rows[0].status==="on_hold"','Menu did not hold the task')
      assert.equal(await js('!!document.querySelector("[data-gantt-todo-id=A] button[aria-label$=進行中に戻す]")'),true)
      await js('window.toast.undo()')
      await until('window.rows[0].status==="active"','Menu hold could not be undone')
      // 共有用に書き出す。個人用には担当を出さず、ガントで見えているタスクを1つの HTML にする
      await js('window.users=[];window.unmount();window.mount(null)')
      await until('!!window.chart()&&!!window.snapshot()?.unitWidth','Gantt did not load without users');await settle()
      await js('document.querySelector("[aria-label=ほかの操作]").click()')
      await js('Array.from(document.querySelectorAll(":popover-open button")).find(e=>e.textContent==="共有用に書き出す").click()')
      await until('!!document.querySelector("dialog[open] .hakobi-share")','Share panel did not open')
      assert.deepEqual(await js('Array.from(document.querySelectorAll(".hakobi-share [role=group]")).map(e=>e.getAttribute("aria-label"))'),['状態','期間','載せるもの'],'Personal mode must not offer assignees')
      assert.match(await js('document.querySelector(".hakobi-share footer").innerText'),/^タスク[0-9]+件/)
      await js('window.realObjectURL=URL.createObjectURL;URL.createObjectURL=blob=>{window.sharedFile=blob.text();return "#shared"};Array.from(document.querySelectorAll(".hakobi-share button")).find(e=>e.textContent==="保存する").click()')
      const shared=await js('window.sharedFile')
      assert.ok(shared.startsWith('<!DOCTYPE html>')&&shared.includes(await js('window.rows[0].title')),'The saved file must hold the visible tasks')
      assert.equal(shared.includes('担当'),false)
      await until('!document.querySelector(".hakobi-share")','Share panel must close after saving')
      await js('URL.createObjectURL=window.realObjectURL;void 0')
      assert.deepEqual(await js('window.unhandled'),[])
      await js('window.unmount()')
      console.log('Gantt scroll regressions passed: column resize, forced colors, real bar resize, range shifts, refresh, window resize, zoom, display units, explicit today and saved viewport')
      win.destroy();app.exit(0)
    }
    run().catch(error=>{console.error(error.stack||error);if(win&&!win.isDestroyed())win.destroy();app.exit(1)})
  `)
  const environment = { ...process.env }
  delete environment.ELECTRON_RUN_AS_NODE
  child = spawn(require('electron'), [runner], { cwd: root, env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const timeout = setTimeout(() => child.kill(), 90000)
  const result = await new Promise((resolve,reject) => { child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal})) })
  clearTimeout(timeout)
  process.stdout.write(output)
  assert.equal(result.code,0,'Gantt Electron fixture failed: '+(result.code??result.signal))
  assert.ok(output.includes('Gantt scroll regressions passed'),'Renderer exited before finishing checks')
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{
  if(child&&child.exitCode===null&&child.signalCode===null) child.kill()
  assert.equal(path.dirname(path.resolve(temporary)),parent)
  assert.ok(path.basename(temporary).startsWith('.gantt-scroll-test-'))
  fs.rmSync(temporary,{recursive:true,force:true})
})
