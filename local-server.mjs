import { createServer } from 'node:http';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './sqlite-adapter.mjs';
import worker from './index.js';

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3001);
const databasePath = resolve(root, process.env.DATABASE_PATH || '.data/products.sqlite');
mkdirSync(dirname(databasePath), { recursive: true });
const DB = openDatabase(databasePath);
// Local migrations run at startup, separately from application request handling.
DB.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY NOT NULL)');
for (const name of readdirSync(root).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
  if (!(await DB.prepare('SELECT name FROM _local_migrations WHERE name = ?').bind(name).first())) {
    DB.exec('BEGIN');
    try {
      DB.exec(readFileSync(resolve(root, name), 'utf8'));
      await DB.prepare('INSERT INTO _local_migrations (name) VALUES (?)').bind(name).run();
      DB.exec('COMMIT');
    } catch (error) { DB.exec('ROLLBACK'); throw error; }
  }
}
const env = {
  DB,
  ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'local-development-token',
  ...(process.env.PARTNER_URL ? { PARTNER_URL: process.env.PARTNER_URL } : {}),
};
const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > 16384) {
        response.writeHead(413, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'BODY_TOO_LARGE', message: 'Body must not exceed 16384 bytes.' } }));
        return;
      }
      chunks.push(chunk);
    }
    const url = `http://localhost:${port}${request.url}`;
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const incoming = new Request(url, { method: request.method, headers: request.headers, ...(body ? { body } : {}) });
    const result = await worker.fetch(incoming, env, { waitUntil: promise => promise.catch(() => {}) });
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Local server error.' } }));
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Local: http://localhost:${port}`));
function shutdown() { server.close(() => { DB.close(); process.exit(0); }); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
