import { discardDraft, pendingDates, readDraft, writeDraft } from './lib/local-drafts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { Session } from '@supabase/auth-js'
import { AlertTriangle, ArrowLeft, BookOpenText, CalendarDays, Check, ChevronLeft, ChevronRight, Circle, CircleCheck, LoaderCircle, WifiOff, Copy, Download, FileJson, FileSpreadsheet, KeyRound, LaptopMinimal, LockKeyhole, LogIn, LogOut, Mail, Moon, NotebookPen, Save, Search, Send, Settings as SettingsIcon, ShieldCheck, Sun, Trash2, Undo2, UserRound, UserPlus } from 'lucide-react'
import { AnimatePresence, LayoutGroup, LazyMotion, m, MotionConfig } from 'motion/react'
import { isPasswordRecoveryRedirect, isSupabaseConfigured, supabase, supabaseConfigurationMessage } from './lib/supabase'
import { createRecoveryPhrase, createVerifier, decryptRecord, encryptRecord, forgetRememberedKey, importLegacyPrivacyKey, importRecoveryPhrase, loadRememberedKey, rememberKeyOnDevice, verifyPrivacyKey } from './lib/record-crypto'
import { assessPassword, passwordMinimumLength, passwordPolicyMessage } from './lib/password-policy'
import './index.css'
import './shell.css'
import './theme.css'

type View = 'today' | 'reflections' | 'settings'
type Day = { green: string; red: string }
type StoredDay = Day & { id: string }
type Records = Record<string, StoredDay>
type LegacyRecord = { entry_date: string; green_note: string; red_note: string }
type CryptoProfile = { crypto_version: number; verification_ciphertext: string; verification_iv: string }
type Message = { tone: 'error' | 'success'; text: string } | null
type Theme = 'light' | 'dark' | 'system'
type ReflectionFilter = 'all' | 'green' | 'red' | 'both'
type RecentDeletion = { date: string; record: Day }
type PendingAction =
  | { type: 'open-day'; date: string }
  | { type: 'leave-today'; view: View }
  | { type: 'remove-record' }
  | { type: 'forget-device' }
  | { type: 'sign-out' }
  | null

const emptyDay: Day = { green: '', red: '' }
const noteCharacterLimit = 1200
const motionTransition = { duration: .12, ease: [0.16, 1, 0.3, 1] as const }
const presence = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
const dayPresence = { initial: { opacity: 0, y: 3 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0 } }
const loadMotionFeatures = () => import('./motion-features').then(({ default: features }) => features)

function MotionRoot({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user"><LazyMotion features={loadMotionFeatures} strict>{children}</LazyMotion></MotionConfig>
}

const isoToday = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const shiftDate = (date: string, offset: number) => {
  const next = new Date(`${date}T12:00:00`)
  next.setDate(next.getDate() + offset)
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`
}

const mark = (day?: Day) => day?.green && day?.red ? 'both' : day?.green ? 'green' : day?.red ? 'red' : 'open'
const label = (date: string) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${date}T12:00:00`))
const exportRows = (records: Records) => Object.entries(records)
  .filter(([, record]) => Boolean(record.green || record.red))
  .sort(([first], [second]) => first.localeCompare(second))
  .map(([date, record]) => ({ date, green: record.green, red: record.red }))
