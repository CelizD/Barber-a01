# F03.01 — Support synchronization and hardening

## Behaviour

- Staff and owner ticket lists and activity poll every 10 seconds; the selected conversation every 5 seconds (approximately 24 requests/minute per visible support panel instead of 50, excluding refreshes, backlog pages and latency). Hidden tabs poll every 30 seconds. Jitter, bounded backoff, request deadlines and immediate reconnect/manual refresh prevent stale responses and synchronized polling spikes.
- Alerts are session-local, incremental and paginated by a microsecond timestamp/UUID cursor. The first response establishes a server watermark without counting historical messages. Subsequent responses drain up to 100 records per page (including after network interruptions), count all events rather than retaining a bounded array, and never include internal notes or message bodies. Each request rechecks current authentication and tenant permissions.
- The four ticket/message creation paths serialize commits with a common PostgreSQL transaction advisory lock; new message timestamps use the DB clock after obtaining the lock. A shared lock makes the activity watermark and page consistent with these writers. This requires a stable DB clock and all message writers to use the shared convention; do not add a bypass writer. Existing clients should reload after deploying; no persistent cross-device read receipts or background-push guarantee.
- Drafts are keyed per ticket, including the internal-note toggle. A list refresh never redirects a draft to a different conversation. Both reply clients reuse a message UUID on an unchanged retry and block simultaneous submissions. Server side rechecks the ticket scope and matches identity, payload and note flag before replaying a result; conflicting UUID reuse is rejected. The message and ticket metadata update are atomic.
- Assignable agents are active, global Staff with MFA and an allowed support role. Assignment changes lock the ticket and validate/lock the target, then record previous/new assignee and actor in the same transaction. An audit failure rolls back the change.
- No schema migration, external service, secrets, Stripe or production configuration changes. Existing indexes support ticket history and tenant filtering. The incremental feed avoids repeatedly returning historical records; larger global queues may still need an indexed activity/outbox model and measured query budgets before high-volume rollout. No production benchmark is claimed.

## Regression coverage

- Existing CI: lint, types, Vitest/PostgreSQL, production build, schema rollout checks, backup/restore and Chromium.
- Extended API integration tests: two tenants, hidden notes, billing-only and revoked Staff, invalid cursor, more than 100 incoming events, concurrent reads and writes, idempotent retry and conflicting payload, invalid agents and audit metadata.
- Extended Chromium test: drafts across tickets from different tenants, lost HTTP response followed by retry, no duplicate message and no foreign ticket message, offline reconnect, HTTP 500 recovery and logout clearing the conversation.

F03.02 responsive navigation and F03.03 session uniqueness remain separate. Live push, durable read receipts, and commercial-scale stress testing remain outside this first increment.
