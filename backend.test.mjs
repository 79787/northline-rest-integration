import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from './backend.js';
import { openDatabase } from './sqlite-adapter.mjs';

const schema = readFileSync(new URL('./0000_products.sql', import.meta.url), 'utf8');
const token = 'test-administrator-token';
const input = { name: 'Desk lamp', description: 'Warm adjustable light', category: 'Lighting', priceCents: 15900, stock: 12 };
const config = {
  id: 'northline', name: 'Northline', partnerId: 'fieldwork', partnerName: 'Fieldwork',
  partnerUrl: 'https://fieldwork.example', currency: 'PLN', seedProducts: [{ id: 'lamp', ...input }],
};
function fixture(t, options = {}) {
  const DB = openDatabase(options.path || ':memory:');
  if (!options.existing) DB.exec(schema);
  t.after(() => DB.close());
  const env = { DB, ADMIN_TOKEN: token, ...options.env };
  const app = createApp(options.config || config, () => '<!doctype html><title>Catalog</title>', options.dependencies || {});
  const request = (path, method = 'GET', body, authorization = token, headers = {}) => {
    const requestHeaders = { ...headers };
    if (authorization) requestHeaders.Authorization = `Bearer ${authorization}`;
    if (body !== undefined && !requestHeaders['Content-Type']) requestHeaders['Content-Type'] = 'application/json';
    return app.fetch(new Request(`https://northline.example${path}`, {
      method, headers: requestHeaders, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    }), env, {});
  };
  return { DB, env, app, request };
}
async function envelope(response, status = 200) { assert.equal(response.status, status); return response.json(); }
function remotePayload(products = []) {
  return { apiVersion: '1', supplier: { id: 'fieldwork', name: 'Fieldwork' }, currency: 'PLN', products };
}
function remoteResponse(payload) { return Response.json(payload); }

test('CRUD persists local products and deletes them', async t => {
  const { request } = fixture(t);
  const createdResponse = await request('/api/products', 'POST', input);
  const created = await envelope(createdResponse, 201);
  assert.match(created.id, /^[\w-]+$/);
  assert.equal(created.priceCents, 15900);
  assert.equal(createdResponse.headers.get('location'), `/api/products/${created.id}`);
  assert.deepEqual(await envelope(await request(`/api/products/${created.id}`)), created);
  const listed = await envelope(await request('/api/products'));
  assert.deepEqual(listed.supplier, { id: 'northline', name: 'Northline' });
  assert.equal(listed.apiVersion, '1');
  assert.equal(listed.products.length, 1);
  const updated = await envelope(await request(`/api/products/${created.id}`, 'PUT', { ...input, stock: 3 }));
  assert.equal(updated.stock, 3);
  assert.equal(updated.createdAt, created.createdAt);
  assert.equal((await request(`/api/products/${created.id}`, 'DELETE')).status, 204);
  assert.equal((await request(`/api/products/${created.id}`)).status, 404);
  assert.equal((await envelope(await request('/api/products'))).products.length, 0);
});

test('writes require valid administrator token while reads remain public', async t => {
  const { request } = fixture(t);
  assert.equal((await request('/api/products', 'GET', undefined, null)).status, 200);
  for (const [path, method] of [['/api/products', 'POST'], ['/api/products/lamp', 'PUT'], ['/api/products/lamp', 'DELETE'], ['/api/admin/seed', 'POST'], ['/api/admin/verify', 'POST']]) {
    assert.equal((await request(path, method, undefined, null)).status, 401);
    assert.equal((await request(path, method, undefined, 'wrong-token')).status, 401);
  }
  assert.deepEqual(await envelope(await request('/api/admin/verify', 'POST')), { authorized: true });
});

test('editing fails closed if runtime administrator secret is not configured', async t => {
  const { request } = fixture(t, { env: { ADMIN_TOKEN: undefined } });
  const result = await envelope(await request('/api/products', 'POST', input), 503);
  assert.equal(result.error.code, 'ADMIN_NOT_CONFIGURED');
  assert.equal((await request('/api/products')).status, 200);
});

test('Sites owner identity requires both a user ID and the configured email', async t => {
  const { request } = fixture(t, { env: { ADMIN_EMAIL: 'owner@example.test' } });
  const allowed = {
    'oai-authenticated-user-id': 'sites-user-123',
    'oai-authenticated-user-email': 'OWNER@EXAMPLE.TEST',
  };
  const verified = await envelope(await request('/api/admin/verify', 'POST', undefined, null, allowed));
  assert.deepEqual(verified, { authorized: true });
  assert.equal((await request('/api/products', 'POST', input, null, allowed)).status, 201);
  for (const identity of [
    {},
    { 'oai-authenticated-user-email': 'owner@example.test' },
    { 'oai-authenticated-user-id': 'sites-user-123' },
    { 'oai-authenticated-user-id': ' ', 'oai-authenticated-user-email': 'owner@example.test' },
    { 'oai-authenticated-user-id': 'other-user', 'oai-authenticated-user-email': 'other@example.test' },
  ]) {
    assert.equal((await request('/api/admin/verify', 'POST', undefined, null, identity)).status, 401);
  }
  assert.equal((await request('/api/admin/verify', 'POST', undefined, token, {
    'oai-authenticated-user-id': 'other-user', 'oai-authenticated-user-email': 'other@example.test',
  })).status, 200);
});

