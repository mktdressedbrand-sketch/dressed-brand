# Backend setup — DRESSED ONE OF ONE

This repository is separate from May Casting Desk. Use a dedicated Supabase project for DRESSED.

## Migration
Apply `supabase/migrations/202612250001_initial_dressed_schema.sql` to the dedicated Supabase project only.

The migration creates:
- staff profiles and admin role check;
- products and private image metadata;
- timed reservations (one active reservation per unique item);
- sales and payment status;
- private product image storage;
- a public catalogue view containing only published, available items.

Costs, reservations, sales and staff profiles are not exposed to public visitors. No products are seeded. The catalogue remains empty until the real pieces are verified and entered.

## Admin bootstrap
After creating the first Supabase Auth user, insert its UUID into `public.staff_profiles` with role `admin` using the Supabase SQL Editor. Do not expose service-role keys in the browser or commit secrets.

## Still to implement
- Connect the React app to the DRESSED Supabase project using public URL and anon key environment variables.
- Add admin sign-in and protected product management screens.
- Add transactional reserve / expire / cancel / convert-to-sale operations.
- Add WhatsApp contact action and sales reporting.
- Test RLS and all stock transitions before production.
