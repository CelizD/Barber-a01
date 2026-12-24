import { db } from "@/db";
import { sql } from "drizzle-orm";

/** Atomically escalate a bounded batch. Row locks serialize with replies;
 * the escalation, audit and Staff notification commit or roll back together. */
export async function escalateSupportSla() {
  return db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      WITH candidates AS (
        SELECT id FROM public.saas_support_tickets
        WHERE first_response_at IS NULL AND sla_escalated_at IS NULL
          AND status IN ('OPEN','IN_PROGRESS') AND first_response_due_at <= clock_timestamp()
        ORDER BY first_response_due_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
      ), escalated AS (
        UPDATE public.saas_support_tickets t SET sla_escalated_at=clock_timestamp()
        FROM candidates c WHERE t.id=c.id
        RETURNING t.id,t.tenant_id,t.priority,t.first_response_due_at
      ), audited AS (
        INSERT INTO public.audit_logs(tenant_id,action,entity_type,entity_id,metadata_json)
        SELECT tenant_id,'SUPPORT_SLA_BREACHED','saas_support_ticket',id::text,
          jsonb_build_object('priority',priority,'dueAt',first_response_due_at)
        FROM escalated RETURNING id,tenant_id
      )
      INSERT INTO public.dashboard_events(category,kind,tenant_id,audit_id,urgent)
      SELECT 'SUPPORT','SUPPORT_SLA_BREACHED',tenant_id,id,true FROM audited
      RETURNING id
    `);
    return result.rowCount ?? 0;
  });
}
