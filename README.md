# ServiceJourney

**Omnichannel participant service intelligence** — an independent, AI-assisted full-stack portfolio prototype. ServiceJourney is an interactive fictional financial-service ecosystem: a customer portal produces website, chatbot and browser-based IVR events, agents accept and resolve incoming requests, and the operations dashboard reconstructs those journeys live. It reveals common points of service friction without using any actual participant, employer, call, chat or account data. It does not connect to or replicate a company's private systems.

![ServiceJourney operations dashboard](docs/overview.png)

## Run locally

Node.js 24+ and npm; no external account or paid APIs.

```bash
npm ci
npm run dev
```

Open **http://localhost:5174/demo** for the demo launchpad. The operations dashboard remains at **http://localhost:5174/**. API and Socket.IO use http://127.0.0.1:3002. A persistent embedded PostgreSQL database (PGlite) seeds fictional data on first run. Stop with Ctrl+C. To reset, stop the app and move `data/servicejourney` aside.

Production-style local run:
```bash
npm run build
npm start
# http://127.0.0.1:3002
```

Optional PostgreSQL server (host port 5433): `docker compose up -d`, copy `.env.example` to `.env` and uncomment the DATABASE_URL example. Do not connect to a production or work database. Embedded mode requires no Docker.

## Interactive demo (three tabs)

