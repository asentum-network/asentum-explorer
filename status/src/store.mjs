// asentum-status · History. One SQLite file, three tables:
//   samples    every check, every minute, kept SAMPLE_DAYS days (charts, 24 h bars)
//   daily      seconds ok / degraded / down per component per UTC day, kept
//              forever (the 90-day bars and uptime %)
//   incidents  opened when a component is not ok for OPEN_AFTER checks in a
//              row, closed after CLOSE_AFTER ok checks; a note can be added
//              by hand later (the health bot, phase 3)
//
// milkie · 2026

import Database from 'better-sqlite3';

export const OPEN_AFTER = 3;
export const CLOSE_AFTER = 3;
const SAMPLE_DAYS = 14;
const RANK = { ok: 0, degraded: 1, down: 2 };

export function openStore(path) {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS samples (
      ts INTEGER NOT NULL,
      component TEXT NOT NULL,
      state TEXT NOT NULL,
      value REAL,
      detail TEXT,
      PRIMARY KEY (component, ts)
    );
    CREATE INDEX IF NOT EXISTS idx_samples_ts ON samples(ts);
    CREATE TABLE IF NOT EXISTS daily (
      day TEXT NOT NULL,
      component TEXT NOT NULL,
      ok_s INTEGER NOT NULL DEFAULT 0,
      degraded_s INTEGER NOT NULL DEFAULT 0,
      down_s INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (component, day)
    );
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      component TEXT NOT NULL,
      started INTEGER NOT NULL,
      ended INTEGER,
      worst TEXT NOT NULL,
      detail TEXT,
      note TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_incidents_started ON incidents(started DESC);
    CREATE TABLE IF NOT EXISTS streaks (
      component TEXT PRIMARY KEY,
      bad INTEGER NOT NULL DEFAULT 0,
      good INTEGER NOT NULL DEFAULT 0,
      last_ts INTEGER
    );
  `);
  return db;
}

const day = (ts) => new Date(ts).toISOString().slice(0, 10);

/**
 * Record one round of checks taken at `ts`. The time since the previous
 * round (capped at 5 min, so a stopped collector does not count as uptime or
 * downtime) is credited to each component's state for that day.
 */
export function record(db, ts, results) {
  const putSample = db.prepare('INSERT OR REPLACE INTO samples(ts, component, state, value, detail) VALUES (?, ?, ?, ?, ?)');
  const getStreak = db.prepare('SELECT bad, good, last_ts FROM streaks WHERE component = ?');
  const putStreak = db.prepare('INSERT OR REPLACE INTO streaks(component, bad, good, last_ts) VALUES (?, ?, ?, ?)');
  const credit = db.prepare(`INSERT INTO daily(day, component, ok_s, degraded_s, down_s) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(component, day) DO UPDATE SET ok_s = ok_s + excluded.ok_s,
      degraded_s = degraded_s + excluded.degraded_s, down_s = down_s + excluded.down_s`);
  const openInc = db.prepare('SELECT id, worst FROM incidents WHERE component = ? AND ended IS NULL');
  const newInc = db.prepare('INSERT INTO incidents(component, started, worst, detail) VALUES (?, ?, ?, ?)');
  const worsen = db.prepare('UPDATE incidents SET worst = ?, detail = ? WHERE id = ?');
  const close = db.prepare('UPDATE incidents SET ended = ? WHERE id = ?');

  db.transaction(() => {
    for (const [component, r] of Object.entries(results)) {
      const state = RANK[r.state] != null ? r.state : 'down';
      putSample.run(ts, component, state, r.value ?? null, r.detail ?? null);
      const s = getStreak.get(component) || { bad: 0, good: 0, last_ts: null };
      if (s.last_ts != null && ts > s.last_ts) {
        const secs = Math.min(300, Math.round((ts - s.last_ts) / 1000));
        credit.run(day(ts), component, state === 'ok' ? secs : 0, state === 'degraded' ? secs : 0, state === 'down' ? secs : 0);
      }
      const bad = state === 'ok' ? 0 : s.bad + 1;
      const good = state === 'ok' ? s.good + 1 : 0;
      putStreak.run(component, bad, good, ts);
      const inc = openInc.get(component);
      if (!inc && bad >= OPEN_AFTER) newInc.run(component, ts - (OPEN_AFTER - 1) * 60_000, state, r.detail ?? null);
      else if (inc && state !== 'ok' && RANK[state] > RANK[inc.worst]) worsen.run(state, r.detail ?? null, inc.id);
      else if (inc && good >= CLOSE_AFTER) close.run(ts - (CLOSE_AFTER - 1) * 60_000, inc.id);
    }
    db.prepare('DELETE FROM samples WHERE ts < ?').run(ts - SAMPLE_DAYS * 86400_000);
  })();
}

/** Current state of every component plus 24 h and 90 day uptime. */
export function summary(db, components, now = Date.now()) {
  const latest = db.prepare('SELECT ts, state, value, detail FROM samples WHERE component = ? ORDER BY ts DESC LIMIT 1');
  const since = day(now - 89 * 86400_000);
  const d90 = db.prepare('SELECT SUM(ok_s) ok, SUM(degraded_s) deg, SUM(down_s) dn FROM daily WHERE component = ? AND day >= ?');
  const h24 = db.prepare(`SELECT SUM(state = 'ok') ok, COUNT(*) n FROM samples WHERE component = ? AND ts >= ?`);
  const list = components.map((c) => {
    const l = latest.get(c.id);
    const u = d90.get(c.id, since);
    const t = (u.ok || 0) + (u.deg || 0) + (u.dn || 0);
    const r = h24.get(c.id, now - 86400_000);
    return {
      ...c,
      state: l?.state ?? 'unknown',
      value: l?.value ?? null,
      detail: l?.detail ?? null,
      checkedAt: l?.ts ?? null,
      // degraded counts as up for uptime, like most status pages
      uptime90: t ? ((u.ok || 0) + (u.deg || 0)) / t : null,
      uptime24: r.n ? r.ok / r.n : null,
    };
  });
  const worst = list.reduce((w, c) => (RANK[c.state] ?? -1) > (RANK[w] ?? -1) ? c.state : w, 'ok');
  return { overall: worst, checkedAt: Math.max(0, ...list.map((c) => c.checkedAt || 0)) || null, components: list };
}

/** Daily bars for one component: [{ day, ok_s, degraded_s, down_s }], oldest first, gaps filled. */
export function dailyBars(db, component, days = 90, now = Date.now()) {
  const rows = db.prepare('SELECT day, ok_s, degraded_s, down_s FROM daily WHERE component = ? AND day >= ?')
    .all(component, day(now - (days - 1) * 86400_000));
  const by = new Map(rows.map((r) => [r.day, r]));
  return Array.from({ length: days }, (_, i) => {
    const d = day(now - (days - 1 - i) * 86400_000);
    return by.get(d) || { day: d, ok_s: 0, degraded_s: 0, down_s: 0 };
  });
}

/** Hourly bars from the samples: worst state per hour, oldest first. */
export function hourlyBars(db, component, hours = 48, now = Date.now()) {
  const from = now - hours * 3600_000;
  const rows = db.prepare('SELECT ts, state, value FROM samples WHERE component = ? AND ts >= ? ORDER BY ts').all(component, from);
  const out = Array.from({ length: hours }, (_, i) => ({ hour: new Date(from + i * 3600_000).toISOString().slice(0, 13), state: null, checks: 0, bad: 0 }));
  for (const r of rows) {
    const b = out[Math.min(hours - 1, Math.floor((r.ts - from) / 3600_000))];
    b.checks++;
    if (r.state !== 'ok') b.bad++;
    if (b.state == null || RANK[r.state] > RANK[b.state]) b.state = r.state;
  }
  return out;
}

/** Recent samples of one component, for a chart: [{ ts, state, value }]. */
export function samplesOf(db, component, hours = 24, now = Date.now()) {
  return db.prepare('SELECT ts, state, value FROM samples WHERE component = ? AND ts >= ? ORDER BY ts').all(component, now - hours * 3600_000);
}

export function incidents(db, { limit = 20, component = null } = {}) {
  return component
    ? db.prepare('SELECT * FROM incidents WHERE component = ? ORDER BY started DESC LIMIT ?').all(component, limit)
    : db.prepare('SELECT * FROM incidents ORDER BY started DESC LIMIT ?').all(limit);
}
