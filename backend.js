const MAX_BODY_BYTES = 16 * 1024;
const MAX_REMOTE_BYTES = 512 * 1024;
const PRODUCT_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
};

class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    Object.assign(this, { status, code, fields });
  }
}

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

async function boundedJSON(request, limit = MAX_BODY_BYTES) {
  const declaredSize = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredSize) && declaredSize > limit) {
    throw new ApiError(413, 'BODY_TOO_LARGE', `JSON body must not exceed ${limit} bytes.`);
  }
  const reader = request.body?.getReader();
  let bytes = 0;
  const chunks = [];
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) {
          await reader.cancel();
          throw new ApiError(413, 'BODY_TOO_LARGE', `JSON body must not exceed ${limit} bytes.`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(body)); }
  catch { throw new ApiError(400, 'INVALID_JSON', 'Request body must contain valid JSON.'); }
}

function validateProduct(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Product must be a JSON object.');
  }
  const fields = {};
  const result = {};
  for (const [key, max, required] of [['name', 100, true], ['description', 500, false], ['category', 50, true]]) {
    if (typeof value[key] !== 'string') fields[key] = 'Must be a string.';
    else {
      result[key] = value[key].trim();
      if (result[key].length > max || (required && !result[key].length)) {
        fields[key] = required ? `Must contain 1–${max} characters.` : `Must contain at most ${max} characters.`;
      }
    }
  }
  for (const [key, max] of [['priceCents', 100000000], ['stock', 1000000]]) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0 || value[key] > max) {
      fields[key] = `Must be an integer between 0 and ${max}.`;
    } else result[key] = value[key];
  }
  if (Object.keys(fields).length) throw new ApiError(422, 'VALIDATION_ERROR', 'Please correct the product fields.', fields);
  return result;
}

function productFromRow(row) {
  return {
    id: row.id, name: row.name, description: row.description, category: row.category,
    priceCents: row.price_cents, stock: row.stock, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function requireAdmin(request, env) {
  // Sites dispatch supplies these identity headers after ChatGPT sign-in.
  // ADMIN_EMAIL is a server-side allowlist value and is never returned to clients.
  const allowedEmail = typeof env.ADMIN_EMAIL === 'string' ? env.ADMIN_EMAIL.trim().toLowerCase() : '';
  const userId = request.headers.get('oai-authenticated-user-id')?.trim();
  const userEmail = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  if (allowedEmail && userId && userEmail === allowedEmail) return;
  if (typeof env.ADMIN_TOKEN !== 'string' || env.ADMIN_TOKEN.length < 12) {
    throw new ApiError(503, 'ADMIN_NOT_CONFIGURED', 'Catalog editing is not configured. Set ADMIN_TOKEN on the server.');
  }
  const supplied = request.headers.get('authorization');
  if (supplied !== `Bearer ${env.ADMIN_TOKEN}`) {
    throw new ApiError(401, 'UNAUTHORIZED', 'A valid administrator token is required.');
  }
}

function expectJSON(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use Content-Type: application/json.');
  }
}

function trustedPartner(config, env) {
  const raw = env.PARTNER_URL || config.partnerUrl;
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid partner configuration');
  return url.origin;
}

function validateExternal(payload, config) {
  const partnerId = config.partnerId || (config.id === 'northline' ? 'fieldwork' : 'northline');
  if (!payload || payload.apiVersion !== '1' || payload.currency !== (config.currency || 'PLN') ||
      payload.supplier?.id !== partnerId || typeof payload.supplier?.name !== 'string' ||
      !Array.isArray(payload.products) || payload.products.length > 500) throw new Error('Invalid supplier envelope');
  return payload.products.map(item => {
    if (typeof item?.id !== 'string' || !PRODUCT_ID.test(item.id) ||
        typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt)) ||
        typeof item.updatedAt !== 'string' || !Number.isFinite(Date.parse(item.updatedAt))) throw new Error('Invalid supplier product');
    const product = validateProduct(item);
    return { id: item.id, ...product, createdAt: item.createdAt, updatedAt: item.updatedAt };
  });
}

