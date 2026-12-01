export type EncryptedRecordPayload = {
  entry_date: string
  green_note: string
  red_note: string
}

type Ciphertext = { ciphertext: string; iv: string }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const verifier = 'greenred:private-record:v1'

const toBase64Url = (value: ArrayBuffer | Uint8Array) => {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
  let binary = ''
  bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

const fromBase64Url = (value: string) => {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error('Invalid Privacy Key format.')
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)
  const binary = atob(padded)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

export const createPrivacyKey = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return toBase64Url(bytes)
}

export const formatPrivacyKey = (key: string) => key.match(/.{1,5}/g)?.join(' · ') ?? key

export const importPrivacyKey = async (input: string) => {
  const normalized = input.replace(/[\s·.]/gu, '')
  const raw = fromBase64Url(normalized)
  if (raw.byteLength !== 32) throw new Error('A Privacy Key must contain 32 random bytes.')
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

const encrypt = async (key: CryptoKey, message: string, userId: string): Promise<Ciphertext> => {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(userId) }, key, encoder.encode(message))
  return { ciphertext: toBase64Url(ciphertext), iv: toBase64Url(iv) }
}

const decrypt = async (key: CryptoKey, payload: Ciphertext, userId: string) => {
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(payload.iv), additionalData: encoder.encode(userId) }, key, fromBase64Url(payload.ciphertext))
  return decoder.decode(plaintext)
}

export const createVerifier = (key: CryptoKey, userId: string) => encrypt(key, verifier, userId)

export const verifyPrivacyKey = async (key: CryptoKey, payload: Ciphertext, userId: string) => (await decrypt(key, payload, userId)) === verifier

export const encryptRecord = (key: CryptoKey, payload: EncryptedRecordPayload, userId: string) => encrypt(key, JSON.stringify(payload), userId)

export const decryptRecord = async (key: CryptoKey, payload: Ciphertext, userId: string): Promise<EncryptedRecordPayload> => {
  const parsed: unknown = JSON.parse(await decrypt(key, payload, userId))
  if (!parsed || typeof parsed !== 'object') throw new Error('The encrypted record is invalid.')
  const record = parsed as Partial<EncryptedRecordPayload>
  if (typeof record.entry_date !== 'string' || typeof record.green_note !== 'string' || typeof record.red_note !== 'string') throw new Error('The encrypted record is invalid.')
  return record as EncryptedRecordPayload
}