const escapeCsv = (value: string) => `"${value.replaceAll('"', '""')}"`
const storedTheme = (): Theme => {
  const saved = window.localStorage.getItem('greenred-theme')
  if (saved === 'dark' || saved === 'light') return saved
  return 'system'
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(storedTheme)
  const [session, setSession] = useState<Session | null>(null)
  const [checkingSession, setCheckingSession] = useState(isSupabaseConfigured)
  const [sessionError, setSessionError] = useState<Message>(null)
  const [recoveringPassword, setRecoveringPassword] = useState(isPasswordRecoveryRedirect)
  const [privacyKey, setPrivacyKey] = useState<CryptoKey | null>(null)
  const [writerKey, setWriterKey] = useState<CryptoKey | null>(null)
  const [writerError, setWriterError] = useState(false)
  const [legacyRecords, setLegacyRecords] = useState<LegacyRecord[] | null>(null)
  const [migrationVersion, setMigrationVersion] = useState(0)
  const [migratingLegacy, setMigratingLegacy] = useState(false)
  const [view, setView] = useState<View>('today')
  const viewScroll = useRef<Partial<Record<View, number>>>({})
  const [selected, setSelected] = useState(isoToday)
  const [records, setRecords] = useState<Records>({})
  const [draft, setDraft] = useState<Day>(emptyDay)
  const [status, setStatus] = useState<Message>(null)
  const [loadingRecords, setLoadingRecords] = useState(false)
  const [offlineBaseMissing, setOfflineBaseMissing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [recentDeletion, setRecentDeletion] = useState<RecentDeletion | null>(null)
  const [restoringDeletion, setRestoringDeletion] = useState(false)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [confirmingAction, setConfirmingAction] = useState(false)
  const [confirmationError, setConfirmationError] = useState('')
  const localWrite = useRef(Promise.resolve(false))
  const remoteReady = useRef(false)
  const draftRef = useRef(draft)
  const selectedRef = useRef(selected)
  const failedAutoSaveRef = useRef<string | null>(null)
  const sessionUserIdRef = useRef<string | null>(null)
  const savedDay = records[selected] ?? emptyDay
  const isDirty = draft.green !== savedDay.green || draft.red !== savedDay.red
  const canWriteSelectedDay = selected === isoToday()
  const hasWriteLock = privacyKey !== null && writerKey === privacyKey
  const userId = session?.user.id

  useLayoutEffect(() => {
    window.scrollTo({ top: viewScroll.current[view] ?? 0, behavior: 'instant' })
  }, [view])

  const acceptSession = useCallback((nextSession: Session | null) => {
    const nextUserId = nextSession?.user.id ?? null
    if (sessionUserIdRef.current !== nextUserId) {
      setPrivacyKey(null)
      setLegacyRecords(null)
      setRecords({})
      setDraft(emptyDay)
      sessionUserIdRef.current = nextUserId
    }
    setSession(nextSession)
  }, [])

  useEffect(() => {
    if (!userId || !privacyKey) return
    const controller = new AbortController()
    let release: (() => void) | undefined
    const acquire = async () => {
      if (!navigator.locks) throw new Error('Browser locks unavailable')
      await navigator.locks.request(`greenred:writer:${userId}`, { signal: controller.signal }, async () => {
        if (controller.signal.aborted) return
        setLoadingRecords(true)
        setWriterError(false)
        setWriterKey(privacyKey)
        await new Promise<void>(resolve => { release = resolve })
      })
    }
    void acquire().catch(() => { if (!controller.signal.aborted) setWriterError(true) })
    return () => { controller.abort(); release?.() }
  }, [privacyKey, userId])

  useEffect(() => { draftRef.current = draft }, [draft])
  useEffect(() => { selectedRef.current = selected }, [selected])

  useLayoutEffect(() => {
    const deviceTheme = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      const appearance = theme === 'system' ? deviceTheme.matches ? 'dark' : 'light' : theme
      document.documentElement.dataset.theme = appearance
      document.documentElement.style.colorScheme = appearance
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', appearance === 'dark' ? '#15171a' : '#f7f8f2')
    }
    applyTheme()
    window.localStorage.setItem('greenred-theme', theme)
    if (theme !== 'system') return
    deviceTheme.addEventListener('change', applyTheme)
    return () => deviceTheme.removeEventListener('change', applyTheme)
  }, [theme])

  useEffect(() => {
    const handleOnline = () => {
      failedAutoSaveRef.current = null
      setIsOnline(true)
      setStatus((current) => current?.text === 'Couldn’t save' ? null : current)
    }
    const handleOffline = () => {
      setIsOnline(false)
      // Connectivity is shown directly from isOnline and the current draft.
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => { window.removeEventListener('online', handleOnline); window.removeEventListener('offline', handleOffline) }
  }, [])

  useEffect(() => {
    if (!recentDeletion || restoringDeletion) return
    const timer = window.setTimeout(() => setRecentDeletion(null), 10_000)
    return () => window.clearTimeout(timer)
  }, [recentDeletion, restoringDeletion])

  useEffect(() => {
    const client = supabase
    if (!client) return
    let active = true

    void (async () => {
      const { data, error } = await client.auth.getSession()
      if (!active) return
      if (error) throw error
      if (!data.session) return

      // getSession reads local browser storage. Validate the account with Auth so
      // an old token does not keep a deleted user inside the private-record flow.
      if (!navigator.onLine) { acceptSession(data.session); return }
      const { data: userData, error: userError } = await client.auth.getUser()
      if (!active) return
      if (userError || !userData.user) {
        await client.auth.signOut({ scope: 'local' })
        return
      }
      acceptSession(data.session)
    })()
      .catch(() => { if (active) setSessionError({ tone: 'error', text: 'We could not restore your session. Please sign in again.' }) })
      .finally(() => { if (active) setCheckingSession(false) })

    const { data: listener } = client.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'INITIAL_SESSION') return
      acceptSession(nextSession)
      setSessionError(null)
      if (event === 'PASSWORD_RECOVERY') setRecoveringPassword(true)
    })

    return () => { active = false; listener.subscription.unsubscribe() }
  }, [acceptSession])

  useEffect(() => {
    const client = supabase
    if (!session || !client || !privacyKey) return
    let active = true

    const loadRecords = async () => {
      setLoadingRecords(true)
      setStatus(null)
      const hadRemoteBase = remoteReady.current
      remoteReady.current = false
      await localWrite.current
      const user = session.user.id
      const date = selectedRef.current
      const pending = await readDraft(user, date, privacyKey)
      if (!active) return
      if (pending) {
        setDraft({ green: pending.green, red: pending.red })
        setStatus({ tone: 'success', text: 'Saved on this device' })
      }
      if (!isOnline) {
        if (!pending && !hadRemoteBase) {
          setOfflineBaseMissing(true)
          setStatus({ tone: 'error', text: 'Connect once to load your notes before writing.' })
        }
        setLoadingRecords(false)
        return
      }
      setOfflineBaseMissing(false)
      const recordsRequest = client
        .from('encrypted_daily_records')
        .select('id, ciphertext, iv, crypto_version')
        .eq('user_id', session.user.id)
        .order('created_at', { ascending: false })
      const legacyRequest = client
        .from('daily_records')
        .select('entry_date, green_note, red_note')
        .eq('user_id', session.user.id)
        .order('entry_date', { ascending: false })
      const { data, error } = await recordsRequest

      if (!active) return
      if (error) {
        setStatus({ tone: 'error', text: 'Your encrypted records could not be loaded. Refresh and try again.' })
        setLoadingRecords(false)
        return
      }

      try {
        const decrypted = await Promise.all((data ?? []).map(async (record) => {
          if (record.crypto_version !== 1) throw new Error('Unsupported encrypted record.')
          const value = await decryptRecord(privacyKey, { ciphertext: record.ciphertext, iv: record.iv }, session.user.id)
          return [value.entry_date, { id: record.id, green: value.green_note, red: value.red_note }] as const
        }))
        if (!active) return
        const loaded = Object.fromEntries(decrypted)
        // Replay earlier days too, including drafts left pending across midnight.
        for (const day of hasWriteLock ? pendingDates(user) : []) {
          if (day === isoToday()) continue
          const local = await readDraft(user, day, privacyKey)
          if (!active) return
          if (!local) continue
          if (!local.green.trim() && !local.red.trim()) continue
          const id = loaded[day]?.id ?? local.id
          const encrypted = await encryptRecord(privacyKey, {entry_date: day, green_note: local.green, red_note: local.red}, user)
          const result = await client.from('encrypted_daily_records').upsert({ id, user_id: user, crypto_version: 1, ...encrypted })
          if (result.error) throw result.error
          local.acknowledge()
          loaded[day] = { id, green: local.green, red: local.red }
        }
        if (!active) return
        remoteReady.current = true
        setRecords(loaded)
        if (pending && date === isoToday()) {
          if (pending.green === loaded[date]?.green && pending.red === loaded[date]?.red) {
            pending.acknowledge()
            setStatus(null)
          }
        } else setDraft(loaded[selectedRef.current] ?? emptyDay)

        const { data: legacyData, error: legacyError } = await legacyRequest
        if (!active) return
        if (legacyError) throw legacyError
        setLegacyRecords(legacyData ?? [])
      } catch {
        if (!active) return
        setStatus({ tone: 'error', text: 'Your encrypted records could not be opened with this Privacy Key.' })
      }
      setLoadingRecords(false)
    }

    void Promise.resolve().then(loadRecords).catch(() => { if (active) { setLoadingRecords(false); setStatus({ tone: 'error', text: 'Could not restore drafts. Reopen the journal to retry.' }) } })
    return () => { active = false }
  }, [migrationVersion, privacyKey, session, isOnline, hasWriteLock])

  useEffect(() => {
    if (!isDirty || status?.text === 'Saved on this device') return
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [isDirty, status])

  const selectDate = (date: string) => {
    if (date > isoToday()) return
    if (date === selected) return
    if (isDirty) {
      setConfirmationError('')
      setPendingAction({ type: 'open-day', date })
      return
    }
    setSelected(date)
    setDraft(records[date] ?? emptyDay)
    setStatus(null)
  }

  const requestView = (nextView: View) => {
    if (nextView === view) return
    viewScroll.current[view] = window.scrollY
    if (view === 'today' && isDirty) {
      setConfirmationError('')
      setPendingAction({ type: 'leave-today', view: nextView })
      return
    }
    setView(nextView)
  }

  const updateDraft = (nextDraft: Day) => {
    failedAutoSaveRef.current = null
    if (!session || !privacyKey || !hasWriteLock) return
    setRecentDeletion(null)
    draftRef.current = nextDraft
    const date = selected
    localWrite.current = writeDraft(session.user.id, date, privacyKey, nextDraft.green, nextDraft.red)
      .then(written => {
        if (written && draftRef.current === nextDraft && selectedRef.current === date)
          setStatus({ tone: 'success', text: 'Saved on this device' })
        return written
      }).catch(() => {
        if (draftRef.current === nextDraft) setStatus({ tone: 'error', text: 'Device storage unavailable' })
        return false
      })
    setDraft(nextDraft)
    setStatus(null)
  }

  const persistRecord = useCallback(async (date: string, value: Day, source: 'auto' | 'manual') => {
    const client = supabase
    if (!client || !session || !privacyKey || !hasWriteLock || date !== isoToday()) return false
    if (!remoteReady.current || !isOnline) {
      // Connectivity is shown directly from isOnline and the current draft.
      return false
    }

    const green = value.green.trim()
    const red = value.red.trim()
    if (!green && !red) return false

    const draftKey = `${date}\u0000${value.green}\u0000${value.red}`
    setSaving(true)
    setStatus(null)

    try {
      const encrypted = await encryptRecord(privacyKey, { entry_date: date, green_note: green, red_note: red }, session.user.id)
      await localWrite.current
      const pending = await readDraft(session.user.id, date, privacyKey)
      const id = records[date]?.id ?? pending?.id ?? crypto.randomUUID()
      const { data, error } = await client.from('encrypted_daily_records')
        .upsert({ id, user_id: session.user.id, crypto_version: 1, ...encrypted, updated_at: new Date().toISOString() })
        .select('id').single()

      if (error || !data) throw error ?? new Error('No record was returned.')
      if (pending?.green === value.green && pending.red === value.red) pending.acknowledge()
      const saved = { id: data.id, green, red }
      setRecords((current) => ({ ...current, [date]: saved }))
      if (selectedRef.current === date && draftRef.current.green === value.green && draftRef.current.red === value.red) setDraft(saved)
      failedAutoSaveRef.current = null
      if (selectedRef.current === date) setStatus(null)
      return true
    } catch {
      if (source === 'auto') failedAutoSaveRef.current = draftKey
      if (selectedRef.current === date && draftRef.current.green === value.green && draftRef.current.red === value.red) {
        setStatus({ tone: 'error', text: 'Couldn’t save' })
      }
      return false
    } finally {
      setSaving(false)
    }
  }, [hasWriteLock, isOnline, privacyKey, records, session])

  const save = useCallback(async () => {
    if (selected !== isoToday()) return
    const green = draft.green.trim()
    const red = draft.red.trim()

    if (!green && !red) {
      setStatus({ tone: 'success', text: records[selected] ? 'Add a note to save, or use Remove today’s record.' : 'Nothing to save yet.' })
      return
    }

    await persistRecord(selected, draft, 'manual')
  }, [draft, persistRecord, records, selected])

  const requestRemoval = () => {
    if (selected !== isoToday() || !records[selected] || !hasWriteLock || saving || loadingRecords || !isOnline) return
    setConfirmationError('')
    setPendingAction({ type: 'remove-record' })
  }

  useEffect(() => {
    if (selected !== isoToday() || !isOnline || !isDirty || loadingRecords || saving || pendingAction) return
    if (!draft.green.trim() && !draft.red.trim()) return

    const draftKey = `${selected}\u0000${draft.green}\u0000${draft.red}`
    if (failedAutoSaveRef.current === draftKey) return

    const timer = window.setTimeout(() => { void persistRecord(selected, draft, 'auto') }, 900)
    return () => window.clearTimeout(timer)
  }, [draft, isDirty, isOnline, loadingRecords, pendingAction, persistRecord, saving, selected])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (view !== 'today' || pendingAction || selected !== isoToday()) return
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        if (isDirty && !loadingRecords && !saving) { event.preventDefault(); void save() }
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      const shortcut = event.key.toLowerCase()
      if (shortcut !== 'g' && shortcut !== 'r') return
      const note = document.querySelector<HTMLTextAreaElement>(`textarea[data-note="${shortcut === 'g' ? 'green' : 'red'}"]`)
      if (note) { event.preventDefault(); note.focus() }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isDirty, loadingRecords, pendingAction, save, saving, selected, view])

  const removeRecord = async () => {
    const client = supabase
    if (!client || !session || selected !== isoToday() || !hasWriteLock || saving) return
    if (!isOnline) {
      setConfirmationError('You’re offline. Reconnect before removing this record.')
      return
    }
    const removedRecord = records[selected]
    if (!removedRecord) return

    setConfirmingAction(true)
    setConfirmationError('')
    await localWrite.current
    const { error } = await client.from('encrypted_daily_records').delete().eq('user_id', session.user.id).eq('id', removedRecord.id)
    setConfirmingAction(false)

    if (error) {
      setConfirmationError('This record could not be removed. Check your connection and try again.')
      return
    }

    setRecords((current) => {
      const next = { ...current }
      delete next[selected]
      return next
    })
    discardDraft(session.user.id, selected)
    setDraft(emptyDay)
    setRecentDeletion({ date: selected, record: removedRecord })
    setStatus(null)
    setPendingAction(null)
  }

  const undoRemoval = async () => {
    if (!recentDeletion || restoringDeletion) return
    setRestoringDeletion(true)
    const restored = await persistRecord(recentDeletion.date, recentDeletion.record, 'manual')
    setRestoringDeletion(false)
    if (restored) {
      if (selectedRef.current === recentDeletion.date && !draftRef.current.green && !draftRef.current.red) {
        setDraft(recentDeletion.record)
      }
      setRecentDeletion(null)
      setStatus({ tone: 'success', text: 'Record restored.' })
    } else if (selectedRef.current === recentDeletion.date) {
      setStatus({ tone: 'error', text: 'Couldn’t restore. Try Undo again.' })
    }
  }

  const migrateLegacyRecords = async () => {
    const client = supabase
    if (!client || !session || !privacyKey || !legacyRecords?.length) return 'Your existing notes could not be prepared for migration.'
    setMigratingLegacy(true)
    try {
      const encryptedRows = await Promise.all(legacyRecords.map(async (record) => {
        const encrypted = await encryptRecord(privacyKey, { entry_date: record.entry_date, green_note: record.green_note, red_note: record.red_note }, session.user.id)
        return { user_id: session.user.id, crypto_version: 1, ciphertext: encrypted.ciphertext, iv: encrypted.iv }
      }))
      const { error } = await client.rpc('migrate_legacy_daily_records', { rows: encryptedRows.map(({ crypto_version, ciphertext, iv }) => ({ crypto_version, ciphertext, iv })) })
      if (error) throw error
      setLegacyRecords([])
      setMigrationVersion((version) => version + 1)
      return null
    } catch {
      return 'Migration could not be completed. Your original notes are still intact.'
    } finally {
      setMigratingLegacy(false)
    }
  }

  const cancelPendingAction = () => {
    if (confirmingAction) return
    setConfirmationError('')
    setPendingAction(null)
  }

  const confirmPendingAction = async () => {
    if (!pendingAction) return

    if (session && (pendingAction.type === 'open-day' || pendingAction.type === 'leave-today')) discardDraft(session.user.id, selected)
    if (pendingAction.type === 'open-day') {
      setSelected(pendingAction.date)
      setDraft(records[pendingAction.date] ?? emptyDay)
      setStatus(null)
      setPendingAction(null)
      return
    }

    if (pendingAction.type === 'leave-today') {
      setDraft(savedDay)
      setStatus(null)
      setView(pendingAction.view)
      setPendingAction(null)
      return
    }

    if (pendingAction.type === 'remove-record') {
      await removeRecord()
      return
    }

    setConfirmingAction(true)
    setConfirmationError('')
    if (pendingAction.type === 'forget-device') {
      try {
        await forgetRememberedKey(session!.user.id)
        setPrivacyKey(null)
        setPendingAction(null)
      } catch {
        setConfirmationError('This browser could not forget its local key. Try again.')
      } finally {
        setConfirmingAction(false)
      }
      return
    }
    const { error } = await supabase!.auth.signOut()
    setConfirmingAction(false)
    if (error) {
      setConfirmationError('We could not sign you out. Please try again.')
      return
    }
    setPendingAction(null)
  }

  if (!isSupabaseConfigured) return <MotionRoot><SetupRequired /></MotionRoot>
  if (checkingSession) return <MotionRoot><OpeningRecord /></MotionRoot>
  if (!session) return <MotionRoot><Auth initialMessage={sessionError} /></MotionRoot>
  if (recoveringPassword) return <MotionRoot><UpdatePassword email={session.user.email ?? ''} complete={() => setRecoveringPassword(false)} /></MotionRoot>
  if (!privacyKey) return <MotionRoot><PrivacyGate userId={session.user.id} onUnlock={setPrivacyKey} /></MotionRoot>
  if (legacyRecords?.length) return <MotionRoot><LegacyMigration count={legacyRecords.length} migrating={migratingLegacy} migrate={migrateLegacyRecords} /></MotionRoot>

  const nav: [View, string, typeof NotebookPen][] = [
    ['today', 'Today', NotebookPen],
    ['reflections', 'Reflections', BookOpenText],
    ['settings', 'Settings', SettingsIcon],
  ]

  return <MotionRoot><div className="app"><aside><Brand /><LayoutGroup id="main-navigation"><nav aria-label="Primary navigation">{nav.map(([id, name, Icon]) => <button type="button" className={view === id ? 'active' : ''} onClick={() => requestView(id)} key={id}>{view === id && <m.span className="nav-active" layoutId="active-navigation" transition={motionTransition} />}<Icon size={16} /><span className="nav-label">{name}</span></button>)}</nav></LayoutGroup></aside><main>{view === 'today' && <m.div className="view-panel" key="today" {...presence} transition={motionTransition}><Today selected={selected} draft={draft} setDraft={updateDraft} save={save} requestRemoval={requestRemoval} recovery={recentDeletion?.date === selected ? <UndoNotice busy={restoringDeletion} online={isOnline} error={status?.tone === 'error'} undo={() => void undoRemoval()} /> : null} saving={saving} loading={loadingRecords} status={hasWriteLock ? status : { tone: writerError ? 'error' : 'success', text: writerError ? 'This browser could not enable safe editing. Update your browser and try again.' : 'Your journal is open in another tab. Close that tab to write here.' }} isDirty={isDirty} records={records} selectDate={selectDate} readOnly={!canWriteSelectedDay || offlineBaseMissing || !hasWriteLock} isOnline={isOnline} /></m.div>}{<m.div hidden={view !== 'reflections'} className="view-panel" key="reflections" {...presence} transition={motionTransition}><Reflections selected={selected} records={records} /></m.div>}{view === 'settings' && <m.div className="view-panel" key="settings" {...presence} transition={motionTransition}><Settings userId={session.user.id} privacyKey={privacyKey} email={session.user.email ?? ''} theme={theme} setTheme={setTheme} records={records} forgetDevice={() => { setConfirmationError(''); setPendingAction({ type: 'forget-device' }) }} requestLogout={() => { setConfirmationError(''); setPendingAction({ type: 'sign-out' }) }} /></m.div>}</main></div><AnimatePresence>{pendingAction && <ConfirmationDialog key="confirmation" action={pendingAction} busy={confirmingAction} error={confirmationError} cancel={cancelPendingAction} confirm={() => void confirmPendingAction()} />}</AnimatePresence></MotionRoot>
}

