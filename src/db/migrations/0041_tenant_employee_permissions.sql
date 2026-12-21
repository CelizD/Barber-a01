-- NULL preserves existing role access; [] explicitly denies all configurable modules.
ALTER TABLE users ADD COLUMN tenant_permissions_json jsonb;
ALTER TABLE users ADD CONSTRAINT users_tenant_permissions_shape CHECK (
  tenant_permissions_json IS NULL OR (
    tenant_id IS NOT NULL AND role IN ('BARBER', 'RECEPTIONIST')
    AND jsonb_typeof(tenant_permissions_json) = 'array'
  )
);
CREATE INDEX audit_logs_tenant_cursor_idx ON audit_logs (tenant_id, created_at DESC, id DESC);
