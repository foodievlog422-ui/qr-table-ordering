# Tableflow — Security Operations (backup, privacy, rotation, incident)

## Secrets
- Env vars only: `DATABASE_URL`, `SESSION_SECRET`, optional `PUBLIC_URL`, optional `DB_SSL_STRICT=1`, and `SUPERADMIN_BOOTSTRAP_SECRET` (only during first-superadmin setup, see below).
- Never commit `.env`; never put secrets in frontend, logs, screenshots or chat.
- Rotate `SESSION_SECRET`: set a new long random value in Vercel → redeploy. Effect: all logins + order-status links reset (users log in again). Do this if a secret may have leaked.
- Rotate DB password: in Neon/Supabase console reset DB password → update `DATABASE_URL` in Vercel → redeploy → verify demo menu + one login.
- Super Admin: use a strong unique password, then enable MFA (Owner/Super dashboard → Security panel) and store recovery codes offline.

## First Super Admin setup (bootstrap secret) — only if DB is fresh/reset
Since 2026-12-22 the setup endpoint is fail-closed: nobody can create the
first Super Admin unless they present the one-time bootstrap secret. While a
Super Admin already exists (normal production state), setup is permanently
disabled and `SUPERADMIN_BOOTSTRAP_SECRET` does not need to be set at all.

If the database is ever reset and no Super Admin exists:
1. In Vercel → project `qr-table-ordering` → Settings → Environment
   Variables, add `SUPERADMIN_BOOTSTRAP_SECRET` = a long random value you
   generate yourself (minimum 32 characters; longer is better, e.g. 48+
   random letters/numbers). Never share it in chat/screenshots.
2. Redeploy (Vercel → Deployments → Redeploy, or push any commit) so the
   function picks up the new env var.
3. Open `/superadmin`, enter the bootstrap secret + your username + a strong
   password, and create the account. Wrong-secret and disabled-setup
   attempts are recorded in Super Admin → Security events (the secret itself
   is never logged).
4. Immediately after setup succeeds, DELETE `SUPERADMIN_BOOTSTRAP_SECRET`
   from Vercel env (or rotate it to a new random value) and redeploy again.
   Setup is already disabled once the admin exists, but removing the secret
   means it can never be reused if the DB is reset again later.
5. Log in and enable MFA; store recovery codes offline.

## Backup & disaster recovery (free-tier reality)
- Provider free tiers (Neon/Supabase) include limited automatic backups/point-in-time windows that vary by plan — verify in the provider console; do not assume.
- Manual export (recommended monthly + before big changes): use provider console backup/export, or `pg_dump "$DATABASE_URL" --schema=qrord -Fc -f tableflow-backup.dump` from a trusted machine. Store the dump encrypted (e.g. password-protected archive) outside the repo, access only for the system owner.
- Restore: create a fresh Postgres DB → `pg_restore --dbname="$NEW_DATABASE_URL" tableflow-backup.dump` → point Vercel `DATABASE_URL` at it → redeploy → verify demo menu, owner login, kitchen orders, super admin list.
- A local synthetic SQLite backup/restore was tested 2026-12-21 (same table codes after restore). Production Postgres restore has NOT been tested — test it once on a throwaway DB before relying on it.
- Retention: keep last 3 monthly dumps; delete older ones.

## Privacy / DPDP notes (not a legal compliance claim)
- Data held: restaurant name, owner name, owner mobile, hashed passwords, menu/tables, orders (items, note, table, device id), subscription payments record, security events (IP, actor, action).
- Customer personal data is minimal: no customer account, name, phone or email is collected. Order notes are free text — owners should not ask customers for sensitive info there.
- Retention/deletion: restaurant deletion (Super Admin) cascades its menu/tables/orders/staff/payments. Security events: review monthly; prune old events manually in DB if they grow (suggested keep 180 days).
- Gaps to close before scale: privacy notice page for owners/customers, data-processing terms with restaurants, breach-notification procedure, formal DPDP review by a professional.

## Incident response (simple)
1. Suspected account compromise: Super Admin deactivates the restaurant; owner resets kitchen passwords; affected user changes password (revokes sessions) and re-enrolls MFA.
2. Suspected secret leak: rotate `SESSION_SECRET` and DB password (above), check Super Admin → Security events.
3. Abuse/spam orders: check security events, regenerate affected table QR codes, deactivate restaurant if needed.
4. Site down: check Vercel deployment status + runtime logs, DB provider status; redeploy last good commit from GitHub.

## Platform controls (external, verify in consoles)
- Vercel: HTTPS/HSTS automatic; DDoS mitigation is provider-level on Vercel's edge (verify current plan features in dashboard — app-level rate limits are implemented in code regardless).
- Database: enable provider backups, restrict console access to owner account with MFA on GitHub/Vercel/DB accounts.
- No WAF rules, CAPTCHA, email/SMS verification or malware scanning are active (paid/external); in-app rate limits + upload validation are the free substitutes.