function ConfirmationDialog({ action, busy, error, cancel, confirm }: { action: Exclude<PendingAction, null>; busy: boolean; error: string; cancel: () => void; confirm: () => void }) {
  const dialogRef = useRef<HTMLElement>(null)
  const isRemoval = action.type === 'remove-record'
  const isLeaving = action.type === 'open-day' || action.type === 'leave-today'
  const isForgettingDevice = action.type === 'forget-device'
  const target = action.type === 'open-day' ? label(action.date) : action.type === 'leave-today' ? action.view === 'reflections' ? 'Reflections' : 'Settings' : ''
  const title = isLeaving ? 'Leave this unfinished?' : isRemoval ? 'Remove this day’s record?' : isForgettingDevice ? 'Stop remembering this device?' : 'Sign out now?'
  const description = action.type === 'open-day'
    ? 'Your notes for this day have not been saved.'
    : action.type === 'leave-today'
      ? 'Your notes for this day have not been saved.'
      : isRemoval
        ? 'This removes today’s saved green and red notes and discards any unsaved changes. Undo restores the saved notes.'
        : isForgettingDevice
          ? 'This removes the remembered key from this browser. Your encrypted notes stay safe, but you’ll need the recovery secret you saved to open them here again.'
          : 'This only signs you out. This browser will still remember your private record when you sign in again. On a shared device, forget this device first.'
  const safeLabel = isLeaving ? 'Keep writing' : isRemoval ? 'Keep this record' : isForgettingDevice ? 'Keep this device remembered' : 'Stay signed in'
  const confirmLabel = action.type === 'open-day' ? `Discard and open ${new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric' }).format(new Date(`${action.date}T12:00:00`))}` : action.type === 'leave-today' ? 'Discard changes' : isRemoval ? 'Remove record' : isForgettingDevice ? 'Forget this device' : 'Sign out'

  useEffect(() => {
    const trigger = document.activeElement
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus() }
  }, [])

  useEffect(() => {
    const focusFirst = () => dialogRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const frame = requestAnimationFrame(focusFirst)
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); cancel(); return }
      if (event.key !== 'Tab') return
      const buttons = [...(dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
      if (!buttons.length) { event.preventDefault(); return }
      const first = buttons[0]
      const last = buttons[buttons.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', handleKeyDown) }
  }, [cancel])

  return <m.div className="confirmation-backdrop" {...presence} transition={motionTransition}><m.section className="confirmation-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="confirmation-title" aria-describedby="confirmation-description" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 2 }} transition={motionTransition}><div className="confirmation-title"><AlertTriangle size={18} aria-hidden /><h2 id="confirmation-title">{title}</h2></div><p id="confirmation-description">{description}</p>{isLeaving && <p className="confirmation-detail"><b>{action.type === 'open-day' ? 'Opening' : 'Going to'}</b>{target}</p>}{error && <p className="confirmation-error" role="alert">{error}</p>}<div className="confirmation-actions"><button className="confirmation-safe" type="button" onClick={cancel} disabled={busy}>{safeLabel}</button><button className={isRemoval ? 'confirmation-danger' : 'confirmation-text'} type="button" onClick={confirm} disabled={busy}>{isRemoval && <Trash2 size={15} aria-hidden />}{busy ? 'Working…' : confirmLabel}</button></div>{isRemoval && <small>You can undo this briefly after it’s removed.</small>}</m.section></m.div>
}

