# Subscriptions Paypack — automatic payments for Organiser & FindLove

Automatic Mobile Money checkout for Eventis Organiser plans and FindLove Private
Membership, as a second payment method alongside the existing manual flow (screenshot
upload + admin approval, unchanged). An admin switches each platform between **Manual**
and **Automatic** independently; new platforms always start **Manual**.

Source: `src/infrastructure/payment-gateways/paypack-subscriptions/`, `src/modules/payment-mode/`,
plus the Organiser/FindLove/payments modules that consume them.

## 1. Two independent Paypack applications — do not mix them up

This codebase already integrates Paypack for one unrelated feature: Live coin purchases
and withdrawals (`src/infrastructure/payment-gateways/paypack/`, see
`docs/guides/paypack-integration.md`). Subscriptions use a **second, separate Paypack
application** — its own `client_id`/`client_secret`, its own webhook secret, its own
webhook URL. Nothing here reads or writes the Live-coins credentials, and nothing in
Live-coins reads these.

| | Live coins | Subscriptions |
| --- | --- | --- |
| Client code | `infrastructure/payment-gateways/paypack/` | `infrastructure/payment-gateways/paypack-subscriptions/` |
| Env prefix | `PAYPACK_*` | `PAYPACK_SUBSCRIPTIONS_*` |
| Kill switch | `LIVE_COINS_PURCHASE_ENABLED` | `SUBSCRIPTION_PAYPACK_ENABLED` |
| Webhook URL | `POST /v1/live/coins/webhook` | `POST /v1/payments/webhook/paypack` |
| Used by | Live gifting coin wallet | Organiser plans, FindLove membership |

Both share the same underlying `PaypackClientService` *class* (HTTP client: auth, cash-in,
cash-out, find-by-ref — see `paypack-client.service.ts`), but as two separate instances,
each constructed from its own `PaypackClientConfig`. Changing one application's
credentials, webhook mode, or kill switch never affects the other.

## 2. The payment-mode switch

`PaymentModeConfig` is a two-row table (one row per platform: `FINDLOVE`, `ORGANISER`),
each either `MANUAL` or `AUTOMATIC`, defaulting to `MANUAL`. An admin with the
`payments:subscriptions:manage` console permission changes it from the admin dashboard's
Payment Settings page, which calls:

```
GET   /v1/admin/payments/settings/modes
PATCH /v1/admin/payments/settings/modes/:platform     { "mode": "manual" | "automatic" }
GET   /v1/admin/payments/settings/paypack-subscriptions
POST  /v1/admin/payments/settings/paypack-subscriptions/test-connection
```

Switching a platform to `AUTOMATIC` is refused (`422`) unless **both** are true:
- `SUBSCRIPTION_PAYPACK_ENABLED=true`
- `PAYPACK_SUBSCRIPTIONS_CLIENT_ID`, `PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET` and
  `PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET` are all set

Switching to `MANUAL` is always allowed, regardless of credentials — this is the
emergency rollback. Every change writes an `AuditLog` row (`payments.mode_changed`).

Clients check the current mode before rendering a checkout screen:

```
GET /v1/payments/mode?platform=findlove|organiser   →  { platform, mode: "manual" | "automatic" }
```

Never render both checkout UIs at once, and never trust a mode value cached on the
client past the start of a new checkout attempt.

## 3. What "automatic" actually does

1. The client creates a payment (`POST /v1/me/organiser-subscriptions` or
   `POST /v1/payments` for FindLove) with a Mobile Money phone number.
2. If the platform's mode is `MANUAL`, this is rejected with a validation error telling
   the client to use the manual flow instead — **never both at once**.
3. If `AUTOMATIC`, the backend calls Paypack's cash-in endpoint (`requestPayment`)
   immediately and stores the resulting `PaypackSubscriptionsPaymentProvider`
   transaction id against the `PaymentIntent`. This call's result is **never** trusted
   alone to activate the subscription (see §4) — it only tells the client whether to show
   "approve on your phone" (pending) or an immediate failure.
4. The client polls status (`GET /v1/me/organiser-subscriptions/:id/payment-status` for
   Organiser, `GET /v1/payments/:id/status` for FindLove) and/or waits for the webhook.

## 4. Activation is backend-only, idempotent, and webhook-driven

The one webhook URL (`POST /v1/payments/webhook/paypack`, registered with the
*subscriptions* Paypack application, never the Live-coins one) serves both platforms —
they are disambiguated by the `PaymentIntent.purpose`/`referenceId` the webhook's
transaction ref resolves to, not by having two webhook URLs.

