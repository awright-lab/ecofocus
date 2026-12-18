## Portal overview
- Location: `/portal` (with subpages `/dashboard`, `/questions`, `/crosstabs`).
- Access: Supabase session required; unauthenticated users are redirected to `/login?redirect=/portal`.

## Auth
- Middleware checks Supabase session cookies using `SUPABASE_URL` + `SUPABASE_ANON_KEY`.
- All `/portal` pages and `/api/portal/*` routes enforce auth. Requests without a session receive a redirect (pages) or 401 (APIs).
- Server components also double-check session in `app/portal/layout.tsx`.

## Non-indexing
- `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` is set by middleware for `/portal` and `/api/portal/*`.
- `app/portal/layout.tsx` sets `robots` metadata to noindex/nofollow (+ googlebot equivalent).
- `app/robots.ts` disallows `/portal`.
- No portal URLs are added to the sitemap.

## APIs
- `GET /api/portal/questions/search?q=` → searches `question_lookup.question_text` (top 50).
- `POST /api/portal/crosstabs` → body `{ rowVar, colVar, filters? }`; validates vars against `question_lookup.db_column`, queries `responses_2025_all` (or falls back to `responses_2025_core`), returns counts + percents.
- Both APIs require auth and never interpolate raw column names; only allowlisted columns are used.
- `POST /api/checkout` forwards optional Stripe metadata, `customerEmail`, and `clientReferenceId` so portal provisioning can happen after successful payment.
- `POST /api/stripe/webhook` can upsert `portal_dashboard_configs` from checkout metadata after `checkout.session.completed`.

## Env vars (required)
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (used server-side for data queries; still requires user session)
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`

## Data tables
- `portal_subscriptions`, `portal_companies`, and `portal_users` store runtime portal account records for provisioning and authenticated access.
- Uses `question_lookup` for variable allowlists and search.
- Prefers `responses_2025_all`; falls back to `responses_2025_core` if the view/table is missing.
- `portal_usage_logs` stores portal-side dashboard usage events for allowance reviews and audit history.
- `portal_usage_allowances` stores company-level hour limits, usage totals, and current access periods.
- `portal_dashboard_configs` stores private company-scoped dashboard embed URLs for runtime provisioning without redeploys.
- `portal_dashboard_entitlements` stores workspace-level dashboard assignment separately from embed configuration.
- `portal_tickets` and `portal_ticket_messages` store support requests, replies, and internal support notes.
- `portal_password_setup_tokens` stores hashed, single-use setup tokens for portal password creation links.

## Dashboard hours

- EcoFocus admins set company-level allowances in **Usage Controls**. The **Team** page lets workspace admins assign Demo hours to teammates and see usage by session.
- The dashboard catalog category determines which allowance a new session uses. The `Demo` category uses Demo hours. Other categories use licensed hours. Set the category on the catalog entry and assign the report to the workspace as usual.
- Demo time counts against the workspace allowance and the teammate's allocation, when required. Client and agency admins use the workspace allowance directly. Sessions pause when available Demo time runs out and continue to use the existing five-minute inactivity timeout.
- Before deploying this feature, check that reports intended for existing Demo Suite workspaces have the `Demo` category. Apply the Demo hours migrations before releasing the portal changes. After release, assign Demo hours to teammates who need an allocation and reopen any Demo dashboards that were active during deployment.

## Provisioning metadata
- To auto-provision portal account records and a dashboard mapping from Stripe checkout, send metadata keys such as:
  - `portalCompanyId`
  - `portalCompanyName`
  - `portalPlanName`
  - `portalSeatsPurchased`
  - `portalRenewalDate`
  - `portalAdminName`
  - `portalAdminEmail`
  - `portalDashboardSlug`
  - `displayrEmbedUrl`
- On `checkout.session.completed`, the webhook upserts `portal_subscriptions`, `portal_companies`, `portal_users`, and `portal_dashboard_configs`.
- User seat assignment, invitations, and richer entitlement rules are still TODOs. The current automation provisions the initial client-admin account and company-scoped dashboard mapping.

## SQL artifacts
- `docs/portal_accounts.sql`
- `docs/portal_chat_logs.sql`
- `docs/portal_dashboard_configs.sql`
- `docs/portal_dashboard_entitlements.sql`
- `docs/portal_password_setup_tokens.sql`
- `docs/portal_question_search.sql`
- `docs/portal_support.sql`
- `docs/portal_usage_allowances.sql`
- `docs/portal_usage_logs.sql`