function UndoNotice({ busy, online, error, undo }: { busy: boolean; online: boolean; error: boolean; undo: () => void }) {
  return <m.div className="record-recovery" {...presence} transition={motionTransition}><span role="status" aria-atomic="true"><Trash2 size={16} aria-hidden />{!online ? 'Reconnect to undo removal.' : error ? 'Couldn’t restore. Try Undo again.' : 'Today’s record removed'}</span><button className="primary" type="button" onClick={undo} disabled={busy || !online}><Undo2 size={15} aria-hidden />{busy ? 'Restoring…' : 'Undo'}</button></m.div>
}

function SetupRequired() { return <main className="auth"><m.section {...presence} transition={motionTransition}><Brand /><h1>One private record.</h1><p>GreenRed is ready for its secure data connection.</p></m.section><m.section className="setup" {...dayPresence} transition={motionTransition}><h2>Connect Supabase</h2><p>{supabaseConfigurationMessage || 'Add the project URL and publishable key to .env.local, then restart the app.'}</p><p>Use <code>.env.example</code> as the safe template. The service-role key never belongs here.</p></m.section></main> }
function OpeningRecord() { return <main className="startup" aria-label="Opening GreenRed"><Brand /><p role="status"><LoaderCircle size={18} aria-hidden />Opening your notes…</p></main> }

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
    if (mode === 'sign-up') {
      const policyMessage = passwordPolicyMessage(assessPassword(password, email))
      if (policyMessage) { setMessage({ tone: 'error', text: policyMessage }); return }
    }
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
        setMessage({ tone: 'success', text: mode === 'sign-up' ? 'Your account is ready. Opening your record.' : 'Signed in. Opening your record.' })
      }
    } catch {
      setMessage({ tone: 'error', text: mode === 'reset' ? 'We could not send a reset link. Check the email and try again.' : mode === 'sign-in' ? 'We could not sign you in. Check your email and password.' : 'We could not create that account. Try a different email or password.' })
    } finally { setSubmitting(false) }
  }

  const title = mode === 'sign-in' ? 'Welcome back' : mode === 'sign-up' ? 'Start a private record' : 'Reset your password'
  const story = mode === 'sign-in'
    ? { title: 'Pick up where you left off.', description: 'Your notes are here when you want to notice a little more about your days.' }
    : mode === 'sign-up'
      ? { title: 'Make room for the whole day.', description: 'Keep what felt good. Name what felt hard. Both belong here.' }
      : { title: 'Come back when you’re ready.', description: 'Choose a new password, then return to your private record.' }
  return <main className="auth auth-entry"><header className="auth-entry-header"><Brand /><p>One small record. Every kind of day.</p></header><div className="auth-entry-frame"><section className="auth-story"><AnimatePresence mode="wait" initial={false}><m.div key={mode} {...dayPresence} transition={motionTransition}><h1>{story.title}</h1><p>{story.description}</p><span className="auth-paired-rule" aria-hidden><i /><i /></span></m.div></AnimatePresence></section><div className="auth-entry-divider" aria-hidden="true" /><form className="auth-form" onSubmit={submit}><AnimatePresence mode="wait" initial={false}><m.div className="auth-fields" key={mode} {...presence} transition={motionTransition}><h2>{title}</h2><label><span className="field-label"><Mail size={15} aria-hidden />Email</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>{mode !== 'reset' && <><label><span className="field-label"><KeyRound size={15} aria-hidden />Password</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} minLength={mode === 'sign-up' ? passwordMinimumLength : undefined} required /></label>{mode === 'sign-up' && <PasswordGuidance password={password} email={email} />}</>}{message && <m.p className={`status-message ${message.tone}`} {...presence} transition={motionTransition} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</m.p>}<button className="primary" disabled={submitting}>{mode === 'sign-in' ? <LogIn size={16} aria-hidden /> : mode === 'sign-up' ? <UserPlus size={16} aria-hidden /> : <Send size={16} aria-hidden />}{submitting ? 'Working…' : mode === 'sign-in' ? 'Sign in' : mode === 'sign-up' ? 'Create account' : 'Send reset link'}</button><div className={`auth-links${mode === 'sign-in' ? '' : ' auth-links-single'}`}>{mode === 'sign-in' && <button className="text-button" type="button" onClick={() => { setMode('reset'); setMessage(null) }}><KeyRound size={15} aria-hidden />Forgot password?</button>}<button className="text-button" type="button" onClick={() => { setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in'); setMessage(null) }}>{mode === 'sign-in' ? <UserPlus size={15} aria-hidden /> : <ArrowLeft size={15} aria-hidden />}{mode === 'sign-in' ? 'Create an account' : 'Back to sign in'}</button></div></m.div></AnimatePresence></form></div></main>
}

function PasswordGuidance({ password, email, confirmation, hideIntro = false }: { password: string; email: string; confirmation?: string; hideIntro?: boolean }) {
  const assessment = assessPassword(password, email)
  const matches = confirmation !== undefined && confirmation.length > 0 && password === confirmation
  return <div className="password-guidance" aria-label="Password requirements">{!hideIntro && <p>Use a memorable phrase of at least {passwordMinimumLength} characters.</p>}<ul><li className={assessment.hasMinimumLength ? 'met' : ''}>{assessment.hasMinimumLength ? <Check size={15} aria-hidden /> : <Circle size={15} aria-hidden />}At least {passwordMinimumLength} characters</li><li className={!assessment.includesEmail && email.length > 0 ? 'met' : ''}>{!assessment.includesEmail && email.length > 0 ? <Check size={15} aria-hidden /> : <Circle size={15} aria-hidden />}Does not contain your email</li>{confirmation !== undefined && <li className={matches ? 'met' : ''}>{matches ? <Check size={15} aria-hidden /> : <Circle size={15} aria-hidden />}{matches ? 'Passwords match' : 'Confirm the same password'}</li>}</ul></div>
}

function UpdatePassword({ email, complete }: { email: string; complete: () => void }) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState<Message>(null)
  const [submitting, setSubmitting] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const policyMessage = passwordPolicyMessage(assessPassword(password, email))
    if (policyMessage) { setMessage({ tone: 'error', text: policyMessage }); return }
    if (password !== confirmation) { setMessage({ tone: 'error', text: 'The passwords do not match.' }); return }
    setSubmitting(true); setMessage(null)
    const { error } = await supabase!.auth.updateUser({ password })
    setSubmitting(false)
    if (error) { setMessage({ tone: 'error', text: 'We could not update your password. Request a new link and try again.' }); return }
    setMessage({ tone: 'success', text: 'Password updated. Your account is secure.' })
    complete()
  }
  return <main className="auth auth-entry password-update"><header className="auth-entry-header"><Brand /><p>One small record. Every kind of day.</p></header><div className="auth-entry-frame"><m.section className="auth-story" {...presence} transition={motionTransition}><h1>Choose a new password.</h1><p>Use a memorable phrase of at least {passwordMinimumLength} characters to keep your private record secure.</p><span className="auth-paired-rule" aria-hidden><i /><i /></span></m.section><div className="auth-entry-divider" aria-hidden="true" /><m.form className="auth-form" onSubmit={submit} {...dayPresence} transition={motionTransition}><div className="auth-fields"><h2>Update password</h2><label><span className="field-label"><KeyRound size={15} aria-hidden />New password</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={passwordMinimumLength} required autoFocus /></label><label><span className="field-label"><KeyRound size={15} aria-hidden />Confirm password</span><input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={passwordMinimumLength} required /></label><PasswordGuidance password={password} email={email} confirmation={confirmation} hideIntro /><AnimatePresence mode="wait" initial={false}>{message && <m.p key={message.text} className={`status-message ${message.tone}`} {...presence} transition={motionTransition} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</m.p>}</AnimatePresence><button className="primary" disabled={submitting}><KeyRound size={16} aria-hidden />{submitting ? 'Updating…' : 'Update password'}</button></div></m.form></div></main>
}

