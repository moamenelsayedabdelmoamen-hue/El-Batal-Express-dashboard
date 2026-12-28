# Daily analytics setup (experimental — no production activation)

This guide prepares the two server-side secrets and the database uniqueness check.
Nothing in this guide is executed by CI. Do not put either secret in source control,
Vite environment variables, Android apps, or client-side configuration.

## 1. Check the daily_orders conflict key in Supabase

Open Supabase SQL Editor and run this read-only query first:

```sql
SELECT merchant_ref, order_date, COUNT(*) AS duplicate_count
FROM public.daily_orders
GROUP BY merchant_ref, order_date
HAVING COUNT(*) > 1;
```

The query must return zero rows. If it returns rows, stop and reconcile them
manually before creating the unique index.

If it returns zero rows, review and run:
`supabase/migrations/20261228_daily_orders_unique_key.sql`

This creates the unique key required by the REST upsert:
`(merchant_ref, order_date)`.

## 2. Create the HMAC secret without printing it

Run in a trusted shell where gcloud is authenticated to the Firebase project's
Google Cloud project:

```bash
openssl rand -base64 48 | tr -d '\\n' | gcloud secrets create ANALYTICS_HMAC_SECRET --project=el-batal-express-956ae --data-file=-
```

For rotation, use `gcloud secrets versions add ANALYTICS_HMAC_SECRET ...`
with a newly generated value. Do not reuse the Supabase API key as the HMAC key.

## 3. Store the Supabase server key

In Supabase Dashboard, copy the server-side service-role/secret key from the
project API settings. Do not paste it into ChatGPT, GitHub, source files, or
Vite variables.

In a trusted terminal, use a hidden prompt and pipe the value directly to
Secret Manager (the value is not part of shell history):

```bash
read -rsp "Supabase server key: " SUPABASE_SERVER_KEY; echo
printf '%s' "$SUPABASE_SERVER_KEY" | gcloud secrets create SUPABASE_ANALYTICS_SERVER_KEY --project=el-batal-express-956ae --data-file=-
unset SUPABASE_SERVER_KEY
```

If the secret already exists, add a new version instead of creating it again.

## 4. Do not grant broad access yet

Before granting Secret Accessor, identify the exact runtime service account
for the eventual analytics function. Grant access only to that service account
and only to these two secrets. Do not grant project-wide access.

## Current boundary

The repository currently contains tested pure aggregation and REST adapter
modules, but no scheduled trigger or Firestore listener that calls them.
Do not deploy or activate a sync until:
- the duplicate check is clean and the unique index exists;
- both secrets exist and access is scoped to the function service account;
- the exact Firestore query window and pagination strategy are reviewed;
- a dry-run on a small sample is checked before enabling writes.
