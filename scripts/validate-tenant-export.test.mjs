import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTenantExport } from './validate-tenant-export.mjs';

function fixture() {
  return {
    format: 'BARBERTHEUS_TENANT_EXPORT_V1', schemaVersion: 1,
    data: {
      tenant: { id: 'tenant-1', slug: 'demo' },
      branches: [{ id: 'branch-1' }],
      barbers: [{ id: 'barber-1', branchId: 'branch-1' }],
      services: [{ id: 'service-1' }],
      barberServices: [{ id: 'link-1', barberId: 'barber-1', serviceId: 'service-1' }],
      clients: [{ id: 'client-1' }],
      appointments: [{ id: 'appointment-1', branchId: 'branch-1', barberId: 'barber-1', clientId: 'client-1', serviceId: 'service-1' }],
      sales: [{ id: 'sale-1', branchId: 'branch-1', barberId: 'barber-1', clientId: 'client-1', appointmentId: 'appointment-1' }],
      saleItems: [{ id: 'item-1', saleId: 'sale-1', productId: 'product-1' }],
      cashRegisterCloses: [], inventoryProducts: [{ id: 'product-1' }],
      inventoryMovements: [{ id: 'movement-1', productId: 'product-1', saleId: 'sale-1' }],
    },
  };
}

test('accepts a structurally consistent tenant export in preflight-only mode', () => {
  const result = validateTenantExport(fixture());
  assert.equal(result.valid, true);
  assert.equal(result.recoveryMode, 'PREFLIGHT_ONLY_NO_DATABASE_WRITES');
  assert.equal(result.counts.appointments, 1);
});

test('rejects missing cross-record references', () => {
  const doc = fixture();
  doc.data.appointments[0].clientId = 'other-tenant-client';
  assert.throws(() => validateTenantExport(doc), /REFERENCE_INVALID/);
});

test('rejects camelCase and snake_case credential-like fields', () => {
  for (const key of ['passwordHash', 'password_hash', 'refreshToken', 'privateKey', 'sessionToken']) {
    const doc = fixture();
    doc.data.clients[0][key] = 'never-export';
    assert.throws(() => validateTenantExport(doc), /FORBIDDEN_FIELD/);
  }
});

test('rejects duplicate identifiers', () => {
  const doc = fixture();
  doc.data.clients.push({ id: 'client-1' });
  assert.throws(() => validateTenantExport(doc), /DUPLICATE_ID/);
});

test('rejects unrecognized collections rather than silently importing them', () => {
  const doc = fixture();
  doc.data.adminUsers = [{ id: 'admin-1' }];
  assert.throws(() => validateTenantExport(doc), /EXPORT_COLLECTION_SET_UNSUPPORTED/);
});

test('rejects missing product references on sale items', () => {
  const doc = fixture();
  doc.data.saleItems[0].productId = 'other-tenant-product';
  assert.throws(() => validateTenantExport(doc), /REFERENCE_INVALID:saleItems.productId/);
});
