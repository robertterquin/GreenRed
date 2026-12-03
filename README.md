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

## Database access isolation

All three journal tables enable and force Row Level Security. Access requires the signed-in user's `auth.uid()` to match the row's `user_id`. A restrictive ownership policy applies alongside the normal operation policies, so an additional permissive policy cannot grant access to another account's rows.

- Signed-out clients have no journal-table access.
- Signed-in clients can read and manage only their own encrypted records.
- Crypto profiles allow owner reads and initial creation, with no client update or delete permission.
- Legacy plaintext records are owner-readable and deletable for migration; clients cannot create or update them.
- Migration runs with the caller's permissions. Administrative event-trigger helpers are not client RPCs.
- New `public` tables and functions created by `postgres` need explicit client grants.

Project administrators and service-role credentials can bypass RLS. Browser encryption separately keeps saved note contents encrypted in the database. Service-role keys must never be included in the frontend.

Run database regression tests against a local scratch database:

```bash
supabase db start
supabase test db --local
```

The tests use synthetic identities and transaction rollbacks. The isolation suite covers missing identities, forged metadata, cross-user CRUD and upserts, ownership reassignment, function privileges, and accidental broad policies.

## Deployments

The Vercel project is `greenred`, with the repository root as its root directory. It requires these Config environment variables in Development, Preview, and Production:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Before relying on password-reset emails in production, set **Supabase Dashboard → Authentication → URL Configuration** as follows:

- Site URL: `https://greenred.vercel.app`
- Redirect URLs: `https://greenred.vercel.app/**`, `http://localhost:5173/**`, and `https://*-robertterquin.vercel.app/**`

Supabase recommends an exact Site URL for production, with a wildcard only for preview deployments. See its [redirect URL guidance](https://supabase.com/docs/guides/auth/redirect-urls).

## Browser regression tests

```bash
npx playwright install chromium webkit
npm test
```

To use an installed Google Chrome instead of bundled Chromium, run `PW_CHANNEL=chrome npm test`.

The suite runs the built app in Chromium and WebKit with disposable test identities and an isolated local API. It exercises real Web Crypto, IndexedDB, offline service-worker reopening, save/retry, discard, delete/undo, recovery, sign-in/reset callbacks, search, exports, keyboard dialogs, and layouts from 320 to 1440 pixels. The test build uses dummy credentials and writes to `dist-test`; it cannot access production notes. Failed runs retain Playwright traces under `test-results`.

These are browser integration tests, not proof of production email delivery, cross-user RLS, or behavior on physical phones. One tab per browser can write at a time; the waiting tab reloads notes when it gains the writing lock. Concurrent writes from separate devices still require server-side conflict handling and a separate integration test.
