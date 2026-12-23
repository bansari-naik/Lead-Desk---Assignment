import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb } from '../server/db.js';
import { startTestServer, addUser } from './helpers.js';

const enquiry = { name: 'Test Person', email: 'test@mail.example', message: 'Hello' };

async function start(t, options) {
  const app = await startTestServer(options);
  t.after(app.close);
  return app;
}

function addLead(db, { team = 'sales', owner = null, created = '2026-12-22T18:00:00.000Z' } = {}) {
  return Number(db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(enquiry.name, enquiry.email, enquiry.message, team, owner, created).lastInsertRowid);
}

test('digest includes exactly yesterday in IST even on a host in another timezone', async (t) => {
  const previousTZ = process.env.TZ;
  process.env.TZ = 'Pacific/Honolulu';
  t.after(() => {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  });
  const { db, request } = await start(t, { clock: () => new Date('2026-12-23T03:30:00.000Z') });
  addLead(db, { created: '2026-12-21T18:29:59.999Z' });
  const first = addLead(db, { created: '2026-12-21T18:30:00.000Z' });
  const last = addLead(db, { created: '2026-12-22T18:29:59.999Z' });
  addLead(db, { created: '2026-12-22T18:30:00.000Z' });

  const { status, body } = await request('/api/internal/digest', { method: 'POST' });
  assert.equal(status, 200);
  assert.equal(body.date, '2026-12-22');
  assert.deepEqual(body.leads.map(({ id }) => id), [first, last]);
});

test('dashboard instances read the same persisted count and roll over at IST midnight', async (t) => {
  let now = new Date('2026-12-22T18:29:59.999Z');
  const clock = () => now;
  const first = await start(t, { clock });
  addLead(first.db, { created: '2026-12-21T18:29:59.999Z' });
  addLead(first.db, { created: '2026-12-21T18:30:00.000Z' });
  const second = await start(t, { clock, db: first.db });
  for (const app of [first, second]) {
    assert.deepEqual((await app.request('/api/stats')).body, { leadsToday: 1 });
  }
  now = new Date('2026-12-22T18:30:00.000Z');
  assert.deepEqual((await second.request('/api/stats')).body, { leadsToday: 0 });
});

test('lead list uses a fixed number of queries and keeps owner and note data', async (t) => {
  const db = openDb();
  migrate(db);
  t.after(() => db.close());
  let queries = 0;
  const appDb = {
    prepare(sql) {
      queries++;
      return db.prepare(sql);
    },
  };
  const { request } = await start(t, { db, appDb });
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  for (let i = 0; i < 300; i++) addLead(db);
  const owned = addLead(db, { owner: 1, created: '2026-12-22T18:01:00.000Z' });
  const insertNote = db.prepare("INSERT INTO notes (lead_id, author_id, body) VALUES (?, 1, 'Note')");
  insertNote.run(owned);
  insertNote.run(owned);

  const { status, body } = await request('/api/leads', { userId: 1 });
  assert.equal(status, 200);
  assert.equal(body.length, 301);
  assert.equal(body[0].id, owned);
  assert.equal(body[0].owner_name, 'User 1');
  assert.equal(body[0].notes_count, 2);
  assert.equal(body[1].owner_name, null);
  assert.equal(body[1].notes_count, 0);
  assert.equal(queries, 2);
});

test('lead scope applies to lists, direct reads and note writes', async (t) => {
  const { db, request } = await start(t);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });
  addUser(db, { id: 3, role: 'member', team: 'sales' });
  const assigned = addLead(db, { owner: 2 });
  const unassigned = addLead(db);
  const own = addLead(db, { owner: 3 });
  const accounts = addLead(db, { team: 'accounts' });

  for (const [userId, allowed, denied] of [
    [1, [assigned, unassigned, own, accounts], []],
    [2, [assigned, unassigned, own], [accounts]],
    [3, [unassigned, own], [assigned, accounts]],
  ]) {
    const list = await request('/api/leads', { userId });
    assert.deepEqual(list.body.map(({ id }) => id).sort((a, b) => a - b), allowed);
    for (const id of [...allowed, ...denied]) {
      const expected = allowed.includes(id);
      assert.equal((await request(`/api/leads/${id}`, { userId })).status, expected ? 200 : 404);
      assert.equal((await request(`/api/leads/${id}/notes`, {
        method: 'POST', userId, body: { text: 'Follow up' },
      })).status, expected ? 201 : 404);
    }
  }
});

test('upgrading through migration 003 restores old note text and preserves newer content', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-migrations-'));
  const db = openDb();
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  function copyMigration(name) {
    copyFileSync(new URL(`../server/migrations/${name}`, import.meta.url), join(dir, name));
  }
  copyMigration('001_init.sql');
  copyMigration('002_notes.sql');
  migrate(db, dir);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  const id = addLead(db);
  db.prepare("INSERT INTO notes (lead_id, author_id, body) VALUES (?, 1, 'Original note')").run(id);
  copyMigration('003_notes_content.sql');
  migrate(db, dir);
  assert.equal(db.prepare('SELECT content FROM notes WHERE id = 1').get().content, null);
  db.prepare("INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, 1, 'Old', 'Formatted')").run(id);
  migrate(db);
  assert.equal(db.prepare('SELECT content FROM notes WHERE id = 1').get().content, 'Original note');
  const { request } = await start(t, { db });
  const { body } = await request(`/api/leads/${id}`, { userId: 1 });
  assert.deepEqual(body.notes.map(({ text }) => text).sort(), ['Formatted', 'Original note']);
});

test('concurrent form submissions and a later retry share one lead and thank-you', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-submissions-'));
  const path = join(dir, 'leads.db');
  const firstDb = openDb(path);
  const secondDb = openDb(path);
  t.after(() => {
    secondDb.close();
    firstDb.close();
    rmSync(dir, { recursive: true });
  });
  migrate(firstDb);
  const first = await start(t, { db: firstDb });
  const second = await start(t, { db: secondDb });
  const post = (app, submissionId) => app.request('/api/leads', {
    method: 'POST', body: { ...enquiry, submission_id: submissionId },
  });
  const [left, right] = await Promise.all([post(first, 'attempt-1'), post(second, 'attempt-1')]);
  assert.deepEqual([left.status, right.status].sort(), [200, 201]);
  assert.equal(right.body.id, left.body.id);
  assert.deepEqual(await post(second, 'attempt-1'), { status: 200, body: left.body });
  const next = await post(first, 'attempt-2');
  assert.equal(next.status, 201);
  assert.notEqual(next.body.id, left.body.id);
  for (const table of ['leads', 'outbox']) {
    assert.equal(first.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 2);
  }
});