test('configured Sites owner can edit with identity even when bearer access is disabled', async t => {
  const { request } = fixture(t, { env: { ADMIN_EMAIL: 'owner@example.test', ADMIN_TOKEN: undefined } });
  const identity = { 'oai-authenticated-user-id': 'sites-user-123', 'oai-authenticated-user-email': 'owner@example.test' };
  assert.deepEqual(await envelope(await request('/api/admin/verify', 'POST', undefined, null, identity)), { authorized: true });
  assert.equal((await request('/api/admin/verify', 'POST', undefined, null)).status, 503);
});

test('Sites identity grants no privileges without a server-side email allowlist', async t => {
  const { request } = fixture(t);
  const identity = { 'oai-authenticated-user-id': 'sites-user-123', 'oai-authenticated-user-email': 'owner@example.test' };
  assert.equal((await request('/api/admin/verify', 'POST', undefined, null, identity)).status, 401);
});

test('validation rejects invalid money, stock, names and JSON types', async t => {
  const { request } = fixture(t);
  for (const bad of [null, [], { ...input, name: '' }, { ...input, priceCents: 1.5 }, { ...input, stock: -1 }, { ...input, category: 'a'.repeat(51) }, { ...input, description: 5 }]) {
    const body = await envelope(await request('/api/products', 'POST', JSON.stringify(bad)), 422);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal((await envelope(await request('/api/products'))).products.length, 0);
});

test('input is trimmed and SQL parameters preserve hostile-looking strings as data', async t => {
  const { request } = fixture(t);
  const value = { ...input, name: "Robert'); DROP TABLE products;--", description: ' padded ' };
  const created = await envelope(await request('/api/products', 'POST', value), 201);
  assert.equal(created.name, value.name);
  assert.equal(created.description, 'padded');
  assert.equal((await request('/api/health')).status, 200);
});

test('body bounds, malformed JSON and unsupported media type produce actionable errors', async t => {
  const { request } = fixture(t);
  assert.equal((await request('/api/products', 'POST', '{broken')).status, 400);
  assert.equal((await request('/api/products', 'POST', input, token, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await request('/api/products', 'POST', ' '.repeat(16385))).status, 413);
  assert.equal((await request('/api/products', 'POST', '{}', token, { 'Content-Length': '16385' })).status, 413);
});

test('missing resources and unsupported methods are distinguished', async t => {
  const { request } = fixture(t);
  assert.equal((await request('/api/products/missing')).status, 404);
  assert.equal((await request('/api/products/missing', 'PUT', input)).status, 404);
  assert.equal((await request('/api/products/missing', 'DELETE')).status, 404);
  assert.equal((await request('/api/products', 'PATCH')).status, 405);
  assert.equal((await request('/api/products/lamp', 'PATCH')).status, 405);
  assert.equal((await request('/api/unknown')).status, 404);
  assert.equal((await request('/api/products/%')).status, 400);
});

test('demo seed is idempotent and preserves administrator edits', async t => {
  const { request } = fixture(t);
  assert.deepEqual(await envelope(await request('/api/admin/seed', 'POST')), { seeded: true, count: 1 });
  await request('/api/products/lamp', 'PUT', { ...input, stock: 99 });
  await request('/api/admin/seed', 'POST');
  const products = (await envelope(await request('/api/products'))).products;
  assert.equal(products.length, 1);
  assert.equal(products[0].stock, 99);
});

test('local database survives closing and reopening the application', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cross-api-'));
  const path = join(directory, 'products.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const firstDB = openDatabase(path);
  firstDB.exec(schema);
  const firstApp = createApp(config, () => '');
  const response = await firstApp.fetch(new Request('https://northline.example/api/products', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }), { DB: firstDB, ADMIN_TOKEN: token });
  const product = await response.json();
  firstDB.close();
  const { request } = fixture(t, { path, existing: true });
  assert.equal((await envelope(await request(`/api/products/${product.id}`))).name, input.name);
});

test('successful supplier response is validated and never requested from the browser', async t => {
  const now = new Date().toISOString();
  const remoteProduct = { id: 'remote-lamp', ...input, createdAt: now, updatedAt: now };
  let called;
  const { request } = fixture(t, { dependencies: { fetch: async (url, options) => {
    called = { url, options };
    return remoteResponse(remotePayload([remoteProduct]));
  } } });
  const body = await envelope(await request('/api/external-products'));
  assert.equal(body.status, 'available');
  assert.deepEqual(body.products, [remoteProduct]);
  assert.equal(body.error, null);
  assert.equal(called.url, 'https://fieldwork.example/api/products');
  assert.equal(called.options.redirect, 'error');
  assert.equal(called.options.headers.Authorization, undefined);
});

test('partner URL is deployment configuration and cannot be changed through query input', async t => {
  let called;
  const { request } = fixture(t, { env: { PARTNER_URL: 'http://localhost:3002' }, dependencies: { fetch: async url => {
    called = url; return remoteResponse(remotePayload());
  } } });
  await request('/api/external-products?url=http://attacker.example');
  assert.equal(called, 'http://localhost:3002/api/products');
});

test('network failure and bad supplier schemas gracefully degrade without breaking local CRUD', async t => {
  const invalidSuppliers = [
    async () => { throw new Error('Connection refused'); },
    async () => new Response('Unavailable', { status: 503 }),
    async () => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }),
    async () => remoteResponse({ ...remotePayload(), supplier: { id: 'northline', name: 'Wrong source' } }),
    async () => remoteResponse({ ...remotePayload(), currency: 'EUR' }),
    async () => remoteResponse(remotePayload([{ id: 'broken', ...input }])),
    async () => new Response('{broken', { headers: { 'Content-Type': 'application/json' } }),
  ];
  for (const fetch of invalidSuppliers) {
    const { request } = fixture(t, { dependencies: { fetch } });
    const body = await envelope(await request('/api/external-products'));
    assert.equal(body.status, 'unavailable');
    assert.deepEqual(body.products, []);
    assert.match(body.error, /local catalog remains available/);
    assert.equal((await request('/api/products', 'POST', input)).status, 201);
  }
});

