import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

// Real UI, Web Crypto, IndexedDB and service worker; disposable Supabase responses.
// These tests never connect to production or read a real user's notes.
async function journal(context: BrowserContext, page: Page, inspect?: (name: string) => Promise<void>) {
  const user = { id: randomUUID(), email: 'qa@example.test', aud: 'authenticated' }
  const expires = Math.floor(Date.now()/1000)+3600
  const jwt = [{alg:'HS256',typ:'JWT'},{sub:user.id,exp:expires,role:'authenticated',iat:expires-3600}]
    .map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.')+'.test-signature'
  const sessionData = {access_token:jwt, token_type:'bearer', expires_at:expires, expires_in:3600, refresh_token:'test', user}
  const state = {
    rows: [] as Record<string, unknown>[],
    legacyRows: [] as Record<string, unknown>[],
    profile: null as Record<string, unknown> | null,
    failSave: false,
    failSaveStatus: 503,
    delaySave: 0,
    saves: 0,
    passwordUpdates: 0,
    resets: 0,
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return }
    const url = new URL(req.url!, 'http://localhost')
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const payload = Buffer.concat(chunks).toString('utf8')
    const send = (body: unknown, status = 200) => {
      res.writeHead(status, {'Content-Type':'application/json'}).end(JSON.stringify(body))
    }
    let body: unknown = url.pathname.includes('/auth/') ? user : []
    if (url.pathname.endsWith('/token') || url.pathname.endsWith('/signup')) body=sessionData
    if (url.pathname.endsWith('/recover')) { state.resets++; body={} }
    if (url.pathname.endsWith('/logout')) { res.writeHead(204).end(); return }
    if (url.pathname.endsWith('/user') && req.method === 'PUT') state.passwordUpdates++
    if (url.pathname.endsWith('/daily_records')) body=state.legacyRows
    if (url.pathname.endsWith('/user_crypto_profiles')) {
      if (req.method === 'POST') state.profile = JSON.parse(payload)
      body = req.method === 'GET' ? (state.profile ? [state.profile] : []) : state.profile
    }
    if (url.pathname.endsWith('/encrypted_daily_records')) {
      if (req.method === 'POST') {
        state.saves++
        if (state.delaySave) await new Promise(resolve => setTimeout(resolve, state.delaySave))
        if (state.failSave) {
          send({message:'Simulated save failure'},state.failSaveStatus); return
        }
        const row = JSON.parse(payload)
        state.rows = state.rows.filter(r => r.id !== row.id).concat(row)
        body = {id: row.id}
      } else if (req.method === 'DELETE') {
        state.rows = state.rows.filter(row => row.id !== url.searchParams.get('id')?.slice(3))
        body = null
      } else body = state.rows
    }
    send(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test API did not start')
  context.on('close', () => { server.closeAllConnections(); server.close() })
  // WebKit does not route service-worker-owned requests through context.route.
  // Send the fixture-only API origin to a local server, retaining the real SW.
  await context.addInitScript(origin => {
    const fetch = window.fetch.bind(window)
    window.fetch = (input, init) => fetch(typeof input === 'string'
      ? input.replace('https://greenred-qa.invalid', origin) : input, init)
  }, `http://127.0.0.1:${address.port}`)
  await page.goto('/')
  await page.evaluate(async session => {
    localStorage.setItem('sb-greenred-qa-auth-token', JSON.stringify(session))
    await navigator.serviceWorker.ready
  }, sessionData)
  await page.reload()
  await expect(page.locator('.recovery-phrase li')).toHaveCount(12)
  if (inspect) await inspect('recovery-setup')
  const phrase = (await page.locator('.recovery-phrase li').allTextContents()).join(' ')
  await page.locator('.privacy-panel input').fill(phrase)
  await page.getByRole('button', {name:'I saved my Recovery Phrase'}).click()
  await expect(page.locator('[data-note=green]')).toBeEnabled()
  return {state,user,phrase,sessionData}
}
const green = (page: Page) => page.locator('[data-note=green]')
const red = (page: Page) => page.locator('[data-note=red]')
const synced = (page: Page) => expect(page.locator('.editor-status')).toHaveText('Saved')

async function seed(page: Page, userId: string, payloads: {entry_date:string;green_note:string;red_note:string}[]) {
  return page.evaluate(async ({userId,payloads}) => {
    const key = await new Promise<CryptoKey>((resolve,reject)=>{
      const req=indexedDB.open('greenred-private-records',1)
      req.onerror=()=>reject(req.error)
      req.onsuccess=()=>{
        const read=req.result.transaction('remembered-keys').objectStore('remembered-keys').get(userId)
        read.onsuccess=()=>{resolve(read.result);req.result.close()}
        read.onerror=()=>reject(read.error)
      }
    })
    const encoder=new TextEncoder()
    const encode=(bytes:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
    return Promise.all(payloads.map(async payload=>{
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(userId)},key,encoder.encode(JSON.stringify(payload)))
      return {id:crypto.randomUUID(),user_id:userId,crypto_version:1,iv:encode(iv),ciphertext:encode(encrypted)}
    }))
  }, {userId,payloads})
}