1. Open [/customer](http://localhost:5174/customer), [/agent](http://localhost:5174/agent), and [/](http://localhost:5174/) in separate browser tabs (or use the demo launchpad).
2. Start anonymous browsing, open Insurance inquiry, search or open the FAQ, then sign into a fictional account and explicitly choose the issue topic. Anonymous activity becomes correlated only through that link.
3. Start the chatbot, ask a fictional question, mark self-service unresolved, and switch to Call support (IVR). This is a browser menu simulator, not a phone call. Recent weighted activity suggests a service option; the customer can choose any option.
4. Request a human agent. The agent workspace receives the queued interaction; select it and Accept interaction. A fictional account snapshot and recent participant history appear, including prior separate issues. Exchange messages between the tabs, then resolve or close unresolved.
5. Search the displayed journey ID in Operations and open Trace. Real committed events from all four channels appear in sequence. No CSV or imported data is required for this flow.

![Interactive customer portal](docs/customer.png)
![Agent workspace and participant context](docs/agent.png)
![Live correlated timeline](docs/live-timeline.png)

## Explore the product

- **Operations:** 120 fictional issue journeys, deterministic channel/outcome metrics, paginated participant records, filter by status/channel/topic and export CSV.
- **Trace:** open a journey to see every source event, link evidence, channel transitions, duration and outcome.
- **Identity queue:** five seed website searches have no verified identity link. They are intentionally excluded from journey metrics. An ambiguity stays unlinked, too.
- **Event laboratory:** choose one of six scenarios; simulate source events, delivered in reverse order, and reconstruct the resulting timeline. Socket.IO notifies open dashboards after committed changes. Replay the sample JSON and see duplicate delivery produce no new effects. You can import generic, schema-validated synthetic event JSON. No PII fields are accepted.
- **Methodology:** precise metric definitions and limits.

![Example correlated cross-channel journey](docs/timeline.png)

## Domain and event model

Retirement-service providers publicly offer online account functions and phone support (see [public TIAA contact page](https://www.tiaa.org/public/support/contact-tiaa)). Independent systems may generate interaction records. This fictional demo uses meaningful website actions as anonymous events, a later explicit sign-in/identity-link event, and identified events from chatbot, IVR and human support. The service issue topics, participants, channel events and timelines are invented. No content is lifted from internal systems. [OpenTelemetry context propagation](https://opentelemetry.io/docs/concepts/context-propagation/) is background for the general idea of propagating correlation identifiers; this app is not an OpenTelemetry implementation.

Each event contains a source, stable event ID, UTC occurredAt timestamp, type, and optionally a synthetic session ID and the **complete** participant/issue/topic identity. Only meaningful website activity can be anonymous. Product views, search, FAQ/statement/contact-page activity may include a controlled topic signal, separate from the immutable linked issue topic. A unique trusted-in-demo identity link can attach earlier anonymous activity from that session. Distinct issues for a single participant remain separate using a composite key. If a session has multiple possible issue associations, do not guess. An event replay with identical normalized payload is ignored; a conflicting payload for the same key is rejected (no silent overwrites). Contradictory topic for the same identified issue is rejected.

### Data flow

```mermaid
flowchart LR
  A["Customer portal, chatbot, IVR simulator and agent workspace"] --> B["Express intake + Zod"]
  B --> X[("Demo sessions, interactions and messages")]
  X --> C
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
| `server/live.ts` | Demo session, fictional sign-in, interaction state transitions, agent assignment and message endpoints. Mutations and raw events commit in the same transaction. |
| `shared/live.ts` | Fictional account catalog and explainable recency-weighted intent ranking. |
| `src/live.tsx` | Demo launchpad, customer portal, chatbot/IVR controls, agent queue and conversation. |
| `server/index.ts` | HTTP and Socket.IO server; emit a small change notice after successful transaction. |
| `src/main.tsx` | React + TypeScript, TanStack Query for server cache/invalidation, TanStack Table for the paginated list, Zustand for UI filter/selection state. |
| `tests/` | Rule and integration tests plus a browser acceptance workflow. |

Database: demo_sessions (one explicit issue per anonymous browser session), demo_interactions (queue status, channel and assigned agent), demo_messages (ordered conversation messages). One transactional session row lock serializes conflicting customer/agent updates; only the assigned demo agent may respond or close. Raw event `(source,event_id)` PK with occurred time, payload hash and received time; journey `key` PK with participant, topic, status and derived JSON; unlinked events with reason. An additional counter provides unique simulator IDs. A table lock serializes ingestion and projection rebuild, so concurrent imports cannot publish a mixture of old and new projections. A failed conflict rolls back its entire batch. In this bounded demo the full projection rebuild is simple and reproducible; use incremental projection and durable queueing for large deployments.

### API endpoints

| Endpoint | Purpose |
| --- | --- |
| POST /api/demo/sessions | Start an independent anonymous browser session |
| GET /api/demo/sessions/:id | Read current session and linked live interaction |
| POST /api/demo/sessions/:id/actions | Website activity, explicit sign-in, channel start, menu, chatbot, handoff, message and self-resolution |
| GET /api/demo/interactions | List recent queued/active/closed support requests |
| GET /api/demo/interactions/:id | Account context, conversation, recent correlated events and suggestion |
| POST /api/demo/interactions/:id/actions | Accept, respond, resolve or close unresolved as assigned agent |
| GET /api/overview | All-journey metrics, channel coverage and failure counts |
| GET /api/journeys | Filter by status, visited channel, topic, search; page/size accepted |
| GET /api/journeys/:key | Full issue timeline and derived details |
| GET /api/unlinked | First 100 unlinked events and reasons |
| GET /api/sample | Download reproducible event dataset |
| POST /api/events | Ingest synthetic JSON envelope; deduplicate or reject conflict |
| POST /api/simulate | Generate and ingest a chosen scenario |
| POST /api/replay | Replay initial source events, demonstrate idempotency |
| GET /api/report | Export CSV of all correlated issue journeys |

The socket emits a change notification after successful database commit, not customer payloads. Client refetches REST snapshots; overview polls every 15 seconds and live customer/agent views every 2 seconds if disconnected. Duration and channel switches exclude identity metadata. Resolution rate = resolved correlated issues / all correlated issues; a human handoff is explicit. Channel coverage counts one journey per visited channel (not a sequential funnel). Outcomes represent the terminal simulated event; reopen logic is out of scope.

### Intent suggestion

This is deterministic ranking, not an AI model. Each recent fictional action has a weight (search 3, page/FAQ/statement 2, contact page 1, failure or handoff 4). For activity up to 30 days old, score = sum(weight × 0.5^(age in days / 7)); older/future activity is ignored. The highest scoring topic is shown first in the IVR, with signal count and rationale. The customer is free to choose another option; a suggestion does not change their established issue identity. No real personal profiling or financial advice.

## Quality checks

```bash
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

GitHub Actions runs the build and tests. The scenario exercises late and ambiguous identity links, duplicate replay, conflict rollback, distinct issues, server pagination and the browser experience. Added tests cover interactive correlation, concurrent agent claims, ownership enforcement, message persistence, recency-based intent ranking and a three-tab browser workflow.

**Limitations:** local demo only; no real authentication, tenant isolation, real telephony, contact recordings or personal data; demo agent identities and sign-in are selected rather than verified; chat self-service uses canned topic guidance, not an LLM; the contact center is an in-app simulation; no data collection from actual customers; no guesswork identity stitching. No measured production throughput or commercial impact. A production version would need authenticated sources, authorized retention, an immutable audit pipeline, incremental projections, late-arrival policies, observability and access controls.
