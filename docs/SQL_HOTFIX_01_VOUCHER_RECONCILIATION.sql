-- HOTFIX-01: diagnóstico histórico, exclusivamente lectura.
-- Ejecutar con un operador autorizado en una copia restaurada de la BD.
-- Nunca usar updated_at como prueba concluyente de cuándo se canceló.
BEGIN TRANSACTION READ ONLY;
WITH review AS (
  SELECT r.id AS redemption_id, r.tenant_id, r.appointment_id,
    r.gift_card_id, r.amount_cents, r.credits_used,
    CASE
      WHEN a.id IS NULL OR g.id IS NULL OR a.tenant_id <> r.tenant_id
        OR g.tenant_id <> r.tenant_id THEN 'AISLAMIENTO_O_REFERENCIA'
      WHEN a.status <> 'CANCELLED' THEN 'CITA_NO_CANCELADA'
      WHEN r.pos_sale_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM public.pos_sales p WHERE p.appointment_id = a.id
      ) OR EXISTS (
        SELECT 1 FROM public.appointment_payment_links l WHERE l.appointment_id = a.id
      ) OR EXISTS (
        SELECT 1 FROM public.financial_entries f
        WHERE f.reference_type = 'appointment_deposit' AND f.reference_id = a.id
      ) THEN 'CONCILIACION_FINANCIERA'
      WHEN r.amount_cents <= 0 OR g.remaining_balance_cents < 0 OR g.remaining_credits < 0
        OR g.remaining_balance_cents > g.initial_balance_cents OR g.remaining_credits > g.total_credits
        OR g.type NOT IN ('GIFT_CARD', 'PREPAID_PACKAGE')
        OR (g.type = 'GIFT_CARD' AND (r.credits_used <> 0 OR
          g.remaining_balance_cents::bigint + r.amount_cents > g.initial_balance_cents))
        OR (g.type = 'PREPAID_PACKAGE' AND (r.credits_used <> 1 OR
          g.remaining_credits::bigint + r.credits_used > g.total_credits))
        THEN 'SALDO_O_CANJE_INCONSISTENTE'
      WHEN a.updated_at < a.starts_at THEN 'CANDIDATO_REVISAR_EVIDENCIA'
      ELSE 'TARDIA_O_FECHA_INCIERTA'
    END AS clasificacion
  FROM public.gift_card_redemptions r
  LEFT JOIN public.appointments a ON a.id = r.appointment_id
  LEFT JOIN public.gift_cards g ON g.id = r.gift_card_id
  WHERE r.channel = 'BOOKING' AND r.reversed_at IS NULL
)
SELECT clasificacion, count(*) AS canjes, sum(amount_cents) AS importe_centavos,
  sum(credits_used) AS usos
FROM review GROUP BY clasificacion ORDER BY clasificacion;
ROLLBACK;
-- No se ejecuta UPDATE/INSERT/DELETE. No devuelve códigos, nombres, teléfonos ni tokens.
-- CANDIDATO no significa que se deba devolver saldo. Corroborar auditoría, ausencia
-- de cumplimiento y cancelación anterior a starts_at. Revisar por tenant y caso.