async function externalProducts(config, env, dependencies) {
  const checkedAt = new Date().toISOString();
  const partnerId = config.partnerId || (config.id === 'northline' ? 'fieldwork' : 'northline');
  let origin = config.partnerUrl || '';
  const supplier = { id: partnerId, name: config.partnerName, url: origin };
  const controller = new AbortController();
  const timeoutMs = Math.max(1, Math.min(3000, dependencies.timeoutMs || 2500));
  let timer;
  try {
    origin = trustedPartner(config, env);
    supplier.url = origin;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Supplier timeout')); }, timeoutMs);
    });
    const payload = await Promise.race([
      (async () => {
        const response = await dependencies.fetch(`${origin}/api/products`, {
          headers: { Accept: 'application/json' }, signal: controller.signal, redirect: 'error',
        });
        if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
          throw new Error('Supplier HTTP failure');
        }
        return boundedJSON(response, MAX_REMOTE_BYTES);
      })(),
      timeout,
    ]);
    const products = validateExternal(payload, config);
    return json({ status: 'available', supplier, currency: config.currency || 'PLN', products, error: null, checkedAt });
  } catch {
    return json({
      status: 'unavailable', supplier, currency: config.currency || 'PLN', products: [],
      error: 'The partner catalog is temporarily unavailable. Your local catalog remains available.', checkedAt,
    });
  } finally {
    clearTimeout(timer);
  }
}

function openapi(config) {
  const product = {
    type: 'object', required: ['name', 'description', 'category', 'priceCents', 'stock'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 100 }, description: { type: 'string', maxLength: 500 },
      category: { type: 'string', minLength: 1, maxLength: 50 }, priceCents: { type: 'integer', minimum: 0, maximum: 100000000 },
      stock: { type: 'integer', minimum: 0, maximum: 1000000 },
    },
  };
  const response = (description) => ({ description });
  const write = (summary) => ({ summary, security: [{ bearerAuth: [] }], requestBody: { required: true, content: { 'application/json': { schema: product } } }, responses: { 200: response('Product updated'), 201: response('Product created'), 401: response('Unauthorized'), 422: response('Invalid product') } });
  return {
    openapi: '3.0.3', info: { title: `${config.name} Product API`, version: '1.0.0' },
    paths: {
      '/api/health': { get: { summary: 'Check the local database', responses: { 200: response('Ready'), 503: response('Database unavailable') } } },
      '/api/products': { get: { summary: 'List this supplier’s own products only', responses: { 200: response('Product envelope') } }, post: write('Create a local product') },
      '/api/products/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: { summary: 'Read one local product', responses: { 200: response('Product'), 404: response('Not found') } },
        put: write('Replace an existing local product'),
        delete: { summary: 'Delete a local product', security: [{ bearerAuth: [] }], responses: { 204: response('Deleted'), 401: response('Unauthorized'), 404: response('Not found') } },
      },
      '/api/external-products': { get: { summary: 'Fetch partner products from this backend; failures return an unavailable envelope', responses: { 200: response('Available or unavailable external catalog envelope') } } },
      '/api/admin/verify': { post: { summary: 'Verify an administrator token', security: [{ bearerAuth: [] }], responses: { 200: response('Authorized'), 401: response('Unauthorized') } } },
      '/api/admin/seed': { post: { summary: 'Insert missing demo products without overwriting existing products', security: [{ bearerAuth: [] }], responses: { 200: response('Seeded'), 401: response('Unauthorized') } } },
    },
    components: { schemas: { ProductInput: product }, securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
  };
}