function PrivacyGate({ userId, onUnlock }: { userId: string; onUnlock: (key: CryptoKey) => void }) {
  const [mode, setMode] = useState<'checking' | 'create' | 'unlock' | 'legacy' | 'error'>('checking')
  const [profile, setProfile] = useState<CryptoProfile | null>(null)
  const [phrase, setPhrase] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [input, setInput] = useState('')
  const [message, setMessage] = useState<Message>(null)
  const [working, setWorking] = useState(false)

  const unlockWithKey = async (key: CryptoKey) => {
    if (!profile || !await verifyPrivacyKey(key, { ciphertext: profile.verification_ciphertext, iv: profile.verification_iv }, userId)) throw new Error('Wrong recovery phrase')
    await rememberKeyOnDevice(userId, key)
    onUnlock(key)
  }

  useEffect(() => {
    const client = supabase
    if (!client) return
    let active = true
    void (async () => {
      try {
        if (!navigator.onLine) {
          const remembered = await loadRememberedKey(userId)
          if (!active) return
          if (remembered) { onUnlock(remembered); return }
        }
        const [{ data, error }, rememberedKey] = await Promise.all([
          client.from('user_crypto_profiles').select('crypto_version, verification_ciphertext, verification_iv').eq('user_id', userId).maybeSingle(),
          loadRememberedKey(userId).catch(() => null),
        ])
        if (!active) return
        if (error) { setMode('error'); setMessage({ tone: 'error', text: 'Private storage is not ready yet. Apply the encrypted-storage migration, then try again.' }); return }
        if (!data) { setPhrase(await createRecoveryPhrase()); setMode('create'); return }
        const nextProfile = data as CryptoProfile
        setProfile(nextProfile)
        try {
          if (rememberedKey && await verifyPrivacyKey(rememberedKey, { ciphertext: nextProfile.verification_ciphertext, iv: nextProfile.verification_iv }, userId)) { onUnlock(rememberedKey); return }
          if (rememberedKey) await forgetRememberedKey(userId)
        } catch {
          // An unavailable or stale browser store simply falls back to recovery.
        }
        setMode(nextProfile.crypto_version === 1 ? 'legacy' : 'unlock')
      } catch {
        if (active) { setMode('error'); setMessage({ tone: 'error', text: 'Private storage could not be reached. Check your connection and try again.' }) }
      }
    })()
    return () => { active = false }
  }, [onUnlock, userId])

  const copyPhrase = async () => {
    try { await navigator.clipboard.writeText(phrase); setMessage({ tone: 'success', text: 'Recovery Phrase copied. Keep it somewhere only you control.' }) } catch { setMessage({ tone: 'error', text: 'Copy was unavailable. Save the phrase manually.' }) }
  }

  const createProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (confirmation.trim().toLowerCase().replace(/\s+/gu, ' ') !== phrase) { setMessage({ tone: 'error', text: 'The Recovery Phrase does not match. Please copy it exactly.' }); return }
    setWorking(true)
    try {
      const key = await importRecoveryPhrase(phrase)
      const verifierPayload = await createVerifier(key, userId)
      const { error } = await supabase!.from('user_crypto_profiles').insert({ user_id: userId, crypto_version: 2, verification_ciphertext: verifierPayload.ciphertext, verification_iv: verifierPayload.iv })
      if (error) throw error
      await rememberKeyOnDevice(userId, key)
      onUnlock(key)
    } catch {
      setMessage({ tone: 'error', text: 'We could not protect this record yet. Please try again.' })
    } finally { setWorking(false) }
  }

  const unlock = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setWorking(true)
    try {
      const key = mode === 'legacy' ? await importLegacyPrivacyKey(input) : await importRecoveryPhrase(input)
      await unlockWithKey(key)
    } catch {
      setMessage({ tone: 'error', text: mode === 'legacy' ? 'That Privacy Key does not unlock this record. Try again.' : 'That Recovery Phrase does not unlock this record. Try again.' })
    } finally { setWorking(false) }
  }

  if (mode === 'checking') return <OpeningRecord />

  const content = mode === 'error' ? <><h1>Private storage needs one step.</h1><p>{message?.text}</p></> : mode === 'create' ? <><h1>Save your Recovery Phrase.</h1><p>Keep these 12 words somewhere safe so you can unlock your notes on another browser.</p></> : mode === 'legacy' ? <><h1>Welcome back.</h1><p>Enter your original Privacy Key once. This browser will remember it from now on.</p></> : <><h1>Unlock your notes.</h1><p>Enter your saved recovery phrase to unlock your encrypted notes in this browser.</p></>

  return <main className="auth auth-entry privacy-gate"><header className="auth-entry-header"><Brand /><p>One small record. Every kind of day.</p></header><div className="auth-entry-frame"><section className="auth-story"><m.div {...dayPresence} transition={motionTransition}>{content}</m.div></section><div className="auth-entry-divider" aria-hidden="true" /><section className="privacy-panel" aria-live="polite">{mode === 'error' ? <AnimatePresence mode="wait" initial={false}>{message && <m.p key={message.text} className={`status-message ${message.tone}`} {...presence} transition={motionTransition} role="alert">{message.text}</m.p>}</AnimatePresence> : mode === 'create' ? <form onSubmit={(event) => void createProfile(event)}>
          <div className="recovery-guidance" id="recovery-guidance">
            <h2>Keep a copy you can find later</h2>
            <p>Save all 12 words in order in a password manager or on paper kept somewhere safe.</p>
            <p>You’ll need them on a new browser, after clearing browser data, or after choosing “Forget this device”. Your account password handles sign-in separately.</p>
            <p>If you lose the phrase and access to every remembered browser, GreenRed cannot recover your notes.</p>
          </div><ol className="recovery-phrase" aria-label="Your twelve-word Recovery Phrase">{phrase.split(' ').map((word, index) => <li key={index}>{word}</li>)}</ol><button className="quiet-button" type="button" onClick={() => void copyPhrase()}><Copy size={16} aria-hidden />Copy Recovery Phrase</button><label><span>Type the full Recovery Phrase to confirm it is saved</span><input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} aria-describedby="recovery-guidance" autoComplete="off" autoCapitalize="none" spellCheck="false" required /></label><AnimatePresence mode="wait" initial={false}>{message && <m.p key={message.text} className={`status-message ${message.tone}`} {...presence} transition={motionTransition} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</m.p>}</AnimatePresence><button className="primary" disabled={working}><LockKeyhole size={16} aria-hidden />{working ? 'Protecting…' : 'I saved my Recovery Phrase'}</button></form> : <form onSubmit={(event) => void unlock(event)}><label><span>{mode === 'legacy' ? 'Original Privacy Key' : 'Recovery Phrase'}</span><textarea value={input} onChange={(event) => setInput(event.target.value)} autoComplete="off" spellCheck="false" required /></label><small>{mode === 'legacy' ? 'This older key will be remembered by this browser after it opens your record.' : 'Use your saved 12-word phrase. You may also need it after clearing browser data or forgetting this device. A password reset restores sign-in, but your phrase unlocks your notes.'}</small><AnimatePresence mode="wait" initial={false}>{message && <m.p key={message.text} className={`status-message ${message.tone}`} {...presence} transition={motionTransition} role="alert">{message.text}</m.p>}</AnimatePresence><button className="primary" disabled={working}><LockKeyhole size={16} aria-hidden />{working ? 'Opening…' : 'Unlock notes'}</button></form>}</section></div></main>
}

