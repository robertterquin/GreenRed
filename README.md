# GreenRed

A private daily check-in for what went well and what felt hard. GreenRed keeps one optional green note and one optional red note per day, without streaks or scores.

## Live app

[greenred.vercel.app](https://greenred.vercel.app)

## Run locally

```bash
npm install
npm run dev
```

Create `web/.env.local` from [web/.env.example](web/.env.example) and add your Supabase project URL and publishable key. These values are browser-visible configuration; never add a Supabase service-role key to the app.

## Deployments

The Vercel project is `greenred`, with `web` as its root directory. It requires these Config environment variables in Development, Preview, and Production:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Before relying on password-reset emails in production, set **Supabase Dashboard → Authentication → URL Configuration** as follows:

- Site URL: `https://greenred.vercel.app`
- Redirect URLs: `https://greenred.vercel.app/**`, `http://localhost:5173/**`, and `https://*-robertterquin.vercel.app/**`

Supabase recommends an exact Site URL for production, with a wildcard only for preview deployments. See its [redirect URL guidance](https://supabase.com/docs/guides/auth/redirect-urls).
