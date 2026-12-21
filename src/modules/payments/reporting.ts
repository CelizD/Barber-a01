import { db } from "@/db";
import { tenants } from "@/db/schema";
import { asc, eq, ilike, sql } from "drizzle-orm";
import { z } from "zod";
import { PaymentReconciliationError } from "@/lib/integrations/payment-errors";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const date = new Date(s + "T00:00:00Z");
    return (
      !isNaN(date.getTime()) &&
      date.toISOString().slice(0, 10) === s &&
      Number(s.slice(0, 4)) >= 2000
    );
  });
export const reportQuerySchema = z
  .object({
    from: day,
    to: day,
    account: z.union([z.literal("all"), z.literal("legacy"), z.string().uuid()]).default("all"),
    format: z.enum(["json", "journal_csv", "issues_csv", "audit_csv"]).default("json"),
  })
  .refine((x) => {
    const diff = (Date.parse(x.to) - Date.parse(x.from)) / 86400000;
    return diff >= 0 && diff < 90;
  }, "Selecciona de 1 a 90 días");
export type ReportQuery = z.infer<typeof reportQuerySchema>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Summary = {
  currency: string;
  method: string;
  providerAccountId: string | null;
  captures: string;
  refunds: string;
  adjustments: string;
  net: string;
  entries: string;
};
type Issue = {
  referenceType: string;
  referenceId: string;
  state: string | null;
  provider: string | null;
  providerAccountId: string | null;
  currency: string | null;
  expectedCents: number | null;
  capturedCents: string;
  refundedCents: string;
  flags: string[];
  total: string;
};
type Journal = {
  createdAt: string;
  referenceType: string;
  referenceId: string;
  kind: string;
  method: string;
  providerAccountId: string | null;
  currency: string;
  amountCents: number;
  entryId: string;
  resourceId: string;
};
const issueLimit = 200,
  exportLimit = 5000;
const auditAction = sql`(starts_with(action,'PAYMENT_') OR starts_with(action,'POS_PAYMENT_') OR starts_with(action,'FINANCIAL_') OR starts_with(action,'REFUND_') OR starts_with(action,'APPOINTMENT_DEPOSIT_') OR starts_with(action,'CASH_ADJUSTMENT'))`;
const accountPredicate = (account: string, column: ReturnType<typeof sql>) =>
  account === "all"
    ? sql`true`
    : account === "legacy"
      ? sql`${column} is null`
      : sql`${column}=${account}::uuid`;
const exactRange = (q: ReportQuery, tz: string) => ({
  from: sql`(${q.from}::date::timestamp at time zone ${tz})`,
  end: sql`((${q.to}::date+1)::timestamp at time zone ${tz})`,
});

