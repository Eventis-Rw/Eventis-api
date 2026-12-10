# Eventis API reference

The interactive Swagger UI is served at `http://localhost:3000/docs`; its OpenAPI JSON is at `http://localhost:3000/openapi.json`. Generate a local copy of the specification with `bun run openapi`.

## Run locally

1. Copy `.env.example` to `.env`, set the required database, Redis, JWT, ticket signing and storage values, then start the local dependencies and apply the Prisma migrations.
2. Run `bun run dev` from this repository.
3. Open `/docs`, choose **Try it out**, edit the example payload and execute the request. The default API port is `3000`.

Swagger UI loads its presentation bundle from `unpkg.com`, so the UI needs an internet connection. The JSON specification remains available directly at `/openapi.json` and can also be imported into Postman or another OpenAPI client.

## Event post comments

`GET /api/v1/events/{id}/comments` lists comments using `page` and `limit` (maximum 100). Authenticated users can post with `POST /api/v1/events/{id}/comments` and edit their own comment with `PATCH /api/v1/comments/{id}`; both accept `{ "body": "..." }` (1–2000 characters after trimming). Authors and post owners can delete comments with `DELETE /api/v1/comments/{id}`; only the author can edit.

## Test the web and mobile sign-in flow locally

1. Open **Authentication → POST /api/v1/auth/email/send-code**. For a new account, choose the registration example and supply an email address you can receive mail at and a username. For a returning account, choose the login example and supply its verified email.
2. Copy the returned `challengeId`. The local API needs a configured email sender to deliver the six-digit code. A challenge lasts five minutes. Requesting another code replaces it.
3. In **POST /api/v1/auth/email/verify-code**, send the same email, the challenge ID, and the code as a string (keep any leading zero). Verification creates the customer on first registration and returns `user` and `tokens`.
4. Click **Authorize**, paste `tokens.accessToken`, and try `GET /api/v1/auth/me`. Use the refresh token with `POST /api/v1/auth/refresh` or `POST /api/v1/auth/logout`.

Google and Apple ID tokens use `POST /api/v1/auth/social`. Apple also requires the original nonce. Administrators use email and password at `POST /api/v1/auth/admin/login`.

The **Phone authentication (legacy)** group documents the SMS signup and five-digit PIN endpoints still served for phone accounts. See the [phone authentication guide](guides/auth-otp.md) for that flow.

## Organiser applications

1. A signed-in customer sends `POST /api/v1/organiser-applications` with `name`, `description`, `activities`, `location`, and optional `website`. The application begins in `PENDING_PAYMENT`. `GET /api/v1/me/organiser-application` returns the latest application in an `application` property.
2. The customer submits a manual organiser payment and receipt. An administrator independently verifies it with the provider and calls `POST /api/v1/admin/manual-payments/{id}/approve` with `{ "verified_transaction_id": "..." }`. Provider transaction IDs must be unique; verification moves the linked application to `IN_REVIEW` and does not grant organiser access.
3. `GET /api/v1/admin/organiser-applications` lists the applications and payment details. An administrator submits `{ "status": "APPROVED" }` or `{ "status": "REJECTED", "rejectionReason": "..." }` to `POST /api/v1/admin/organiser-applications/{id}/review`. Approval activates the purchased plan and organiser role; rejection preserves the reason and permits a new application with a new verified payment.

Existing organiser accounts retain access. Existing pending receipts must be linked by completing the new application before they can be verified. No client-side payment result is accepted as verification.

## Selected routes

The local Swagger UI lists every registered HTTP controller operation.

