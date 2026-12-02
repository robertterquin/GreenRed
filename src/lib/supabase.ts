import { GoTrueClient } from '@supabase/auth-js'
import { PostgrestClient } from '@supabase/postgrest-js'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
// Capture the redirect before Auth consumes and clears the URL fragment.
export const isPasswordRecoveryRedirect = new URLSearchParams(window.location.hash.slice(1)).get('type') === 'recovery'

const missingValues = [
  !url && 'VITE_SUPABASE_URL',
  !publishableKey && 'VITE_SUPABASE_PUBLISHABLE_KEY',
].filter(Boolean)

const validUrl = (() => {
  if (!url) return false
  try { new URL(url); return true } catch { return false }
})()

export const isSupabaseConfigured = missingValues.length === 0 && validUrl

export const supabaseConfigurationMessage = missingValues.length
  ? `Missing ${missingValues.join(' and ')}.`
  : validUrl
    ? ''
    : 'VITE_SUPABASE_URL is not a valid URL.'

const createGreenRedClient = (supabaseUrl: string, key: string) => {
  const projectRef = new URL(supabaseUrl).hostname.split('.')[0]
  const auth = new GoTrueClient({
    url: `${supabaseUrl}/auth/v1`,
    headers: { apikey: key },
    storageKey: `sb-${projectRef}-auth-token`,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  })

  const database = new PostgrestClient(`${supabaseUrl}/rest/v1`, {
    headers: { apikey: key },
    schema: 'public',
    wrapFetch: (request) => async (input, init) => {
      const { data } = await auth.getSession()
      const headers = new Headers(init?.headers)
      headers.set('apikey', key)
      headers.set('Authorization', `Bearer ${data.session?.access_token ?? key}`)
      return request(input, { ...init, headers })
    },
  })

  return {
    auth,
    from: database.from.bind(database),
    rpc: database.rpc.bind(database),
  }
}

export const supabase = isSupabaseConfigured && url && publishableKey
  ? createGreenRedClient(url, publishableKey)
  : null
