import { decryptRecord, encryptRecord } from './record-crypto'

const prefix = (user: string) => `greenred:draft:v1:${user}:`
const storageKey = (user: string, date: string) => prefix(user) + date
const revisions = new Map<string, symbol>()

export function discardDraft(user: string, date: string) {
  const name = storageKey(user, date)
  revisions.delete(name)
  localStorage.removeItem(name)
}

export async function writeDraft(user: string, date: string, key: CryptoKey, green: string, red: string) {
  const name = storageKey(user, date)
  const revision = Symbol()
  revisions.set(name, revision)
  const encrypted = await encryptRecord(key, { entry_date: date, green_note: green, red_note: red }, user)
  if (revisions.get(name) !== revision) return false
  const previous = localStorage.getItem(name)
  const id = previous ? JSON.parse(previous).id : crypto.randomUUID()
  localStorage.setItem(name, JSON.stringify({ ...encrypted, id }))
  return true
}

export function pendingDates(user: string) {
  return Object.keys(localStorage).filter(name => name.startsWith(prefix(user))).map(name => name.slice(prefix(user).length))
}

export async function readDraft(user: string, date: string, key: CryptoKey) {
  const name = storageKey(user, date)
  const raw = localStorage.getItem(name)
  if (!raw) return null
  const envelope = JSON.parse(raw)
  const value = await decryptRecord(key, envelope, user)
  if (value.entry_date !== date || typeof envelope.id !== 'string') throw new Error('Invalid draft')
  return { green: value.green_note, red: value.red_note, id: envelope.id as string,
    acknowledge() { if (localStorage.getItem(name) === raw) localStorage.removeItem(name) } }
}