function LegacyMigration({ count, migrating, migrate }: { count: number; migrating: boolean; migrate: () => Promise<string | null> }) {
  const [message, setMessage] = useState<Message>(null)
  const startMigration = async () => {
    setMessage(null)
    const error = await migrate()
    if (error) setMessage({ tone: 'error', text: error })
  }
  return <main className="auth auth-entry privacy-gate"><header className="auth-entry-header"><Brand /><p>One small record. Every kind of day.</p></header><div className="auth-entry-frame"><section className="auth-story"><m.div {...dayPresence} transition={motionTransition}><h1>Protect your earlier notes.</h1><p>{count} {count === 1 ? 'record is' : 'records are'} still stored in the original format. Encrypt them now to remove the readable copies.</p></m.div></section><div className="auth-entry-divider" aria-hidden="true" /><section className="privacy-panel"><p>GreenRed will encrypt these notes in your browser, save the encrypted copies, then permanently remove the originals.</p><button className="primary" type="button" onClick={() => void startMigration()} disabled={migrating}><LockKeyhole size={16} aria-hidden />{migrating ? 'Encrypting notes…' : 'Encrypt and remove originals'}</button><AnimatePresence mode="wait" initial={false}>{message && <m.p key={message.text} className={`status-message ${message.tone}`} {...presence} transition={motionTransition} role="alert">{message.text}</m.p>}</AnimatePresence></section></div></main>
}

function BrandMark() { return <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2A10 10 0 0 0 12 22V2Z" fill="#17683e" /><path d="M12 2A10 10 0 0 1 12 22V2Z" fill="#b9453f" /></svg> }
function Brand() { return <div className="brand"><BrandMark />greenred</div> }

function NoteCharacterCount({ tone, count }: { tone: 'green' | 'red'; count: number }) {
  const atLimit = count >= noteCharacterLimit
  return <small className="note-limit" id={`${tone}-note-limit`}>
    {count >= noteCharacterLimit * .9 && <>{atLimit ? 'Limit reached · ' : ''}{count.toLocaleString('en-US')} / {noteCharacterLimit.toLocaleString('en-US')}</>}
    <span className="sr-only" role="status">{atLimit ? `${tone === 'green' ? 'Green' : 'Red'} note character limit reached.` : ''}</span>
  </small>
}

function Today({ selected, draft, setDraft, save, requestRemoval, recovery, saving, loading, status, isDirty, records, selectDate, readOnly, isOnline }: { selected: string; draft: Day; setDraft: (value: Day) => void; save: () => void; requestRemoval: () => void; recovery: ReactNode; saving: boolean; loading: boolean; status: Message; isDirty: boolean; records: Records; selectDate: (date: string) => void; readOnly: boolean; isOnline: boolean }) {
  const clearingRecord = !draft.green.trim() && !draft.red.trim() && Boolean(records[selected])
  const hasContent = Boolean(draft.green.trim() || draft.red.trim())
  const isPastDay = selected < isoToday()
  const headerRef = useRef<HTMLElement>(null)
  const previousDate = useRef(selected)
  useEffect(() => {
    if (previousDate.current !== selected) headerRef.current?.scrollIntoView({ block: 'start' })
    previousDate.current = selected
  }, [selected])

  const shouldRetrySave = isOnline && isDirty && status?.text === 'Couldn’t save'
  const isSynced = isOnline && !loading && !saving && !isDirty && Boolean(records[selected]) && status?.tone !== 'error'
  const saveLabel = saving ? 'Saving…' : shouldRetrySave ? 'Try again' : 'Save now'
  let message = status?.text ?? ''
  if (loading) message = 'Loading your notes…'
  else if (!isOnline && (!status || shouldRetrySave || status.text === 'Couldn’t save')) message = isDirty ? 'Offline · Changes pending' : 'Offline'
  else if (saving) message = 'Saving…'
  else if (clearingRecord) message = 'Add a note to save, or use Remove today’s record.'
  else if (!message && readOnly) message = isPastDay ? 'Past days stay as they were written.' : 'This day opens when it arrives.'
  else if (!message && isDirty) message = 'Changes pending'
  else if (isSynced) message = 'Saved'
  const StatusIcon = !isOnline ? WifiOff : saving ? LoaderCircle : status?.tone === 'error' ? AlertTriangle : message === 'Saved' ? CircleCheck : null

  return <>
    <header className="today-header" ref={headerRef}>
      <div><time className="today-date">{label(selected)}</time><h1>How did the day hold you?</h1><p>What went well and what felt hard can live together.</p></div>
      <div className="today-actions"><div className="today-navigation"><button className="quiet-button" type="button" onClick={() => selectDate(shiftDate(selected, -1))} aria-label="Open previous day"><ChevronLeft size={15} aria-hidden />{isPastDay ? 'Previous day' : 'Yesterday'}</button>{isPastDay && <button className="quiet-button" type="button" onClick={() => selectDate(isoToday())}><CalendarDays size={15} aria-hidden />Back to today</button>}</div></div>
    </header>
    <div className="split">
      <AnimatePresence mode="wait" initial={false}>
        <m.section className="daily-record" key={selected} {...dayPresence} transition={motionTransition}>
          {(['green', 'red'] as const).map((tone) => <article className={`record ${tone}${isPastDay ? ' reading' : readOnly ? ' closed' : ''}`} key={tone} aria-labelledby={`${tone}-note-label`}>
            <h2 className="record-label" id={`${tone}-note-label`}>{tone === 'green' ? 'GREEN / WHAT WENT WELL' : 'RED / WHAT FELT HARD'}</h2>
            {isPastDay ? <p className="record-note">{loading ? 'Loading note…' : draft[tone] || `No ${tone} note for this day.`}</p> : <>
              <textarea data-note={tone} aria-labelledby={`${tone}-note-label`} value={draft[tone]} onChange={(event) => setDraft({ ...draft, [tone]: event.target.value })} placeholder={tone === 'green' ? 'Something that went well, mattered, or gave you energy.' : 'Something that felt hard, heavy, or needs care.'} maxLength={noteCharacterLimit} aria-describedby={readOnly ? undefined : `${tone}-note-limit`} disabled={loading || readOnly} />
              {!readOnly && <NoteCharacterCount tone={tone} count={draft[tone].length} />}
            </>}
          </article>)}
          <div className="today-save"><AnimatePresence mode="wait" initial={false}>{recovery ? <m.div className="record-footer" key="recovery" {...presence} transition={motionTransition}>{recovery}</m.div> : <m.div className="record-footer" key="actions" {...presence} transition={motionTransition}><span className="editor-status" role="status" aria-atomic="true">{StatusIcon && <StatusIcon size={16} aria-hidden />}{message}</span>{!readOnly && <div className="record-actions">{records[selected] && <button className="record-remove" type="button" onClick={requestRemoval} disabled={saving || loading || !isOnline}><Trash2 size={16} aria-hidden />Remove today’s record</button>}{(isDirty || saving) && <button className="primary" onClick={() => void save()} disabled={saving || loading || !isDirty || !isOnline || !hasContent}><Save size={16} aria-hidden />{saveLabel}</button>}</div>}</m.div>}</AnimatePresence></div>
        </m.section>
      </AnimatePresence>
      <Summary key={selected.slice(0, 7)} selected={selected} records={records} selectDate={selectDate} />
    </div>
  </>
}

function Summary({ selected, records, selectDate }: { selected: string; records: Records; selectDate: (date: string) => void }) {
  const [cursor, setCursor] = useState(() => new Date(`${selected.slice(0, 7)}-01T12:00:00`))
  const year = cursor.getFullYear()
  const month = cursor.getMonth() + 1
  const days = new Date(year, month, 0).getDate()
  const firstWeekday = new Date(year, month - 1, 1).getDay()
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(cursor)
  const moveMonth = (offset: number) => setCursor(new Date(year, month - 1 + offset, 1))

  return <section className="summary" aria-label="Month calendar">
    <div className="summary-heading"><button className="mini-month-control" type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}><ChevronLeft size={14} /></button><AnimatePresence mode="wait" initial={false}><m.h2 key={monthName} {...presence} transition={motionTransition}>{monthName}</m.h2></AnimatePresence><button className="mini-month-control" type="button" aria-label="Next month" onClick={() => moveMonth(1)}><ChevronRight size={14} /></button></div>
    <div className="calendar-weekdays" aria-hidden="true">{['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, index) => <span key={`${day}-${index}`}>{day}</span>)}</div>
    <LayoutGroup id="month-picker"><div className="minical">{Array.from({ length: firstWeekday }, (_, index) => <span className="calendar-blank" aria-hidden="true" key={`blank-${index}`} />)}{Array.from({ length: days }, (_, index) => {
      const date = `${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`
      const day = records[date]
      const state = mark(day)
      const noteState = state === 'both' ? 'Green and red notes' : state === 'green' ? 'Green note' : state === 'red' ? 'Red note' : 'No notes'
      const isSelected = selected === date
      return <m.button type="button" className={`calendar-day ${state}`} onClick={() => selectDate(date)} aria-label={`${noteState}. Open ${label(date)}`} aria-pressed={isSelected} title={noteState} disabled={date > isoToday()} key={date}>{isSelected && <m.span className="selected-day-marker" layoutId="selected-day" transition={motionTransition} />}<span className="date-number">{index + 1}</span></m.button>
    })}</div></LayoutGroup>
    <div className="calendar-key" aria-label="Calendar key"><span><i className="calendar-key-swatch green" aria-hidden="true" />Green</span><span><i className="calendar-key-swatch red" aria-hidden="true" />Red</span><span><i className="calendar-key-swatch both" aria-hidden="true" />Both</span></div>
  </section>
}
function ReflectionExcerpt({ text, query, enabled }: { text: string; query: string; enabled: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const shortened = enabled && text.length > 180
  const matchIndex = query ? text.toLocaleLowerCase().indexOf(query) : 0
  const start = Math.max(0, matchIndex - 60)
  const end = Math.min(text.length, start + Math.max(180, query.length + 60))
  const excerpt = `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
  const visibleText = shortened && !expanded ? excerpt : text
  const parts = query
    ? visibleText.split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')})`, 'giu'))
    : [visibleText]

  return <span className="reflection-excerpt">
    {parts.map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part)}
    {shortened && <button type="button" className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show less' : 'Read full note'}
    </button>}
  </span>
}

