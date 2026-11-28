# PG Manager (Supabase edition)

Mobile app for PG (paying guest) owners to manage rooms, tenants and rent.
**No backend server.** The Expo app talks directly to Supabase:

```
PgManagerMobile (Expo / React Native)  ──supabase-js──►  Supabase
                                                          ├─ Auth (email + password, Google)
                                                          └─ Postgres (profiles, rooms, tenants)
                                                               RLS + triggers + SQL functions
```

Same screens and same business logic as the original `pg_manager` (.NET) app.

## Repository layout

| Path | What it is |
|---|---|
| `supabase/migrations/` | Database: `..._init.sql` (tables, RLS, rent calculation, triggers, RPCs), `..._explicit_grants.sql` (API role privileges) |
| `PgManagerMobile/` | Expo app |
| `PgManagerMobile/.env` | Your Supabase + Google keys (git-ignored). Template: `.env.example` |
| `PgManagerMobile/src/lib/supabase.js` | Supabase client |
| `PgManagerMobile/src/api/api.js` | Data layer (`roomApi`, `tenantApi`), same interface as the old REST client |
| `PgManagerMobile/src/context/AuthContext.js` | Login, sign-up, Google, password reset, profile |

## Setup

### 1. Create the Supabase project
1. Create a project at https://supabase.com/dashboard.
2. Run the schema with **one** of these:
   - **SQL Editor:** run each file in `supabase/migrations/` **in filename order** (`..._init.sql` first, then `..._explicit_grants.sql`).
   - **Supabase CLI:** `supabase link --project-ref <ref>` then `supabase db push`.

### 2. Fill in `PgManagerMobile/.env`
Find the values in Dashboard → Project Settings → API:
```
EXPO_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon public key>
EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=<web client id>.apps.googleusercontent.com
```
Only the **anon** key goes in the app. **Never** use the `service_role` key. RLS protects the data.
Restart Expo after changing `.env` (`npx expo start -c`).

### 3. Email auth (Dashboard → Authentication)
- **Providers → Email:** enabled (on by default).
- **Confirm email:** your choice.
  - **Off:** users are logged in right after sign-up.
  - **On:** users must enter the code emailed to them. The app has a "Verify Email" step.
- **Email Templates.** The app uses **codes**, not links, so no deep links are needed. Add `{{ .Token }}` to these templates:
  - *Confirm signup:* e.g. `<p>Your PG Manager verification code: <b>{{ .Token }}</b></p>`
  - *Reset Password:* e.g. `<p>Your PG Manager password reset code: <b>{{ .Token }}</b></p>`
- **SMTP.** Supabase's built-in mailer allows only a few emails per hour, which is fine for testing.
  For real users, set up custom SMTP under Project Settings → Auth → SMTP (Resend, Brevo, etc. have free tiers).

### 4. Google sign-in (optional)
1. **Google Cloud Console → APIs & Services → Credentials:**
   - Create an **OAuth client ID** of type **Web application** and note the client ID and secret.
   - Create an **OAuth client ID** of type **Android** with package `com.debasish218.pgmanager` and the SHA-1 of your signing key.
     For debug builds: `cd PgManagerMobile/android && ./gradlew signingReport`.
2. **Supabase → Authentication → Providers → Google:** enable it, paste the **Web** client ID and secret,
   and turn on **Skip nonce checks** (needed for native Google sign-in on Android).
3. Put the **Web** client ID in `.env` as `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`.

Google sign-in is a native module, so it **does not work in Expo Go**. Use a development build
(`npx expo run:android`) or an EAS build. Email login works everywhere, including Expo Go.

### 5. Run the app
```bash
cd PgManagerMobile
npm install
npx expo start          # Expo Go (email login only)
npx expo run:android    # native build (email + Google)
```

## How the old backend logic maps to Supabase

| Old (.NET / Hono) | Now |
|---|---|
| JWT issued by backend | Supabase Auth session (auto-refreshed, persisted in AsyncStorage) |
| `UserId` filters in every query | Row Level Security: `user_id = auth.uid()` |
| `Tenant.MonthsElapsed / CurrentDue / IsOverdue / DaysSinceLastPayment` | SQL functions + `tenant_details` view |
| Occupied / available beds | `room_details` view (live count of active tenants) |
| "Room number already exists", "Room is full", "Cannot reduce beds…", "Cannot delete room with active tenants" | Triggers on `rooms` / `tenants` |
| `PATCH /tenants/{id}/payment` | RPC `update_tenant_payment` (atomic, validates overpayment) |
| `DELETE /auth/profile` | RPC `delete_my_account` (deletes user + rooms + tenants) |
| `PUT /auth/profile` | Direct update on `profiles` (only name, pg_name, phone_number are editable) |
| TOTP / phone login | Replaced by email + password and Google |

Rent dates use the **UTC** date for "today", exactly like the .NET `DateTime.UtcNow.Date`.
