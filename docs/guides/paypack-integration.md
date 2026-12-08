# Paypack integration — coins, gifts, cash-in, cash-out

**⚠️ Partially superseded (2026-12-08):** this document's withdrawal design — a separate
`LiveCreatorWallet` earnings ledger, withdrawable only by approved hosts, credited only
from gifts received — was the first version built, then deliberately changed. The actual
system now lets **any** user cash out their **entire** coin balance (bought or gifted) on
their own phone number, with no host-approval gate; `LiveCreatorWallet`/`LiveCreatorLedgerEntry`
are unused legacy tables. `LIVE_CREATOR_SHARE_BPS` no longer exists. The admin-configurable
minimum withdrawal lives in the `LiveWithdrawalSettings` DB table, not just env. Everything
below about cash-in (coin purchases) is still accurate; for the real current withdrawal
code, read `src/modules/live/withdrawals/` and `src/modules/live/live-coins/domain/records.ts`'s
`GiftSendResult` instead of this doc's §4/§7 withdrawal sections.

**Status:** proposal / implementation guide, nothing in this document is built yet.
**Audience:** written for a first payment-gateway integration — explains the *why*, not
just the *what*. Read top to bottom once, then use it as a reference while building.
**Scope:** Eventis's three repos — `Eventis-api` (backend, this repo), `Eventis-mobile-app`
(client), `eventis-admin` (staff console) — plus the external gateway, [Paypack](https://payments.paypack.rw/)
([docs.paypack.rw](https://docs.paypack.rw/)).

This doc merges the team's own product research (the "TikTok-style coins economy" writeup)
with a direct audit of all three repos and a direct read of Paypack's live documentation
site, done 2026-12-07. Where Paypack's docs were silent or ambiguous, that is called out
explicitly — **never filled in with a guess**, because guessing about money movement is
how real money gets lost.

---

## Table of contents

1. [Glossary — for a first payment integration](#1-glossary)
2. [TL;DR architecture decision](#2-tldr-architecture-decision)
3. [Where each repo stands today](#3-where-each-repo-stands-today)
4. [Business rules this design assumes](#4-business-rules-this-design-assumes)
5. [Paypack API reference (verified)](#5-paypack-api-reference-verified)
6. [Money-loss prevention — the rules that are not optional](#6-money-loss-prevention)
7. [Backend design](#7-backend-design)
8. [Mobile app design](#8-mobile-app-design)
9. [Admin dashboard design](#9-admin-dashboard-design)
10. [Environment variables](#10-environment-variables)
11. [Build order](#11-build-order)
12. [Testing guide — step by step, first time](#12-testing-guide)
13. [Go-live checklist](#13-go-live-checklist)
14. [Open questions to put to Paypack support before launch](#14-open-questions-for-paypack-support)

---

## 1. Glossary

| Term | Meaning here |
| --- | --- |
| **Cash-in** | Paypack collects real money from a customer's MTN/Airtel mobile money account into Eventis's Paypack merchant account. Used once: when a user buys coins. |
| **Cash-out** | Paypack sends real money out of Eventis's merchant account to someone's MTN/Airtel number. Used once: when a creator withdraws earnings. |
| **Coin** | A virtual unit, not money. Bought with cash-in, spent on gifts. Never itself cashed out. |
| **Gift** | A virtual item a viewer sends a host, priced in coins. Sending a gift is a database write inside Eventis — it never calls Paypack. |
| **Creator earnings** | An RWF balance a host accumulates from received gifts. This is real-money-denominated but lives only in Eventis's database until a withdrawal triggers a cash-out. |
| **Idempotency key** | A unique string attached to a request so that retrying the exact same request (e.g. after a timeout) cannot charge or pay twice. |
| **Webhook** | Paypack calling *our* server to report that a transaction finished, instead of us having to ask. |
| **Webhook signature** | A cryptographic stamp (HMAC) on the webhook body that proves it really came from Paypack and was not forged or altered in transit. |
| **Ledger** | An append-only log of every balance-changing event, kept *in addition to* (or instead of) a plain balance number, so any balance can be reconstructed and audited later. |
| **Reconciliation** | Periodically comparing our database's view of transactions against Paypack's own records, to catch drift (money we think moved but didn't, or vice versa). |
| **Settlement** | Paypack moving cash-in proceeds into Eventis's merchant account/balance, which is what cash-out later draws from. |

---

## 2. TL;DR architecture decision

Two real-money operations only, everything else is internal bookkeeping:

```
                         CASH-IN (Paypack)                     internal only                      CASH-OUT (Paypack)
 user's MTN/Airtel ───────────────────────► Eventis merchant   coins spent on   Eventis owes    ───────────────────────► creator's
      momo                 buys coins         balance          gifts, moved     creator RWF         withdrawal           MTN/Airtel
                                               (Paypack-side)   between coin                        request, approved,       momo
                                                                wallets only                         then paid out
```

- A gift **never** triggers a Paypack call. It debits the sender's `LiveCoinWallet.balance`
  and credits the recipient's **new** RWF-denominated creator-earnings balance, in one DB
  transaction. This matches the product research doc's Option A ("coins are only for
  buying gifts") — **recommended default**, see [§4](#4-business-rules-this-design-assumes).
- Eventis is never "giving away" money it doesn't have: the cash that backs every coin a
  user holds already sits in the Paypack merchant balance (it arrived at cash-in time).
  What a withdrawal pays out is never more than what gifts have already converted into
  creator-earnings liability — enforce this with a DB constraint, not just application code
  (see [§6](#6-money-loss-prevention)).
- Coins are **not** a generic wallet: no user-to-user coin transfer, no "redeem coins back
  to cash" for a regular user. Only a host's *earnings* (a separate balance, in RWF, built
  from received gifts) can ever be withdrawn. This closes the obvious abuse path (buy
  coins, "gift" yourself via a throwaway host account, withdraw) down to "lost the
  platform's cut on a self-gift", not "withdrew more cash than was ever collected" —
  the revenue-share cut still applies, so self-gifting is a bad trade for the abuser, not
  a money-printing bug. It does not fully prevent wash gifting between two of an abuser's
  own accounts; add it to the fraud-review list in [§6](#6-money-loss-prevention).

---

## 3. Where each repo stands today

This is the audit result, condensed. Full detail (exact files/lines) is in each module's
own code — use this table to navigate there, not as the only source of truth.

### `Eventis-api` (backend — NestJS/Fastify + Prisma/PostgreSQL)

| Piece | Status |
| --- | --- |
| LiveKit rooms, host/viewer tokens, stage management | **Built**, solid. `src/modules/live/live.service.ts` |
| Host access approval (`LiveHostRequest`) | **Built**. `src/modules/live/host-access/` |
| Coin package & gift catalog (admin CRUD) | **Built**. `src/modules/live/live-coins/` — `LiveCoinPackage`, `LiveGift` |
| Coin wallet balance (read) | **Built**, but balance is always 0 since nothing credits it. `LiveCoinWallet` |
| Coin **purchase** (`checkout`/`paymentStatus`) | **Stub only** — both throw `503 LIVE_PURCHASES_UNAVAILABLE` (`live-coins.service.ts`) |
| **Send gift** | **Does not exist.** No endpoint, no wallet debit/credit code anywhere. `LiveCoinLedgerReason.GIFT_SENT`/`GIFT_RECEIVED` exist in the enum but are never written. |
| Creator earnings (RWF) | **Does not exist.** No model at all. |
| Withdrawal / cash-out | **Does not exist.** Zero models, zero routes. |
| Generic payment gateway abstraction | **Built**, for FindLove subscriptions only — `src/modules/payments/infrastructure/providers/payment-provider.ts` (`PaymentProvider` interface: `requestPayment`/`getStatus`/`verifyWebhook`), `aggregator-payment.provider.ts` (HMAC-SHA256 over raw body, `timingSafeEqual`). **Reusable pattern, not reusable code** — the aggregator's REST shape does not match Paypack's. |
| Idempotency | **Built, generic.** `IdempotencyKey` model + the narrower `PaymentIntent.idempotencyKey` unique-constraint-as-dedupe pattern. Reuse the latter. |
| Webhook dedupe | **Built, generic.** `ProviderWebhookEvent` (unique `(provider, provider_event_id)`) — **reuse this table for Paypack**, don't create a parallel one. |
| Double-entry ledger (ADR 0005) | **Designed, never implemented.** `docs/adr/0005-double-entry-ledger.md`. The existing `LiveCoinWallet`/`LiveCoinLedgerEntry` pair is a mutable-balance-plus-audit-log design, the opposite of what the ADR argues for. This doc does not force a full retrofit (see [§7.3](#73-should-we-finally-build-the-double-entry-ledger)), but the new RWF-denominated creator-earnings and Paypack-transaction tables are exactly the kind of money the ADR was written about. |
| Admin permission pattern | **Built.** `CONSOLE_PERMISSIONS` in `src/common/decorators/roles.decorator.ts` + `RolesGuard` — add new scoped permissions here, following `"live:catalog:manage"`, `"live:wallets:read"`. |

### `Eventis-mobile-app` (Expo/React Native + Expo Router)

| Piece | Status |
| --- | --- |
| Live streaming UI (rooms, stage, chat) | **Built**, solid. |
| Gift picker UI (`LiveGiftPicker`, real catalog) | **Built.** `components/live/LiveCoins.tsx` |
| Gift **sending**, for real (non-demo) rooms | **Hard-blocked client-side** — `hooks/useLiveBroadcast.ts` throws *before* any network call: `"You need coins to send gifts. Coin purchases open soon…"`. Only works in sample/demo rooms against a hardcoded 50,000-coin fake wallet. |
| Coin balance display | **Built**, wired to the real (always-zero) wallet endpoint. |
| Coin package picker (`LiveRecharge`) | **UI built, "Buy" button is dead** — no `onPress` handler at all. No phone-number field, no MTN/Airtel selector. |
| Payment status polling | **Built but unused** — `liveCoinsService.ts::buyLiveCoins()` already polls every 3s for 2 minutes. This is the right shape for Paypack's async confirmation; keep it. |
| Creator earnings screen | **Does not exist.** Zero code. |
| Withdrawal screen | **Does not exist.** Zero code. |
| Paypack SDK / webview | **Zero references anywhere.** No `react-native-webview` dependency even installed. |
| Closest reusable pattern | `services/manualPaymentsService.ts` + `app/love/membership.tsx` — a *manual*, admin-reviewed MTN/Airtel flow (USSD dial, screenshot upload). Good for phone-number UI/USSD-copy patterns, **not** a template for an automated gateway call. |

### `eventis-admin` (Next.js 16 App Router console)

| Piece | Status |
| --- | --- |
| Coin package catalog admin UI | **Built.** `/eventis/live/packages` |
| Gift catalog admin UI | **Built.** `/eventis/live/gifts` |
| Host access approval queue | **Built.** `/eventis/live/host-requests` |
| Coin wallet viewer | **Built, read-only.** `/eventis/live/wallets` |
| Paypack / gateway transactions view | **Does not exist.** Zero references to "paypack" anywhere in the repo. |
| Revenue-share config | **Does not exist.** |
| Withdrawal review queue | **Does not exist.** |
| Financial/reconciliation dashboard | **Does not exist.** |
| Closest reusable pattern | `/eventis/manual-payments` (screenshot-based review for FindLove/organiser plans, separate system) for the list/approve/reject UI shape; `lib/live/host-requests-actions.ts` for the exact "admin approve/reject with note" server-action shape to copy for withdrawals. |

**Bottom line:** the catalog and display layer exists almost everywhere; the entire
money-moving core — purchase, gift-send, earnings, withdrawal, and all of Paypack itself —
is unbuilt in all three repos. That is actually a good position to build from: nothing
needs to be undone, only added.

---

## 4. Business rules this design assumes

These were open questions in the product research doc. Defaults are chosen below so the
design below is concrete; every default is a config value or a small code change, not a
rebuild, if the business decides differently later.

| Decision | Default chosen | Why | Where it lives |
| --- | --- | --- | --- |
| Can coins be transferred user-to-user or cashed out directly? | **No.** Coins: buy and spend on gifts only. | Option A from the research doc — far smaller fraud/regulatory surface. | Enforced by having no such endpoint, not by a flag. |
| Gift targeting with multiple hosts in a room | **Personal gift to one selected host only**, for v1. Room-split is a documented v2 extension point. | Smaller surface to get right first; the sender already picks a `recipient` in the existing `LiveGiftPicker` UI. | `live-coins` gift-send domain logic |
| Creator → coin → RWF conversion rate | A **platform-set payout rate**, independent of what any buyer paid per coin (bulk packages can be cheaper per-coin for the buyer; the payout rate stays fixed so Eventis's margin doesn't go negative on a discounted package). | Standard practice (this is what TikTok does — "diamonds" bought at one implied rate, cashed out via a separate, lower, fixed rate). | `LIVE_COIN_PAYOUT_RATE_MINOR` setting, [§7.2](#72-new-data-model) |
| Revenue share | **70% creator / 30% Eventis**, illustrative default from the research doc. | Matches the research doc's worked examples; must be a config value, not a constant. | `LIVE_CREATOR_SHARE_BPS` setting (basis points, 7000 = 70%) |
| Who pays the ~2.3%(unconfirmed) Paypack fee on cash-in | **Eventis absorbs it** on coin purchases (user pays exactly the listed package price). | Simpler UX, matches the research doc's Option A recommendation. | Fee is tracked, not passed through, in the ledger. |
| Who pays the cash-out fee | **Deducted from the withdrawal amount**, shown to the creator before they confirm. | Matches the research doc's recommendation; avoids Eventis silently eating payout fees at scale. | `netAmountMinor = amountMinor - feeMinor` on the withdrawal record. |
| Withdrawal approval | **Hybrid**: auto-approved under a threshold and inside a verified creator's daily cap, admin review above it. | Matches the research doc's recommendation #2 (hybrid). | `WITHDRAWAL_AUTO_APPROVE_MAX_MINOR`, `WITHDRAWAL_DAILY_MAX_MINOR` |
| Minimum withdrawal | 5,000 RWF (illustrative) | From the research doc. | `WITHDRAWAL_MIN_MINOR` |

All of the above are **business decisions for the product owner to confirm**, not
engineering facts — they are written here as sensible defaults so the schema and code
below have concrete values to point at. Change the config, not the architecture.

---

## 5. Paypack API reference (verified)

Read directly from **docs.paypack.rw** on 2026-12-07 (official docs; the quickstart path
had moved — current sidebar is `/overview/getting-started` → `/quickstart/*`). Anything
marked **unconfirmed** was not stated on an official page and must not be assumed in code
without checking with Paypack support or the merchant dashboard first.

### 5.1 Base URL & auth

- Base URL used throughout the docs: `https://payments.paypack.rw/api`
- Get an application's `client_id`/`client_secret`: dashboard → Applications → create one,
  with a privilege of **read only**, **read & write**, **cashin**, or **cashout**. The
  `client_secret` is shown once — store it like any other secret, never log it.

```
POST https://payments.paypack.rw/api/auth/agents/authorize
Headers: Accept: application/json, Content-Type: application/json
Body:    { "client_id": "...", "client_secret": "..." }
Resp:    { "access": "<jwt>", "refresh": "<token>", "expires": "..." }
```

- Use the access token as `Authorization: Bearer <access>` on every other call.
- Access tokens "typically last for 15 minutes" (Paypack's own wording — not an exact
  guaranteed value, build in a safety margin, e.g. refresh at 12 minutes).
- Refresh: docs show two **inconsistent** paths for the same operation —
  `GET /api/auth/refresh/{refresh_token}` in one example and
  `${BASE_URL}/auth/agents/refresh/{refresh_token}` in the path template on the same page.
  **Verify which one actually works before relying on it** ([§14](#14-open-questions-for-paypack-support)).
  Safe fallback: just re-run the full `authorize` call when a token is close to expiry —
  slightly wasteful, never wrong.

### 5.2 Cash-in (coin purchase)

```
POST /api/transactions/cashin
Headers: Authorization: Bearer <access>, Content-Type: application/json,
         Idempotency-Key: <string, optional, max 32 chars>,
         X-Webhook-Mode: development | production
Body:    { "amount": 1000, "number": "078xxxxxxx" }
Resp:    { "amount": 1000, "created_at": "...", "kind": "CASHIN",
           "ref": "d0bb2807-1d52-...", "status": "pending" }
```

- `number` format shown in every official example: local `07xxxxxxx` — **no `+250` or
  `2507…` example appears anywhere in the official docs.** Normalize to this shape before
  calling Paypack; don't assume Paypack accepts the international form.
- No `provider` field on the request — MTN vs. Airtel detection is implicit (presumably
  by prefix), not something we choose. Confirm this is safe to rely on, or ask support.
- If `Idempotency-Key` is omitted, Paypack generates one; **always send our own**, derived
  from our purchase-intent's primary key, so a client retry after a timeout cannot create
  a second charge.

### 5.3 Cash-out (creator withdrawal)

```
POST /api/transactions/cashout
Headers: same as cash-in
Body:    { "amount": 1000, "number": "078xxxxxxx" }
Resp:    { "amount": 1000, "created_at": "...", "kind": "CASHOUT",
           "ref": "...", "status": "pending" }
```

Same idempotency rule applies, derived from the withdrawal request's primary key.

### 5.4 Find a transaction by reference

```
GET /api/transactions/find/{ref}
Resp: { "amount": 1000, "client": "078xxxxxxx", "fee": 23, "kind": "CASHOUT",
        "merchant": "IJOK9F", "ref": "...", "status": "pending",
        "timestamp": "..." }
```

Use this for **status polling** as a fallback to webhooks, and for reconciliation.

### 5.5 Events / reconciliation feed

```
GET /api/events/transactions?status=&client=&ref=&kind=
Resp: { "amount", "client", "event-kind": "transaction:created", "kind", "limit",
        "offset", "ref", "status", "total",
        "transactions": [ { "event_id", "event_kind": "transaction:processed",
          "created_at", "data": { "ref", "kind", "fee", "merchant", "client",
          "amount", "status", "created_at", "processed_at" } } ] }
```

Use this (not memory of what we expect) as the source of truth for the nightly
reconciliation job in [§6.6](#66-reconcile-dont-trust).

### 5.6 Webhooks

- Registered per-application in the dashboard: URL, Mode (**Development**/**Production**),
  Status (Active/Inactive).
- Event fired: `transaction:processed` — **for both success and failure**, so "we got a
  webhook" does not by itself mean "it succeeded"; always check `data.status`.
- Before delivering, Paypack sends a `HEAD` request to the URL first; if that fails, no
  payload is ever sent. (Means: your webhook endpoint must respond to `HEAD`, not just
  `POST` — verify your framework does this by default, don't assume.)
- Payload:
  ```json
  {
    "event_id": "...",
    "kind": "transaction:processed",
    "created_at": "...",
    "data": {
      "ref": "...", "kind": "CASHIN", "fee": 2.3, "merchant": "...",
      "client": "078xxxxxxx", "amount": 100, "provider": "mtn",
      "status": "successful", "created_at": "...", "processed_at": "..."
    }
  }
  ```
- **Signature header:** `X-Paypack-Signature`.
- **Algorithm:** HMAC-SHA256 over the **raw** request body, keyed with the per-application
  webhook secret (copied from the dashboard, shown under the webhook URL field), then
  **base64-encoded** (not hex — this differs from the existing `aggregator-payment.provider.ts`,
  which expects a `sha256=<hex>` form; do not copy that comparison logic verbatim).
- Paypack's own sample code in its docs is **unsafe and must not be copied as-is**:
  the Node sample accepts a request if `hash === requestHash || req.Method != "HEAD"`
  (i.e. accepts non-HEAD requests unconditionally, a logic bug that defeats the check);
  the PHP sample reads the signature from the wrong source. Write the verification from
  the description (HMAC-SHA256, raw body, base64, constant-time compare), not from their
  sample.
- Retry policy on failed delivery: **not documented** — do not assume Paypack retries;
  the polling fallback in [§5.4](#54-find-a-transaction-by-reference) exists precisely
  because a webhook might never arrive.

### 5.7 Rate limit

300 requests/minute per application key (static, documented). No burst/backoff behavior
documented — add client-side throttling if batch-polling many transactions at once.

### 5.8 Verification tiers & limits

- An **unverified** merchant account can send cash-out to **at most three distinct phone
  numbers**. Verification unlocks more numbers plus the ability to request refunds on
  failed transactions. **This is a launch blocker for more than 3 creators cashing out**
  — get the merchant account verified before any real creator withdrawal goes live, not
  after. Confirm whether this cap is cash-out-only or also limits cash-in recipients
  ([§14](#14-open-questions-for-paypack-support)).
- No documented daily/monthly caps or per-transaction min/max — don't assume there are
  none; ask support, and set our own conservative caps regardless (see [§4](#4-business-rules-this-design-assumes)).

### 5.9 Fees

**Not officially published as a percentage anywhere in the docs.** Sample payloads in the
docs imply roughly 2.3% (`amount: 100` / `fee: 2.3` in the webhook sample; `amount: 1000` /
`fee: 23` in the find-transaction sample) — **this is inference from examples, not a
documented rate.** Confirm the actual contracted rate with Paypack before hardcoding
anything into pricing. The `fee` field on `find`/webhook responses is the authoritative
per-transaction source — always read it from there, never recompute it client-side.

### 5.10 Sandbox / test environment

**No sandbox base URL, no test credentials, and no official test phone numbers are
documented anywhere on docs.paypack.rw.** There is an `X-Webhook-Mode`
(`development`/`production`) header and a per-webhook "Development"/"Production" dashboard
setting, but nothing in the docs states that "Development" mode avoids moving real money —
it reads as a routing/environment label for *which* webhook URL fires, not a money-safe
sandbox. **Treat every cash-in/cash-out call as capable of moving real money until Paypack
support confirms otherwise in writing.** See the testing guide's safety rules, [§12](#12-testing-guide).

---

## 6. Money-loss prevention

This is the section to re-read before merging any payment code. Each rule maps to a
concrete, checkable thing in code or the database — not a vague principle.

1. **Never credit a wallet or balance because the client says payment succeeded.**
   The client's job is to *start* a payment and *display* a status; only a verified
   webhook or a server-side `find`/poll call may transition a purchase to `SUCCEEDED`.
2. **Idempotency keys on every money-moving call**, derived from our own row's primary
   key (the purchase intent id, the withdrawal id) — never from a timestamp or random
   value generated per-attempt, or a retried request becomes a new charge.
3. **Webhook signature verification is mandatory, with no fake-provider bypass in
   production** — mirror the existing guard in `src/config/env.ts` that rejects
   `PAYMENT_PROVIDER=fake` outside dev; do the same for a Paypack dev-bypass.
4. **Guard amount/currency on every webhook** against what our own purchase/withdrawal
   record expected — if Paypack reports a different amount than we requested, treat it as
   an incident, not a balance update (mirrors the existing `payment-webhook.service.ts`
   guard).
5. **A terminal state (`SUCCEEDED`/`FAILED`) is never downgraded** by a late or duplicate
   webhook — reuse the exact "skip if already SUCCEEDED" guard the FindLove payments flow
   already has in `payment-webhook.service.ts`.
6. **Reconcile, don't trust.** A scheduled job (daily, at minimum) pulls
   `GET /api/events/transactions` for the prior window and diffs it against our own
   `LiveCoinPurchaseIntent`/`LiveWithdrawalRequest` tables: any transaction Paypack has
   that we don't, or whose status disagrees, pages a human. This is the single most
   important anti-money-loss control — a bug can corrupt a webhook handler silently for
   days; reconciliation catches it within 24 hours instead of when a user complains.
7. **Money is `BigInt` minor units everywhere**, exactly like every existing model in this
   repo (`priceMinor`, `balance`, `delta`) — never a float, never a JS `number` for an
   amount, on the wire as a string.
8. **A creator can never withdraw more than their recorded available earnings** — enforce
   with a DB-level `CHECK` (balance columns are `BigInt` and never allowed negative) *and*
   application-level validation; don't rely on only one layer.
9. **A failed or rejected cash-out must restore the creator's available balance** — model
   a withdrawal as "hold funds, then either release-to-paid or release-back-to-available",
   never a bare subtract-on-request. See the `pendingMinor`/`availableMinor` split in
   [§7.2](#72-new-data-model).
10. **Store the computed RWF amount on each gift's earning-ledger entry at send time**,
    not a reference to "whatever the payout rate setting is now" — if the business changes
    `LIVE_COIN_PAYOUT_RATE_MINOR` next month, historical gifts must not silently reprice.
11. **An `UNKNOWN`/unconfirmed transaction is never auto-retried** — exactly the existing
    rule in `docs/runbooks/payment-stuck.md` for FindLove payments; the same runbook
    pattern should get a Paypack-specific twin once this ships.
12. **Rate-limit and fraud-screen withdrawal requests** — a minimum account age, a
    verified phone requirement, a daily cap, and a velocity check (e.g. more than N
    withdrawal requests in an hour is suspicious) before auto-approval is allowed.
13. **Every admin action (approve/reject a withdrawal, adjust a balance) writes to
    `AuditLog`**, exactly like the existing host-access and manual-payments flows —
    nothing about money changes without a named admin and a timestamp attached.
14. **Kill switches**: keep `LIVE_COINS_PURCHASE_ENABLED` (already exists) and add a
    matching `LIVE_WITHDRAWALS_ENABLED` — both must be flippable without a deploy, so a
    detected issue can halt new money movement in seconds, not after a build pipeline runs.

---

## 7. Backend design

### 7.1 Where the code goes

Follows the existing `api/application/domain/infrastructure/mappers` layering used by
`live-coins` and `payments` (see `docs/guides/adding-a-module.md` for the convention this
repo already enforces).

```
src/modules/live/live-coins/
├── api/
│   ├── live-coins.controller.ts          # extend: wire real checkout + add send-gift route
│   └── dto/
│       ├── checkout.dto.ts               # { package_id, phone_number }  + Idempotency-Key header
│       └── send-gift.dto.ts              # { gift_id, recipient_user_id, live_room_id }
├── application/
│   ├── live-coins.service.ts             # replace the 503 stubs with real checkout/status
│   ├── live-coins-admin.service.ts        # (existing, unchanged)
│   └── send-gift.service.ts              # NEW: debit sender, credit recipient earnings, one tx
├── domain/
│   └── gift-pricing.ts                   # NEW: pure fn — coinCost → creator/platform RWF split
├── infrastructure/
│   ├── live-coins.repository.ts          # extend: purchase-intent CRUD, wallet debit/credit
│   └── providers/
│       └── paypack-live-coins.adapter.ts # NEW: adapts the shared Paypack client to this module
└── mappers/live-coins.mapper.ts          # extend: purchase intent → API response

src/modules/live/withdrawals/              # NEW module, mirrors host-access's shape
├── withdrawals.module.ts
├── api/
│   ├── withdrawals.controller.ts         # POST /v1/live/withdrawals, GET mine, GET status
│   │                                     # admin: GET/PATCH /v1/admin/live/withdrawals
│   └── dto/
├── application/
│   └── withdrawals.service.ts            # request/approve/reject/pay, hold/release balance
├── domain/
│   └── withdrawal-rules.ts               # pure: min/auto-approve-threshold/daily-cap checks
├── infrastructure/
│   ├── withdrawals.repository.ts
│   └── providers/
│       └── paypack-withdrawals.adapter.ts
└── mappers/withdrawals.mapper.ts

src/infrastructure/payment-gateways/paypack/   # NEW, shared by both modules above (and,
├── paypack-client.ts                          # later, could replace the FindLove aggregator)
├── paypack-auth.ts                             # token fetch + cache + refresh-before-expiry
├── paypack-webhook-verifier.ts                 # HMAC-SHA256/base64 verification, isolated
└── paypack.types.ts                            # wire-shape types, matching §5 exactly
```

Why a shared low-level client instead of one per module: the HTTP base URL, auth-token
caching/refresh, and webhook-signature verification are identical for cash-in and cash-out
— duplicating them risks the two copies drifting (e.g. one gets the security fix for the
signature check, the other doesn't). Each module still owns its *own* business logic
(`send-gift.service.ts`, `withdrawals.service.ts`) and its own adapter translating between
the shared client and that module's domain types — so `live-coins` and `withdrawals` stay
decoupled from each other, per the modular-monolith ADR 0001, while not duplicating the
security-sensitive gateway code.

### 7.2 New data model

```prisma
enum LiveCoinPurchaseStatus {
  CREATED        // our row exists, Paypack not yet called
  PENDING        // Paypack cash-in requested, awaiting user mobile-money confirmation
  SUCCEEDED
  FAILED
  EXPIRED
  CANCELLED

  @@map("live_coin_purchase_status")
}

model LiveCoinPurchaseIntent {
  id             String                 @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId         String                 @map("user_id") @db.Uuid
  packageId      String                 @map("package_id") @db.Uuid
  coins          Int
  amountMinor    BigInt                 @map("amount_minor")
  currency       String                 @default("RWF") @db.Char(3)
  phoneNumber    String                 @map("phone_number") @db.VarChar(20)
  status         LiveCoinPurchaseStatus @default(CREATED)
  paypackRef     String?                @unique @map("paypack_ref")
  idempotencyKey String                 @map("idempotency_key")
  failureReason  String?                @map("failure_reason") @db.Text
  expiresAt      DateTime               @map("expires_at") @db.Timestamptz(6)
  paidAt         DateTime?              @map("paid_at") @db.Timestamptz(6)
  createdAt      DateTime               @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt      DateTime               @updatedAt @map("updated_at") @db.Timestamptz(6)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, idempotencyKey])
  @@index([status])
  @@map("live_coin_purchase_intents")
}

model LiveCreatorWallet {
  id                  String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId              String   @unique @map("user_id") @db.Uuid
  availableMinor      BigInt   @default(0) @map("available_minor")   // withdrawable now
  pendingMinor        BigInt   @default(0) @map("pending_minor")     // held by an open withdrawal
  lifetimeEarnedMinor BigInt   @default(0) @map("lifetime_earned_minor")
  currency            String   @default("RWF") @db.Char(3)
  updatedAt           DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@map("live_creator_wallets")
}

enum LiveCreatorLedgerReason {
  GIFT_EARNING        // a gift was received
  WITHDRAWAL_HOLD      // available -> pending, withdrawal requested
  WITHDRAWAL_RELEASE   // pending -> available, withdrawal rejected/failed
  WITHDRAWAL_PAID      // pending removed, cash-out succeeded
  ADMIN_ADJUSTMENT

  @@map("live_creator_ledger_reason")
}

model LiveCreatorLedgerEntry {
  id                    BigInt                   @id @default(autoincrement())
  userId                String                   @map("user_id") @db.Uuid
  reason                LiveCreatorLedgerReason
  deltaAvailableMinor   BigInt                   @map("delta_available_minor")
  deltaPendingMinor     BigInt                   @map("delta_pending_minor")
  giftLedgerEntryId     BigInt?                  @map("gift_ledger_entry_id") // links to LiveCoinLedgerEntry
  withdrawalRequestId   String?                  @map("withdrawal_request_id") @db.Uuid
  createdAt             DateTime                 @default(now()) @map("created_at") @db.Timestamptz(6)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, createdAt])
  @@map("live_creator_ledger_entries")
}

enum LiveWithdrawalStatus {
  PENDING          // awaiting review (manual or the auto-approve check)
  APPROVED         // approved (auto or admin), not yet sent to Paypack
  PROCESSING       // Paypack cash-out requested, awaiting confirmation
  PAID
  REJECTED
  FAILED           // Paypack reported failure; balance restored
  REVERSED         // paid, then had to be clawed back (exceptional path, admin-only)

  @@map("live_withdrawal_status")
}

model LiveWithdrawalRequest {
  id              String                @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  userId          String                @map("user_id") @db.Uuid
  amountMinor     BigInt                @map("amount_minor")
  feeMinor        BigInt                @default(0) @map("fee_minor")
  netAmountMinor  BigInt                @map("net_amount_minor")
  phoneNumber     String                @map("phone_number") @db.VarChar(20)
  status          LiveWithdrawalStatus  @default(PENDING)
  paypackRef      String?               @unique @map("paypack_ref")
  idempotencyKey  String                @map("idempotency_key")
  reviewedById    String?               @map("reviewed_by_id") @db.Uuid
  reviewedAt      DateTime?             @map("reviewed_at") @db.Timestamptz(6)
  adminNote       String?               @map("admin_note") @db.Text
  failureReason   String?               @map("failure_reason") @db.Text
  createdAt       DateTime              @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt       DateTime              @updatedAt @map("updated_at") @db.Timestamptz(6)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, idempotencyKey])
  @@index([status])
  @@map("live_withdrawal_requests")
}
```

Reused as-is, **not duplicated**:
- `ProviderWebhookEvent` (existing) for Paypack webhook dedupe — add `"paypack"` as a
  valid `provider` value, same unique `(provider, provider_event_id)` constraint already
  does the job.
- `AuditLog` (existing) for every admin approve/reject.
- `IdempotencyKey`/the per-row unique-constraint pattern (existing) for the HTTP layer.

### 7.3 Should we finally build the double-entry ledger?

ADR 0005 argues convincingly that a balance column can't represent simultaneous facts
and can't be audited. The design above is a middle ground, not a rejection of the ADR:

- `LiveCreatorWallet` keeps a stored balance (`availableMinor`/`pendingMinor`) for fast
  reads, matching the existing `LiveCoinWallet` convention in this codebase.
- `LiveCreatorLedgerEntry` is the append-only record of *why* it changed — closer to the
  ADR's spirit than `LiveCoinLedgerEntry` is today, because every entry here carries both
  deltas (available and pending) so the two numbers can be independently reconstructed.
- This is **not** the ADR's `ledger_accounts`/`ledger_transactions` design with a
  SQL-enforced zero-sum constraint. If the team wants that for the Paypack money
  specifically (arguably the best candidate in the whole codebase for it, since it's the
  first real inbound/outbound cash flow), say so explicitly and this doc's schema should
  be revised before implementation — it's a bigger lift, and better decided once, up
  front, than half-migrated later. Flagging this as a decision point, not a default.

---

## 8. Mobile app design

### 8.1 Where the code goes

Follows the existing flat `services/` + Expo Router convention.

```
services/
├── liveCoinsService.ts          # extend: wire real checkout to a real payment-method UI
└── liveWithdrawalsService.ts    # NEW: request/history, mirrors manualPaymentsService.ts shape

components/live/
├── LiveCoins.tsx                 # extend: LiveRecharge gets a real "Buy" flow
├── LiveCoinCheckout.tsx          # NEW: phone input + MTN/Airtel selection + "request payment"
│                                 #      + the existing polling UI, now actually reachable
└── LiveEarnings/                 # NEW directory
    ├── LiveEarningsScreen.tsx    # balance, lifetime earned, "Withdraw" entry point
    ├── LiveWithdrawalForm.tsx    # amount + phone, reuses components/PhoneInput.tsx
    └── LiveWithdrawalHistory.tsx # status list, modeled on app/love/payments.tsx

app/
└── live/
    └── earnings.tsx              # NEW route, only shown to approved hosts
                                   #   (gate on the same host-access check `LiveExperience.tsx`
                                   #    already does for the broadcast entry point)
```

### 8.2 Required changes to existing blocked code

- `hooks/useLiveBroadcast.ts`: remove the hard `throw` on `action.type === "gift"` for
  non-sample sessions once the backend send-gift endpoint exists — replace it with an
  actual `POST /v1/live/gifts/send` call, optimistic-UI the local animation, then
  reconcile against the server response (so a rejected gift, e.g. insufficient balance,
  rolls back the local animation).
- `components/live/LiveRoomView.tsx`: the floating-gift-emoji animation currently matches
  against the hardcoded `LIVE_GIFTS` demo array by emoji prefix — change it to key off
  the real catalog's `id`/`animationKey`/`iconUrl` so a real purchased/sent gift animates
  correctly, not only demo-room gifts.
- `components/live/LiveCoins.tsx`: give the `LiveRecharge` "Buy" `View` an actual
  `onPress`, opening `LiveCoinCheckout`.

### 8.3 Checkout flow (client side)

```
LiveRecharge (pick package)
   → LiveCoinCheckout (enter phone, confirm MTN/Airtel)
       → POST /v1/live/coins/checkout { package_id, phone_number }
         header Idempotency-Key: <client-generated UUID, stored locally for this attempt>
       → show "approve the prompt on your phone" (mirrors payments.md's Flow 1 messaging)
       → poll GET /v1/live/coins/payments/:id every 3s, up to 2 minutes
           (liveCoinsService.ts already implements this loop — just needs a real endpoint
            to call and a UI that's actually reachable)
       → succeeded → refresh wallet balance, close sheet
       → failed/expired → show reason, offer retry (new intent, new idempotency key)
```

---

## 9. Admin dashboard design

### 9.1 Where the code goes

Follows the existing `app/(console)/eventis/live/*` + `lib/live/*` + data/actions split.

```
app/(console)/eventis/live/
├── purchases/page.tsx             # NEW: gateway transaction list (cash-in), read-only
└── withdrawals/page.tsx           # NEW: review queue, mirrors host-requests/page.tsx

components/live/
├── purchases-table.tsx            # NEW
└── withdrawals-table.tsx          # NEW, modeled directly on host-requests-table.tsx
                                   #   (same Approve/Reject/note pattern, swap domain fields)

lib/live/
├── purchases-data.ts              # NEW: GET /admin/live/coins/purchases
├── withdrawals-data.ts            # NEW: GET /admin/live/withdrawals[/:id]
└── withdrawals-actions.ts         # NEW: PATCH /admin/live/withdrawals/:id
                                   #   { action: "approve" | "reject", adminNote? }
```

### 9.2 New permissions

Add to `CONSOLE_PERMISSIONS` (backend `src/common/decorators/roles.decorator.ts`) and the
matching admin-side permission/nav maps (`lib/permissions.ts`, `lib/platforms.ts`,
`components/layout/shell.tsx`'s `eventisAccess` map — all three need the new entries, per
the existing two-layer permission system documented in the admin repo):

```
"live:purchases:read"
"live:withdrawals:manage"
"live:settings:manage"     # for the revenue-share / payout-rate config screen below
```

### 9.3 New settings screen

A small form (reuse the `Dialog`/editor pattern from `packages-table.tsx`) for:
- `LIVE_CREATOR_SHARE_BPS` (revenue share)
- `LIVE_COIN_PAYOUT_RATE_MINOR` (coin → RWF payout rate)
- `WITHDRAWAL_MIN_MINOR`, `WITHDRAWAL_AUTO_APPROVE_MAX_MINOR`, `WITHDRAWAL_DAILY_MAX_MINOR`

Whether these live as env vars or as an admin-editable settings table is a judgment call —
env vars require a deploy to change, a settings table doesn't. Given the product research
doc expects these percentages to be tuned early and often, **recommend a settings table**
(a `PlatformSetting` key/value model, admin-writable, cached in the app) over env vars, but
either is implementable from this design without further schema change.

### 9.4 Financial reconciliation view

A simple read-only page showing, per day: total cash-in, total cash-out, total fees,
total creator-earnings-liability outstanding, and a flag if the nightly reconciliation job
([§6.6](#66-reconcile-dont-trust)) found drift. This is the "Financial Reports" /
"Merchant Balance" section the product research doc calls for — start minimal (a table +
a CSV export), it doesn't need charts on day one.

---

## 10. Environment variables

Add to `.env.example` alongside the existing `PAYMENT_*` block, following the same
documented-comment convention already used there:

```dotenv
# Paypack (coins purchase cash-in, creator withdrawal cash-out)
PAYPACK_CLIENT_ID=
PAYPACK_CLIENT_SECRET=
PAYPACK_BASE_URL=https://payments.paypack.rw/api
PAYPACK_WEBHOOK_SECRET=
PAYPACK_WEBHOOK_MODE=development   # or production — sent as X-Webhook-Mode

# Live coins economics (business config — safe to start conservative, raise later)
LIVE_COIN_PAYOUT_RATE_MINOR=       # RWF minor units credited to a creator per coin, independent
                                    # of what any buyer paid per coin
LIVE_CREATOR_SHARE_BPS=7000        # 70.00% — basis points, applied to the gift's RWF value

# Withdrawal guardrails
WITHDRAWAL_MIN_MINOR=500000        # 5,000 RWF minimum, in minor units
WITHDRAWAL_AUTO_APPROVE_MAX_MINOR= # below this + under the daily cap, auto-approved
WITHDRAWAL_DAILY_MAX_MINOR=        # per-creator daily cap before manual review regardless
LIVE_WITHDRAWALS_ENABLED=false     # kill switch, flip without a deploy
```

Validate all of these in `src/config/env.ts`'s existing Zod schema, with the same
`.refine()` cross-field guard style already used for `PAYMENT_PROVIDER` (e.g. refuse
startup if `PAYPACK_CLIENT_ID` is set but `PAYPACK_WEBHOOK_SECRET` isn't, mirroring the
existing `aggregator` guard).

---

## 11. Build order

Don't start with withdrawals — start with the money coming *in*, confirmed working and
reconciled, before building the path money goes *out*.

1. **Shared Paypack client** (`src/infrastructure/payment-gateways/paypack/`) — auth,
   cash-in, cash-out, find, webhook verification. No business logic yet. Unit-test the
   HMAC verification against known-good and known-bad signatures before anything else.
2. **Coin purchase, backend**: `LiveCoinPurchaseIntent` model + migration, replace the
   `checkout()`/`paymentStatus()` 503 stubs with real calls through the shared client,
   webhook handler reusing `ProviderWebhookEvent`. Get this working end-to-end against
   Paypack with the test number ([§12](#12-testing-guide)) before touching the client app.
3. **Coin purchase, mobile app**: wire `LiveCoinCheckout`, make the "Buy" button real,
   confirm the existing polling loop actually completes against the real backend.
4. **Reconciliation job** ([§6.6](#66-reconcile-dont-trust)) — build this *before* gifting
   goes live, not after, so there's no window where purchases are live but unreconciled.
5. **Send-gift, backend**: the one new endpoint plus the sender-debit/recipient-credit
   transaction. No Paypack calls involved — this is internal, so it's lower-risk, but it's
   where the revenue-share math lives, so review the arithmetic carefully (integer
   division/rounding on basis-points math — decide and document who absorbs the remainder
   RWF cent on an odd split).
6. **Send-gift, mobile app**: remove the `useLiveBroadcast.ts` block, wire the real call.
7. **Creator earnings screen, mobile app + admin viewer** (read-only both sides) — ship
   this before withdrawals exist, so creators can see earnings accumulate and the business
   can sanity-check the numbers against manual math for a while.
8. **Withdrawals, backend**: model, request endpoint, hold/release balance logic, admin
   approve/reject, cash-out call through the shared client, webhook handling.
9. **Withdrawals, admin dashboard**: review queue.
10. **Withdrawals, mobile app**: request form + history.
11. **Settings screen** (revenue share / payout rate / withdrawal limits) — can move
    earlier if the business wants to tune numbers before full launch; doesn't block
    anything else technically.

---

## 12. Testing guide

Written for a first payment-gateway integration — slower and more explicit than a
seasoned-payments-engineer version on purpose.

### 12.1 Before writing any code

1. **Register/confirm the Paypack merchant account** at <https://payments.paypack.rw/>.
2. **Create an Application** in the dashboard with the privileges you need (`cashin` for
   purchase testing, `cashout` for withdrawal testing — or `read & write` for both while
   developing). Copy `client_id` and `client_secret` immediately; the secret is shown once.
3. **Configure a webhook** for that application: a URL, Mode = `Development`, Status =
   `Active`. Copy the webhook secret shown there — it's different from `client_secret`.
4. Put `client_id`/`client_secret`/webhook secret into your **local** `.env` only (never
   `.env.example`, never committed — see [§12.6](#126-you-said-no-commits-no-pushes-heres-the-safe-workflow)).
5. **Ask Paypack support, in writing, before sending a single real transaction**:
   *"Does 'Development' webhook mode, or any request flag, avoid moving real mobile money,
   or does every cash-in/cash-out call move real funds regardless of mode?"* Their public
   docs do not answer this ([§5.10](#510-sandbox--test-environment)) — don't guess with
   real money. Until they confirm, assume every call is live.

### 12.2 The test number

The team's known number, **+250789922141**, is **not mentioned anywhere in Paypack's
public documentation** (confirmed by directly reading the current docs site). Treat it as
either (a) a real Rwandan MTN/Airtel line your team controls and can confirm payments on
by hand, or (b) a number Paypack support has told you specifically to use for testing.
Either way:
- Use the **local** format Paypack's examples show: `0789922141` (not `+250...`), since
  every official example uses the `07xxxxxxx` shape and no example uses `+250`.
- Start with the **smallest amount Paypack allows** (try 100 RWF first) so a mistake costs
  as little as possible while you're confirming the flow works at all.
- Have whoever's phone that is ready to approve (or decline, to test the failure path)
  the mobile money prompt in real time during your first test call.

### 12.3 Manual, tool-based test (before any app code exists)

Do this with `curl` or Postman first — confirm you understand Paypack's responses before
any of your own code is in the loop.

```bash
# 1. Authenticate
curl -X POST https://payments.paypack.rw/api/auth/agents/authorize \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{"client_id":"<your client_id>","client_secret":"<your client_secret>"}'
# → copy the "access" token from the response

# 2. Cash-in a small test amount
curl -X POST https://payments.paypack.rw/api/transactions/cashin \
  -H "Authorization: Bearer <access>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: test-cashin-$(date +%s)" \
  -d '{"amount": 100, "number": "0789922141"}'
# → copy the "ref" from the response

# 3. Approve the mobile-money prompt on the phone, then check status
curl https://payments.paypack.rw/api/transactions/find/<ref> \
  -H "Authorization: Bearer <access>" -H "Accept: application/json"
# → status should move from "pending" to "successful" (or "failed" if declined)
```

Repeat step 2 with the **same** `Idempotency-Key` — confirm you get back the *original*
transaction, not a second charge. This is the single most important thing to verify before
writing any backend code: if idempotency doesn't behave the way the docs describe, your
retry logic needs to compensate, and it's much cheaper to learn that now with curl than
after it's wired into a mobile app.

### 12.4 Webhook test, isolated

Before pointing a real webhook at your backend, confirm you understand the shape with
<https://webhook.site> (free, no signup): create a temporary URL there, set it as the
application's webhook URL in the Paypack dashboard, trigger a cash-in like above, and look
at exactly what arrives — headers (`X-Paypack-Signature`), body shape, timing relative to
the `find` call settling. Then, once you're confident, point the webhook URL at your real
(tunnelled) backend.

### 12.5 Wiring it to your own backend locally

Your backend runs on `localhost`, but Paypack needs a public URL to send webhooks to. Use
a tunnel tool (e.g. `ngrok http 3000`, or `cloudflared tunnel --url http://localhost:3000`)
to get a temporary public HTTPS URL, put that + `/v1/payments/paypack/webhook` (or whatever
route you choose) into the Paypack dashboard's webhook field, and watch your server logs
as you trigger test transactions. Remember Paypack HEAD-checks the URL first
([§5.6](#56-webhooks)) — confirm your route answers `HEAD` requests (most web frameworks
do this automatically for a route that handles `GET`/`POST`, but verify, don't assume).

### 12.6 You said no commits, no pushes — here's the safe workflow

1. Write and run all of this locally. Nothing about *testing* requires a commit.
2. Keep real secrets (`client_secret`, webhook secret) only in your local `.env` — never
   in a file that gets committed, never pasted into a chat, ticket, or this doc.
3. When you're happy with a change and want a second opinion, you can ask Claude (me) to
   review the diff (`git diff`) without staging or committing anything — I can read
   working-tree changes directly.
4. When you *are* ready to commit/push, say so explicitly and we'll do it deliberately —
   with a reconciliation/rollback plan in mind for anything that touches money, given this
   is a production payment integration, not a routine feature.

### 12.7 What "working" looks like before moving to withdrawals

- A cash-in through the real backend (not curl) completes and credits the right number of
  coins, exactly once, even if you double-tap "Buy".
- Killing the webhook mid-test (so only the polling fallback can complete it) still
  results in the correct final state — this proves your polling path is a real fallback,
  not dead code.
- Sending a forged webhook (same shape, wrong signature) is rejected with no state change
  — check your server logs show a rejection, not a silent 200.
- The reconciliation job, run manually once against a day with a handful of test
  transactions, reports zero drift.

Only once all four of those are true is it time to build withdrawals, which carries the
extra risk of sending money *out*.

---

## 13. Go-live checklist

- [ ] Paypack merchant account **verified** (not just registered) — required before more
      than 3 creators can cash out ([§5.8](#58-verification-tiers--limits)).
- [ ] Paypack support has confirmed, in writing: the actual fee percentage, the refresh
      endpoint path, provider auto-detection behavior, and whether any mode avoids moving
      real money during testing.
- [ ] Webhook mode switched from `Development` to `Production` in the dashboard, and
      `PAYPACK_WEBHOOK_MODE=production` in the deployed environment.
- [ ] Reconciliation job running on a schedule, with alerting wired to a real channel
      (not just a log line nobody reads).
- [ ] `LIVE_WITHDRAWALS_ENABLED` and `LIVE_COINS_PURCHASE_ENABLED` both start `false` in
      production and are flipped on deliberately, separately, after the above is confirmed.
- [ ] Runbook written for "Paypack webhook stuck/missing", twinning the existing
      `docs/runbooks/payment-stuck.md` for the FindLove flow.
- [ ] Revenue share, payout rate, and withdrawal limits reviewed and signed off by whoever
      owns the business decision, not left at this doc's illustrative defaults.

---

## 14. Open questions for Paypack support

Send these before relying on any of the inferred/unconfirmed details above:

1. Is the transaction fee a fixed percentage, and is it the same for cash-in and cash-out?
   Is it deducted from the amount or billed separately?
2. After a cash-in, how and when do collected funds become available for us to cash out
   again (settlement timing)?
3. Which refresh-token path is correct — `GET /api/auth/refresh/{refresh_token}` or
   `${BASE_URL}/auth/agents/refresh/{refresh_token}`?
4. Does the three-phone-number limit for an unverified merchant apply to cash-out
   recipients only, or also to cash-in payer numbers? What's the verification process and
   typical turnaround?
5. Are there daily, monthly, or per-transaction caps on cash-in or cash-out?
6. Does `X-Webhook-Mode: development` (or any other flag) avoid moving real money, or is
   every call always live?
7. Is there a sandbox environment, test credentials, or official test phone numbers?
8. Does Paypack retry a failed webhook delivery? How many times, over what period?
9. Is provider (MTN vs. Airtel) ever specified by us, or always auto-detected from the
   phone number?
10. Can we query our current merchant/settlement balance directly via the API (not just
    per-transaction), for the reconciliation dashboard?

---

*This document describes a design, not a merged implementation. Nothing in `§7`–`§9`
exists in the codebase yet — cross-check against the actual code before trusting a file
path here, in case this has since been built and the doc hasn't been updated to match.*