test('remembered startup never flashes sign-in or recovery forms', async ({context,page})=>{
  await journal(context,page)
  await context.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { startupForms: seen })
    new MutationObserver(() => {
      if (document.querySelector('.auth-form, .privacy-panel')) seen.push('auth-or-recovery')
    }).observe(document, {childList:true, subtree:true})
  })
  await page.reload()
  await expect(green(page)).toBeEnabled()
  expect(await page.evaluate(() => (window as unknown as {startupForms:string[]}).startupForms)).toEqual([])
})

test('device theme follows live appearance changes and respects explicit choices', async ({context,page})=>{
  await page.setViewportSize({width:390,height:844})
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme:'dark' })
  await journal(context,page)
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  const chooser=page.getByRole('combobox',{name:'Theme',exact:true})
  await expect(chooser).toHaveValue('system')
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  await page.screenshot({path:test.info().outputPath('device-theme-dark.png'),fullPage:true})
  await page.emulateMedia({colorScheme:'light'})
  await expect(page.locator('html')).toHaveAttribute('data-theme','light')
  await expect(chooser).toHaveValue('system')
  await chooser.selectOption('dark')
  await page.emulateMedia({colorScheme:'dark'})
  await page.emulateMedia({colorScheme:'light'})
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  await chooser.selectOption('light')
  await page.emulateMedia({colorScheme:'dark'})
  await expect(page.locator('html')).toHaveAttribute('data-theme','light')
  await chooser.selectOption('system')
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  expect(await page.evaluate(()=>localStorage.getItem('greenred-theme'))).toBe('system')
  await page.reload()
  await expect(green(page)).toBeEnabled()
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await expect(chooser).toHaveValue('system')
  await page.emulateMedia({colorScheme:'light'})
  await expect(page.locator('html')).toHaveAttribute('data-theme','light')
  await expect(page.getByRole('button',{name:'Forget this device',exact:true})).toHaveCSS('color','rgb(23, 35, 27)')
  await page.screenshot({path:test.info().outputPath('device-theme-light.png'),fullPage:true})
  expect(await chooser.evaluate(el=>getComputedStyle(el).transitionDuration)).toBe('0s')
})

for(const theme of ['light','dark']) test(`existing ${theme} preference overrides device theme`,async({context,page})=>{
  await page.emulateMedia({colorScheme:theme==='light'?'dark':'light'})
  await context.addInitScript(value=>localStorage.setItem('greenred-theme',value),theme)
  await journal(context,page)
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme)
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await expect(page.getByRole('combobox',{name:'Theme',exact:true})).toHaveValue(theme)
})

