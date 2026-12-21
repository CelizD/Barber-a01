# F03.01 — Support live synchronization (first increment)

## Scope

- Staff and owner ticket lists refresh automatically every four seconds while visible; the selected conversation refreshes every three seconds. Updates use existing cookie-authenticated APIs, with no browser access to PostgreSQL or Supabase service credentials.
- Hidden tabs request less frequently (minimum 15 seconds before browser throttling); online and visibility changes trigger an immediate refresh. Requests are sequential, time-bounded and canceled on navigation. Unauthorized responses stop polling and clear the corresponding resource. Failure retries use bounded backoff.
- Each dashboard shows a support activity bell even outside its support module. The endpoint returns only IDs, timestamps and priority for the latest 100 incoming public messages. Staff requires support:read; an owner can only receive their own tenant's public Staff responses. Internal notes and message content are not exposed by the activity endpoint. Staff and owner can opt into sound and browser-permitted notifications. Notifications are generic (no customer data in OS notification content).
- The bell counts new activity since the dashboard has loaded its initial snapshot; marking alerts read is local to the open dashboard, not a durable read receipt. No background notifications are guaranteed when the browser is closed or suspended.
- The existing assigned_staff_user_id field is now surfaced in Staff; the server validates an active operator with a SUPPORT, ADMIN or SUPER_ADMIN Staff role. Assignment changes recorded through the existing best-effort audit mechanism. Existing SLA and satisfaction metrics refresh with the list.
- No new SQL migrations, Supabase Realtime subscription, Vercel configuration, payment changes or external services. Polling is near real-time rather than event push; exact delays vary with connection, API latency and background throttling.

## Acceptance

- Two independent browser contexts (owner and MFA-authenticated Staff) exchange a ticket and public reply without page reload.
- A new ticket triggers an alert while Staff is viewing the overview.
- Staff can assign a permitted agent.
- Internal notes remain absent from the owner conversation and activity feed.
- Anonymous requests and cross-role activity access are rejected.
- A disconnected Staff browser shows reconnection status and retrieves the missed message after returning online.

## Later work

For push-level latency and cross-device unread receipts, design and authorize private event channels and a durable read model separately. Load test and monitor request volume before raising polling frequency or serving large queues. Continue F03.02 with responsive navigation and module grouping across Staff and owner, in a separate change.