function Reflections({ selected, records }: { selected: string; records: Records }) {
  const [cursor, setCursor] = useState(() => new Date(`${selected.slice(0, 7)}-01T12:00:00`))
  const [currentYear] = useState(() => new Date().getFullYear())
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ReflectionFilter>('all')
  const year = cursor.getFullYear()
  const recordYears = Object.keys(records).map(date => Number(date.slice(0, 4)))
  const firstYear = Math.min(currentYear, year, ...recordYears)
  const lastYear = Math.max(currentYear, year, ...recordYears)
  const month = cursor.getMonth() + 1
  const monthPrefix = `${year}-${String(month).padStart(2, '0')}`
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(cursor)
  const entries = Object.entries(records).filter(([date, entry]) => date.startsWith(monthPrefix) && (entry.green || entry.red)).sort(([first], [second]) => first.localeCompare(second))
  const bothNoteDays = entries.filter(([, entry]) => Boolean(entry.green && entry.red)).length
  const greenNoteDays = entries.filter(([, entry]) => Boolean(entry.green)).length
  const redNoteDays = entries.filter(([, entry]) => Boolean(entry.red)).length
  const recapPrompt = bothNoteDays > 0
    ? 'Some days held both a bright moment and something hard. Both can be true.'
    : greenNoteDays > 0 && redNoteDays === 0
      ? 'What went well has a place to stay.'
      : redNoteDays > 0 && greenNoteDays === 0
        ? 'Hard days deserve a place to be named.'
        : entries.length > 0
          ? 'Your notes do not need to add up to anything.'
          : 'There is still room to begin, whenever you want to.'
  const searchTerm = query.trim().toLocaleLowerCase()
  const isSearching = Boolean(searchTerm || filter !== 'all')
  const searchEntries = isSearching
    ? Object.entries(records).filter(([, entry]) => entry.green || entry.red).sort(([first], [second]) => second.localeCompare(first))
    : entries
  const matchingEntries = searchEntries.filter(([date, entry]) => {
    const hasFilterMatch = filter === 'all'
      || filter === 'green' && Boolean(entry.green)
      || filter === 'red' && Boolean(entry.red)
      || filter === 'both' && Boolean(entry.green && entry.red)
    const searchableText = `${label(date)} ${entry.green ? `green ${entry.green}` : ''} ${entry.red ? `red ${entry.red}` : ''}`.toLocaleLowerCase()
    return hasFilterMatch && searchableText.includes(searchTerm)
  })
  const moveMonth = (offsetBy: number) => setCursor(new Date(year, month - 1 + offsetBy, 1))

  return <>
    <header className="calendar-header">
      <div><h1>{isSearching ? 'Search your notes.' : 'Read the month back.'}</h1><p>{isSearching ? 'Every saved note, newest first.' : 'Your notes, in date order.'}</p></div>
      {!isSearching && <div className="month-controls"><button className="icon-control" type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}><ChevronLeft size={18} /></button><div className="month-picker"><select aria-label="Reflection month" value={month} onChange={event => setCursor(new Date(year, Number(event.target.value) - 1, 1))}>{Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(2000, index, 1))}</option>)}</select><select aria-label="Reflection year" value={year} onChange={event => setCursor(new Date(Number(event.target.value), month - 1, 1))}>{Array.from({ length: lastYear - firstYear + 1 }, (_, index) => <option key={index} value={lastYear - index}>{lastYear - index}</option>)}</select></div><button className="icon-control" type="button" aria-label="Next month" onClick={() => moveMonth(1)}><ChevronRight size={18} /></button></div>}
    </header>
    {!isSearching && <section className="monthly-recap" aria-label={`${monthName} recap`}><div><h2>{entries.length ? `You left yourself notes on ${entries.length} ${entries.length === 1 ? 'day' : 'days'} this month.` : 'Nothing was written this month.'}</h2>{bothNoteDays > 0 && <p>{bothNoteDays === 1 ? 'One day held both green and red notes.' : `${bothNoteDays} days held both green and red notes.`}</p>}</div><p className="recap-prompt">{recapPrompt}</p></section>}
    <AnimatePresence mode="wait" initial={false}>
      <m.div key={monthPrefix} className="reflection-index" {...presence} transition={motionTransition}>
        <section className="reflection-feed" aria-label="Notes">
          <div className="reflection-tools"><label className="reflection-search"><Search size={16} aria-hidden /><span className="sr-only">Search every saved note</span><input type="search" value={query} onInput={(event) => setQuery(event.currentTarget.value)} placeholder="Search every saved note" /></label><div className="reflection-filters" aria-label="Filter notes">{(['all', 'green', 'red', 'both'] as const).map((option) => <button className={filter === option ? 'active' : ''} type="button" aria-pressed={filter === option} onClick={() => setFilter(option)} key={option}>{option === 'all' ? 'All' : option[0].toUpperCase() + option.slice(1)}</button>)}</div></div>
          {isSearching && <div className="reflection-results">
            <span role="status">{matchingEntries.length} matching {matchingEntries.length === 1 ? 'day' : 'days'} across all notes</span>
            <button className="quiet-button" onClick={() => { setQuery(''); setFilter('all') }}>Clear search and filters</button>
          </div>}
          {matchingEntries.length ? <div className="reflection-list"><AnimatePresence initial={false} mode="popLayout">{matchingEntries.map(([date, entry]) => {
            const formattedDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', weekday: 'short', year: isSearching ? 'numeric' : undefined }).format(new Date(`${date}T12:00:00`))
            return <m.article layout="position" className="reflection-day" key={date} {...dayPresence} exit={{ opacity: 0, y: -2 }} transition={motionTransition}><time dateTime={date}>{formattedDate}</time><div className="reflection-day-content">{entry.green && <p className="reflection-note tone-green"><b>GREEN</b><ReflectionExcerpt key={`green-${isSearching}-${searchTerm}`} text={entry.green} query={searchTerm} enabled={isSearching} /></p>}{entry.red && <p className="reflection-note tone-red"><b>RED</b><ReflectionExcerpt key={`red-${isSearching}-${searchTerm}`} text={entry.red} query={searchTerm} enabled={isSearching} /></p>}</div></m.article>
          })}</AnimatePresence></div> : <m.p className="reflection-empty" {...presence} transition={motionTransition}>{searchEntries.length ? <>No notes match that yet.<br /><span>Try another word or clear the filters.</span></> : isSearching ? 'No saved notes yet.' : 'No notes this month.'}</m.p>}
        </section>
      </m.div>
    </AnimatePresence>
  </> }
