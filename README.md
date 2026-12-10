# Eventis API

[![CI](https://github.com/Eventis-Rw/Eventis-api/actions/workflows/ci.yml/badge.svg)](https://github.com/Eventis-Rw/Eventis-api/actions/workflows/ci.yml)

Event discovery, listing, ticketing and check-in for Kigali. A modular monolith on
NestJS with the Fastify adapter, **Prisma**, PostgreSQL with PostGIS, Redis and BullMQ.

This repository is the **architecture home** for Eventis: cross-repository decisions are
recorded in [`docs/adr`](docs/adr/).

## Admin dashboard integration

The admin integration contracts and migration behavior are documented in
[the integration guide](docs/guides/admin-dashboard-integration.md). This branch includes real
FindLove membership/admin records and organiser installment workflows; older architecture notes
below describe the original foundation and do not fully reflect the current modules.

## Local feed demo events

For the local admin/mobile integration database (`eventis_api_dev` on port 5433), run
from the integration worktree:

```bash
node --max-old-space-size=256 --env-file=../Eventis-api/.env scripts/seed-feed.mjs
```

This adds eight published demo events with upcoming dates, cover images and free/paid
examples. Stable IDs make reruns update the same demo records instead of creating
duplicates. Dates are recalculated relative to the current day in Kigali. Paid examples
use placeholder booking links. No SMS or payments are triggered. The script refuses
other database hosts, ports or database names.

## Local demo organiser stories

After seeding the feed, run from the integration worktree:

```bash
node --max-old-space-size=256 --env-file=../Eventis-api/.env scripts/seed-social.mjs
```

This creates five demo organiser accounts and organisations, links them to the first
five demo events, and publishes one image story per organiser with the normal 24-hour
expiry. The seed writes directly to the local database and sends no notifications.
Reruns refresh stories without duplicating organisers or stories. It does not create
conversations or messages and does not change existing account PINs or access status.

## Project overview

Eventis connects organizers who list events with people who discover, buy tickets and
check in at the door. This repository owns the HTTP API and workers — not the mobile
or web clients.

The repository is currently an **architectural foundation**:

- Architecture = complete
- Documentation = complete
- Infrastructure foundation = working
- Prisma = configured
- `events` = small working reference module
- Everything else = documented future modules

## Architecture

```
Mobile App
    ↓
REST API
    ↓
NestJS (Fastify)
    ↓
Modules
    ↓
Application (use cases)
    ↓
Domain
    ↓
Repositories
    ↓
Prisma
    ↓
PostgreSQL + PostGIS
```

Supporting infrastructure (configured, not fully productized yet): Redis, object
storage, BullMQ workers, payment/SMS provider env slots.

## The four flows, and nothing else

```
LISTING     organizer registers, gets verified, publishes an event
   ↓
DISCOVERY   user finds it by location, date, category, keyword
   ↓
TICKETING   user reserves (free) or buys (paid), gets a signed QR ticket
   ↓
CHECK-IN    gate staff scans the QR at the venue, offline-capable
```

Out of scope, permanently: chat, dating, wallets, tokens, gifting, live video,
recommendation ML, social feeds.

## Repository structure

```
src/
├── main.ts                      API entrypoint
├── worker.ts                    BullMQ workers (same image, different command)
├── app.module.ts
├── config/                      validated environment at boot
├── common/                      clock, errors, filters, Zod pipe
├── infrastructure/
│   ├── database/                PrismaModule + PrismaService
│   └── runtime/                 Bun vs Node isolation
└── modules/
    ├── platform/                health, shared clock
    └── events/                  ← complete reference module
```

```
prisma/
├── schema.prisma                central database schema
└── migrations/                  SQL migrations (owned, reviewable)
```

Planned modules (`users`, `organizations`, `catalog`, `venues`,
`discovery`, `ticketing`, `orders`, `payments`, `ledger`, `checkin`,
`notifications`, `moderation`, `analytics`). **`identity`** (email codes, social sign-in, legacy phone/PIN and JWT sessions)
is implemented — see [docs/guides/auth-otp.md](docs/guides/auth-otp.md).
`discovery`, `ticketing`, `orders`, `payments`, `ledger`, `checkin`,
`notifications`, `moderation`, `analytics`) are documented in
[docs/architecture/overview.md](docs/architecture/overview.md) — not as empty folders.

## Feature module structure (`events`)

```
modules/events/
├── api/
│   ├── dto/
│   │   ├── create-event.dto.ts
│   │   └── update-event.dto.ts
│   └── events.controller.ts
├── application/
│   ├── create-event.service.ts
│   ├── get-event.service.ts
│   └── update-event.service.ts
├── domain/
│   ├── event.ts
│   └── event-status.ts
├── infrastructure/
│   └── event.repository.ts
├── mappers/
│   └── event.mapper.ts
├── events.module.ts
└── index.ts
```

## Request flow

```
POST /api/v1/events
    ↓
EventsController
    ↓
CreateEventService
    ↓
Event domain
    ↓
EventRepository
    ↓
Prisma
    ↓
PostgreSQL
```

Endpoints demonstrated today:

```
POST   /api/v1/events
GET    /api/v1/events/:id
PATCH  /api/v1/events/:id
```

### Create an event with a cover image

In Postman, send `POST http://localhost:3000/api/v1/events`, set **Authorization → Bearer Token** to an access token for an `organizer_owner`, then select **Body → form-data**. Add the event properties as text fields and the image as a file:

| Key | Postman type | Value |
| --- | --- | --- |
| `title` | Text | `Kigali Tech Meetup` |
| `description` | Text | `A meetup for the local tech community` |
| `category` | Text | `tech` |
| `location` | Text | `Kigali Convention Centre` |
| `start_date` | Text | `2026-11-01` |
| `time` | Text | `17:00` |
| `status` | Text | `draft` |
| `cover_image` | **File** | Choose a `.jpg`, `.png`, or `.webp` image (max 5 MiB) |

Do not enter JSON braces in form-data. Let Postman set the multipart `Content-Type` header, including its boundary. The image and text fields are processed in the same request.

In Swagger UI, open `POST /api/v1/events`, click **Try it out**, and use the
`cover_image` **Choose File** control. The operation is documented as
`multipart/form-data`, so it does not ask for a cover URL. The same flow is
available for `PUT` and `PATCH /api/v1/events/{id}` and for
`PATCH /api/v1/users/me` with the `avatar_image` field.

### Update a profile photo

Send `PATCH http://localhost:3000/api/v1/users/me` with a bearer access token and
**Body → form-data**. Add any changed profile fields as text parts and add
`avatar_image` as a file part. The API accepts JPEG, PNG, and WebP images up to
5 MiB. It uploads the image to the configured storage provider and saves the
resulting URL in `users.avatar_url`. The response includes that URL as
`avatarUrl`.
The same file picker is available on the profile update operation in Swagger.

## Database

- **Prisma** is the ORM and schema source of truth ([ADR 0009](docs/adr/0009-prisma-over-drizzle.md))
- **PostgreSQL 16 + PostGIS** via `docker/docker-compose.yml`
- **`pg_trgm`** enabled for future fuzzy search
- Migrations: `bun run db:migrate` → `prisma migrate deploy`
- PostGIS geography columns and other SQL-only features are documented in
  [docs/guides/migrations.md](docs/guides/migrations.md)

## Quick start

> **`@eventis/*` packages are not on npm yet.** Link them from
> [Eventis-contracts](https://github.com/Eventis-Rw/Eventis-contracts) first — see
> [docs/guides/local-setup.md](docs/guides/local-setup.md). Without that step,
> `bun install` cannot resolve `@eventis/contracts`, `@eventis/eslint-config` or
> `@eventis/tsconfig`.


# 1. Start the PostgreSQL database container in the background
docker compose -f docker/docker-compose.yml up -d db

# 2. Run Prisma migrations to synchronize database schema
bunx prisma migrate dev

# 3. Compile TypeScript code and update generated types
bun run build

# 4. Launch the NestJS API application server
bun run dev


```bash
bun install
cp .env.example .env
bun run scripts/generate-keys.ts >> .env
docker compose -f docker/docker-compose.yml up -d
bunx prisma generate
bun run db:migrate && bun run db:seed
bun run build
bun run start
```

### Swagger / OpenAPI

From the repository root, make sure the local services are running and `.env` is
configured as described in [Quick start](#quick-start). Compile the NestJS
TypeScript source and start the compiled server with:

```bash
bun run build
bun run start
```

Once the terminal reports that the API is listening, open either URL:

- **Swagger UI:** [http://localhost:3000/docs](http://localhost:3000/docs)
- **OpenAPI JSON:** [http://localhost:3000/openapi.json](http://localhost:3000/openapi.json)

The UI lets you inspect endpoint payloads and responses, then use **Try it out** to
send requests to the local API. For authenticated routes, first obtain an access
token from the email send-code and verify-code flow, click **Authorize**, and enter the token. Swagger UI loads
its assets from a CDN and needs an internet connection; the OpenAPI JSON can be
opened directly or imported into another API client. See the
[API reference and testing flow](docs/api-reference.md) for route inventory and
example requests. `bun run openapi` only regenerates the `openapi.json` file; it does
not start the API or open Swagger. Restart the built API to serve the docs after
changing the document.

```bash
curl localhost:3000/healthz
curl localhost:3000/readyz
curl -s -X POST localhost:3000/api/v1/events \
  -H 'content-type: application/json' \
  -d '{
    "title": "Kigali Tech Meetup",
    "description": "Monthly community meetup",
    "startsAt": "2026-11-01T17:00:00.000Z",
    "endsAt": "2026-11-01T20:00:00.000Z",
    "venueName": "Impact Hub",
    "address": "KN 5 Rd, Kigali"
  }'
```

## Environment

Copy [`.env.example`](.env.example). Important variables:

| Variable                            | Purpose                        |
| ----------------------------------- | ------------------------------ |
| `PORT`                              | HTTP port (default 3000)       |
| `DATABASE_URL`                      | PostgreSQL connection string   |
| `REDIS_URL`                         | Redis for queues / cache       |
| `JWT_*` / `TICKET_SIGNING_*`        | Auth and QR signing keys       |
| `STORAGE_*`                         | Object storage (MinIO locally) |
| `CLOUDINARY_*`                      | Cloudinary image uploads       |
| `PAYMENT_PROVIDER` / `SMS_PROVIDER` | Use `fake` in development      |
| `LOG_LEVEL` / `SENTRY_DSN`          | Logging and monitoring         |

Never commit `.env`. Secrets are validated at startup — a missing value fails boot.

When `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`
are all configured, profile and event images are uploaded to Cloudinary and the
returned `secure_url` is stored in the profile/event record. Keep these values
only in the local environment or deployment secret manager.

The web and mobile apps use email codes for registration and login. Phone accounts can still use a five-digit PIN after SMS signup. Administrators sign in separately with email and password through `POST /api/v1/auth/admin/login`.

To bootstrap the initial administrator, put `ADMIN_SEED_EMAIL` and `ADMIN_SEED_PASSWORD` in the backend environment (password: at least 12 characters, up to 256 UTF-8 bytes), apply migrations to the intended database, and run:

```sh
bun run db:migrate
bun run db:seed:admin
```

The seed creates a dedicated active `ADMIN` with no phone requirement and stores only a randomly salted scrypt hash. It does not print the password, promote consumer accounts, or reset an existing password on ordinary reruns. Set `ADMIN_SEED_ROTATE_PASSWORD=true` explicitly to rotate a seeded administrator's password; this also revokes refresh sessions. Keep seed credentials server-only and out of source control. `ADMIN_SEED_NAME` optionally sets the display name.

Public phone/PIN, email OTP, and social sign-in do not create administrator sessions. Admin login is rate-limited by email and client IP across API instances. The existing access/refresh tokens and admin permissions continue to protect the dashboard.

Consumer users can use `POST /api/v1/auth/request-pin-reset` followed by `POST /api/v1/auth/reset-pin` to establish or change a PIN.

## Testing

| Kind          | Command                    | What                    |
| ------------- | -------------------------- | ----------------------- |
| Unit / domain | `bun run test`             | Pure rules, pipes, env  |
| Integration   | `bun run test:integration` | Needs Docker (Postgres) |
| Boundaries    | `bun run depcruise`        | Module / layer rules    |

See [docs/guides/testing.md](docs/guides/testing.md).

## Adding a new module

1. Create module directory (`api`, `application`, `domain`, `infrastructure`, `mappers`)
2. Add API layer (controller + DTOs)
3. Add application use cases
4. Add domain objects
5. Add repository (Prisma only here)
6. Add mapper
7. Add module + `index.ts` public surface
8. Add tests
9. Register in `app.module.ts`

Full walkthrough: [docs/guides/adding-a-module.md](docs/guides/adding-a-module.md).

## Architectural rules

- Controllers must remain thin
- Business logic belongs in application / domain
- Prisma belongs in infrastructure
- Modules must not touch another module's database implementation
- Do not import internals past another module's `index.ts`
- Shared contracts belong in `@eventis/contracts`
- External providers stay behind infrastructure interfaces
- Do not put secrets in source control

Enforced by dependency-cruiser in CI — see [docs/architecture/layering.md](docs/architecture/layering.md).

## Commands

| Command                                        | Does                             |
| ---------------------------------------------- | -------------------------------- |
| `bun run dev` / `dev:worker`                   | API / workers, watching          |
| `bun run verify`                               | everything CI runs               |
| `bun run test` / `test:integration`            | unit / integration               |
| `bun run depcruise`                            | module boundaries                |
| `bun run db:migrate` / `db:seed` / `db:studio` | Prisma migrate, seed, studio     |
| `bunx prisma generate` / `validate`            | client generation / schema check |

## Documentation

|                                                                 |                                       |
| --------------------------------------------------------------- | ------------------------------------- |
| [Contributing](CONTRIBUTING.md)                                 | branching, PR rules                   |
| [Architecture decisions](docs/adr/)                             | why things are the way they are       |
| [System overview](docs/architecture/overview.md)                | modules and flows                     |
| [Repository topology](docs/architecture/repository-topology.md) | the five repositories                 |
| [Layering](docs/architecture/layering.md)                       | boundaries                            |
| [Adding a module](docs/guides/adding-a-module.md)               | **start here for your first feature** |
| [Local setup](docs/guides/local-setup.md)                       | from clone to running                 |
| [Testing](docs/guides/testing.md)                               | unit / integration / e2e              |
| [Migrations](docs/guides/migrations.md)                         | Prisma + SQL escape hatches           |
| [Runbooks](docs/runbooks/)                                      | ops procedures                        |
| [Security policy](SECURITY.md)                                  | reporting                             |

## Licence

MIT — see [LICENSE](LICENSE).
