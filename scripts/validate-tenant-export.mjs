#!/usr/bin/env node
import { readFile } from 'node:fs/promises';

const forbiddenNames = new Set(['password','passwordhash','mfa','totp','recovery','secret','accesstoken','refreshtoken','managetoken','reviewtoken','checkoutrequesthash','paymentlinkurl','authorization','cookie','sessiontoken','apikey']);
function isForbiddenKey(key) {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]/g, '');
  return forbiddenNames.has(normalized) || normalized.includes('passwordhash') || normalized.includes('accesstoken') || normalized.includes('refreshtoken') || normalized.includes('secretkey') || normalized.includes('privatekey');
}
const collections = [
  'branches', 'barbers', 'services', 'barberServices', 'clients', 'appointments',
  'sales', 'saleItems', 'cashRegisterCloses', 'inventoryProducts', 'inventoryMovements',
];
function fail(code) { throw new Error(code); }
function walk(value, path = '$') {
  if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${path}[${index}]`));
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (isForbiddenKey(key)) fail(`FORBIDDEN_FIELD:${path}.${key}`);
    walk(child, `${path}.${key}`);
  }
}
function ids(rows, name) {
  if (!Array.isArray(rows)) fail(`COLLECTION_INVALID:${name}`);
  const set = new Set();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id) fail(`ROW_ID_INVALID:${name}`);
    if (set.has(row.id)) fail(`DUPLICATE_ID:${name}`);
    set.add(row.id);
  }
  return set;
}
function ref(value, set, name, nullable = false) {
  if (nullable && value == null) return;
  if (typeof value !== 'string' || !set.has(value)) fail(`REFERENCE_INVALID:${name}`);
}
export function validateTenantExport(document) {
  if (document?.format !== 'BARBERTHEUS_TENANT_EXPORT_V1' || document.schemaVersion !== 1) fail('EXPORT_FORMAT_UNSUPPORTED');
  if (!document.data?.tenant?.id || !document.data?.tenant?.slug) fail('TENANT_IDENTITY_MISSING');
  const actualCollections = Object.keys(document.data).sort();
  const expectedCollections = ['tenant', ...collections].sort();
  if (actualCollections.length !== expectedCollections.length || actualCollections.some((key, index) => key !== expectedCollections[index])) fail('EXPORT_COLLECTION_SET_UNSUPPORTED');
  walk(document.data);
  const sets = Object.fromEntries(collections.map(name => [name, ids(document.data[name], name)]));
  for (const row of document.data.barbers) ref(row.branchId, sets.branches, 'barbers.branchId', true);
  for (const row of document.data.appointments) {
    ref(row.branchId, sets.branches, 'appointments.branchId', true);
    ref(row.barberId, sets.barbers, 'appointments.barberId');
    ref(row.clientId, sets.clients, 'appointments.clientId');
    ref(row.serviceId, sets.services, 'appointments.serviceId');
  }
  for (const row of document.data.barberServices) {
    ref(row.barberId, sets.barbers, 'barberServices.barberId');
    ref(row.serviceId, sets.services, 'barberServices.serviceId');
  }
  for (const row of document.data.sales) {
    ref(row.branchId, sets.branches, 'sales.branchId', true);
    ref(row.barberId, sets.barbers, 'sales.barberId', true);
    ref(row.clientId, sets.clients, 'sales.clientId', true);
    ref(row.appointmentId, sets.appointments, 'sales.appointmentId', true);
  }
  for (const row of document.data.saleItems) {
    ref(row.saleId, sets.sales, 'saleItems.saleId');
    ref(row.productId, sets.inventoryProducts, 'saleItems.productId');
  }
  for (const row of document.data.cashRegisterCloses) ref(row.branchId, sets.branches, 'cashRegisterCloses.branchId', true);
  for (const row of document.data.inventoryMovements) {
    ref(row.productId, sets.inventoryProducts, 'inventoryMovements.productId');
    ref(row.saleId, sets.sales, 'inventoryMovements.saleId', true);
  }
  return {
    valid: true,
    format: document.format,
    tenant: { id: document.data.tenant.id, slug: document.data.tenant.slug },
    counts: Object.fromEntries(collections.map(name => [name, document.data[name].length])),
    recoveryMode: 'PREFLIGHT_ONLY_NO_DATABASE_WRITES',
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const input = process.argv[2];
  if (!input) {
    console.error('Uso: node scripts/validate-tenant-export.mjs <archivo.json>');
    process.exitCode = 2;
  } else {
    try {
      const document = JSON.parse(await readFile(input, 'utf8'));
      console.log(JSON.stringify(validateTenantExport(document), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'EXPORT_VALIDATION_FAILED');
      process.exitCode = 1;
    }
  }
}
