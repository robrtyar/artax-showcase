# ARTAX — a Telegram mini app for a taxi fleet

[![CI](https://github.com/robrtyar/artax-showcase/actions/workflows/ci.yml/badge.svg)](https://github.com/robrtyar/artax-showcase/actions/workflows/ci.yml)
[![Demo](https://github.com/robrtyar/artax-showcase/actions/workflows/pages.yml/badge.svg)](https://robrtyar.github.io/artax-showcase/)

**[▶ Live demo](https://robrtyar.github.io/artax-showcase/)**: the driver app and the admin panel run right in the browser. The API is mocked, so you won't see any real people, phone numbers or money.

ARTAX is a full-stack product for a Yandex Taxi partner fleet in Yerevan, Armenia. Drivers open it inside Telegram to see their earnings, withdraw money, rent a car and invite friends. Fleet staff run payouts, sign-ups and settings from a web admin panel. It runs in production with real drivers and real payouts.

![Driver app: money, car rental, referrals, profile](docs/screenshots/driver-app.jpg)

## What it does

**Driver (Telegram mini app, Armenian / Russian / English)**
- Sees the Yandex Pro balance and an **“available to withdraw”** amount that the server calculates, then asks for a payout to an Idram wallet.
- Has a **bonus wallet**. Bonuses can only pay trip commissions and can never be withdrawn.
- Signs up with a driver's license and car data. The car picker shows which **Yandex tariffs** (Start, Comfort, Business…) the car qualifies for, across 1,200+ models.
- **Referral program**: an invited friend gets 2,000 ֏ right away. The referrer earns 1% of the friend's fares for a year, paid out automatically on the 1st of each month.
- Rents a car from the fleet or another driver, and lists their own car for rent.

**Fleet admin (web panel, PWA)**
- Payout queue: take into work, confirm, reject with refund. Admins can also send money to a driver directly.
- Driver applications. One click creates the driver profile and the car in **Yandex Fleet** and links them.
- Driver search (Cyrillic/Latin transliteration, partial phone or plate), a separate login phone per driver, listings moderation, settings.
- Audit log that can't be edited, with a hash-chain integrity check.

![Admin panel: payout queue](docs/screenshots/admin-payouts.jpg)

## Architecture

```mermaid
flowchart LR
  subgraph Telegram
    TG[Telegram client] --> MA[Driver mini app<br/>React + Vite]
    BOT[Bot webhook]
  end
  AD[Admin panel<br/>React + Vite, PWA] --> API
  MA -- "initData signed by Telegram" --> API[API<br/>NestJS]
  BOT --> API
  API --> DB[(PostgreSQL<br/>Prisma)]
  API -- "balances, orders, transactions,<br/>create driver/car" --> FLEET[Yandex Fleet API]
  API -- payouts --> IDRAM[Idram wallet API]
  JOBS[Background jobs<br/>sync every 10 min,<br/>monthly referral payout] --> API
```

The server owns all money logic. Both frontends only render numbers the server has already computed. The shared package `@artax/shared` holds the API contracts (Zod) and the “available to withdraw” formula, so the server and the apps can't disagree on a number.

```
apps/api         NestJS + Prisma + PostgreSQL: money, payouts, Fleet sync, bot, jobs
apps/miniapp     React + Vite: driver app inside Telegram
apps/admin       React + Vite: fleet admin panel (installable PWA)
packages/shared  Zod contracts, money formula, settings catalogue, car catalogue, locales
deploy           Dockerfiles and nginx config
```

## Engineering highlights

| Problem | How it's solved | Where |
|---|---|---|
| Money must never be paid twice | Idempotency key per operation, atomic status transitions, `SELECT … FOR UPDATE` row locks, unique ledger keys, `externalRef` on the Fleet side | [`payouts.service.ts`](apps/api/src/payouts/payouts.service.ts), [`idempotency.service.ts`](apps/api/src/common/idempotency.service.ts) |
| A client could send a fake amount | Amounts and limits never come from the request. The balance is re-fetched from Fleet before each payout | [`money.ts`](packages/shared/src/money.ts) |
| Bonuses mustn't turn into cash | Held bonuses are consumed by trip commissions first. A job matches Fleet transactions every 10 minutes | [`bonuses.service.ts`](apps/api/src/bonuses/bonuses.service.ts) |
| Audit log must be tamper-proof | A Postgres trigger forbids UPDATE/DELETE even for the owner. A hash chain exposes any tampering | [`audit-append-only.sql`](apps/api/prisma/sql/audit-append-only.sql), [`audit.service.ts`](apps/api/src/common/audit.service.ts) |
| Personal data in the DB | License numbers and wallets are encrypted with AES-256-GCM, with a blind index to find duplicates without decrypting | [`crypto.service.ts`](apps/api/src/common/crypto.service.ts) |
| Who is calling the API? | Telegram `initData` HMAC is verified on every request. Web login uses a one-time code sent by the bot | [`telegram.service.ts`](apps/api/src/auth/telegram.service.ts), [`web-login.service.ts`](apps/api/src/auth/web-login.service.ts) |
| Syncing ~350 orders a day from Fleet | Cursor-based sync with a 35-day backfill in daily windows, `createMany … skipDuplicates`, tolerant to API quirks (e.g. empty PUT bodies) | [`fleet.service.ts`](apps/api/src/fleet/fleet.service.ts), [`sync.job.ts`](apps/api/src/jobs/sync.job.ts) |
| Monthly payouts in local time | Referral earnings land on the balance on the 1st of each month, Yerevan time (UTC+4), exactly once per month | [`referrals.service.ts`](apps/api/src/referrals/referrals.service.ts) |
| Which Yandex tariff fits a car? | A script turns Yandex's public eligibility list into a typed catalogue (1,219 models, 8 tariffs) used by the sign-up form, profile and admin | [`car-catalog.ts`](packages/shared/src/car-catalog.ts), [`update-yandex-cars.ts`](apps/api/scripts/update-yandex-cars.ts) |
| Hosting bandwidth ran out | The cause was admin polling plus uncached bundles. Fixed with manual refresh, hashed assets served `immutable` and a service worker | [`render.yaml`](render.yaml), [`sw.js`](apps/admin/public/sw.js) |

## Tech stack

TypeScript everywhere · **NestJS 10** · **Prisma 5** · **PostgreSQL** · **React 18** · **Vite** · TanStack Query · **Zod** · Jest · Docker · Render · Telegram Mini Apps / Bot API · Yandex Fleet API · Idram API

## Run it locally

You need Node 22.18+ (CI uses Node 24) and Docker. No external keys are required: with `FLEET_PROVIDER=mock`, built-in test drivers, balances and orders stand in for Yandex Fleet.

```bash
npm install
cp .env.example .env          # set JWT_SECRET, DATA_ENCRYPTION_KEY, BOOTSTRAP_OWNER_PASSWORD
docker compose up -d db redis
npm run db:migrate && npm run db:seed
npm run dev                   # API :3000, driver app :5173, admin :5174
```

To try just the UI with no backend at all:

```bash
npm run build:demo            # builds the static demo into ./_site
```

## Tests

```bash
npm run typecheck
npm test                      # 154 tests: money formula, payouts, refunds, referrals,
                              # bonus consumption, Fleet sync, auth, admin flows
```

## About this repository

This is a public copy of a private production codebase, made for my portfolio. Production URLs, deployment scripts and internal business documents are removed. All names, phone numbers and plates in the demo and tests are made up.

Built by **Robert Yaromishyan**: product, architecture and code, with AI pair-programming (Claude Code).
