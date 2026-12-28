# Deploy RuleFence to Vercel

This guide takes **RuleFence** live on **Vercel** with **Neon Postgres**, while keeping local SQLite development zero-setup (`prisma/schema.prisma` remains `sqlite` locally; `scripts/build-vercel.mjs` generates a PostgreSQL schema automatically during Vercel builds).

> **Important:** Vercel hosts the **web app** (Admin UI, OAuth, webhooks, rule CRUD, metafield sync). The **Shopify Function** (`extensions/rulefence-validator`) is deployed directly to Shopify via `shopify app deploy`.

---

## 1. Import the Repo on Vercel

1. Go to [vercel.com/new](https://vercel.com/new) and import **`jignesh-11/RuleFence`** (`main`).
2. Confirm detected settings (read automatically from `vercel.json`):
   - **Framework Preset:** React Router
   - **Install Command:** `npm ci`
   - **Build Command:** `npm run build:vercel`
   - **Node.js Version:** `22.x` (or `24.x`, matching `package.json` `engines`)

---

## 2. Add Neon Postgres (Free Tier)

1. In your Vercel project, go to **Storage** → **Create Database** → **Neon** (Postgres).
2. Connect it to the project (Production + Preview). Vercel automatically injects `DATABASE_URL` (and `DATABASE_URL_UNPOOLED` for DDL/schema sync).

> `scripts/build-vercel.mjs` runs `prisma db push --skip-generate` automatically during **Production** builds using `DATABASE_URL_UNPOOLED` (falling back to `DATABASE_URL`). It never passes `--accept-data-loss`.

---

## 3. Set Environment Variables on Vercel

In **Project Settings → Environment Variables** (add to **Production**):

| Variable | Value |
| :--- | :--- |
| `SHOPIFY_API_KEY` | `360c0e56937500d4b8073c8906a45e40` (from Shopify Dev Dashboard → RuleFence → Settings) |
| `SHOPIFY_API_SECRET` | Your app's **Client secret** from Shopify Dev Dashboard (keep secret — never commit or paste in chat) |
| `SCOPES` | `read_validations,write_validations` |
| `SHOPIFY_APP_URL` | Your assigned Vercel production URL, e.g. `https://rule-fence.vercel.app` (no trailing slash) |

> Leave `NODE_ENV` unset in Vercel Environment Variables — Vercel automatically runs production builds with `devDependencies` (needed for `vite`) and sets `NODE_ENV=production` at runtime.

> If your first deploy ran before you knew the final `*.vercel.app` URL, set `SHOPIFY_APP_URL` after the first deploy and trigger **Redeploy**.

---

## 4. Point Shopify to Your Live Vercel URL & Deploy the Function

After Vercel gives you `https://<your-app>.vercel.app`:

1. Update `shopify.app.toml`:
   ```toml
   application_url = "https://<your-app>.vercel.app"

   [auth]
   redirect_urls = [
     "https://<your-app>.vercel.app/auth/callback"
   ]
   ```
   *(Keep `automatically_update_urls_on_dev = true` so `shopify app dev` still works for local tunnel testing — or create a separate `shopify.app.production.toml` if you prefer.)*

2. Deploy config + `rulefence-validator` Function Wasm to Shopify:
   ```bash
   shopify app deploy
   ```

3. Verify the live site:
   - Open `https://<your-app>.vercel.app/` → returns HTTP `200`.
   - Open **`jignesh-demo.myshopify.com`** → **Apps → RuleFence** (without running `shopify app dev`).
   - Create a temporary rule, verify checkout validation works on the storefront, then delete it.
