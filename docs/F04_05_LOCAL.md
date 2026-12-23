# F04.05 - SaaS billing local hardening

Stripe remains TEST-only and isolated. Require a nonempty test key and dedicated webhook secret before enabling billing. Reject negative, fractional, unsafe or overpaid invoice amounts. Added Vitest regression cases. Compiled standalone policy with tsc and ran 11 Node assertions successfully. Full Vitest, database, provider checkout, renewals, refunds, reconciliation and build remain pending. Existing prices and production configuration unchanged.
