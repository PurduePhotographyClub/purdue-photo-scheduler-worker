# Purdue Photo Scheduler Worker

<div align="center">

Cloudflare cron Worker that triggers Purdue Photography Club maintenance jobs through the private API Worker.

[![CI](https://github.com/PurduePhotographyClub/purdue-photo-scheduler-worker/actions/workflows/ci.yml/badge.svg)](https://github.com/PurduePhotographyClub/purdue-photo-scheduler-worker/actions/workflows/ci.yml)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020)
![Cron](https://img.shields.io/badge/Trigger-Cron-4b5563)
![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178c6)

</div>

## What It Does

The Scheduler Worker owns time. The API Worker owns job logic and data changes. The one-minute trigger runs membership expiry and processes pending Discord membership roles. The half-hour trigger runs the remaining maintenance jobs. Each trigger calls the API through a Cloudflare service binding and logs a run summary.

## Flow

```mermaid
sequenceDiagram
  participant Cron as Cloudflare Cron
  participant Scheduler as Scheduler Worker
  participant API as Private API Worker
  participant Data as D1 and Discord

  alt Every minute
    Cron->>Scheduler: Membership expiry trigger
    Scheduler->>API: Expire due memberships and process pending roles
  else Every half hour
    Cron->>Scheduler: Maintenance trigger
    Scheduler->>API: Run maintenance jobs
  end
  API->>Data: Owns database and Discord side effects
  API-->>Scheduler: Per-job status and duration
```

## Jobs

| Job | Owner | Purpose |
| --- | --- | --- |
| Membership expiration | API Worker | Expire due memberships and process pending Discord role updates |
| Membership role reconciliation | API Worker | Reconcile existing Discord roles after membership role settings change |
| Darkroom schedule sweep | API Worker | Keep darkroom schedule records and Discord messages current |
| Studio schedule sweep | API Worker | Keep studio bookings and notifications current |
| Darkroom stats sync | API Worker | Refresh Discord-facing darkroom stats |
| Equipment reminders | API Worker | Send loan/reminder notifications through the platform |
| Photographer request expiry | API Worker | Mark expired photographer request posts while leaving requester contact info visible |
| Event carpool expiry | API Worker | Expire stale event carpool posts through the existing API and Discord workflow |

## Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime | Cloudflare Workers scheduled handler |
| Trigger | Cloudflare cron trigger |
| API boundary | Cloudflare service binding |
| Rate limiting | Cloudflare Rate Limiting binding for public health checks |
| Language | TypeScript |

## Development

```sh
npm install
npm run dev
```

Runtime secrets and deployment-specific settings are managed outside this public repository.

## Verification

```sh
npm run typecheck
npm run build
npm run doctor
npm run verify
```

`npm run build` performs a Wrangler dry-run deploy, which validates the Worker bundle without publishing it.

## Project Map

```text
src/index.ts                 Cron handler, health route, API job caller, and run summary types
worker-configuration.d.ts    Generated Cloudflare binding types
wrangler.toml                Worker metadata, cron timing, and non-secret bindings
```

## Operating Model

- Keep the Worker small: no direct database access and no Discord side effects.
- Add the API job endpoint first, then add its path to the endpoint list for the appropriate trigger.
- Health responses intentionally expose only service status and job count.
- Failed jobs are logged individually; the run summary keeps successful jobs visible even when one job fails.

## Assets And Licensing

This repo does not bundle image assets.