export function createApp(config, renderPage, dependencies = {}) {
  const deps = { fetch: globalThis.fetch.bind(globalThis), ...dependencies };
  return {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      const method = request.method;
      try {
        if (pathname === '/' && (method === 'GET' || method === 'HEAD')) {
          return new Response(method === 'HEAD' ? null : renderPage(config), {
            headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        if (pathname === '/favicon.ico') return new Response(null, { status: 204, headers: SECURITY_HEADERS });
        if (pathname === '/api/openapi.json' && method === 'GET') return json(openapi(config));
        if (pathname === '/api/external-products' && method === 'GET') return externalProducts(config, env, deps);
        if (pathname === '/api/health' && method === 'GET') {
          try {
            await env.DB.prepare('SELECT COUNT(*) AS count FROM products').first();
            return json({ status: 'ok', supplier: { id: config.id, name: config.name }, database: 'ready' });
          } catch { return json({ status: 'unavailable', supplier: { id: config.id, name: config.name }, database: 'unavailable' }, 503); }
        }
        if (pathname === '/api/admin/verify' && method === 'POST') {
          requireAdmin(request, env);
          return json({ authorized: true });
        }
        if (pathname === '/api/admin/seed' && method === 'POST') {
          requireAdmin(request, env);
          const now = new Date().toISOString();
          const statements = config.seedProducts.map(item => {
            const product = validateProduct(item);
            if (!PRODUCT_ID.test(item.id)) throw new Error('Invalid seed product ID');
            return env.DB.prepare('INSERT OR IGNORE INTO products (id, name, description, category, price_cents, stock, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
              .bind(item.id, product.name, product.description, product.category, product.priceCents, product.stock, now, now);
          });
          if (statements.length) await env.DB.batch(statements);
          return json({ seeded: true, count: config.seedProducts.length });
        }
        if (pathname === '/api/products' && method === 'GET') {
          const rows = await env.DB.prepare('SELECT * FROM products ORDER BY created_at DESC, id ASC').all();
          return json({ apiVersion: '1', supplier: { id: config.id, name: config.name }, currency: config.currency || 'PLN', products: rows.results.map(productFromRow) });
        }
        if (pathname === '/api/products' && method === 'POST') {
          requireAdmin(request, env);
          expectJSON(request);
          const value = validateProduct(await boundedJSON(request));
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          await env.DB.prepare('INSERT INTO products (id, name, description, category, price_cents, stock, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(id, value.name, value.description, value.category, value.priceCents, value.stock, now, now).run();
          return json({ id, ...value, createdAt: now, updatedAt: now }, 201, { Location: `/api/products/${id}` });
        }
        const match = pathname.match(/^\/api\/products\/([^/]+)$/);
        if (match) {
          const id = decodeURIComponent(match[1]);
          if (!PRODUCT_ID.test(id)) throw new ApiError(400, 'INVALID_ID', 'Invalid product ID.');
          if (!['GET', 'PUT', 'DELETE'].includes(method)) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Use GET, PUT, or DELETE for a product.');
          if (method !== 'GET') requireAdmin(request, env);
          if (method === 'GET') {
            const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
            if (!row) throw new ApiError(404, 'NOT_FOUND', 'Product not found.');
            return json(productFromRow(row));
          }
          if (method === 'PUT') {
            expectJSON(request);
            const value = validateProduct(await boundedJSON(request));
            const now = new Date().toISOString();
            const result = await env.DB.prepare('UPDATE products SET name = ?, description = ?, category = ?, price_cents = ?, stock = ?, updated_at = ? WHERE id = ?')
              .bind(value.name, value.description, value.category, value.priceCents, value.stock, now, id).run();
            if (!result.meta.changes) throw new ApiError(404, 'NOT_FOUND', 'Product not found.');
            return json(productFromRow(await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first()));
          }
          const result = await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
          if (!result.meta.changes) throw new ApiError(404, 'NOT_FOUND', 'Product not found.');
          return new Response(null, { status: 204, headers: SECURITY_HEADERS });
        }
        if (['/api/products', '/api/health', '/api/external-products', '/api/admin/verify', '/api/admin/seed', '/api/openapi.json'].includes(pathname)) {
          throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'This endpoint does not support this HTTP method.');
        }
        throw new ApiError(404, 'NOT_FOUND', 'Endpoint not found.');
      } catch (error) {
        if (error instanceof ApiError) {
          return json({ error: { code: error.code, message: error.message, ...(error.fields ? { fields: error.fields } : {}) } }, error.status);
        }
        if (error instanceof URIError) return json({ error: { code: 'INVALID_ID', message: 'Invalid product ID.' } }, 400);
        return json({ error: { code: 'INTERNAL_ERROR', message: 'The server could not complete this request.' } }, 500);
      }
    },
  };
}