| Method | URL                                      | Authentication      |
| ------ | ---------------------------------------- | ------------------- |
| GET    | `/healthz`                               | No                  |
| GET    | `/readyz`                                | No                  |
| POST   | `/api/v1/auth/email/send-code`           | No                  |
| POST   | `/api/v1/auth/email/verify-code`         | No                  |
| POST   | `/api/v1/auth/social`                    | Provider ID token   |
| POST   | `/api/v1/auth/admin/login`               | Admin credentials   |
| POST   | `/api/v1/auth/request-pin-reset`         | No                  |
| POST   | `/api/v1/auth/reset-pin`                 | No                  |
| POST   | `/api/v1/auth/request-otp`               | No                  |
| POST   | `/api/v1/auth/login`                     | No                  |
| POST   | `/api/v1/auth/signup`                    | No                  |
| POST   | `/api/v1/auth/signup/send-otp`           | No                  |
| POST   | `/api/v1/auth/signup/verify-otp`         | No                  |
| POST   | `/api/v1/auth/verify-otp`                | No                  |
| POST   | `/api/v1/auth/refresh`                   | No                  |
| POST   | `/api/v1/auth/logout`                    | Bearer access token |
| GET    | `/api/v1/auth/me`                        | Bearer access token |
| PATCH  | `/api/v1/users/me`                       | Bearer access token |
| GET    | `/api/v1/installments`                   | No                  |
| POST   | `/api/v1/payments`                       | Bearer access token |
| GET    | `/api/v1/payments/{id}/status`           | Bearer access token |
| POST   | `/api/v1/payments/webhook`               | Provider signature  |
| GET    | `/api/v1/findlove/account-types`         | No                  |
| GET    | `/api/v1/findlove/subscription`          | Bearer access token |
| PATCH  | `/api/v1/findlove/account-type`          | Bearer access token |
| GET    | `/api/v1/admin/payments`                 | Admin               |
| GET    | `/api/v1/admin/installments`             | Admin               |
| POST   | `/api/v1/admin/installments`             | Admin               |
| PATCH  | `/api/v1/admin/installments/{id}`        | Admin               |
| PATCH  | `/api/v1/admin/installments/{id}/status` | Admin               |
| GET    | `/api/v1/event-installments/agreements`  | Bearer access token |
| GET    | `/api/v1/event-installments/agreements/{id}` | Bearer access token |
| GET    | `/api/v1/event-installments/agreements/{id}/schedules` | Bearer access token |
| POST   | `/api/v1/event-installments/agreements/{id}/schedules/{scheduleId}/payments` | Bearer access token |
| GET    | `/api/v1/event-installments/payments`    | Bearer access token |
| GET    | `/api/v1/event-installments/payments/{id}/status` | Bearer access token |
| GET    | `/api/v1/event-installments/notifications` | Bearer access token |
| GET/POST | `/api/v1/admin/event-installments/plans` | Admin              |
| GET/PATCH | `/api/v1/admin/event-installments/plans/{id}` | Admin         |
| POST   | `/api/v1/admin/event-installments/plans/{id}/status` | Admin     |
| POST   | `/api/v1/admin/event-installments/preview` | Admin              |
| GET/POST | `/api/v1/admin/event-installments/agreements` | Admin          |
| POST   | `/api/v1/admin/event-installments/agreements/custom` | Admin    |
| GET    | `/api/v1/admin/event-installments/agreements/{id}` | Admin      |
| POST   | `/api/v1/admin/event-installments/agreements/{id}/revise` | Admin |
| POST   | `/api/v1/admin/event-installments/agreements/{id}/status` | Admin |
| GET    | `/api/v1/admin/event-installments/agreements/{id}/schedules` | Admin |
| POST   | `/api/v1/admin/event-installments/schedules/{id}/due-date` | Admin |
| POST   | `/api/v1/admin/event-installments/schedules/{id}/waive` | Admin  |
| POST   | `/api/v1/admin/event-installments/payments/manual` | Admin     |
| GET    | `/api/v1/admin/event-installments/payments` | Admin            |
| GET    | `/api/v1/admin/event-installments/payments/{id}` | Admin      |
| GET/POST | `/api/v1/admin/event-installments/refunds` | Admin           |
| GET    | `/api/v1/admin/event-installments/refunds/{id}` | Admin      |
| POST   | `/api/v1/admin/event-installments/refunds/{id}/complete` | Admin |
| POST   | `/api/v1/admin/event-installments/refunds/{id}/reject` | Admin |
| GET/POST | `/api/v1/admin/event-installments/late-fees` | Admin         |
| POST   | `/api/v1/admin/event-installments/late-fees/{id}/waive` | Admin |
| POST   | `/api/v1/admin/event-installments/overdue-sweep` | Admin      |
| POST   | `/api/v1/admin/event-installments/notifications/reminders` | Admin |
| GET    | `/api/v1/admin/event-installments/notifications` | Admin      |
| POST   | `/api/v1/admin/event-installments/notifications/{id}/sent` | Admin |
| GET    | `/api/v1/admin/event-installments/reports/summary` | Admin   |
| GET    | `/api/v1/admin/event-installments/reports/recent-payments` | Admin |
| GET    | `/api/v1/admin/event-installments/reports/upcoming-schedules` | Admin |
| GET    | `/api/v1/admin/event-installments/audit-logs` | Admin          |

