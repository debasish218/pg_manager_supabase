# CLAUDE.md

PG Manager: an Expo (React Native) app plus a Supabase database. **There is deliberately no backend server.**
It was ported from the sibling repo `../pg_manager` (.NET backend + same mobile app). Keep screens and UX identical to that app unless asked otherwise.

## Architecture rules
- All data access goes through `PgManagerMobile/src/api/api.js` (`roomApi`, `tenantApi`). Every function resolves to
  `{ data: { success, message, data } }` and throws axios-shaped errors (`error.response.data.message`), because the screens
  and `src/utils/errorHandler.js` depend on that shape. Don't change the shape.
- Business rules live in Postgres (`supabase/migrations/`): RLS, triggers (capacity, unique room numbers, bed reduction,
  room deletion), the views `tenant_details` and `room_details` (computed rent fields), and the RPCs `update_tenant_payment` and `delete_my_account`.
  Client-side checks in `api.js` exist only for friendly messages. The database is the source of truth.
- Schema changes go in a **new** migration file in `supabase/migrations/`. Never edit an already-applied migration.
- Auth is Supabase Auth (email/password with code-based confirm and reset, plus Google via `signInWithIdToken`), all in `src/context/AuthContext.js`.
- The app only ever uses the anon key from `PgManagerMobile/.env` (`EXPO_PUBLIC_*`). Never add the service_role key to the app.
- Google Sign-In is loaded through `src/lib/googleSignin.js` (a guarded require) so the app still runs in Expo Go.

## Commands (run in PgManagerMobile/)
- `npx expo start -c`: dev server (restart after editing .env)
- `npx expo run:android`: native build (needed for Google sign-in)
- `CI=1 npx expo export --platform android --output-dir /tmp/pgm-export`: quick compile check

## Pending setup (owner will provide)
- Supabase project URL and anon key go in `PgManagerMobile/.env`.
- Run the migration in the Supabase SQL editor (or `supabase db push`).
- Add `{{ .Token }}` to the "Confirm signup" and "Reset Password" email templates.
- Google Web client ID goes in `.env` and in Supabase → Auth → Providers → Google (with "Skip nonce checks" on).
See README.md for the step-by-step guide.
