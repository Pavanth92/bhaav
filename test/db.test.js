import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, seed, dealerFromRow, partFromRow } from '../src/db.js';
import { DEALERS, PARTS } from '../src/seed-data.js';

const fresh = () => openDb(':memory:');

test('creates all tables with the expected columns', () => {
  const db = fresh();
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.deepEqual(cols('dealers'), ['id', 'name', 'phone', 'area', 'language', 'specialties']);
  assert.deepEqual(cols('requests'), ['id', 'raw_text', 'part_no', 'brand', 'qty', 'needed_by', 'area', 'created_at']);
  assert.deepEqual(cols('calls'), ['id', 'request_id', 'dealer_id', 'status', 'transcript', 'started_at', 'ended_at', 'mode', 'provider_call_id', 'purpose', 'attempt']);
  assert.deepEqual(cols('quotes'), ['id', 'call_id', 'in_stock', 'qty', 'unit_price', 'gst_included', 'eta_hours', 'brand', 'spec_match', 'conditions', 'confidence', 'needs_verify', 'evidence']);
  assert.deepEqual(cols('orders'), ['id', 'request_id', 'dealer_id', 'status', 'created_at']);
  assert.deepEqual(cols('parts'), ['id', 'part_no', 'category', 'description', 'common_brands']);
});

test('seeds 6 fictional Peenya dealers with non-routable phones', () => {
  const db = fresh();
  const dealers = db.prepare('SELECT * FROM dealers ORDER BY id').all().map(dealerFromRow);
  assert.equal(dealers.length, 6);
  dealers.forEach((d, i) => {
    assert.equal(d.phone, `+91 00000 0000${i + 1}`);
    assert.match(d.name, /\(Fictional\)$/);
    assert.match(d.area, /Peenya.*Bengaluru/);
    assert.ok(Array.isArray(d.specialties) && d.specialties.length > 0);
  });
});

test('seeds 30 parts across bearings, belts, seals and contactors', () => {
  const db = fresh();
  const parts = db.prepare('SELECT * FROM parts').all().map(partFromRow);
  assert.equal(parts.length, 30);
  const cats = new Set(parts.map((p) => p.category));
  assert.deepEqual([...cats].sort(), ['bearings', 'belts', 'contactors', 'seals']);
  assert.ok(parts.find((p) => p.part_no === '6205-2RS'), 'includes the demo example bearing');
  for (const p of parts) assert.ok(p.common_brands.length > 0, `${p.part_no} has brands`);
});

test('seed data has no duplicate phones or part numbers', () => {
  assert.equal(new Set(DEALERS.map((d) => d.phone)).size, DEALERS.length);
  assert.equal(new Set(PARTS.map((p) => p.part_no)).size, PARTS.length);
});

test('seeding twice does not duplicate rows', () => {
  const db = fresh();
  seed(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dealers').get().n, 6);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM parts').get().n, 30);
});

test('full request -> call -> quote -> order chain round-trips', () => {
  const db = fresh();
  const req = db
    .prepare('INSERT INTO requests (raw_text, part_no, brand, qty, needed_by, area) VALUES (?, ?, ?, ?, ?, ?)')
    .run('Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi', '6205-2RS', 'SKF', 2, '2026-11-29T18:00:00+05:30', 'Peenya');
  const call = db
    .prepare("INSERT INTO calls (request_id, dealer_id, status, mode) VALUES (?, 1, 'completed', 'simulated')")
    .run(req.lastInsertRowid);
  db.prepare(
    `INSERT INTO quotes (call_id, in_stock, qty, unit_price, gst_included, eta_hours, brand, spec_match, conditions, confidence, needs_verify)
     VALUES (?, 1, 2, 245.5, 0, 3, 'SKF', 1, 'cash on delivery', 0.92, 0)`
  ).run(call.lastInsertRowid);
  db.prepare('INSERT INTO orders (request_id, dealer_id) VALUES (?, 1)').run(req.lastInsertRowid);

  const row = db
    .prepare(
      `SELECT r.qty AS req_qty, q.unit_price, q.spec_match, c.mode, o.status, r.created_at
       FROM requests r JOIN calls c ON c.request_id = r.id
       JOIN quotes q ON q.call_id = c.id JOIN orders o ON o.request_id = r.id`
    )
    .get();
  assert.equal(row.req_qty, 2);
  assert.equal(row.unit_price, 245.5);
  assert.equal(row.spec_match, 1);
  assert.equal(row.mode, 'simulated');
  assert.equal(row.status, 'pending');
  assert.match(row.created_at, /^\d{4}-\d{2}-\d{2}T/);
});

test('rejects invalid enum and range values', () => {
  const db = fresh();
  const reqId = db.prepare("INSERT INTO requests (raw_text) VALUES ('x')").run().lastInsertRowid;
  assert.throws(() => db.prepare("INSERT INTO calls (request_id, dealer_id, mode) VALUES (?, 1, 'fake')").run(reqId), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO calls (request_id, dealer_id, status, mode) VALUES (?, 1, 'bogus', 'live')").run(reqId), /CHECK/);
  const callId = db.prepare("INSERT INTO calls (request_id, dealer_id, mode) VALUES (?, 1, 'live')").run(reqId).lastInsertRowid;
  assert.throws(() => db.prepare('INSERT INTO quotes (call_id, confidence) VALUES (?, 1.5)').run(callId), /CHECK/);
  assert.throws(() => db.prepare('INSERT INTO quotes (call_id, in_stock) VALUES (?, 2)').run(callId), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO requests (raw_text, qty) VALUES ('x', 0)").run(), /CHECK/);
});

test('enforces foreign keys', () => {
  const db = fresh();
  assert.throws(() => db.prepare("INSERT INTO calls (request_id, dealer_id, mode) VALUES (999, 1, 'simulated')").run(), /FOREIGN KEY/);
  assert.throws(() => db.prepare('INSERT INTO orders (request_id, dealer_id) VALUES (999, 999)').run(), /FOREIGN KEY/);
});

test('persists to a file and reopens without reseeding duplicates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bhaav-'));
  try {
    const path = join(dir, 'nested', 'bhaav.db');
    const a = openDb(path);
    a.prepare("INSERT INTO requests (raw_text) VALUES ('persist me')").run();
    a.close();
    const b = openDb(path);
    assert.equal(b.prepare('SELECT COUNT(*) AS n FROM dealers').get().n, 6);
    assert.equal(b.prepare('SELECT raw_text FROM requests').get().raw_text, 'persist me');
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