## Image upload test flow

Image-changing operations use `multipart/form-data` and expose a Swagger file
picker:

- `POST /api/v1/events` — upload the optional `cover_image` file with event fields.
- `PUT` or `PATCH /api/v1/events/{id}` — upload an optional replacement `cover_image`.
- `PATCH /api/v1/users/me` — upload an optional `avatar_image` file with profile fields.

In Swagger, click **Try it out**, choose a local file, and execute the request.
In Postman, choose **Body → form-data**, enter the other fields as text, set
`cover_image` or `avatar_image` to **File**, and select the image. Event covers
accept JPEG, PNG, WebP, GIF, AVIF, HEIC/HEIF, BMP, or TIFF up to 10 MiB and are
stored in Cloudinary. Profile photos accept JPEG, PNG, or WebP up to 5 MiB and
use the configured object storage provider. The generated URL is returned in
the event `cover_image` or profile `avatarUrl` response field.

## Event analytics

- `POST /api/v1/events/{id}/analytics` records an event impression, view, click,
  save, share, or website click. Authentication is optional; authenticated
  activity is associated with the account. The `source` field may identify
  `home`, `category`, `search`, `details`, `stories`, or `direct`.
- `GET /api/v1/me/analytics/overview?from=...&to=...` returns account-wide
  event totals, daily counts, source breakdowns, and per-event results. It
  requires an organizer owner or admin account. Event view and current save
  totals are read from the event and saved-event records; activity breakdowns
  reflect analytics recorded during the requested period.

Story viewing, booking, ticket sales, attendance, and revenue are not included
in these analytics results.

## Chat and messaging

All `/api/v1/chat/*` routes require `Authorization: Bearer <access-token>`.
Contact matching accepts up to 200 entries at `POST /api/v1/chat/contacts/sync`;
it returns registered matches and invite actions without retaining submitted
contact names or phone numbers. The mobile app must request address-book access
itself and should keep unmatched contacts locally. Contact matching is limited
to 10 requests per user per minute. Saved aliases are listed at
`GET /api/v1/chat/contacts/aliases` and renamed at
`PATCH /api/v1/chat/contacts/aliases` with `phoneNumber`, `firstName`,
optional `lastName` and optional `newPhoneNumber`.

Create or retrieve a direct conversation with `POST /api/v1/chat/conversations`
and `{"userIds":["<other-user-uuid>"],"service":"EVENTIS","type":"DIRECT"}`.
`service` accepts `FINDLOVE` or `EVENTIS`; if omitted it defaults to `EVENTIS`.
Direct pairs are unique within a service, so the same people can have separate
conversations in FindLove and Eventis. For Eventis event messaging, pass the
event UUID as `contextId`; the default policy allows an organizer to start a
conversation with a registered attendee for the same published event. The
FindLove policy allows compatible profile types and creates a pending
connection request. To create a self-conversation, use your own user ID as the
only `userIds` entry. You cannot include yourself in a group or alongside
another user. Groups need at least two other user IDs and may include a title.
Use `GET /api/v1/chat/conversations?service=EVENTIS` for the paginated inbox;
the service filter defaults to `EVENTIS`. Add `archived=true` for archived
conversations. `PATCH /api/v1/chat/conversations/{id}/settings` accepts
`isArchived` and/or `isMuted`.

Use `GET /api/v1/chat/conversations/{id}/messages?limit=50` for stable,
chronological pages. Pass the response `nextBeforeId` as `beforeId` for the
previous page. Send text with `POST /api/v1/chat/conversations/{id}/messages`;
the sender comes from the access token. `clientMessageId` makes retries
idempotent. Replies use `replyToId`; senders may edit or soft-delete their own
messages. Mark delivery at
`PATCH /api/v1/chat/conversations/{id}/receipts/delivered` with an optional
`messageId`, and mark a conversation read at
`PATCH /api/v1/chat/conversations/{id}/read`.

