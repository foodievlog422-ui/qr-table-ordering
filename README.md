# QR Table Ordering — Restaurant SaaS

Multi-restaurant QR table-ordering system. Customer table par laga QR scan karta hai,
bina login menu se order karta hai, order seedha kitchen portal me jata hai.
Restaurant owner apna menu, tables ke QR aur kitchen logins khud handle karta hai.
System owner (Super Admin) har restaurant ka monthly subscription price set karta hai.

## Routes (links)

| Link | Kaun use karega |
|---|---|
| `/t/:restaurant/:tableCode` | Customer (table QR yahi kholta hai; code permanent random hai, table rename karne par bhi printed QR chalta hai) |
| `/join` | Restaurant owner signup (ye link Super Admin dashboard se copy karke bhejo) |
| `/owner` | Restaurant owner login + admin panel |
| `/kitchen` | Kitchen staff login |
| `/superadmin` | System owner dashboard (pehli baar kholne par one-time account setup) |
| `/` | Home / demo |

## Demo restaurant

- **Spice Route (Demo)** — 10 items, Tables 1–6, customer demo ke liye viewable/orderable.
- Production me demo owner/kitchen login **band** hai (koi default password seed nahi hota;
  purane demo login deploy par disable ho jate hain). Demo restaurant Super Admin
  dashboard se delete kiya ja sakta hai.

## Environment variables (Vercel me set karo)

| Name | Zaruri? | Matlab |
|---|---|---|
| `DATABASE_URL` | Haan | Postgres connection string (Supabase pooled connection string) |
| `SESSION_SECRET` | Haan | Lambi random string (login session sign karne ke liye) |
| `PUBLIC_URL` | Optional | Apna domain, jaise `https://your-domain.com` (QR links ke liye; na ho to request ka origin use hota hai) |

App pehli baar chalne par apni tables khud bana leta hai (apna alag `qrord` schema,
dusri apps se takrayega nahi) aur demo restaurant seed kar deta hai. Kuch manually
SQL chalane ki zarurat nahi.

## Local chalana

```bash
npm install
npm start
# http://localhost:3000
```

Local me `DATABASE_URL` na ho to app ek local SQLite file (`local-dev.db`) use karta hai
sirf testing ke liye. Production (Vercel) me hamesha Postgres use hota hai.

## Vercel par live karna (Rs.0)

1. Ye repo Vercel me import karo (framework preset: Other).
2. Supabase me ek project banao, wahan se **pooled** connection string copy karo.
3. Vercel project settings me env vars set karo: `DATABASE_URL`, `SESSION_SECRET`
   (aur domain ho to `PUBLIC_URL`).
4. Deploy karo.
5. **Sabse pehle khud `/superadmin` kholkar apna Super Admin account banao** —
   ye setup sirf ek baar hota hai, isliye link kisi ko bhejne se pehle ye kar lo.
6. Dashboard se owner signup link copy karke restaurant owners ko bhejo.
7. Naya restaurant signup karega to inactive rahega; tum dashboard se price set karke
   "Mark paid" / Activate karoge tabhi uske customers order kar payenge.

Subscription ka paisa online gateway se nahi aata — UPI/cash me lekar dashboard me
"Mark paid" se record karo, paid-until date apne aap badh jayegi. Expiry date ke baad
ordering apne aap band ho jati hai.

## Safety rules (built-in)

- Order "Placed" se shuru hota hai; kitchen confirm kare tabhi banta hai.
- Ek table/device se short time me zyada order block (fake order protection).
- Har restaurant ka data alag; server login account se check karta hai.
- Total price server calculate karta hai, browser ki price par bharosa nahi.
- Stock order par ghatta hai, reject par wapas; zero stock = Sold Out; last item do baar nahi bikta.
- Purane orders me item ka naam/price save rehta hai; menu badalne se purana order nahi badalta.
- Passwords hash hote hain; galat login baar-baar karne par 10 minute lock.
- Inactive/expired restaurant ke naye order server rok deta hai; staff login karke purane order pure kar sakta hai.

## Security
- MFA (authenticator app) Super Admin + Owner dashboard ke Security panel se on karo; recovery codes safe rakho.
- Security audit log Super Admin dashboard me dikhta hai.
- Backup/privacy/secret-rotation procedure: `docs/SECURITY-OPERATIONS.md`
- Security tests: `node tests/security.test.js` (synthetic local data only)
