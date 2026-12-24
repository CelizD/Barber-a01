import type { Pool } from "pg";

export function localWalletAuditDatabase(
  raw: string | undefined,
  confirmation: string | undefined,
) {
  if (
    !raw ||
    raw !== raw.trim() ||
    /[?#\r\n\t]/.test(raw) ||
    confirmation !== "DISPOSABLE_LOCAL_DATABASE"
  )
    throw new Error("WALLET_AUDIT_GUARD_REQUIRED");
  const url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.username ||
    !url.password ||
    !url.port ||
    !/^\/barber_(perf|restore)_[a-z0-9_]+$/.test(url.pathname) ||
    !raw.endsWith(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error("WALLET_AUDIT_GUARD_REQUIRED");
  return raw;
}

export type WalletPilotScope = { issuer: string; classId: string };
export type WalletPilotCounts = {
  scoped: number;
  restoreQuarantined: number;
  confirmedActive: number;
  identityMismatch: number;
  foreignObligations: number;
  pending: number;
  processing: number;
  failed: number;
  due: number;
  expiredLeases: number;
  overdueRevocations: number;
  unknownRevocationAge: number;
  uncertainWrites: number;
  incompleteConfirmation: number;
  stateMismatch: number;
  balanceMismatch: number;
  invalidStructure: number;
};

export function validateWalletPilotScope(scope: WalletPilotScope) {
  if (
    !/^\d{1,64}$/.test(scope.issuer) ||
    !/^\d+\.[a-zA-Z0-9_.-]{1,180}$/.test(scope.classId) ||
    !scope.classId.startsWith(scope.issuer + ".")
  )
    throw new Error("WALLET_AUDIT_SCOPE_INVALID");
}

const counterKeys = [
  "scoped",
  "restoreQuarantined",
  "confirmedActive",
  "identityMismatch",
  "foreignObligations",
  "pending",
  "processing",
  "failed",
  "due",
  "expiredLeases",
  "overdueRevocations",
  "unknownRevocationAge",
  "uncertainWrites",
  "incompleteConfirmation",
  "stateMismatch",
  "balanceMismatch",
  "invalidStructure",
] as const satisfies readonly (keyof WalletPilotCounts)[];

export function classifyWalletPilot(counts: WalletPilotCounts) {
  // A malformed/incomplete snapshot cannot become a green pilot decision.
  if (
    counterKeys.some((key) => !Number.isSafeInteger(counts[key]) || counts[key] < 0) ||
    counts.confirmedActive > counts.scoped
  )
    throw new Error("WALLET_AUDIT_INVALID_SNAPSHOT");
  const blockers = counterKeys.filter(
    (key) => key !== "scoped" && key !== "confirmedActive" && counts[key] > 0,
  );
  // Only explicitly enumerated counters can leave the diagnostic.
  const aggregate = Object.fromEntries(
    counterKeys.map((key) => [key, counts[key]]),
  ) as WalletPilotCounts;
  return {
    status: blockers.length
      ? "NO_GO"
      : counts.scoped === 0 || counts.confirmedActive === 0
        ? "NO_EVIDENCE"
        : "LOCAL_READY",
    blockers,
    counts: aggregate,
    providerAvailability: "UNKNOWN",
    providerContacted: false,
    productionAuthorized: false,
  } as const;
}

// Single consistent read-only snapshot. This full-scope ledger comparison is
// deliberately offline, not a per-request Staff dashboard query. No row IDs,
// names, balances, or provider credentials are returned.
export async function readWalletPilotAudit(pool: Pick<Pool, "query">, scope: WalletPilotScope) {
  validateWalletPilotScope(scope);
  const query = {
    query_timeout: 6000,
    values: [scope.issuer, scope.classId],
    text: `WITH obligations AS (
      SELECT j.*, (issuer_id=$1 AND class_id=$2) AS scoped,
        (card_id IS NULL AND (last_state IS DISTINCT FROM 'INACTIVE'
          OR status<>'SYNCED' OR synced_version<>desired_version OR last_balance IS DISTINCT FROM 0
          OR last_synced_at IS NULL OR last_synced_at>statement_timestamp() OR last_error IS NOT NULL)) AS unresolved_revocation
      FROM public.loyalty_google_sync j
    ), confirmed AS (
      SELECT j.id,j.last_state,j.last_balance,j.last_synced_at,j.last_error,
        CASE WHEN m.user_id IS NULL THEN 'INACTIVE' ELSE 'ACTIVE' END AS expected_state,
        CASE WHEN m.user_id IS NULL THEN 0 ELSE greatest(0,least(2147483647,
          public.loyalty_available_balance(j.tenant_id,j.client_id))) END AS expected_balance
      FROM obligations j LEFT JOIN public.loyalty_verified_members m
        ON (m.tenant_id,m.client_id,m.user_id)=(j.tenant_id,j.client_id,j.user_id)
        AND j.card_id IS NOT NULL AND public.loyalty_feature_enabled(j.tenant_id,'loyalty_wallet')
      WHERE scoped AND j.status='SYNCED'
    ), confirmation AS (
      SELECT count(*) FILTER (WHERE last_state IS NULL OR last_balance IS NULL OR last_synced_at IS NULL
        OR last_synced_at>statement_timestamp() OR last_error IS NOT NULL)::int AS "incompleteConfirmation",
        count(*) FILTER (WHERE expected_state='ACTIVE' AND last_state=expected_state
          AND last_balance=expected_balance AND last_synced_at<=statement_timestamp()
          AND last_error IS NULL)::int AS "confirmedActive",
        count(*) FILTER (WHERE last_state IS DISTINCT FROM expected_state)::int AS "stateMismatch",
        count(*) FILTER (WHERE last_balance IS DISTINCT FROM expected_balance)::int AS "balanceMismatch"
      FROM confirmed
    )
    SELECT count(*) FILTER (WHERE scoped)::int AS scoped,
      (current_database() ~ '^barber_restore_' OR NOT EXISTS (
        SELECT 1 FROM public.loyalty_google_restore_quarantine WHERE singleton AND NOT blocked
      ))::int AS "restoreQuarantined",
      count(*) FILTER (WHERE scoped AND card_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.clients c
        JOIN public.users u ON u.id=c.user_id AND u.role='CLIENT' AND u.is_active AND lower(trim(c.email))=u.email
        JOIN public.client_email_verifications v ON v.user_id=u.id AND v.email=u.email AND v.verified_at IS NOT NULL
        JOIN public.client_history_claims h ON (h.tenant_id,h.client_id,h.user_id,h.email)=(c.tenant_id,c.id,u.id,u.email)
          AND h.status='APPROVED'
        WHERE (c.tenant_id,c.id,u.id)=(obligations.tenant_id,obligations.client_id,obligations.user_id)
      ))::int AS "identityMismatch",
      count(*) FILTER (WHERE NOT scoped AND (card_id IS NOT NULL OR unresolved_revocation))::int AS "foreignObligations",
      count(*) FILTER (WHERE scoped AND status='PENDING')::int AS pending,
      count(*) FILTER (WHERE scoped AND status='PROCESSING')::int AS processing,
      count(*) FILTER (WHERE scoped AND status='FAILED')::int AS failed,
      count(*) FILTER (WHERE scoped AND status IN ('PENDING','SYNCED') AND next_attempt_at<=statement_timestamp())::int AS due,
      count(*) FILTER (WHERE scoped AND status='PROCESSING' AND lease_until<=statement_timestamp())::int AS "expiredLeases",
      count(*) FILTER (WHERE scoped AND unresolved_revocation AND revoked_at<=statement_timestamp()-interval '45 minutes')::int AS "overdueRevocations",
      count(*) FILTER (WHERE scoped AND unresolved_revocation AND revoked_at IS NULL)::int AS "unknownRevocationAge",
      count(*) FILTER (WHERE scoped AND last_error IN ('REMOTE_WRITE_UNCERTAIN','NETWORK'))::int AS "uncertainWrites",
      count(*) FILTER (WHERE desired_version<=0 OR synced_version<0 OR synced_version>desired_version
        OR (lease_token IS NULL)<>(lease_until IS NULL) OR last_balance<0
        OR (status='SYNCED' AND desired_version<>synced_version))::int AS "invalidStructure",
      (SELECT "incompleteConfirmation" FROM confirmation),
      (SELECT "confirmedActive" FROM confirmation),
      (SELECT "stateMismatch" FROM confirmation),
      (SELECT "balanceMismatch" FROM confirmation)
    FROM obligations`,
  };
  const result = await pool.query<WalletPilotCounts>(query);
  if (!result.rows[0]) throw new Error("WALLET_AUDIT_UNAVAILABLE");
  return classifyWalletPilot(result.rows[0]);
}