Upload one attachment using multipart field `file` at
`POST /api/v1/chat/conversations/{id}/messages/attachments`. The maximum size
is 15 MiB; allowed MIME types are JPEG/PNG/WebP, PDF, text, Word documents,
audio and video formats. Optional multipart fields `content`, `replyToId`,
`clientMessageId`, `durationMs`, `width` and `height` attach a caption, reply
target, retry key and media metadata to the new message. Files are stored
privately and downloads at `GET /api/v1/chat/attachments/{id}/content` require
conversation membership and a current bearer token. Mobile clients refresh an
expired token when downloading, verify the downloaded byte count against the
attachment metadata, and offer a retry when a download fails. Audio uploads become `VOICE` messages and videos are
stored as `FILE` messages with a `video/*` MIME type. Storage uses the existing
`STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID` and
`STORAGE_SECRET_ACCESS_KEY` configuration.

Invitations are created with `POST /api/v1/chat/invitations`; a 72-hour
single-use deep link is returned for the mobile app to share through SMS or its
native share UI. Only the registered account with the invited verified phone
can accept it via `POST /api/v1/chat/invitations/accept`. Pending and accepted
invitations are listed at `GET /api/v1/chat/invitations`. No invitation SMS
provider integration is configured by this backend.

Calls are initiated with `POST /api/v1/chat/calls`, transitioned with
`PATCH /api/v1/chat/calls/{id}`, and listed at
`GET /api/v1/chat/calls/history?service=EVENTIS`. Calls use the conversation's
service policy. Call history and signaling are implemented;
the media stream itself requires a WebRTC-capable mobile client and compatible
network/STUN/TURN configuration. Signaling uses Socket.IO at `/socket.io` with
the JWT in `auth.token` during connection. It supports:

| Client event              | Payload                                            | Purpose                                                   |
| ------------------------- | -------------------------------------------------- | --------------------------------------------------------- |
| `chat:conversation:join`  | `{"conversationId":"<uuid>"}`                      | Join after server membership validation                   |
| `chat:conversation:leave` | `{"conversationId":"<uuid>"}`                      | Leave a validated conversation room                       |
| `chat:message:send`       | `{"conversationId":"<uuid>","content":"Hi"}`       | Send text; persisted before broadcast                     |
| `chat:receipt:delivered`  | `{"conversationId":"<uuid>","messageId":"<uuid>"}` | Confirm delivery                                          |
| `chat:receipt:read`       | `{"conversationId":"<uuid>"}`                      | Mark read                                                 |
| `chat:call:signal`        | `{"callId":"<uuid>","signal":{...}}`               | Forward an authorized WebRTC offer, answer or ICE payload |

Server events include the conversation `service` in message, receipt, call,
and signaling payloads so clients can route them to the correct service. Events
include `chat:message:new`, `chat:message:updated`, `chat:message:deleted`,
`chat:receipts:delivered`, `chat:receipts:read`,
`chat:call:incoming`, `chat:call:updated`, and `chat:call:signal`.
Acknowledged client operations respond with `{ "ok": true, "data": ... }` or
`{ "ok": false, "error": "<stable error code>" }`. Reconnect recovery uses the
persisted message-history endpoint. Realtime presence/rate-limit state is
process-local; horizontally scaled deployments need a shared Socket.IO adapter
and distributed rate limiter.

The generated OpenAPI document lists all chat HTTP endpoints and schemas.
WebSocket event names and payload descriptions are maintained in this section.
Block a user with `POST /api/v1/chat/blocks` and `{"userId":"<uuid>"}`;
either direction of a block prevents messaging. List blocked accounts at
`GET /api/v1/chat/blocks` and remove a block at
`DELETE /api/v1/chat/blocks/{userId}`. Report a user with
`POST /api/v1/chat/reports` and `{"userId":"<uuid>","reason":"..."}`;
`conversationId` and `details` are optional. FindLove policy errors include
`PROFILE_INCOMPATIBLE`, `SUBSCRIPTION_REQUIRED`, `PENDING_LIMIT_REACHED`,
`REQUEST_NOT_ACCEPTED`, and `BLOCKED`. Eventis chat is open to all registered
accounts regardless of event role or payment, so `EVENT_ASSOCIATION_REQUIRED`
is not returned by the default Eventis policy. Socket acknowledgements return
these stable codes in the `error` field, and REST errors use the standard error
envelope.

