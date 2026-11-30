import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()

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

export const supabase = isSupabaseConfigured && url && publishableKey
  ? createClient(url, publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null