`PaypackSubscriptionsWebhookService` → `PaymentWebhookService.processForProvider()`
(shared with every other provider) does, in order: HMAC-SHA256 signature verification,
dedupe against `ProviderWebhookEvent` (`provider: "paypack_subscriptions"`), amount/currency
match against the stored `PaymentIntent`, and terminal-state protection (a late "pending"
event can never downgrade an already-`SUCCEEDED`/`FAILED` payment). Only after all of that
does it dispatch into `PaymentCompletionRegistry`, which activates the subscription
(`"ORGANISER_PLAN"` → `OrganisationsService.activateSubscriptionForPayment`, `"FINDLOVE"` →
the existing `PaymentActivationService.activate`). A duplicate webhook delivery, or a
status-poll racing a webhook, finds the subscription already `ACTIVE` and sends no second
confirmation email — both activation paths report back whether they actually applied the
change, and the email is gated on that, not on "the webhook fired."

The client-visible payment status is never derived from the client's own request —
only from a verified webhook or a server-side status poll against Paypack.

## 5. Environment variables

```
SUBSCRIPTION_PAYPACK_ENABLED=false
PAYPACK_SUBSCRIPTIONS_CLIENT_ID=
PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET=
PAYPACK_SUBSCRIPTIONS_BASE_URL=https://payments.paypack.rw/api
PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET=
PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE=development   # must be "production" when NODE_ENV=production
```

`PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE` is sent as Paypack's `x-webhook-mode` header on every
request (not just webhooks) — it tells Paypack's own sandbox/live routing which mode to
treat the application as. In production, `NODE_ENV=production` requires this to be
`"production"`; booting in any other combination fails loudly at startup rather than
silently taking real payments.

## 6. Paypack dashboard setup (before go-live)

1. Create a **new, separate** Paypack application for subscriptions (do not reuse the
   Live-coins one) and copy its `client_id`/`client_secret` into
   `PAYPACK_SUBSCRIPTIONS_CLIENT_ID`/`_CLIENT_SECRET`.
2. Register this application's webhook URL as `https://<your-api-host>/v1/payments/webhook/paypack`.
3. Set/copy the webhook signing secret into `PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET`.
4. Set `PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE=production` and `SUBSCRIPTION_PAYPACK_ENABLED=true`
   only once you intend to go live — the admin mode switch (§2) still defaults every
   platform to `MANUAL` even with the kill switch on, so flipping the switch is a separate,
   deliberate admin action per platform.
5. From the admin dashboard's Payment Settings page, use "Test connection" to confirm the
   credentials authenticate before switching any platform to Automatic.

## 7. Manual test steps (no sandbox network access required for most of this)

With `SUBSCRIPTION_PAYPACK_ENABLED=false` (the default), everything above the Paypack HTTP
call itself can be exercised purely against the local database:

```bash
# 1. Confirm both platforms default to manual
curl -s localhost:3000/v1/payments/mode?platform=organiser
curl -s localhost:3000/v1/payments/mode?platform=findlove

# 2. As an admin with payments:subscriptions:manage, attempt to switch to automatic
#    without credentials configured — expect a 422 validation error.
curl -s -X PATCH localhost:3000/v1/admin/payments/settings/modes/organiser \
  -H "authorization: Bearer <admin token>" -H "content-type: application/json" \
  -d '{"mode":"automatic"}'

# 3. Configure PAYPACK_SUBSCRIPTIONS_CLIENT_ID/CLIENT_SECRET/WEBHOOK_SECRET and
#    SUBSCRIPTION_PAYPACK_ENABLED=true, restart, then repeat step 2 — expect 200.

# 4. Check status/configuration without exposing secrets:
curl -s localhost:3000/v1/admin/payments/settings/paypack-subscriptions \
  -H "authorization: Bearer <admin token>"

# 5. Test connectivity against the real Paypack credentials:
curl -s -X POST localhost:3000/v1/admin/payments/settings/paypack-subscriptions/test-connection \
  -H "authorization: Bearer <admin token>"
```

To simulate a webhook locally without a live Paypack sandbox call, compute the HMAC
yourself and POST it directly (mirrors `docs/guides/paypack-integration.md`'s own testing
section for Live coins, same signature scheme):