function Settings({ userId, privacyKey, email, theme, setTheme, records, forgetDevice, requestLogout }: { userId: string; privacyKey: CryptoKey; email: string; theme: Theme; setTheme: (theme: Theme) => void; records: Records; forgetDevice: () => void; requestLogout: () => void }) {
  const [passwordMessage, setPasswordMessage] = useState<Message>(null)
  const [exportMessage, setExportMessage] = useState<Message>(null)
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [editingPassword, setEditingPassword] = useState(false)
  const [updatingPassword, setUpdatingPassword] = useState(false)
  const [deviceStatus, setDeviceStatus] = useState('Checking this browser…')
  useEffect(() => {
    let active = true
    let checkVersion = 0
    const checkDevice = async () => {
      const version = ++checkVersion
      try {
        const rememberedKey = await loadRememberedKey(userId)
        const verifier = await createVerifier(privacyKey, userId)
        const remembered = rememberedKey && await verifyPrivacyKey(rememberedKey, verifier, userId)
        if (active && version === checkVersion) {
          setDeviceStatus(remembered ? 'This browser is remembered.' : 'This browser needs your recovery phrase next time.')
        }
      } catch {
        if (active && version === checkVersion) setDeviceStatus('We could not check whether this browser is remembered.')
      }
    }
    void checkDevice()
    window.addEventListener('focus', checkDevice)
    return () => {
      active = false
      window.removeEventListener('focus', checkDevice)
    }
  }, [privacyKey, userId])
  const updatePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const policyMessage = passwordPolicyMessage(assessPassword(newPassword, email))
    if (policyMessage) { setPasswordMessage({ tone: 'error', text: policyMessage }); return }
    if (newPassword !== confirmation) { setPasswordMessage({ tone: 'error', text: 'The passwords do not match.' }); return }
    setUpdatingPassword(true)
    setPasswordMessage(null)
    const { error } = await supabase!.auth.updateUser({ password: newPassword })
    setUpdatingPassword(false)
    if (error) { setPasswordMessage({ tone: 'error', text: 'We could not update your password. Please try again.' }); return }
    setNewPassword('')
    setConfirmation('')
    setEditingPassword(false)
    setPasswordMessage({ tone: 'success', text: 'Password updated.' })
  }
  const cancelPasswordChange = () => {
    setNewPassword('')
    setConfirmation('')
    setPasswordMessage(null)
    setEditingPassword(false)
  }
  const downloadRecords = (format: 'csv' | 'json') => {
    const rows = exportRows(records)
    if (!rows.length) { setExportMessage({ tone: 'error', text: 'There are no saved notes to export yet.' }); return }

    const content = format === 'json'
      ? JSON.stringify({ exported_at: new Date().toISOString(), records: rows }, null, 2)
      : ['date,green_note,red_note', ...rows.map((record) => [record.date, escapeCsv(record.green), escapeCsv(record.red)].join(','))].join('\n')
    const blob = new Blob([format === 'csv' ? `\ufeff${content}` : content], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `greenred-records-${isoToday()}.${format}`
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    setExportMessage({ tone: 'success', text: `${format.toUpperCase()} export downloaded.` })
  }
  const hasRecords = exportRows(records).length > 0
  return <>
    <header className="settings-header"><div><h1>Settings</h1><p>Choose what feels right for your private record.</p></div></header>
    <section className="settings" aria-label="Account settings">
      <section className="settings-row account-setting">
        <div className="settings-row-title"><h2><UserRound size={18} aria-hidden />Account</h2><p>Your record is connected to this signed-in account.</p></div>
        <div className="settings-row-content"><p className="account-email">{email}</p><small>Saved notes stay linked to this account.</small></div>
      </section>
      <section className="settings-row appearance-setting">
        <div className="settings-row-title"><h2>{theme === 'system' ? <LaptopMinimal size={18} aria-hidden /> : theme === 'dark' ? <Moon size={18} aria-hidden /> : <Sun size={18} aria-hidden />}Appearance</h2><p>Choose a theme, or follow your device’s appearance.</p></div>
        <div className="settings-row-content"><select className="theme-select" aria-label="Theme" value={theme} onChange={(event) => setTheme(event.target.value as Theme)}><option value="light">Light</option><option value="dark">Dark</option><option value="system">Use device theme</option></select></div>
      </section>
      <section className="settings-row privacy-setting">
        <div className="settings-row-title"><h2><ShieldCheck size={18} aria-hidden />Recovery &amp; devices</h2><p>Keep access to your encrypted notes.</p></div>
        <div className="settings-row-content recovery-settings">
          <p className="remembered-status" role="status"><LaptopMinimal size={18} aria-hidden />{deviceStatus}</p>
          <p className="recovery-copy">Your password signs you in. Your saved recovery phrase unlocks your notes on another browser or after browser data is cleared.</p>
          <details className="recovery-help">
            <summary>Open your notes on another device</summary>
            <ol>
              <li>Open GreenRed on the new device and sign in to this account.</li>
              <li>Enter your saved recovery phrase when asked to unlock your notes. Older accounts use their original Privacy Key.</li>
              <li>Once unlocked, that browser remembers your notes too. Use “Forget this device” when leaving a shared device.</li>
            </ol>
          </details>
          <details className="recovery-help">
            <summary>Can’t find your recovery phrase?</summary>
            <p>Keep this browser’s data and remembered key while you look for your saved copy. You can export your readable notes from Your data below.</p>
            <p>If you lose both your phrase and access to a remembered browser, GreenRed cannot recover the encrypted notes. Resetting your account password does not replace the phrase.</p>
          </details>
          <button className="quiet-button" type="button" onClick={forgetDevice}><LockKeyhole size={16} aria-hidden />Forget this device</button>
        </div>
      </section>
      <section className="settings-row settings-password">
        <div className="settings-row-title"><h2><KeyRound size={18} aria-hidden />Password</h2><p>Change it only when you need to.</p></div>
        <div className="settings-row-content">
          <AnimatePresence mode="wait" initial={false}>{editingPassword ? <m.form key="password-form" className="settings-password-form" onSubmit={(event) => void updatePassword(event)} {...dayPresence} transition={motionTransition}><label><span>New password</span><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" minLength={passwordMinimumLength} required /></label><PasswordGuidance password={newPassword} email={email} confirmation={confirmation} /><label><span>Confirm new password</span><input type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={passwordMinimumLength} required /></label><div className="password-actions"><button className="primary" disabled={updatingPassword}><KeyRound size={16} aria-hidden />{updatingPassword ? 'Updating…' : 'Update password'}</button><button className="quiet-button" type="button" onClick={cancelPasswordChange} disabled={updatingPassword}>Cancel</button></div></m.form> : <m.div key="password-action" {...presence} transition={motionTransition}><button className="quiet-button" type="button" onClick={() => { setPasswordMessage(null); setEditingPassword(true) }}><KeyRound size={16} aria-hidden />Change password</button></m.div>}</AnimatePresence>
          <AnimatePresence mode="wait" initial={false}>{passwordMessage && <m.p key={passwordMessage.text} className={`status-message settings-message ${passwordMessage.tone}`} {...presence} transition={motionTransition} role={passwordMessage.tone === 'error' ? 'alert' : 'status'}>{passwordMessage.text}</m.p>}</AnimatePresence>
        </div>
      </section>
      <section className="settings-row settings-export">
        <div className="settings-row-title"><h2><Download size={18} aria-hidden />Your data</h2><p>Keep a private copy of every note you have saved.</p></div>
        <div className="settings-row-content"><div className="export-actions" aria-label="Download your notes"><button className="quiet-button" type="button" onClick={() => downloadRecords('csv')} disabled={!hasRecords}><FileSpreadsheet size={16} aria-hidden />Download CSV</button><button className="quiet-button" type="button" onClick={() => downloadRecords('json')} disabled={!hasRecords}><FileJson size={16} aria-hidden />Download JSON</button></div><small className="export-note"><ShieldCheck size={15} aria-hidden />Your export is assembled in this browser.</small><AnimatePresence mode="wait" initial={false}>{exportMessage && <m.p key={exportMessage.text} className={`status-message settings-message ${exportMessage.tone}`} {...presence} transition={motionTransition} role={exportMessage.tone === 'error' ? 'alert' : 'status'}>{exportMessage.text}</m.p>}</AnimatePresence></div>
      </section>
      <section className="settings-row sign-out-setting">
        <div className="settings-row-title"><h2><LogOut size={18} aria-hidden />Session</h2><p>Sign out of this device. Your saved notes will remain in your account.</p></div>
        <div className="settings-row-content"><button className="danger" type="button" onClick={requestLogout}><LogOut size={16} aria-hidden />Sign out</button></div>
      </section>
    </section>
  </> }
