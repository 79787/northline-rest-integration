import { DatabaseSync } from 'node:sqlite';

// Small D1-compatible adapter used only by the local server and automated tests.
export function openDatabase(path = ':memory:') {
  const database = new DatabaseSync(path);
  database.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  function prepare(sql) {
    let values = [];
    return {
      bind(...bindings) { values = bindings; return this; },
      async first() { return database.prepare(sql).get(...values) || null; },
      async all() { return { results: database.prepare(sql).all(...values), success: true }; },
      async run() {
        const result = database.prepare(sql).run(...values);
        return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
      },
    };
  }
  return {
    prepare,
    async batch(statements) {
      database.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        database.exec('COMMIT');
        return results;
      } catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    exec: sql => database.exec(sql),
    close: () => database.close(),
  };
}