test('optional notes, calendar markers, failed autosave and retry', async ({context,page})=>{
  const {state}=await journal(context,page)
  await expect(page.getByRole('button',{name:'Save now',exact:true})).toHaveCount(0)
  await green(page).fill('A small win')
  await synced(page)
  await expect(page.getByRole('button',{name:'Saved',exact:true})).toHaveCount(0)
  expect(state.rows).toHaveLength(1)
  expect(JSON.stringify(state.rows)).not.toContain('A small win')
  await expect(page.locator('.calendar-day[aria-pressed=true]')).toHaveClass(/green/)
  state.failSave=true
  await red(page).fill('A difficult moment')
  await expect(page.getByRole('button',{name:'Saved',exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Try again',exact:true})).toBeVisible()
  await expect(red(page)).toHaveValue('A difficult moment')
  const attempts=state.saves
  await page.waitForTimeout(1300)
  expect(state.saves).toBe(attempts)
  state.failSave=false
  await page.getByRole('button',{name:'Try again',exact:true}).click()
  await synced(page)
  expect(state.rows).toHaveLength(1)
  await expect(page.locator('.calendar-day[aria-pressed=true]')).toHaveClass(/both/)
})

for (const theme of ['light','dark']) test(`note character counter near the limit in ${theme}`,async({context,page})=>{
  await page.setViewportSize({width:320,height:568})
  await context.addInitScript(value=>localStorage.setItem('greenred-theme',value),theme)
  await journal(context,page)
  const greenCount=page.locator('#green-note-limit')
  const redCount=page.locator('#red-note-limit')
  await expect(greenCount).toHaveText('')
  await green(page).fill('g'.repeat(1079))
  await expect(greenCount).toHaveText('')
  await green(page).fill('g'.repeat(1080))
  await expect(greenCount).toHaveText('1,080 / 1,200')
  await expect(redCount).toHaveText('')
  await red(page).fill('r'.repeat(1100))
  await expect(redCount).toHaveText('1,100 / 1,200')
  await green(page).fill('g'.repeat(1200))
  await expect(greenCount).toContainText('Limit reached · 1,200 / 1,200')
  await green(page).press('End')
  await page.keyboard.type('x')
  await expect(green(page)).toHaveValue('g'.repeat(1200))
  await synced(page)
  await page.screenshot({path:test.info().outputPath('character-limit.png'),fullPage:true})
  await page.reload()
  await expect(green(page)).toHaveValue('g'.repeat(1200))
  await expect(greenCount).toContainText('Limit reached')
  await green(page).fill('g'.repeat(1079))
  await expect(greenCount).toHaveText('')
  await expect(redCount).toHaveText('1,100 / 1,200')
})

test('discard dialog pauses autosave and keeps the original saved note', async ({context,page})=>{
  await journal(context,page)
  await green(page).fill('Original note')
  await synced(page)
  await green(page).fill('Unwanted change')
  await page.getByRole('button',{name:'Reflections',exact:true}).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.waitForTimeout(1300)
  await page.getByRole('button',{name:'Discard changes',exact:true}).click()
  await page.getByRole('button',{name:'Today',exact:true}).click()
  await expect(green(page)).toHaveValue('Original note')
  await page.reload()
  await expect(green(page)).toHaveValue('Original note')
})

test('delete and Undo restore both the editor and encrypted record', async ({context,page})=>{
  const {state}=await journal(context,page)
  await green(page).fill('Restore this win')
  await red(page).fill('Restore this difficulty')
  await synced(page)
  await page.getByRole('button',{name:'Open previous day',exact:true}).click()
  await expect(page.getByRole('button',{name:'Remove today’s record',exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'Back to today',exact:true}).click()
  await context.setOffline(true)
  await expect(page.getByRole('button',{name:'Remove today’s record',exact:true})).toBeDisabled()
  await context.setOffline(false)
  await expect(page.getByRole('button',{name:'Remove today’s record',exact:true})).toBeEnabled()
  await page.getByRole('button',{name:'Remove today’s record',exact:true}).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(state.rows).toHaveLength(1)
  await page.getByRole('button',{name:'Keep this record',exact:true}).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(green(page)).toHaveValue('Restore this win')
  await page.getByRole('button',{name:'Remove today’s record',exact:true}).click()
  await page.getByRole('button',{name:'Remove record',exact:true}).click()
  await expect.poll(()=>state.rows.length).toBe(0)
  await expect(page.locator('.today-save .record-recovery')).toContainText('Today’s record removed')
  await expect(page.locator('.undo-toast')).toHaveCount(0)
  await page.screenshot({path:test.info().outputPath('inline-recovery-desktop.png'),fullPage:true})
  for (const width of [320, 390]) {
    await page.setViewportSize({width,height:844})
    const recovery = page.locator('.record-recovery')
    const undo = recovery.getByRole('button',{name:'Undo',exact:true})
    await undo.scrollIntoViewIfNeeded()
    await expect(undo).toBeInViewport()
    expect(await recovery.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.screenshot({path:test.info().outputPath('inline-recovery-mobile.png'),fullPage:true})
  await page.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(green(page)).toHaveValue('Restore this win')
  await expect(red(page)).toHaveValue('Restore this difficulty')
  expect(state.rows).toHaveLength(1)
  await page.reload()
  await expect(green(page)).toHaveValue('Restore this win')
})

test('Undo survives a slow failed restore and lets the user retry',async({context,page})=>{
  const {state}=await journal(context,page)
  await green(page).fill('Keep this recoverable note')
  await synced(page)
  await page.getByRole('button',{name:'Remove today’s record',exact:true}).click()
  await page.getByRole('button',{name:'Remove record',exact:true}).click()
  await expect(page.getByRole('button',{name:'Undo',exact:true})).toBeVisible()
  await page.waitForTimeout(9_000)
  state.delaySave=1_500
  state.failSave=true
  state.failSaveStatus=400
  await page.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(page.locator('.record-recovery')).toContainText('Couldn’t restore. Try Undo again.')
  await expect(page.getByRole('button',{name:'Undo',exact:true})).toBeEnabled()
  expect(state.rows).toHaveLength(0)
  state.failSave=false
  state.delaySave=0
  await page.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(green(page)).toHaveValue('Keep this recoverable note')
  expect(state.rows).toHaveLength(1)
})

for (const theme of ['light', 'dark']) for (const width of [320, 1440]) {
  test(`past notes are readable and uneditable at ${width}px in ${theme}`, async ({context,page})=>{
    await page.setViewportSize({width,height:844})
    await page.emulateMedia({reducedMotion:'reduce'})
    await context.addInitScript(value=>localStorage.setItem('greenred-theme',value),theme)
    const {state,user}=await journal(context,page)
    const dates=await page.evaluate(()=>[1,2].map(offset=>{
      const date=new Date(); date.setDate(date.getDate()-offset)
      return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
    }))
    const note='A small win.\nA second line worth remembering.\n'+'w'.repeat(950)
    state.rows.push(...await seed(page,user.id,[
      {entry_date:dates[0],green_note:note,red_note:'A difficult moment.'},
      {entry_date:dates[1],green_note:'',red_note:'I needed a quiet evening.'},
    ]))
    await page.reload()
    await expect(green(page)).toBeEnabled()
    await page.getByRole('button',{name:'Open previous day',exact:true}).click()
    await expect(page.locator('.record.green .record-note')).toHaveText(note)
    await expect(page.locator('.record.red .record-note')).toHaveText('A difficult moment.')
    await expect(page.locator('.daily-record textarea')).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Save now',exact:true})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Remove today’s record',exact:true})).toHaveCount(0)
    expect(await page.locator('.record-note').evaluateAll(elements=>elements.every(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight+2))).toBe(true)
    expect(await page.locator('.calendar-day').evaluateAll(elements=>elements.every((el,index)=>{
      const box=el.getBoundingClientRect()
      const next=elements[index+1]?.getBoundingClientRect()
      return box.height>=44 && box.width>=24 && (!next || next.y!==box.y || box.right<next.x)
    }))).toBe(true)
    await page.screenshot({path:test.info().outputPath('past-notes.png'),fullPage:true})
    await page.getByRole('button',{name:'Open previous day',exact:true}).click()
    await expect(page.locator('.record.green .record-note')).toHaveText('No green note for this day.')
    await expect(page.locator('.record.red .record-note')).toHaveText('I needed a quiet evening.')
    await page.getByRole('button',{name:'Back to today',exact:true}).click()
    await expect(green(page)).toBeEnabled()
    await expect(red(page)).toBeEnabled()
    expect(state.saves).toBe(0)
  })
}

test('clearing both notes does not delete a saved record',async({context,page})=>{
  const {state}=await journal(context,page)
  await green(page).fill('Keep this saved record')
  await synced(page)
  await green(page).fill('')
  await expect(page.getByRole('button',{name:'Save now',exact:true})).toBeDisabled()
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.editor-status')).toContainText('use Remove today’s record')
  expect(state.rows).toHaveLength(1)
  await page.reload()
  await expect(green(page)).toHaveValue('')
  expect(state.rows).toHaveLength(1)
  await expect(page.getByRole('button',{name:'Remove today’s record',exact:true})).toBeEnabled()
})

test('offline draft survives closing the tab and reconnects without duplication', async ({context,page})=>{
  const {state}=await journal(context,page)
  await context.setOffline(true)
  await green(page).fill('Offline private draft')
  await expect(page.getByText('Saved on this device',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Saved',exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Save now',exact:true})).toBeDisabled()
  expect(await page.evaluate(()=>Object.values(localStorage).join(''))).not.toContain('Offline private draft')
  await page.close()
  const reopened=await context.newPage()
  await reopened.goto('/')
  await expect(green(reopened)).toHaveValue('Offline private draft')
  await context.setOffline(false)
  await synced(reopened)
  expect(state.rows).toHaveLength(1)
  await reopened.reload()
  await expect(green(reopened)).toHaveValue('Offline private draft')
  expect(state.rows).toHaveLength(1)
})

test('search across months, color filters and long-note expansion', async ({context,page})=>{
  const {state,user}=await journal(context,page)
  state.rows.push(...await seed(page,user.id,[
    {entry_date:'2025-01-15',green_note:'A long day. '.repeat(35)+'My FIRST DAY at work ended well.',red_note:''},
    {entry_date:'2025-02-02',green_note:'',red_note:'Nervous about my first day at work.'},
    {entry_date:'2025-02-03',green_note:'Solved [a+b] today. Another [A+B] worked too.',red_note:''},
  ]))
  await page.reload();await expect(green(page)).toBeEnabled()
  await page.getByRole('button',{name:'Reflections',exact:true}).click()
  await page.getByRole('searchbox').fill('first day')
  await expect(page.getByText('2 matching days across all notes',{exact:true})).toBeVisible()
  await expect(page.locator('.reflection-excerpt mark')).toHaveText(['first day','FIRST DAY'])
  await page.getByRole('button',{name:'Read full note'}).click()
  await expect(page.getByRole('button',{name:'Show less'})).toBeVisible()
  await expect(page.locator('.reflection-excerpt mark')).toHaveText(['first day','FIRST DAY'])
  await page.getByRole('searchbox').fill('[a+b]')
  await expect(page.locator('.reflection-excerpt mark')).toHaveText(['[a+b]','[A+B]'])
  await page.getByRole('searchbox').fill('first day')
  await page.getByRole('button',{name:'Green',exact:true}).click()
  await expect(page.getByText('1 matching day across all notes',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Both',exact:true}).click()
  await expect(page.getByText('0 matching days across all notes',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Clear search and filters'}).click()
  await expect(page.getByRole('heading',{name:'Read the month back.'})).toBeVisible()
  await expect(page.getByRole('searchbox')).toHaveValue('')
})

test('Reflections preserves month, search, filter, expanded notes and reading position', async ({context,page})=>{
  await page.setViewportSize({width:390,height:844})
  const {state,user}=await journal(context,page)
  state.rows.push(...await seed(page,user.id,Array.from({length:28},(_,index)=>({
    entry_date:`2025-01-${String(index+1).padStart(2,'0')}`,
    green_note:'Remember this moment. '.repeat(20),red_note:'',
  }))))
  await page.reload();await expect(green(page)).toBeEnabled()
  await page.getByRole('button',{name:'Reflections',exact:true}).click()
  await page.getByLabel('Reflection year').selectOption('2025')
  await page.getByLabel('Reflection month').selectOption('1')
  await expect(page.getByRole('region',{name:'January 2025 recap'})).toBeVisible()
  await page.getByRole('button',{name:'Previous month',exact:true}).click()
  await expect(page.getByLabel('Reflection month')).toHaveValue('12')
  await expect(page.getByLabel('Reflection year')).toHaveValue('2024')
  await page.getByRole('searchbox').fill('moment')
  await page.getByRole('button',{name:'Green',exact:true}).click()
  await page.getByRole('button',{name:'Read full note'}).first().click()
  await page.evaluate(()=>window.scrollTo(0,900))
  const position=await page.evaluate(()=>scrollY)
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await page.getByRole('button',{name:'Reflections',exact:true}).click()
  await expect(page.getByRole('searchbox')).toHaveValue('moment')
  await expect(page.getByRole('button',{name:'Green',exact:true})).toHaveAttribute('aria-pressed','true')
  await expect(page.getByRole('button',{name:'Show less'})).toBeAttached()
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(position)
  await page.getByRole('button',{name:'Clear search and filters'}).click()
  await expect(page.getByLabel('Reflection month')).toHaveValue('12')
  await expect(page.getByLabel('Reflection year')).toHaveValue('2024')
})

test('settings: password validation, export, theme, modal keyboard and remembered key', async ({context,page})=>{
  const {state}=await journal(context,page)
  await green(page).fill('A comma, and "quoted" text\nAnother line')
  await synced(page)
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption('dark')
  await page.getByRole('button',{name:'Change password',exact:true}).click()
  await page.getByLabel('New password',{exact:true}).fill('A long test password')
  await page.getByLabel('Confirm new password',{exact:true}).fill('A different long password')
  await page.getByRole('button',{name:'Update password',exact:true}).click()
  await expect(page.getByText('The passwords do not match.',{exact:true})).toBeVisible()
  expect(state.passwordUpdates).toBe(0)
  await page.getByLabel('Confirm new password',{exact:true}).fill('A long test password')
  await page.getByRole('button',{name:'Update password',exact:true}).click()
  await expect.poll(()=>state.passwordUpdates).toBe(1)
  for (const format of ['CSV','JSON']) {
    const download=page.waitForEvent('download')
    await page.getByRole('button',{name:`Download ${format}`,exact:true}).click()
    const file=await download
    expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${format.toLowerCase()}$`))
    const stream=await file.createReadStream()
    const chunks=[];for await(const chunk of stream!) chunks.push(chunk)
    const body=Buffer.concat(chunks).toString('utf8')
    if(format==='JSON') expect(JSON.parse(body).records[0].green).toContain('quoted')
    else expect(body).toContain('""quoted""')
  }
  await page.getByRole('button',{name:'Sign out',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeFocused()
  await page.reload()
  await expect(green(page)).toHaveValue('A comma, and "quoted" text\nAnother line')
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
})

for(const width of [320,375,390,430,768,1024,1440]) {
  test(`responsive auth, recovery and app pages at ${width}px`, async ({context,page})=>{
    await page.setViewportSize({width,height:844})
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.goto('/')
    const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible()
    await noOverflow()
    await page.screenshot({path:test.info().outputPath('auth.png'),fullPage:true})
    await page.getByRole('button',{name:'Create an account',exact:true}).click()
    await expect(page.getByRole('button',{name:'Create account',exact:true})).toBeVisible();await noOverflow()
    await page.getByRole('button',{name:'Back to sign in',exact:true}).click()
    await page.getByRole('button',{name:'Forgot password?',exact:true}).click()
    await expect(page.getByRole('button',{name:'Send reset link',exact:true})).toBeVisible();await noOverflow()
    await journal(context,page);await noOverflow()
    if(width<=430) expect(await green(page).evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16)
    for(const [name,title] of [['Reflections','Read the month back.'],['Settings','Settings'],['Today','How did the day hold you?']]) {
      await page.getByRole('button',{name,exact:true}).click()
      await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();await noOverflow()
      await page.screenshot({path:test.info().outputPath(`${name.toLowerCase()}.png`),fullPage:true})
    }
  })
}

test.describe('mobile and responsive control audit',()=>{
test.use({hasTouch:true})
for (const [width,height] of [[320,568],[360,640],[375,667],[390,844],[412,915],[430,932],[390,360],[667,375],[844,390],[768,1024],[1440,844]]) for (const theme of ['light','dark']) {
  test(`control spacing audit at ${width}x${height} in ${theme}`, async ({context,page})=>{
    test.setTimeout(60_000)
    await page.setViewportSize({width,height})
    await page.emulateMedia({reducedMotion:'reduce'})
    await context.addInitScript(value=>localStorage.setItem('greenred-theme',value),theme)
    const inspect=async(name:string)=>{
      const problems=await page.evaluate(()=>Array.from(document.querySelectorAll<HTMLElement>('button,input,textarea,select,summary')).flatMap(el=>{
        if (!el.getClientRects().length || getComputedStyle(el).visibility==='hidden') return []
        const box=el.getBoundingClientRect()
        const label=el.getAttribute('aria-label') || el.textContent?.trim().slice(0,60) || el.tagName
        const issues=[]
        if (box.x < -1 || box.right > innerWidth+1) issues.push(`${label}: outside viewport`)
        if (el.tagName==='BUTTON' && el.scrollWidth>el.clientWidth+2) issues.push(`${label}: clipped content`)
        if (['INPUT','TEXTAREA','SELECT'].includes(el.tagName) && parseFloat(getComputedStyle(el).fontSize)<16) issues.push(`${label}: small touch-input text`)
        return issues
      }))
      expect(problems, name).toEqual([])
      const dialogBox=await page.evaluate(()=>{
        const dialog=document.querySelector('[role="dialog"]')
        if (!dialog) return null
        const box=dialog.getBoundingClientRect()
        return {y:box.y,height:box.height}
      })
      if (dialogBox) {
        expect(dialogBox.y).toBeGreaterThanOrEqual(0)
        expect(dialogBox.y+dialogBox.height).toBeLessThanOrEqual(height)
      }
      await page.screenshot({path:test.info().outputPath(`${name}.png`),fullPage:true})
    }
    await page.goto('/')
    await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible()
    await inspect('sign-in')
    await page.getByRole('button',{name:'Create an account',exact:true}).click()
    await expect(page.getByRole('button',{name:'Create account',exact:true})).toBeVisible()
    await inspect('sign-up')
    await page.getByRole('button',{name:'Back to sign in',exact:true}).click()
    await page.getByRole('button',{name:'Forgot password?',exact:true}).click()
    await expect(page.getByRole('button',{name:'Send reset link',exact:true})).toBeVisible()
    await inspect('reset-request')
    const {phrase,sessionData,state}=await journal(context,page,inspect)
    await green(page).fill('A small win worth remembering.')
    await red(page).fill('A difficult moment worth naming.')
    await synced(page)
    await inspect('today')
    await page.getByRole('button',{name:'Remove today’s record',exact:true}).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await inspect('remove-record-dialog')
    await page.getByRole('button',{name:'Remove record',exact:true}).click()
    await expect(page.getByRole('button',{name:'Undo',exact:true})).toBeVisible()
    await inspect('undo-toast')
    await page.getByRole('button',{name:'Undo',exact:true}).click()
    await expect(green(page)).toHaveValue('A small win worth remembering.')
    await context.setOffline(true)
    await expect(page.getByRole('button',{name:'Remove today’s record',exact:true})).toBeDisabled()
    await green(page).fill('An unfinished change')
    await page.getByRole('button',{name:'Reflections',exact:true}).tap()
    await expect(page.getByRole('dialog')).toBeVisible()
    await inspect('unsaved-changes-dialog')
    await page.getByRole('button',{name:'Discard changes',exact:true}).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await context.setOffline(false)
    await inspect('reflections')
    await page.getByRole('searchbox').fill('moment')
    await inspect('search-results')
    await page.getByRole('button',{name:'Settings',exact:true}).click()
    await inspect('settings')
    await page.getByRole('button',{name:'Change password',exact:true}).click()
    await expect(page.getByLabel('New password',{exact:true})).toBeVisible()
    await inspect('password-form')
    await page.getByRole('button',{name:'Cancel',exact:true}).click()
    await page.getByRole('button',{name:'Sign out',exact:true}).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await inspect('sign-out-dialog')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await page.getByRole('button',{name:'Forget this device',exact:true}).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await inspect('forget-device-dialog')
    await page.getByRole('dialog').getByRole('button',{name:'Forget this device',exact:true}).click()
    await expect(page.locator('.privacy-panel textarea')).toBeVisible()
    await inspect('unlock-recovery')
    await page.locator('.privacy-panel textarea').fill('wrong phrase')
    await page.getByRole('button',{name:'Unlock notes',exact:true}).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await inspect('unlock-error')
    await page.locator('.privacy-panel textarea').fill(phrase)
    await page.getByRole('button',{name:'Unlock notes',exact:true}).click()
    await expect(page.getByRole('button',{name:'Today',exact:true})).toBeVisible()
    const hash=new URLSearchParams({access_token:sessionData.access_token,refresh_token:sessionData.refresh_token,
      token_type:sessionData.token_type,expires_in:String(sessionData.expires_in),type:'recovery'})
    await page.goto('about:blank')
    await page.goto('/#'+hash)
    await expect(page.getByRole('heading',{name:'Update password',exact:true})).toBeVisible()
    await inspect('reset-password-form')
    state.legacyRows.push({entry_date:'2025-01-01',green_note:'Earlier note',red_note:''})
    await page.getByLabel('New password',{exact:true}).fill('A replacement test password')
    await page.getByLabel('Confirm password',{exact:true}).fill('A replacement test password')
    await page.getByRole('button',{name:'Update password',exact:true}).click()
    await expect(page.getByRole('heading',{name:'Protect your earlier notes.'})).toBeVisible()
    await inspect('legacy-migration')
  })
}
})

test('typing while a save is in flight keeps the newest text',async({context,page})=>{
  const {state}=await journal(context,page)
  state.delaySave=1000
  await green(page).fill('First version')
  await page.getByRole('button',{name:'Save now',exact:true}).click()
  await expect(page.locator('.editor-status')).toHaveText('Saving…')
  await expect(page.getByRole('button',{name:'Saving…',exact:true})).toBeDisabled()
  await green(page).fill('Newer version typed while saving')
  await synced(page)
  await expect(green(page)).toHaveValue('Newer version typed while saving')
  expect(state.rows).toHaveLength(1)
  await page.reload()
  await expect(green(page)).toHaveValue('Newer version typed while saving')
})

test('forgetting this device requires the correct phrase and remembers it after unlocking',async({context,page})=>{
  const {phrase}=await journal(context,page)
  await green(page).fill('Encrypted note to recover')
  await synced(page)
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await page.getByRole('button',{name:'Forget this device',exact:true}).click()
  await page.getByRole('dialog').getByRole('button',{name:'Forget this device',exact:true}).click()
  await page.locator('.privacy-panel textarea').fill('wrong recovery phrase')
  await page.getByRole('button',{name:'Unlock notes',exact:true}).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(green(page)).not.toBeVisible()
  await page.locator('.privacy-panel textarea').fill(phrase)
  await page.getByRole('button',{name:'Unlock notes',exact:true}).click()
  await page.getByRole('button',{name:'Today',exact:true}).click()
  await expect(green(page)).toHaveValue('Encrypted note to recover')
  await page.reload()
  await expect(green(page)).toHaveValue('Encrypted note to recover')
})

test('two tabs do not create duplicate records for the same day', async({context,page})=>{
  const {state}=await journal(context,page)
  const second=await context.newPage();await second.goto('/')
  await expect(green(second)).toBeDisabled()
  await expect(second.getByText('Your journal is open in another tab. Close that tab to write here.',{exact:true})).toBeVisible()
  await green(page).fill('First tab note');await synced(page)
  await page.close()
  await expect(green(second)).toBeEnabled()
  await expect(green(second)).toHaveValue('First tab note')
  await green(second).fill('Second tab note');await synced(second)
  expect(state.rows).toHaveLength(1)
})

test('sign out, request a reset link, and sign back in with a remembered key',async({context,page})=>{
  const {state,user}=await journal(context,page)
  await green(page).fill('Remember this after sign-in');await synced(page)
  await page.getByRole('button',{name:'Settings',exact:true}).click()
  await page.getByRole('button',{name:'Sign out',exact:true}).click()
  await page.getByRole('dialog').getByRole('button',{name:'Sign out',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Welcome back',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Forgot password?',exact:true}).click()
  await page.getByRole('textbox',{name:'Email',exact:true}).fill(user.email)
  await page.getByRole('button',{name:'Send reset link',exact:true}).click()
  await expect(page.getByRole('status')).toContainText('password-reset link is on its way')
  expect(state.resets).toBe(1)
  await page.getByRole('button',{name:'Back to sign in',exact:true}).click()
  await page.getByLabel('Password',{exact:true}).fill('A long test password')
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await page.getByRole('button',{name:'Today',exact:true}).click()
  await expect(green(page)).toHaveValue('Remember this after sign-in')
})

test('password-reset callback opens the reset form and retains the remembered key',async({context,page})=>{
  const {sessionData}=await journal(context,page)
  await green(page).fill('Keep this through password reset');await synced(page)
  const hash=new URLSearchParams({access_token:sessionData.access_token, refresh_token:sessionData.refresh_token,
    token_type:sessionData.token_type, expires_in:String(sessionData.expires_in), type:'recovery'})
  await page.goto('about:blank')
  await page.goto('/#'+hash)
  await expect(page.getByRole('heading',{name:'Update password',exact:true})).toBeVisible()
  await page.getByLabel('New password',{exact:true}).fill('A replacement test password')
  await page.getByLabel('Confirm password',{exact:true}).fill('A replacement test password')
  await page.getByRole('button',{name:'Update password',exact:true}).click()
  await expect(green(page)).toHaveValue('Keep this through password reset')
})
