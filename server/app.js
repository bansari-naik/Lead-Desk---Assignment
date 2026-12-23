import express from 'express';
import { createMailer } from './lib/mailer.js';
import { leadScope } from './lib/access.js';
import { runDigest } from './lib/digest.js';
import { istDayWindow } from './lib/ist.js';

const TEAMS = ['sales', 'accounts'];

export function createApp({ db, mailer = createMailer(db), clock = () => new Date() } = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get('x-user-id'));
    if (!id) return null;
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  }

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.get('/api/users', (req, res) => {
    res.json(db.prepare('SELECT id, name, role, team FROM users ORDER BY id').all());
  });

  // Public enquiry form.
  app.post('/api/leads', (req, res) => {
    const { name, email, phone, message, team, submission_id } = req.body ?? {};
    if (!name?.trim() || !email?.includes('@') || !message?.trim()) {
      return res.status(400).json({ error: 'Name, a valid email and a message are required' });
    }
    const leadTeam = TEAMS.includes(team) ? team : 'sales';
    const submissionId = typeof submission_id === 'string' && submission_id.trim() ? submission_id : null;

    db.exec('BEGIN IMMEDIATE');
    let id;
    let created;
    try {
      const lead = db.prepare(
        `INSERT INTO leads (name, email, phone, message, team, submission_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(submission_id) DO NOTHING RETURNING id`,
      ).get(name.trim(), email.trim(), phone ?? null, message.trim(), leadTeam, submissionId, clock().toISOString());
      created = Boolean(lead);
      if (created) {
        id = lead.id;
        mailer.enqueue({
          to: email.trim(),
          subject: 'Thanks for your enquiry',
          body: `Hi ${name.trim()}, thanks for getting in touch. Our ${leadTeam} team will reply shortly.`,
        });
      } else {
        id = db.prepare('SELECT id FROM leads WHERE submission_id = ?').get(submissionId).id;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    res.status(created ? 201 : 200).json({ id });
  });

  app.get('/api/stats', (req, res) => {
    const { start, end } = istDayWindow(clock());
    const { leadsToday } = db.prepare(
      'SELECT COUNT(*) AS leadsToday FROM leads WHERE created_at >= ? AND created_at < ?',
    ).get(start.toISOString(), end.toISOString());
    res.json({ leadsToday });
  });

  app.get('/api/leads', requireUser, (req, res) => {
    const scope = leadScope(req.user);
    const leads = db
      .prepare(
        `SELECT leads.*, users.name AS owner_name,
                (SELECT COUNT(*) FROM notes WHERE notes.lead_id = leads.id) AS notes_count
         FROM leads LEFT JOIN users ON users.id = leads.owner_id
         WHERE ${scope.where} ORDER BY leads.created_at DESC`,
      )
      .all(...scope.params);

    res.json(leads);
  });

  function requireLead(req, res, next) {
    const scope = leadScope(req.user);
    req.lead = db.prepare(`SELECT * FROM leads WHERE leads.id = ? AND (${scope.where})`)
      .get(Number(req.params.id), ...scope.params);
    if (!req.lead) return res.status(404).json({ error: 'Lead not found' });
    next();
  }

  app.get('/api/leads/:id', requireUser, requireLead, (req, res) => {
    const lead = req.lead;
    const notes = db
      .prepare(
        `SELECT notes.id, notes.content AS text, notes.created_at, users.name AS author
         FROM notes JOIN users ON users.id = notes.author_id
         WHERE notes.lead_id = ? ORDER BY notes.created_at`,
      )
      .all(lead.id);

    res.json({ ...lead, notes });
  });

  app.post('/api/leads/:id/notes', requireUser, requireLead, (req, res) => {
    const text = req.body?.text?.trim();
    if (!text) return res.status(400).json({ error: 'Note text is required' });
    const result = db
      .prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
      .run(req.lead.id, req.user.id, text, text);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  // Called by the scheduler every morning at 9:00 AM IST.
  app.post('/api/internal/digest', async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