Existing conversations are backfilled as `EVENTIS` by
`prisma/migrations/20261021160000_shared_messaging_context`; this preserves
their messages and old direct pairs. Apply pending migrations with
`bun run db:migrate` before serving chat routes. Invitation URLs use
`MOBILE_APP_SCHEME` (default `mobile`) and require a matching deep-link route
in the mobile application.

## FindLove installments and mobile money

FindLove subscriptions are paid directly with MTN Mobile Money or Airtel Money.
There is no wallet, token balance or client-supplied amount. The payable amount
always comes from the selected admin-managed installment plan.

1. `GET /api/v1/installments?account_type=private` lists active plans. Prices
   are integer minor-unit strings; RWF uses zero decimal places.
2. `POST /api/v1/payments` with `account_type`, `installment_id`,
   `payment_method` (`mtn_momo` or `airtel_money`) and `phone_number` starts a
   collection. Send an `Idempotency-Key` header (8–120 characters) so retries
   return the same payment instead of creating another one.
3. `GET /api/v1/payments/{id}/status` accepts the returned `payment_id`
   (`PAY-...`) or the internal UUID. Status values are `pending`, `succeeded`,
   `failed`, `cancelled`, `expired` and `unknown`. `unknown` means the provider
   has not confirmed an outcome; check again rather than starting a duplicate
   payment.
4. Provider webhooks arrive at `POST /api/v1/payments/webhook`. In aggregator
   mode the raw body must carry a valid `x-payment-signature` HMAC SHA256
   signature using `PAYMENT_WEBHOOK_SECRET`. Events are deduplicated by
   `event_id`.

MTN numbers use the `078`/`079` prefixes and Airtel numbers use `072`/`073`.
Successful provider confirmation activates or extends the FindLove
subscription automatically and switches the profile to the purchased account
type. `GET /api/v1/findlove/subscription` returns the current subscription;
`PATCH /api/v1/findlove/account-type` switches between `private` and `public`
when no conflicting paid subscription is active.

Admins manage plans at `/api/v1/admin/installments` and inspect payments at
`GET /api/v1/admin/payments`. `PAYMENT_PROVIDER=fake` is for local development
only and is rejected in production. `PAYMENT_PROVIDER=aggregator` requires
`PAYMENT_PROVIDER_BASE_URL`, `PAYMENT_PROVIDER_API_KEY` and
`PAYMENT_WEBHOOK_SECRET`.

## Event installments

Event pay-in-installments is a separate purpose (`EVENT_INSTALLMENT`) that reuses
the same mobile-money collection path. See `docs/guides/event-installments.md`
for the full model.

1. An admin creates a plan (`POST /api/v1/admin/event-installments/plans`) and
   assigns it to an event/customer (`POST .../agreements`), or creates a one-off
   agreement (`POST .../agreements/custom`). The generated schedule starts with
   the initial payment due on the start date; the remainder is split across the
   plan frequency with any rounding remainder on the last installment.
2. The customer lists agreements and schedules, then starts a payment for one
   schedule (`POST /api/v1/event-installments/agreements/{id}/schedules/{scheduleId}/payments`)
   with `amount_minor` (string), `payment_method` and `phone_number`. Send an
   `Idempotency-Key` header. Partial and early payments are only accepted when
   the agreement allows them.
3. `GET /api/v1/event-installments/payments/{id}/status` reconciles the payment
   with the provider; provider webhooks confirm through the same
   `EVENT_INSTALLMENT` handler. Confirmation is applied with compare-and-swap so
   a webhook and a poll can never double-credit a schedule.
4. Overdue marking, late fees and reminders are admin-triggered, idempotent
   sweeps. Notifications are stored as `PENDING`; there is no SMS/email provider,
   so an admin marks them sent. Refunds have no provider API and are completed
   manually with a `provider_refund_reference`.

Errors share the `code`, `message` and `requestId` envelope; validation errors may also include `fields`, and throttling errors may include `retryAfterSeconds`. OTPs, access tokens, and refresh tokens shown as placeholders must be replaced with values from your running environment.