test('supplier timeout is bounded even when a transport never resolves', async t => {
  const { request } = fixture(t, { dependencies: { timeoutMs: 20, fetch: () => new Promise(() => {}) } });
  const start = Date.now();
  const body = await envelope(await request('/api/external-products'));
  assert.equal(body.status, 'unavailable');
  assert.ok(Date.now() - start < 1000);
});

test('two independent applications integrate in both directions without database sharing or recursion', async t => {
  const a = fixture(t);
  const b = fixture(t, { config: { ...config, id: 'fieldwork', name: 'Fieldwork', partnerId: 'northline', partnerName: 'Northline', partnerUrl: 'https://northline.example' } });
  await a.request('/api/products', 'POST', { ...input, name: 'Northline item' });
  await b.request('/api/products', 'POST', { ...input, name: 'Fieldwork item' });
  const aApp = createApp(config, () => '', { fetch: (url, options) => b.app.fetch(new Request(url, options), b.env) });
  const bConfig = { ...config, id: 'fieldwork', name: 'Fieldwork', partnerId: 'northline', partnerName: 'Northline', partnerUrl: 'https://northline.example' };
  const bApp = createApp(bConfig, () => '', { fetch: (url, options) => a.app.fetch(new Request(url, options), a.env) });
  const aExternal = await envelope(await aApp.fetch(new Request('https://northline.example/api/external-products'), a.env));
  const bExternal = await envelope(await bApp.fetch(new Request('https://fieldwork.example/api/external-products'), b.env));
  assert.equal(aExternal.products[0].name, 'Fieldwork item');
  assert.equal(bExternal.products[0].name, 'Northline item');
  assert.equal((await envelope(await a.request('/api/products'))).products[0].name, 'Northline item');
  assert.equal((await envelope(await b.request('/api/products'))).products[0].name, 'Fieldwork item');
});

test('health checks real database readiness and never exposes internal errors', async t => {
  const { request, env } = fixture(t);
  assert.equal((await envelope(await request('/api/health'))).database, 'ready');
  env.DB = { prepare() { throw new Error('SECRET CONNECTION STRING'); } };
  const result = await envelope(await request('/api/health'), 503);
  assert.equal(result.database, 'unavailable');
  assert.ok(!JSON.stringify(result).includes('SECRET'));
});

test('HTML, HEAD and machine-readable API documentation are available', async t => {
  const { request } = fixture(t);
  const html = await request('/');
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /Catalog/);
  assert.equal(await (await request('/', 'HEAD')).text(), '');
  const spec = await envelope(await request('/api/openapi.json'));
  assert.equal(spec.openapi, '3.0.3');
  assert.ok(spec.paths['/api/products']);
});
