export type EncryptedRecordPayload = {
  entry_date: string
  green_note: string
  red_note: string
}

type Ciphertext = { ciphertext: string; iv: string }

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const verifier = 'greenred:private-record:v1'
const deviceDatabaseName = 'greenred-private-records'
const deviceStoreName = 'remembered-keys'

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

const importAesKey = (raw: BufferSource) => crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])

const openDeviceDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(deviceDatabaseName, 1)
  request.onupgradeneeded = () => { request.result.createObjectStore(deviceStoreName) }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('Device storage could not be opened.'))
})

export const loadRememberedKey = async (userId: string): Promise<CryptoKey | null> => {
  const database = await openDeviceDatabase()
  return new Promise((resolve, reject) => {
    const request = database.transaction(deviceStoreName, 'readonly').objectStore(deviceStoreName).get(userId)
    request.onsuccess = () => { database.close(); resolve((request.result as CryptoKey | undefined) ?? null) }
    request.onerror = () => { database.close(); reject(request.error ?? new Error('Device key could not be read.')) }
  })
}

export const rememberKeyOnDevice = async (userId: string, key: CryptoKey) => {
  const database = await openDeviceDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(deviceStoreName, 'readwrite')
    transaction.objectStore(deviceStoreName).put(key, userId)
    transaction.oncomplete = () => { database.close(); resolve() }
    transaction.onerror = () => { database.close(); reject(transaction.error ?? new Error('Device key could not be saved.')) }
    transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error('Device key storage was interrupted.')) }
  })
}

export const forgetRememberedKey = async (userId: string) => {
  const database = await openDeviceDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(deviceStoreName, 'readwrite')
    transaction.objectStore(deviceStoreName).delete(userId)
    transaction.oncomplete = () => { database.close(); resolve() }
    transaction.onerror = () => { database.close(); reject(transaction.error ?? new Error('Device key could not be removed.')) }
    transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error('Device key removal was interrupted.')) }
  })
}

const loadRecoveryTools = async () => {
  const [{ generateMnemonic, mnemonicToSeedWebcrypto, validateMnemonic }, { wordlist }] = await Promise.all([
    import('@scure/bip39'),
    import('@scure/bip39/wordlists/english.js'),
  ])
  return { generateMnemonic, mnemonicToSeedWebcrypto, validateMnemonic, wordlist }
}

export const createRecoveryPhrase = async () => {
  const { generateMnemonic, wordlist } = await loadRecoveryTools()
  return generateMnemonic(wordlist, 128)
}

export const importRecoveryPhrase = async (input: string) => {
  const { mnemonicToSeedWebcrypto, validateMnemonic, wordlist } = await loadRecoveryTools()
  const phrase = input.trim().toLowerCase().replace(/\s+/gu, ' ')
  if (!validateMnemonic(phrase, wordlist)) throw new Error('That recovery phrase is not recognised.')
  const seed = await mnemonicToSeedWebcrypto(phrase)
  try {
    return await importAesKey(seed.slice(0, 32))
  } finally {
    seed.fill(0)
  }
}

// Kept only to let existing early adopters continue using their original key.
export const importLegacyPrivacyKey = async (input: string) => {
  const normalized = input.replace(/[\s·.]/gu, '')
  const raw = fromBase64Url(normalized)
  if (raw.byteLength !== 32) throw new Error('A Privacy Key must contain 32 random bytes.')
  return importAesKey(raw)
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