```bash
BODY='{"event_id":"evt_test_1","kind":"transaction:processed","created_at":"2026-01-01T00:00:00Z","data":{"ref":"<providerTransactionId from the PaymentIntent>","kind":"CASHIN","fee":0,"merchant":"m","client":"c","amount":15000,"status":"successful","created_at":"2026-01-01T00:00:00Z","processed_at":"2026-01-01T00:00:00Z"}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET" -binary | base64)
curl -s -X POST localhost:3000/v1/payments/webhook/paypack \
  -H "content-type: application/json" -H "x-paypack-signature: $SIG" \
  -d "$BODY"
```

Then confirm the subscription/payment flipped to `ACTIVE`/`succeeded`, and that POSTing
the exact same body again returns `{"received":true,"duplicate":true}` without sending a
second confirmation email.

## 8. Automated tests

Unit tests (no real network, `bun test src`):

- `paypack-client.service.test.ts` — the config-injected HTTP client (auth/retry/error mapping)
- `paypack-subscriptions-payment.provider.test.ts` — status mapping, idempotency key, webhook verification
- `payment-mode.service.test.ts` — get/set, the Automatic-requires-credentials guard, audit behavior
- `paypack-subscriptions-webhook.service.test.ts` — CASHOUT filtering, status mapping onto the shared webhook input
- `payments.service.test.ts` (FindLove) / `organisations.service.test.ts` (Organiser) — the
  Manual/Automatic gate and idempotent-activation-email behavior

Existing, unmodified: `payment-webhook.service.test.ts` (the provider-agnostic dedupe/guard
logic these webhooks share) and `payment-emails.test.ts` (both activation paths reuse the
existing `buildPaymentApprovedEmail` builder, with `isOrganiser` distinguishing the two —
no new email templates were added).

## 9. Production hardening

A later pass closed several gaps found on review, without introducing a second activation
path anywhere — every item below still dispatches through the same
`PaymentCompletionRegistry` / `PaymentActivationService.activate` /
`OrganisationsService.activateSubscriptionForPayment` as the original webhook/status-poll
paths.

- **DB uniqueness**: `PaymentIntent` now has `@@unique([provider, providerTransactionId])`
  (migration `20261209100000_payment_intent_provider_transaction_unique`) — two rows can no
  longer claim the same provider transaction reference. Postgres ignores `NULL`s, so this is
  safe for intents that haven't reached the provider yet.
- **Webhook terminal-state guard**: `PaymentWebhookService.processForProvider()`'s
  "succeeded" branch now goes through `canApplyWebhookSuccess()` — a repeat success event
  once a payment is already `SUCCEEDED` is a true no-op, and a late success recovering a
  payment that had settled `FAILED`/`CANCELLED`/`EXPIRED` is allowed (the money genuinely
  moved) but is audit-logged (`payment.webhook.recovered_from_terminal`) so it's visible to
  an admin, not silent.
- **Background reconciliation**: `PaymentReconciliationService` (modeled on
  `LiveCoinsReconciliationService`) sweeps `paypack_subscriptions` payments stuck pending
  past `PAYMENTS_RECONCILIATION_STALE_AFTER_MINUTES`, re-checks each against Paypack, and
  recovers/fails/expires accordingly — never by timeout alone, only a positive Paypack
  verdict recovers a payment. Runs in `worker.ts` every `PAYMENTS_RECONCILIATION_INTERVAL_MINUTES`.
  The same per-payment step backs a new admin "Recheck now" action
  (`POST /v1/admin/payments/:id/recheck`).
- **Durable notification delivery**: the two activation-success emails now go through
  `EmailService.sendBestEffort()` (the existing BullMQ-backed queue, 3 attempts + backoff)
  instead of the in-process `sendWithRetry()`, with a deterministic `jobId` per payment/
  subscription so a retried activation (e.g. from the reconciliation sweep) can never
  double-send.
- **Organiser duplicate-checkout guard**: `OrganisationsService.createSubscription()` now
  checks `OrganisationRepository.findReusablePendingSubscription()` first — a double-tap or
  a retried request resumes the existing pending subscription/payment instead of creating a
  second one and prompting the user's phone twice.
- **Admin visibility**: `GET /v1/admin/payments/:id/webhook-events` lists each
  `ProviderWebhookEvent` recorded for a payment (signature validity, processed/error state);
  `GET /v1/admin/payments` now also returns `organiser_plan_name` for Organiser payments.
- **Mobile polling**: `pollPaymentStatus()` now backs off exponentially (3s → 15s cap) and
  pauses while the app is backgrounded, re-checking immediately on resume, instead of a flat
  3-second interval regardless of app state.

New env vars: `PAYMENTS_RECONCILIATION_STALE_AFTER_MINUTES` (default 5),
`PAYMENTS_RECONCILIATION_INTERVAL_MINUTES` (default 15).
