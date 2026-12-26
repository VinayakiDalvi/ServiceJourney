# ServiceJourney

**Omnichannel participant service intelligence** — an independent, AI-assisted full-stack portfolio prototype. ServiceJourney reconstructs fictional retirement-services journeys across website, chatbot, virtual phone self-service (IVR) and human support. It reveals common points of service friction without using any actual participant, employer, call, chat or account data. It does not connect to or replicate a company's private systems.

![ServiceJourney operations dashboard](docs/overview.png)

## Run locally

Node.js 24+ and npm; no external account or paid APIs.

```bash
npm ci
npm run dev
```

Open **http://localhost:5174**. API and Socket.IO use http://127.0.0.1:3002. A persistent embedded PostgreSQL database (PGlite) seeds fictional data on first run. Stop with Ctrl+C. To reset, stop the app and move `data/servicejourney` aside.

Production-style local run:
```bash
npm run build
npm start
# http://127.0.0.1:3002
```

Optional PostgreSQL server (host port 5433): `docker compose up -d`, copy `.env.example` to `.env` and uncomment the DATABASE_URL example. Do not connect to a production or work database. Embedded mode requires no Docker.

## Explore the product

- **Operations:** 120 fictional issue journeys, deterministic channel/outcome metrics, paginated participant records, filter by status/channel/topic and export CSV.
- **Trace:** open a journey to see every source event, link evidence, channel transitions, duration and outcome.
- **Identity queue:** five seed website searches have no verified identity link. They are intentionally excluded from journey metrics. An ambiguity stays unlinked, too.
- **Event laboratory:** choose one of six scenarios; simulate source events, delivered in reverse order, and reconstruct the resulting timeline. Socket.IO notifies open dashboards after committed changes. Replay the sample JSON and see duplicate delivery produce no new effects. You can import generic, schema-validated synthetic event JSON. No PII fields are accepted.
- **Methodology:** precise metric definitions and limits.

![Example correlated cross-channel journey](docs/timeline.png)

## Domain and event model

Retirement-service providers publicly offer online account functions and phone support (see [public TIAA contact page](https://www.tiaa.org/public/support/contact-tiaa)). Independent systems may generate interaction records. This fictional demo uses a website search as an anonymous event, a later explicit sign-in/identity-link event, and identified events from chatbot, IVR and human support. The service issue topics, participants, channel events and timelines are invented. No content is lifted from internal systems. [OpenTelemetry context propagation](https://opentelemetry.io/docs/concepts/context-propagation/) is background for the general idea of propagating correlation identifiers; this app is not an OpenTelemetry implementation.

Each event contains a source, stable event ID, UTC occurredAt timestamp, type, and optionally a synthetic session ID and the **complete** participant/issue/topic identity. Only website searches can be anonymous. A unique trusted-in-demo identity link can attach earlier anonymous activity from that session. Distinct issues for a single participant remain separate using a composite key. If a session has multiple possible issue associations, do not guess. An event replay with identical normalized payload is ignored; a conflicting payload for the same key is rejected (no silent overwrites). Contradictory topic for the same identified issue is rejected.

### Data flow

```mermaid
flowchart LR
  A["Synthetic event producers: website, bot, IVR, agent"] --> B["Express intake + Zod"]
  B --> C["Dedup + explicit identity correlation + event-time sort"]
  C --> D[("PostgreSQL: raw events, journey projections, unlinked queue")]
  D --> E["REST queries & CSV"]
  E --> F["React / TanStack Query + Table"]
  D --> G["Socket.IO changed notification"]
  G --> F
```

| Component | Responsibility |
| --- | --- |
| `shared/domain.ts` | Zod event contract, deterministic synthetic generator, correlation logic and pure metric functions. Sort by occurredAt; stable source-event key breaks ties. |
| `server/db.ts` | PGlite / optional pg adapter; SQL schema and bulk ingest. Raw events and their journey/unlinked projections are committed atomically. |
| `server/app.ts` | Express JSON / CSV endpoints, validated filters, server-side pagination and aggregate analytics. |
| `server/index.ts` | HTTP and Socket.IO server; emit a small change notice after successful transaction. |
| `src/main.tsx` | React + TypeScript, TanStack Query for server cache/invalidation, TanStack Table for the paginated list, Zustand for UI filter/selection state. |
| `tests/` | Rule and integration tests plus a browser acceptance workflow. |

Database: raw event `(source,event_id)` PK with occurred time, payload hash and received time; journey `key` PK with participant, topic, status and derived JSON; unlinked events with reason. An additional counter provides unique simulator IDs. A table lock serializes ingestion and projection rebuild, so concurrent imports cannot publish a mixture of old and new projections. A failed conflict rolls back its entire batch. In this bounded demo the full projection rebuild is simple and reproducible; use incremental projection and durable queueing for large deployments.

### API endpoints

| Endpoint | Purpose |
| --- | --- |
| GET /api/overview | All-journey metrics, channel coverage and failure counts |
| GET /api/journeys | Filter by status, visited channel, topic, search; page/size accepted |
| GET /api/journeys/:key | Full issue timeline and derived details |
| GET /api/unlinked | First 100 unlinked events and reasons |
| GET /api/sample | Download reproducible event dataset |
| POST /api/events | Ingest synthetic JSON envelope; deduplicate or reject conflict |
| POST /api/simulate | Generate and ingest a chosen scenario |
| POST /api/replay | Replay initial source events, demonstrate idempotency |
| GET /api/report | Export CSV of all correlated issue journeys |

The socket emits a change notification, not customer payloads. Client refetches the REST snapshots and polls every 15 seconds if disconnected. Duration and channel switches exclude identity metadata. Resolution rate = resolved correlated issues / all correlated issues; a human handoff is explicit. Channel coverage counts one journey per visited channel (not a sequential funnel). Outcomes represent the terminal simulated event; reopen logic is out of scope.

## Quality checks

```bash
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

GitHub Actions runs the build and tests. The scenario exercises late and ambiguous identity links, duplicate replay, conflict rollback, distinct issues, server pagination and the browser experience.

**Limitations:** local demo only; no real authentication, tenant isolation, contact recordings or personal data; no data collection from actual customers; no guesswork identity stitching. No measured production throughput or commercial impact. A production version would need authenticated sources, authorized retention, an immutable audit pipeline, incremental projections, late-arrival policies, observability and access controls.
