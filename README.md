# GreenRed

A private daily check-in for what went well and what felt hard. GreenRed keeps one optional green note and one optional red note per day, without streaks or scores.

## Live app

[greenred.vercel.app](https://greenred.vercel.app)

## Run locally

```bash
npm install
npm run dev
```

Create `.env.local` from [.env.example](.env.example) and add your Supabase project URL and publishable key. These values are browser-visible configuration; never add a Supabase service-role key to the app.

## Private-record encryption

GreenRed encrypts each note in the browser before it is sent to Supabase. A browser remembers its non-exportable encryption key in IndexedDB for normal daily use; Supabase and Vercel never receive that usable key, only ciphertext and record metadata. New browsers use a user-held 12-word Recovery Phrase once, then can remember the record too.

Run the migrations before deploying the encrypted-record release. Existing plaintext records are preserved until their owner explicitly selects **Encrypt and remove originals** in the app; that migration encrypts them in the browser and deletes the plaintext copies atomically. The Recovery Phrase is the only way to open an unremembered device, so users must save it somewhere they control.

## Deployments

The Vercel project is `greenred`, with the repository root as its root directory. It requires these Config environment variables in Development, Preview, and Production:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Before relying on password-reset emails in production, set **Supabase Dashboard → Authentication → URL Configuration** as follows:

- Site URL: `https://greenred.vercel.app`
- Redirect URLs: `https://greenred.vercel.app/**`, `http://localhost:5173/**`, and `https://*-robertterquin.vercel.app/**`

Supabase recommends an exact Site URL for production, with a wildcard only for preview deployments. See its [redirect URL guidance](https://supabase.com/docs/guides/auth/redirect-urls).