async function findIssues(tx: Tx, tenantId: string, q: ReportQuery, tz: string, limit: number) {
  const range = exactRange(q, tz);
  // Scope all legs of this query, including journal history, to one tenant.
  // The date selects references; each reference is checked against its entire local journal.
  const rows = await tx.execute<Issue>(sql`
    WITH candidates AS (
      SELECT 'pos_sale'::text AS reference_type,id AS reference_id FROM pos_sales
       WHERE tenant_id=${tenantId} AND payment_method='PAYMENT_LINK' AND created_at>=${range.from} AND created_at<${range.end}
      UNION SELECT 'appointment_deposit',id FROM appointments
       WHERE tenant_id=${tenantId} AND deposit_cents>0 AND created_at>=${range.from} AND created_at<${range.end}
      UNION SELECT 'pos_sale',sale_id FROM pos_payment_links
       WHERE tenant_id=${tenantId} AND created_at>=${range.from} AND created_at<${range.end}
      UNION SELECT 'appointment_deposit',appointment_id FROM appointment_payment_links
       WHERE tenant_id=${tenantId} AND created_at>=${range.from} AND created_at<${range.end}
      UNION SELECT reference_type,reference_id FROM financial_entries
       WHERE tenant_id=${tenantId} AND method in ('stripe','mercadopago') AND reference_type in ('pos_sale','appointment_deposit')
       AND created_at>=${range.from} AND created_at<${range.end}
    ), subjects AS (
      SELECT c.reference_type,c.reference_id,s.id AS subject_id,s.payment_status AS state,s.total_cents AS subject_amount,
       l.provider,l.provider_account_id,l.amount_cents AS expected_cents,l.currency,l.cancelled_at,
       s.payment_method<>'PAYMENT_LINK' AS bad_subject
      FROM candidates c LEFT JOIN pos_sales s ON s.id=c.reference_id AND s.tenant_id=${tenantId}
      LEFT JOIN pos_payment_links l ON l.sale_id=c.reference_id AND l.tenant_id=${tenantId}
      WHERE c.reference_type='pos_sale'
      UNION ALL
      SELECT c.reference_type,c.reference_id,a.id,a.deposit_status,a.deposit_cents,
       l.provider,l.provider_account_id,l.amount_cents,l.currency,l.cancelled_at,false
      FROM candidates c LEFT JOIN appointments a ON a.id=c.reference_id AND a.tenant_id=${tenantId}
      LEFT JOIN appointment_payment_links l ON l.appointment_id=c.reference_id AND l.tenant_id=${tenantId}
      WHERE c.reference_type='appointment_deposit'
    ), evidence AS (
      SELECT s.*, j.captured,j.refunded,j.capture_count,j.scope_mismatch
      FROM subjects s
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(amount_cents) FILTER(WHERE kind='CAPTURE'),0) AS captured,
         -coalesce(sum(amount_cents) FILTER(WHERE kind='REFUND'),0) AS refunded,
         count(*) FILTER(WHERE kind='CAPTURE') AS capture_count,
         coalesce(bool_or(s.provider IS NOT NULL AND (method IS DISTINCT FROM s.provider OR
           provider_account_id IS DISTINCT FROM s.provider_account_id OR currency IS DISTINCT FROM s.currency)),false) AS scope_mismatch
        FROM financial_entries f WHERE f.tenant_id=${tenantId} AND f.reference_type=s.reference_type AND f.reference_id=s.reference_id
      ) j
      WHERE ${accountPredicate(q.account, sql`s.provider_account_id`)}
    ), findings AS (
      SELECT *, array_remove(ARRAY[
       CASE WHEN subject_id IS NULL THEN 'MISSING_SUBJECT' END,
       CASE WHEN bad_subject THEN 'WRONG_SUBJECT_METHOD' END,
       CASE WHEN provider IS NULL AND (state IN ('PAID','REFUNDED','PENDING','PENDING_LINK') OR captured>0 OR refunded>0) THEN 'MISSING_BINDING' END,
       CASE WHEN provider IS NOT NULL AND expected_cents IS DISTINCT FROM subject_amount THEN 'BINDING_AMOUNT_MISMATCH' END,
       CASE WHEN scope_mismatch THEN 'LEDGER_SCOPE_MISMATCH' END,
       CASE WHEN capture_count>1 OR (capture_count>0 AND expected_cents IS NOT NULL AND captured<>expected_cents) THEN 'CAPTURE_MISMATCH' END,
       CASE WHEN provider IS NOT NULL AND state IN ('PAID','REFUNDED') AND capture_count=0 THEN 'MISSING_CAPTURE' END,
       CASE WHEN refunded>captured THEN 'OVER_REFUND' END,
       CASE WHEN state='REFUNDED' AND (captured=0 OR refunded<>captured) THEN 'REFUND_STATE_MISMATCH' END,
       CASE WHEN state='PAID' AND captured>0 AND refunded=captured THEN 'REFUND_STATE_MISMATCH' END,
       CASE WHEN captured>0 AND (state IN ('CANCELLED','PENDING','PENDING_LINK') OR cancelled_at IS NOT NULL) THEN 'CAPTURE_AFTER_OR_BEFORE_STATE' END
      ]::text[],NULL) AS flags FROM evidence
    )
    SELECT reference_type AS "referenceType",reference_id AS "referenceId",state,provider,
     provider_account_id AS "providerAccountId",currency,expected_cents AS "expectedCents",
     captured::text AS "capturedCents",refunded::text AS "refundedCents",flags,
     count(*) OVER()::text AS total FROM findings WHERE cardinality(flags)>0
    ORDER BY reference_type,reference_id LIMIT ${limit}
  `);
  return rows.rows;
}
function csv(rows: (string | number | null)[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            // Preserve numeric negative cents; neutralize spreadsheet formulas in strings.
            let s = String(value ?? "");
            if (typeof value === "string" && /^[\s]*[=+\-@]/.test(s)) s = "'" + s;
            return '"' + s.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n") +
    "\r\n"
  );
}
export async function listReportTenants(search: string) {
  // Bounded Staff-only lookup. Escape wildcard characters to keep literal search terms.
  const literal = search
    .trim()
    .slice(0, 80)
    .replace(/[\\%_]/g, "\\$&");
  return db
    .select({ id: tenants.id, name: tenants.name })
    .from(tenants)
    .where(literal ? ilike(tenants.name, "%" + literal + "%") : undefined)
    .orderBy(asc(tenants.name), asc(tenants.id))
    .limit(100);
}
export async function financialReport(tenantId: string, q: ReportQuery) {
  return db.transaction(
    async (tx) => {
      // Read only, consistent snapshot; fail closed if a report is too expensive.
      await tx.execute(sql`SET LOCAL statement_timeout = '8000ms'`);
      const [tenant] = await tx
        .select({ id: tenants.id, name: tenants.name, timezone: tenants.timezone })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!tenant) throw new PaymentReconciliationError("Barbería no encontrada", 404);
      const accounts = (
        await tx.execute<{ id: string; provider: string; remoteAccountId: string }>(sql`
      SELECT id,provider,remote_account_id AS "remoteAccountId" FROM tenant_payment_accounts WHERE tenant_id=${tenantId}
      ORDER BY provider,id
    `)
      ).rows;
      if (
        q.account !== "all" &&
        q.account !== "legacy" &&
        !accounts.some((a) => a.id === q.account)
      )
        throw new PaymentReconciliationError("Cuenta no encontrada", 404);
      const range = exactRange(q, tenant.timezone);
      const selected = accountPredicate(q.account, sql`provider_account_id`);
      if (q.format === "journal_csv") {
        const rows = (
          await tx.execute<Journal>(sql`
        SELECT created_at::text AS "createdAt",reference_type AS "referenceType",reference_id AS "referenceId",kind,
         method,provider_account_id AS "providerAccountId",currency,amount_cents AS "amountCents",id AS "entryId",resource_id AS "resourceId"
         FROM financial_entries WHERE tenant_id=${tenantId} AND ${selected}
         AND created_at>=${range.from} AND created_at<${range.end} ORDER BY created_at,id LIMIT ${exportLimit + 1}
      `)
        ).rows;
        if (rows.length > exportLimit)
          throw new PaymentReconciliationError(
            "Exportación excede 5000 movimientos; reduce el periodo",
            422,
          );
        return {
          csv: csv([
            [
              "tenant_id",
              "created_at",
              "reference_type",
              "reference_id",
              "kind",
              "method",
              "account_id",
              "currency",
              "amount_cents",
              "entry_id",
              "provider_resource_id",
            ],
            ...rows.map((r) => [
              tenantId,
              r.createdAt,
              r.referenceType,
              r.referenceId,
              r.kind,
              r.method,
              r.providerAccountId,
              r.currency,
              r.amountCents,
              r.entryId,
              r.resourceId,
            ]),
          ]),
        };
      }
      if (q.format === "audit_csv") {
        const rows = (
          await tx.execute<{
            createdAt: string;
            action: string;
            entityType: string;
            entityId: string | null;
            actorUserId: string | null;
            id: string;
          }>(sql`
        SELECT created_at::text AS "createdAt",action,entity_type AS "entityType",entity_id AS "entityId",
          actor_user_id AS "actorUserId",id FROM audit_logs WHERE tenant_id=${tenantId} AND ${auditAction}
          AND created_at>=${range.from} AND created_at<${range.end} ORDER BY created_at,id LIMIT ${exportLimit + 1}
      `)
        ).rows;
        if (rows.length > exportLimit)
          throw new PaymentReconciliationError(
            "Exportación excede 5000 eventos; reduce el periodo",
            422,
          );
        return {
          csv: csv([
            [
              "tenant_id",
              "created_at",
              "action",
              "entity_type",
              "entity_id",
              "actor_user_id",
              "audit_id",
            ],
            ...rows.map((r) => [
              tenantId,
              r.createdAt,
              r.action,
              r.entityType,
              r.entityId,
              r.actorUserId,
              r.id,
            ]),
          ]),
        };
      }
      const issues = await findIssues(
        tx,
        tenantId,
        q,
        tenant.timezone,
        q.format === "issues_csv" ? exportLimit + 1 : issueLimit,
      );
      if (q.format === "issues_csv") {
        if (issues.length > exportLimit)
          throw new PaymentReconciliationError(
            "Exportación excede 5000 discrepancias; reduce el periodo",
            422,
          );
        return {
          csv: csv([
            [
              "tenant_id",
              "reference_type",
              "reference_id",
              "state",
              "provider",
              "account_id",
              "currency",
              "expected_cents",
              "captured_cents",
              "refunded_cents",
              "flags",
            ],
            ...issues.map((r) => [
              tenantId,
              r.referenceType,
              r.referenceId,
              r.state,
              r.provider,
              r.providerAccountId,
              r.currency,
              r.expectedCents,
              r.capturedCents,
              r.refundedCents,
              r.flags.join("|"),
            ]),
          ]),
        };
      }
      const summary = (
        await tx.execute<Summary>(sql`
      SELECT currency,method,provider_account_id AS "providerAccountId",
       coalesce(sum(amount_cents) FILTER(WHERE kind='CAPTURE'),0)::text AS captures,
       (-coalesce(sum(amount_cents) FILTER(WHERE kind='REFUND'),0))::text AS refunds,
       coalesce(sum(amount_cents) FILTER(WHERE kind='CASH_ADJUSTMENT'),0)::text AS adjustments,
       sum(amount_cents)::text AS net,count(*)::text AS entries
      FROM financial_entries WHERE tenant_id=${tenantId} AND ${selected}
        AND created_at>=${range.from} AND created_at<${range.end}
      GROUP BY currency,method,provider_account_id ORDER BY currency,method,provider_account_id
    `)
      ).rows;
      // Current outstanding work is intentionally independent of period/account filters.
      const outstanding = (
        await tx.execute<{ kind: string; state: string; count: string }>(sql`
      SELECT 'CASE' AS kind,status AS state,count(*)::text AS count FROM payment_review_cases
      WHERE tenant_id=${tenantId} AND status IN ('REVIEW_REQUIRED','REFUND_REQUESTED') GROUP BY status
      UNION ALL SELECT 'REFUND',state,count(*)::text FROM refund_execution_attempts
      WHERE tenant_id=${tenantId} AND state IN ('DISPATCHING','SUBMITTED','UNCERTAIN') GROUP BY state
      UNION ALL SELECT 'WEBHOOK',status,count(*)::text FROM payment_webhook_jobs
      WHERE tenant_id=${tenantId} AND status IN ('PENDING','RUNNING','DEAD') GROUP BY status
      ORDER BY kind,state
    `)
      ).rows;
      const audit = (
        await tx.execute<{ action: string; count: string }>(sql`
      SELECT action,count(*)::text AS count FROM audit_logs WHERE tenant_id=${tenantId} AND ${auditAction}
       AND created_at>=${range.from} AND created_at<${range.end} GROUP BY action ORDER BY action LIMIT 100
    `)
      ).rows;
      return {
        tenant,
        period: { from: q.from, to: q.to, account: q.account },
        accounts,
        summary,
        issues: issues.map(({ total, ...r }) => {
          void total;
          return r;
        }),
        issueTotal: issues[0]?.total ?? "0",
        outstanding,
        audit,
        generatedAt: new Date().toISOString(),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
