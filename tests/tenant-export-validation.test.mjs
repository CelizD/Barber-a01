import { describe, expect, it } from 'vitest';
import { validateTenantExport } from '../scripts/validate-tenant-export.mjs';

function fixture() {
  const rows = () => [];
  return {
    format: 'BARBERTHEUS_TENANT_EXPORT_V1', schemaVersion: 1,
    data: {
      tenant: { id: 'tenant-1', slug: 'demo' },
      branches: [{ id: 'branch-1' }], barbers: [{ id: 'barber-1', branchId: 'branch-1' }],
      services: [{ id: 'service-1' }], barberServices: [{ id: 'link-1', barberId: 'barber-1', serviceId: 'service-1' }],
      clients: [{ id: 'client-1' }], appointments: [{ id: 'appointment-1', branchId: 'branch-1', barberId: 'barber-1', clientId: 'client-1', serviceId: 'service-1' }],
      sales: [{ id: 'sale-1', branchId: 'branch-1', barberId: 'barber-1', clientId: 'client-1', appointmentId: 'appointment-1' }],
      saleItems: [{ id: 'item-1', saleId: 'sale-1', productId: 'product-1' }], cashRegisterCloses: rows(), inventoryProducts: [{ id: 'product-1' }],
      inventoryMovements: [{ id: 'movement-1', productId: 'product-1', saleId: 'sale-1' }],
    },
  };
}

describe('tenant export recovery preflight', () => {
  it('accepts a consistent tenant export without performing database writes', () => {
    const result = validateTenantExport(fixture());
    expect(result.valid).toBe(true);
    expect(result.recoveryMode).toBe('PREFLIGHT_ONLY_NO_DATABASE_WRITES');
    expect(result.counts.appointments).toBe(1);
  });
  it('rejects cross-record references that do not exist in the export', () => {
    const doc = fixture();
    doc.data.appointments[0].clientId = 'another-tenant-client';
    expect(() => validateTenantExport(doc)).toThrow('REFERENCE_INVALID:appointments.clientId');
  });
  it('rejects credential-like fields', () => {
    const doc = fixture();
    doc.data.clients[0].password_hash = 'must-not-be-exported';
    expect(() => validateTenantExport(doc)).toThrow('FORBIDDEN_FIELD');
  });
  it('rejects duplicate row identifiers', () => {
    const doc = fixture();
    doc.data.clients.push({ id: 'client-1' });
    expect(() => validateTenantExport(doc)).toThrow('DUPLICATE_ID:clients');
  });
});
