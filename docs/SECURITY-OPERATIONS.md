# Tableflow — Security Operations (backup, privacy, rotation, incident)

## Secrets
- Env vars only: `DATABASE_URL`, `SESSION_SECRET`, optional `PUBLIC_URL`, optional `DB_SSL_STRICT=1`.
- Never commit `.env`; never put secrets in frontend, logs, screenshots or chat.
- Rotate `SESSION_SECRET`: set a new long random value in Vercel → redeploy. Effect: all logins + order-status links reset (users log in again). Do this if a secret may have leaked.
- Rotate DB password: in Neon/Supabase console reset DB password → update `DATABASE_URL` in Vercel → redeploy → verify demo menu + one login.
- Super Admin: claim `/superadmin` first, use a strong unique password, then enable MFA (Owner/Super dashboard → Security panel) and store recovery codes offline.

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
