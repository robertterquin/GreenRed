import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { CalendarDays, CheckCircle2, LogOut, NotebookPen, Save, Settings2 } from 'lucide-react'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import './index.css'
import './shell.css'

type View = 'today' | 'calendar' | 'reflections' | 'settings'
type Day = { green: string; red: string }
type Records = Record<string, Day>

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
  const [view, setView] = useState<View>('today')
  const [selected, setSelected] = useState(isoToday)
  const [records, setRecords] = useState<Records>({})
  const [draft, setDraft] = useState<Day>(emptyDay)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const client = supabase
    if (!client) return
    void client.auth.getSession().then(({ data }) => { setSession(data.session); setCheckingSession(false) })
    const { data: listener } = client.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession))
    return () => listener.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    const client = supabase
    if (!session || !client) return
    const loadRecords = async () => {
      const { data, error } = await client
        .from('daily_records')
        .select('entry_date, green_note, red_note')
        .eq('user_id', session.user.id)
        .order('entry_date', { ascending: false })
      if (error) { setStatus(`Could not load your record: ${error.message}`); return }
      const loaded = Object.fromEntries((data ?? []).map((record) => [record.entry_date, { green: record.green_note, red: record.red_note }]))
      setRecords(loaded)
      setDraft(loaded[selected] ?? emptyDay)
    }
    void loadRecords()
  }, [session, selected])

  const selectDate = (date: string) => {
    setSelected(date)
    setDraft(records[date] ?? emptyDay)
    setStatus('')
  }

  const save = async () => {
    if (!supabase || !session) return
    setSaving(true)
    setStatus('')
    const green = draft.green.trim()
    const red = draft.red.trim()
    const existing = Boolean(records[selected])
    const result = green || red
      ? await supabase.from('daily_records').upsert({
          user_id: session.user.id,
          entry_date: selected,
          green_note: green,
          red_note: red,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_id,entry_date' }).select('entry_date, green_note, red_note').single()
      : existing
        ? await supabase.from('daily_records').delete().eq('user_id', session.user.id).eq('entry_date', selected)
        : { data: null, error: null }
    if (result.error) {
      setStatus(`Could not save this record: ${result.error.message}`)
    } else if (green || red) {
      const record = result.data as { entry_date: string; green_note: string; red_note: string }
      setRecords((current) => ({ ...current, [record.entry_date]: { green: record.green_note, red: record.red_note } }))
      setDraft({ green: record.green_note, red: record.red_note })
      setStatus('Saved to your private record.')
    } else {
      setRecords((current) => { const next = { ...current }; delete next[selected]; return next })
      setStatus('Blank record removed.')
    }
    setSaving(false)
  }

  if (!isSupabaseConfigured) return <SetupRequired />
  if (checkingSession) return <main className="auth"><section><Brand /><h1>Opening your record.</h1><p>Checking your private session.</p></section></main>
  if (!session) return <Auth />

  const stats = Object.values(records).reduce((result, day) => ({
    green: result.green + Number(Boolean(day.green)), red: result.red + Number(Boolean(day.red)), both: result.both + Number(Boolean(day.green && day.red)),
  }), { green: 0, red: 0, both: 0 })
  const nav: [View, string, typeof CheckCircle2][] = [['today', 'Today', CheckCircle2], ['calendar', 'Calendar', CalendarDays], ['reflections', 'Reflections', NotebookPen], ['settings', 'Settings', Settings2]]

  return <div className="app"><aside><Brand /><nav>{nav.map(([id, name, Icon]) => <button type="button" className={view === id ? 'active' : ''} onClick={() => setView(id)} key={id}><Icon size={16} />{name}</button>)}</nav><small><b>REC / GR / {selected.slice(0, 4)}</b>Private record<br />Two-ink daily log</small></aside><main><div className="meta">PRIVATE RECORD <i>/ GREEN PLATE</i> <em>/ RED PLATE</em></div>{view === 'today' && <Today selected={selected} draft={draft} setDraft={setDraft} save={save} saving={saving} status={status} records={records} stats={stats} />}{view === 'calendar' && <Calendar selected={selected} setSelected={selectDate} records={records} open={() => setView('today')} stats={stats} />}{view === 'reflections' && <Reflections records={records} stats={stats} />}{view === 'settings' && <Settings email={session.user.email ?? ''} logout={() => void supabase?.auth.signOut()} />}</main></div>
}

function SetupRequired() { return <main className="auth"><section><Brand /><h1>One private record.</h1><p>GreenRed is ready for its secure data connection.</p></section><section className="setup"><h2>Connect Supabase</h2><p>Add the project URL and publishable key to <code>web/.env.local</code>, then restart the app.</p><p>Use <code>.env.example</code> as the safe template. The service-role key never belongs here.</p></section></main> }

function Auth() {
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const client = supabase
    if (!client) return
    setSubmitting(true); setMessage('')
    const result = mode === 'sign-in'
      ? await client.auth.signInWithPassword({ email, password })
      : await client.auth.signUp({ email, password })
    setSubmitting(false)
    if (result.error) { setMessage(result.error.message); return }
    setMessage(mode === 'sign-up' ? 'Check your email to confirm your account, then sign in.' : '')
  }
  return <main className="auth"><section><Brand /><h1>Your month is still here.</h1><p>There is no streak to recover. Just return when you want to.</p></section><form onSubmit={submit}><p className="eyebrow">PRIVATE / {mode === 'sign-in' ? 'RETURN' : 'START'}</p><h2>{mode === 'sign-in' ? 'Welcome back' : 'Start a private record'}</h2><label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label><label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} minLength={6} required /></label>{message && <p className="form-message">{message}</p>}<button className="primary" disabled={submitting}>{submitting ? 'Working…' : mode === 'sign-in' ? 'Sign in' : 'Create account'}</button><button className="text-button" type="button" onClick={() => { setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in'); setMessage('') }}>{mode === 'sign-in' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}</button></form></main>
}

function Brand() { return <div className="brand"><span />greenred</div> }
function Today({ selected, draft, setDraft, save, saving, status, records, stats }: { selected: string; draft: Day; setDraft: (value: Day) => void; save: () => void; saving: boolean; status: string; records: Records; stats: { green: number; red: number; both: number } }) { return <><header><div><h1>{label(selected)}</h1><p>One small record for each ink is enough.</p></div><small>{status || 'Private draft'}</small></header><div className="split"><section><article className="record green"><label><b>GREEN / MOVED FORWARD</b><textarea value={draft.green} onChange={(event) => setDraft({ ...draft, green: event.target.value })} placeholder="Something moved, worked, or felt good." maxLength={1200} /></label></article><article className="record red"><label><b>RED / NEEDED CARE</b><textarea value={draft.red} onChange={(event) => setDraft({ ...draft, red: event.target.value })} placeholder="Something felt hard or needs care." maxLength={1200} /></label></article><button className="primary" onClick={() => void save()} disabled={saving}><Save size={16} />{saving ? 'Saving…' : 'Save today’s record'}</button></section><Summary selected={selected} records={records} stats={stats} /></div></> }
function Summary({ selected, records, stats }: { selected: string; records: Records; stats: { green: number; red: number; both: number } }) { const [year, month] = selected.split('-').map(Number); const days = new Date(year, month, 0).getDate(); return <section className="summary"><h2>{new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(year, month - 1))} / proof sheet</h2><div className="minical">{Array.from({ length: days }, (_, index) => <span className={mark(records[`${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`])} key={index}>{index + 1}</span>)}</div><p><b>Registration note</b>{stats.both} overprints this month. A day can hold both inks.</p></section> }
function Calendar({ selected, setSelected, records, open, stats }: { selected: string; setSelected: (date: string) => void; records: Records; open: () => void; stats: { green: number; red: number; both: number } }) { const [year, month] = selected.split('-').map(Number); const days = new Date(year, month, 0).getDate(); const offset = (new Date(year, month - 1, 1).getDay() + 6) % 7; const day = records[selected] ?? emptyDay; const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1)); return <><header><div><h1>{monthName}</h1><p>{stats.green} green · {stats.red} red · {stats.both} overprints</p></div></header><div className="split"><section><div className="week">Mon Tue Wed Thu Fri Sat Sun</div><div className="calendar">{Array.from({ length: offset }, (_, index) => <i key={`blank-${index}`} />)}{Array.from({ length: days }, (_, index) => { const date = `${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`; return <button type="button" className={`${mark(records[date])} ${selected === date ? 'selected' : ''}`} key={date} onClick={() => setSelected(date)}>{index + 1}</button> })}</div></section><section className="sheet"><h2>{mark(day) === 'both' ? 'Both registered.' : mark(day) === 'open' ? 'This day is open.' : 'One ink registered.'}</h2>{day.green && <p><b>GREEN</b>{day.green}</p>}{day.red && <p><b>RED</b>{day.red}</p>}<button type="button" onClick={open}>Open day record</button></section></div></> }
function Reflections({ records, stats }: { records: Records; stats: { green: number; red: number; both: number } }) { const count = Object.keys(records).length; return <><header><div><h1>What the plates show.</h1><p>{count ? `${count} record${count === 1 ? '' : 's'} so far` : 'The month is still open'}</p></div></header><div className="split reflections"><section><h2>Green and red, together.</h2><p>These are not scores. They are a way to see what the month asked of you.</p><div className="bands"><i className="red" /><i className="both" /><i className="green" /><i className="both" /></div></section><section className="reading"><small>A QUIET READING</small><h2>{stats.both ? 'Some days held both inks.' : 'Your pattern will appear in time.'}</h2><p>{stats.both ? `${stats.both} day${stats.both === 1 ? '' : 's'} held both inks. That is a pattern of care, not a performance score.` : 'Return when you want to. There is no streak to protect.'}</p></section></div></> }
function Settings({ email, logout }: { email: string; logout: () => void }) { return <><header><div><h1>Keep the record yours.</h1><p>{email}</p></div></header><section className="settings"><h2>Privacy settings</h2><p>Your notes and month remain visible only to your signed-in account.</p><div><b>Private by default</b><small>Row-level security keeps your day records scoped to you.</small></div><div><b>One record per day</b><small>A day can hold one green note and one red note.</small></div><button className="danger" type="button" onClick={logout}><LogOut size={15} />Sign out of GreenRed</button></section></> }
