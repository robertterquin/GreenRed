import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, LogOut, NotebookPen, Save, Settings2 } from 'lucide-react'
import { isSupabaseConfigured, supabase, supabaseConfigurationMessage } from './lib/supabase'
import './index.css'
import './shell.css'

type View = 'today' | 'calendar' | 'reflections' | 'settings'
type Day = { green: string; red: string }
type Records = Record<string, Day>
type Message = { tone: 'error' | 'success'; text: string } | null

const emptyDay: Day = { green: '', red: '' }

const isoToday = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const mark = (day?: Day) => day?.green && day?.red ? 'both' : day?.green ? 'green' : day?.red ? 'red' : 'open'
const label = (date: string) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${date}T12:00:00`))

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [checkingSession, setCheckingSession] = useState(isSupabaseConfigured)
  const [sessionError, setSessionError] = useState<Message>(null)
  const [recoveringPassword, setRecoveringPassword] = useState(false)
  const [view, setView] = useState<View>('today')
  const [selected, setSelected] = useState(isoToday)
  const [records, setRecords] = useState<Records>({})
  const [draft, setDraft] = useState<Day>(emptyDay)
  const [status, setStatus] = useState<Message>(null)
  const [loadingRecords, setLoadingRecords] = useState(false)
  const [saving, setSaving] = useState(false)
  const savedDay = records[selected] ?? emptyDay
  const isDirty = draft.green !== savedDay.green || draft.red !== savedDay.red

  useEffect(() => {
    const client = supabase
    if (!client) return

    void client.auth.getSession()
      .then(({ data, error }) => {
        if (error) {
          setSessionError({ tone: 'error', text: 'We could not restore your session. Please sign in again.' })
          return
        }
        setSession(data.session)
      })
      .catch(() => setSessionError({ tone: 'error', text: 'We could not reach GreenRed. Check your connection and try again.' }))
      .finally(() => setCheckingSession(false))

    const { data: listener } = client.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession)
      setSessionError(null)
      if (event === 'PASSWORD_RECOVERY') setRecoveringPassword(true)
    })

    return () => listener.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    const client = supabase
    if (!session || !client) return
    let active = true

    const loadRecords = async () => {
      setLoadingRecords(true)
      const { data, error } = await client
        .from('daily_records')
        .select('entry_date, green_note, red_note')
        .eq('user_id', session.user.id)
        .order('entry_date', { ascending: false })

      if (!active) return
      if (error) {
        setStatus({ tone: 'error', text: 'Your records could not be loaded. Refresh and try again.' })
        setLoadingRecords(false)
        return
      }

      const loaded = Object.fromEntries((data ?? []).map((record) => [record.entry_date, { green: record.green_note, red: record.red_note }]))
      setRecords(loaded)
      setDraft(loaded[selected] ?? emptyDay)
      setLoadingRecords(false)
    }

    void Promise.resolve().then(loadRecords)
    return () => { active = false }
  }, [selected, session])

  useEffect(() => {
    if (!isDirty) return
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [isDirty])

  const selectDate = (date: string) => {
    if (date === selected) return
    if (isDirty && !window.confirm('You have unsaved changes. Discard them and open another day?')) return
    setSelected(date)
    setDraft(records[date] ?? emptyDay)
    setStatus(null)
  }

  const requestView = (nextView: View) => {
    if (nextView === view) return
    if (view === 'today' && isDirty) {
      const shouldDiscard = window.confirm('You have unsaved changes. Discard them and leave this day?')
      if (!shouldDiscard) return
      setDraft(savedDay)
      setStatus(null)
    }
    setView(nextView)
  }

  const updateDraft = (nextDraft: Day) => {
    setDraft(nextDraft)
    setStatus(null)
  }

  const save = async () => {
    const client = supabase
    if (!client || !session) return

    setSaving(true)
    setStatus(null)
    const green = draft.green.trim()
    const red = draft.red.trim()
    const existing = Boolean(records[selected])

    try {
      if (green || red) {
        const { data, error } = await client.from('daily_records').upsert({
          user_id: session.user.id,
          entry_date: selected,
          green_note: green,
          red_note: red,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id,entry_date' }).select('entry_date, green_note, red_note').single()

        if (error || !data) throw error ?? new Error('No record was returned.')
        setRecords((current) => ({ ...current, [data.entry_date]: { green: data.green_note, red: data.red_note } }))
        setDraft({ green: data.green_note, red: data.red_note })
        setStatus({ tone: 'success', text: 'Saved to your private record.' })
      } else if (existing) {
        const { error } = await client.from('daily_records').delete().eq('user_id', session.user.id).eq('entry_date', selected)
        if (error) throw error
        setRecords((current) => {
          const next = { ...current }
          delete next[selected]
          return next
        })
        setStatus({ tone: 'success', text: 'Blank record removed.' })
      } else {
        setStatus({ tone: 'success', text: 'Nothing to save yet.' })
      }
    } catch {
      setStatus({ tone: 'error', text: 'This record could not be saved. Check your connection and try again.' })
    } finally {
      setSaving(false)
    }
  }

  if (!isSupabaseConfigured) return <SetupRequired />
  if (checkingSession) return <OpeningRecord />
  if (!session) return <Auth initialMessage={sessionError} />
  if (recoveringPassword) return <UpdatePassword complete={() => setRecoveringPassword(false)} />

  const stats = Object.values(records).reduce((result, day) => ({
    green: result.green + Number(Boolean(day.green)),
    red: result.red + Number(Boolean(day.red)),
    both: result.both + Number(Boolean(day.green && day.red)),
  }), { green: 0, red: 0, both: 0 })
  const nav: [View, string, typeof CheckCircle2][] = [
    ['today', 'Today', CheckCircle2],
    ['calendar', 'Calendar', CalendarDays],
    ['reflections', 'Reflections', NotebookPen],
    ['settings', 'Settings', Settings2],
  ]

  return <div className="app"><aside><Brand /><nav>{nav.map(([id, name, Icon]) => <button type="button" className={view === id ? 'active' : ''} onClick={() => requestView(id)} key={id}><Icon size={16} />{name}</button>)}</nav><small><b>REC / GR / {selected.slice(0, 4)}</b>Private record<br />Two-ink daily log</small></aside><main><div className="meta">PRIVATE RECORD <i>/ GREEN PLATE</i> <em>/ RED PLATE</em></div>{view === 'today' && <Today selected={selected} draft={draft} setDraft={updateDraft} save={save} saving={saving} loading={loadingRecords} status={status} isDirty={isDirty} records={records} stats={stats} />}{view === 'calendar' && <Calendar selected={selected} setSelected={selectDate} records={records} open={() => requestView('today')} stats={stats} />}{view === 'reflections' && <Reflections selected={selected} records={records} open={(date) => { selectDate(date); requestView('today') }} />}{view === 'settings' && <Settings email={session.user.email ?? ''} logout={() => clientSignOut()} />}</main></div>

  async function clientSignOut() {
    const { error } = await supabase!.auth.signOut()
    if (error) setStatus({ tone: 'error', text: 'We could not sign you out. Please try again.' })
  }
}

function SetupRequired() { return <main className="auth"><section><Brand /><h1>One private record.</h1><p>GreenRed is ready for its secure data connection.</p></section><section className="setup"><h2>Connect Supabase</h2><p>{supabaseConfigurationMessage || 'Add the project URL and publishable key to web/.env.local, then restart the app.'}</p><p>Use <code>.env.example</code> as the safe template. The service-role key never belongs here.</p></section></main> }
function OpeningRecord() { return <main className="auth"><section><Brand /><h1>Opening your record.</h1><p>Checking your private session.</p></section></main> }

function Auth({ initialMessage }: { initialMessage: Message }) {
  const [mode, setMode] = useState<'sign-in' | 'sign-up' | 'reset'>('sign-in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState<Message>(initialMessage)
  const [submitting, setSubmitting] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const client = supabase
    if (!client) return
    setSubmitting(true)
    setMessage(null)
    try {
      if (mode === 'reset') {
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin })
        if (error) throw error
        setMessage({ tone: 'success', text: 'If an account uses this email, a password-reset link is on its way.' })
      } else {
        const result = mode === 'sign-in'
          ? await client.auth.signInWithPassword({ email, password })
          : await client.auth.signUp({ email, password })
        if (result.error) throw result.error
        setMessage({ tone: 'success', text: mode === 'sign-up' && !result.data.session ? 'Check your email to confirm your account, then sign in.' : 'Signed in. Opening your record.' })
      }
    } catch {
      setMessage({ tone: 'error', text: mode === 'reset' ? 'We could not send a reset link. Check the email and try again.' : mode === 'sign-in' ? 'We could not sign you in. Check your email and password.' : 'We could not create that account. Try a different email or password.' })
    } finally { setSubmitting(false) }
  }

  const title = mode === 'sign-in' ? 'Welcome back' : mode === 'sign-up' ? 'Start a private record' : 'Reset your password'
  return <main className="auth"><section><Brand /><h1>Your month is still here.</h1><p>There is no streak to recover. Just return when you want to.</p></section><form onSubmit={submit}><p className="eyebrow">PRIVATE / {mode === 'sign-in' ? 'RETURN' : mode === 'sign-up' ? 'START' : 'RESET'}</p><h2>{title}</h2><label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>{mode !== 'reset' && <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} minLength={6} required /></label>}{message && <p className={`status-message ${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}<button className="primary" disabled={submitting}>{submitting ? 'Working…' : mode === 'sign-in' ? 'Sign in' : mode === 'sign-up' ? 'Create account' : 'Send reset link'}</button>{mode === 'sign-in' && <button className="text-button" type="button" onClick={() => { setMode('reset'); setMessage(null) }}>Forgot password?</button>}<button className="text-button" type="button" onClick={() => { setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in'); setMessage(null) }}>{mode === 'sign-in' ? 'Need an account? Sign up' : 'Back to sign in'}</button></form></main>
}

function UpdatePassword({ complete }: { complete: () => void }) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState<Message>(null)
  const [submitting, setSubmitting] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (password !== confirmation) { setMessage({ tone: 'error', text: 'The passwords do not match.' }); return }
    setSubmitting(true); setMessage(null)
    const { error } = await supabase!.auth.updateUser({ password })
    setSubmitting(false)
    if (error) { setMessage({ tone: 'error', text: 'We could not update your password. Request a new link and try again.' }); return }
    setMessage({ tone: 'success', text: 'Password updated. Your account is secure.' })
    complete()
  }
  return <main className="auth"><section><Brand /><h1>Choose a new password.</h1><p>Use at least six characters and keep it private.</p></section><form onSubmit={submit}><p className="eyebrow">PRIVATE / PASSWORD</p><h2>Update password</h2><label>New password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={6} required /></label><label>Confirm password<input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={6} required /></label>{message && <p className={`status-message ${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}<button className="primary" disabled={submitting}>{submitting ? 'Updating…' : 'Update password'}</button></form></main>
}

function Brand() { return <div className="brand"><span />greenred</div> }

function Today({ selected, draft, setDraft, save, saving, loading, status, isDirty, records, stats }: { selected: string; draft: Day; setDraft: (value: Day) => void; save: () => void; saving: boolean; loading: boolean; status: Message; isDirty: boolean; records: Records; stats: { green: number; red: number; both: number } }) { const message = status?.text ?? (loading ? 'Loading your private record…' : isDirty ? 'Unsaved changes' : records[selected] ? 'Saved private record' : 'This day is open'); return <><header><div><h1>{label(selected)}</h1><p>One small record for each ink is enough.</p></div><small className={`status-message ${status?.tone ?? ''}`} aria-live="polite">{message}</small></header><div className="split"><section><article className="record green"><label><b>GREEN / MOVED FORWARD</b><textarea value={draft.green} onChange={(event) => setDraft({ ...draft, green: event.target.value })} placeholder="Something moved, worked, or felt good." maxLength={1200} disabled={loading || saving} /></label></article><article className="record red"><label><b>RED / NEEDED CARE</b><textarea value={draft.red} onChange={(event) => setDraft({ ...draft, red: event.target.value })} placeholder="Something felt hard or needs care." maxLength={1200} disabled={loading || saving} /></label></article><button className="primary" onClick={() => void save()} disabled={saving || loading || !isDirty}><Save size={16} />{saving ? 'Saving…' : loading ? 'Loading…' : 'Save today’s record'}</button></section><Summary selected={selected} records={records} stats={stats} /></div></> }

function Summary({ selected, records, stats }: { selected: string; records: Records; stats: { green: number; red: number; both: number } }) { const [year, month] = selected.split('-').map(Number); const days = new Date(year, month, 0).getDate(); return <section className="summary"><h2>{new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(year, month - 1))} / proof sheet</h2><div className="minical">{Array.from({ length: days }, (_, index) => <span className={mark(records[`${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`])} key={index}>{index + 1}</span>)}</div><p><b>Registration note</b>{stats.both} overprints this month. A day can hold both inks.</p></section> }
function Calendar({ selected, setSelected, records, open }: { selected: string; setSelected: (date: string) => void; records: Records; open: () => void; stats: { green: number; red: number; both: number } }) {
  const [cursor, setCursor] = useState(() => new Date(`${selected.slice(0, 7)}-01T12:00:00`))
  const year = cursor.getFullYear()
  const month = cursor.getMonth() + 1
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`
  const days = new Date(year, month, 0).getDate()
  const offset = (new Date(year, month - 1, 1).getDay() + 6) % 7
  const day = records[selected] ?? emptyDay
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(cursor)
  const monthStats = Object.entries(records).filter(([date]) => date.startsWith(monthPrefix)).reduce((result, [, entry]) => ({
    green: result.green + Number(Boolean(entry.green)),
    red: result.red + Number(Boolean(entry.red)),
    both: result.both + Number(Boolean(entry.green && entry.red)),
  }), { green: 0, red: 0, both: 0 })

  const moveMonth = (offsetBy: number) => {
    const next = new Date(year, month - 1 + offsetBy, 1)
    const dayOfMonth = Math.min(Number(selected.slice(-2)), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate())
    setCursor(next)
    setSelected(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`)
  }

  const jumpToToday = () => {
    const today = isoToday()
    setCursor(new Date(`${today.slice(0, 7)}-01T12:00:00`))
    setSelected(today)
  }

  return <><header className="calendar-header"><div><div className="calendar-title"><button className="icon-control" type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}><ChevronLeft size={18} /></button><h1>{monthName}</h1><button className="icon-control" type="button" aria-label="Next month" onClick={() => moveMonth(1)}><ChevronRight size={18} /></button></div><p>{monthStats.green} green · {monthStats.red} red · {monthStats.both} overprints</p></div><button className="quiet-button" type="button" onClick={jumpToToday}>Today</button></header><div className="split"><section><div className="calendar-legend" aria-label="Calendar legend"><span className="green">Green</span><span className="red">Red</span><span className="both">Both</span><span className="open">Open</span></div><div className="week">Mon Tue Wed Thu Fri Sat Sun</div><div className="calendar">{Array.from({ length: offset }, (_, index) => <i key={`blank-${index}`} />)}{Array.from({ length: days }, (_, index) => { const date = `${monthPrefix}-${String(index + 1).padStart(2, '0')}`; const state = mark(records[date]); return <button type="button" className={`${state} ${selected === date ? 'selected' : ''}`} key={date} onClick={() => setSelected(date)} aria-label={`${label(date)}: ${state === 'both' ? 'green and red' : state === 'open' ? 'open' : state} record`}>{index + 1}</button> })}</div></section><section className="sheet day-preview"><small>{label(selected)}</small><h2>{mark(day) === 'both' ? 'Both registered.' : mark(day) === 'open' ? 'This day is open.' : 'One ink registered.'}</h2>{day.green && <p><b>GREEN</b>{day.green}</p>}{day.red && <p><b>RED</b>{day.red}</p>}{mark(day) === 'open' && <p className="preview-empty">No note yet. A small honest entry is enough.</p>}<button type="button" onClick={open}>{mark(day) === 'open' ? 'Write this day’s record' : 'Open day record'}</button></section></div></> }
function Reflections({ selected, records, open }: { selected: string; records: Records; open: (date: string) => void }) {
  const [cursor, setCursor] = useState(() => new Date(`${selected.slice(0, 7)}-01T12:00:00`))
  const year = cursor.getFullYear()
  const month = cursor.getMonth() + 1
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`
  const days = new Date(year, month, 0).getDate()
  const offset = (new Date(year, month - 1, 1).getDay() + 6) % 7
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(cursor)
  const entries = Object.entries(records).filter(([date]) => date.startsWith(monthPrefix))
  const counts = entries.reduce((result, [, entry]) => ({
    green: result.green + Number(Boolean(entry.green)),
    red: result.red + Number(Boolean(entry.red)),
    both: result.both + Number(Boolean(entry.green && entry.red)),
  }), { green: 0, red: 0, both: 0 })
  const recordCount = entries.length
  const reading = recordCount === 0
    ? { title: 'This month is still open.', body: 'No days are recorded here yet. You can begin with one honest note whenever you want.' }
    : counts.both > 0
      ? { title: `${counts.both} ${counts.both === 1 ? 'day held' : 'days held'} both inks.`, body: `${recordCount} ${recordCount === 1 ? 'day is' : 'days are'} recorded: ${counts.green} green and ${counts.red} red entries.` }
      : counts.green > 0 && counts.red > 0
        ? { title: 'This month holds both colours.', body: `${recordCount} ${recordCount === 1 ? 'day is' : 'days are'} recorded: ${counts.green} green and ${counts.red} red entries.` }
        : counts.green > 0
          ? { title: 'Only green entries are recorded here so far.', body: `${recordCount} ${recordCount === 1 ? 'day is' : 'days are'} recorded. Red remains available whenever it is useful.` }
          : { title: 'Only red entries are recorded here so far.', body: `${recordCount} ${recordCount === 1 ? 'day is' : 'days are'} recorded. Green remains available whenever it is useful.` }

  const moveMonth = (offsetBy: number) => setCursor(new Date(year, month - 1 + offsetBy, 1))
  const jumpToToday = () => {
    const today = isoToday()
    setCursor(new Date(`${today.slice(0, 7)}-01T12:00:00`))
  }

  return <><header className="calendar-header"><div><div className="calendar-title"><button className="icon-control" type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}><ChevronLeft size={18} /></button><h1>{monthName}</h1><button className="icon-control" type="button" aria-label="Next month" onClick={() => moveMonth(1)}><ChevronRight size={18} /></button></div><p>{recordCount ? `${recordCount} ${recordCount === 1 ? 'record' : 'records'} this month` : 'No records this month'}</p></div><button className="quiet-button" type="button" onClick={jumpToToday}>Today</button></header><div className="split reflections"><section><h2>The month, day by day.</h2><p>Select a day to open its private record.</p><div className="calendar-legend" aria-label="Reflection legend"><span className="green">Green</span><span className="red">Red</span><span className="both">Both</span><span className="open">Open</span></div><div className="reflection-week">Mon Tue Wed Thu Fri Sat Sun</div><div className="reflection-timeline">{Array.from({ length: offset }, (_, index) => <i key={`blank-${index}`} />)}{Array.from({ length: days }, (_, index) => { const date = `${monthPrefix}-${String(index + 1).padStart(2, '0')}`; const state = mark(records[date]); return <button className={`${state} ${date === selected ? 'selected' : ''}`} type="button" key={date} onClick={() => open(date)} aria-label={`${label(date)}: ${state === 'both' ? 'green and red' : state === 'open' ? 'open' : state} record`}>{index + 1}</button> })}</div></section><section className="reading"><h2>{reading.title}</h2><p>{reading.body}</p></section></div></> }
function Settings({ email, logout }: { email: string; logout: () => void }) {
  const [message, setMessage] = useState<Message>(null)
  const [sending, setSending] = useState(false)
  const requestPasswordReset = async () => {
    setSending(true)
    const { error } = await supabase!.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin })
    setSending(false)
    setMessage(error ? { tone: 'error', text: 'We could not send a reset link. Try again shortly.' } : { tone: 'success', text: 'A password-reset link was sent to your email.' })
  }
  return <><header><div><h1>Keep the record yours.</h1><p>{email}</p></div></header><section className="settings"><h2>Account and privacy</h2><p>Your notes and month remain visible only to your signed-in account.</p><div><b>Private by default</b><small>Row-level security keeps your day records scoped to you.</small></div><div><b>One record per day</b><small>A day can hold one green note and one red note.</small></div><div><b>Password</b><small>Request a secure link to choose a new password.</small><button className="text-button settings-action" type="button" onClick={() => void requestPasswordReset()} disabled={sending}>{sending ? 'Sending link…' : 'Send password-reset link'}</button>{message && <p className={`status-message ${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}</div><button className="danger" type="button" onClick={logout}><LogOut size={15} />Sign out of GreenRed</button></section></> }
