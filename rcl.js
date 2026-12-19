// RCL: staff <-> RCL channel, RCL announcements, learner/parent inboxes to the RCL, file attachments.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

module.exports = ({ app, pool, id }) => {
  let p = null;
  const ready = () => p || (p = pool.query(`
    CREATE TABLE IF NOT EXISTS rise_rcl_msgs(
      id TEXT PRIMARY KEY, channel TEXT NOT NULL, thread_user TEXT,
      user_id TEXT NOT NULL REFERENCES rise_users(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '', file_name TEXT, file_data TEXT, at TIMESTAMPTZ DEFAULT NOW());
    CREATE INDEX IF NOT EXISTS rise_rcl_msgs_ch ON rise_rcl_msgs(channel, thread_user, at);`
  ).catch(e => { p = null; throw e; }));

  // Who is asking: kind = rcl | staff (admin, lecturer, tutor) | learner | parent. secret = the secret admin.
  async function who(req) {
    const r = await pool.query("SELECT id,name,role FROM rise_users WHERE id=$1 AND status='approved'", [String(req.headers['x-admin-id'] || '')]);
    const u = r.rows[0];
    if (!u) return null;
    const kind = u.role === 'rcl' ? 'rcl' : ['admin', 'lecturer', 'tutor'].includes(u.role) ? 'staff' : ['learner', 'parent'].includes(u.role) ? u.role : null;
    if (!kind) return null;
    let secret = false;
    if (u.role === 'admin') {
      const s = await pool.query("SELECT value FROM rise_settings WHERE key='secret_admin_used'");
      secret = !s.rowCount || s.rows[0].value === u.id;
    }
    return { ...u, kind, secret };
  }
  const route = fn => async (req, res) => {
    try {
      await ready();
      const me = await who(req);
      if (!me) return res.status(403).json({ error: 'Please log in again.' });
      await fn(req, res, me);
    } catch (e) {
      console.error('rcl:', e.message);
      res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  };
  const canRead = (me, ch) => ch === 'announce' || (ch === 'staff' && ['rcl', 'staff'].includes(me.kind));
  const canWrite = (me, ch) => ch === 'staff' ? ['rcl', 'staff'].includes(me.kind) : ch === 'announce' && me.kind === 'rcl';
  const seesAllInboxes = me => me.kind === 'rcl' || me.secret;
  const file = f => f && typeof f.name === 'string' && typeof f.data === 'string' && f.data.length > 20 && f.data.length < 2200000
    ? { name: f.name.slice(0, 200), data: f.data } : null;
  const list = (where, params) => pool.query(`
    SELECT * FROM (
      SELECT m.id,m.text,m.file_name AS "fileName",m.at,u.name,u.role,(m.user_id=$1) AS mine
      FROM rise_rcl_msgs m JOIN rise_users u ON u.id=m.user_id WHERE ${where} ORDER BY m.at DESC LIMIT 200) x
    ORDER BY at`, params);
  const add = async (ch, thread, me, body) => {
    const text = String(body.text || '').trim().slice(0, 2000), f = file(body.file);
    if (!text && !f) return false;
    await pool.query('INSERT INTO rise_rcl_msgs(id,channel,thread_user,user_id,text,file_name,file_data) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id(), ch, thread, me.id, text, f && f.name, f && f.data]);
    return true;
  };

  app.get('/api/rcl/me', route(async (req, res, me) => res.json({ kind: me.kind, secret: me.secret, name: me.name })));

  app.get('/api/rcl/feed', route(async (req, res, me) => {
    const ch = String(req.query.channel || '');
    if (!canRead(me, ch)) return res.status(403).json({ error: 'Not allowed.' });
    res.json({ messages: (await list('m.channel=$2', [me.id, ch])).rows, canWrite: canWrite(me, ch) });
  }));
  app.post('/api/rcl/feed', route(async (req, res, me) => {
    const ch = String(req.body.channel || '');
    if (!canWrite(me, ch)) return res.status(403).json({ error: 'Not allowed.' });
    if (!(await add(ch, null, me, req.body))) return res.status(400).json({ error: 'Write a message or attach a file.' });
    res.json({ ok: true });
  }));

  // Learners and parents have one inbox thread each (their own). The RCL and the secret admin can open any.
  app.get('/api/rcl/thread', route(async (req, res, me) => {
    const t = ['learner', 'parent'].includes(me.kind) ? me.id : seesAllInboxes(me) ? String(req.query.user || '') : '';
    if (!t) return res.status(403).json({ error: 'Not allowed.' });
    res.json({ messages: (await list("m.channel='inbox' AND m.thread_user=$2", [me.id, t])).rows });
  }));
  app.post('/api/rcl/thread', route(async (req, res, me) => {
    let t = me.id;
    if (me.kind === 'rcl') {
      t = String(req.body.user || '');
      const o = await pool.query("SELECT 1 FROM rise_users WHERE id=$1 AND role IN ('learner','parent') AND status='approved'", [t]);
      if (!o.rowCount) return res.status(404).json({ error: 'Person not found.' });
    } else if (!['learner', 'parent'].includes(me.kind)) return res.status(403).json({ error: 'Not allowed.' });
    if (!(await add('inbox', t, me, req.body))) return res.status(400).json({ error: 'Write a message or attach a file.' });
    res.json({ ok: true });
  }));
  app.get('/api/rcl/threads', route(async (req, res, me) => {
    if (!seesAllInboxes(me)) return res.status(403).json({ error: 'Not allowed.' });
    const r = await pool.query(`SELECT m.thread_user AS id,u.name,u.role,COUNT(*)::int AS n,MAX(m.at) AS last
      FROM rise_rcl_msgs m JOIN rise_users u ON u.id=m.thread_user WHERE m.channel='inbox'
      GROUP BY m.thread_user,u.name,u.role ORDER BY last DESC LIMIT 200`);
    res.json({ threads: r.rows });
  }));
  // The RCL looks up a learner or parent to write to
  app.get('/api/rcl/people', route(async (req, res, me) => {
    const q = String(req.query.q || '').trim();
    if (me.kind !== 'rcl' || q.length < 2) return res.json({ people: [] });
    const r = await pool.query(`SELECT u.id,u.name,u.role,COALESCE(u.student_number,l.student_number) AS sn
      FROM rise_users u LEFT JOIN rise_users l ON l.id=u.learner_id
      WHERE u.role IN ('learner','parent') AND u.status='approved'
        AND (u.name ILIKE $1 OR COALESCE(u.student_number,l.student_number) LIKE $1) ORDER BY u.name LIMIT 20`, ['%' + q.replace(/[%_]/g, '') + '%']);
    res.json({ people: r.rows });
  }));

  app.get('/api/rcl/file/:id', route(async (req, res, me) => {
    const r = await pool.query('SELECT channel,thread_user,file_name,file_data FROM rise_rcl_msgs WHERE id=$1', [req.params.id]);
    const m = r.rows[0];
    const ok = m && m.file_data && (m.channel === 'inbox' ? (m.thread_user === me.id || seesAllInboxes(me)) : canRead(me, m.channel));
    if (!ok) return res.status(404).json({ error: 'File not found.' });
    res.json({ name: m.file_name, data: m.file_data });
  }));
  app.delete('/api/rcl/messages/:id', route(async (req, res, me) => {
    if (!me.secret) return res.status(403).json({ error: 'Only the secret admin can delete messages.' });
    await pool.query('DELETE FROM rise_rcl_msgs WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  }));

  // RCL registration, like lecturers: an access code (RCL_CODE in Render > Environment), approved at once.
  const tries = new Map();
  app.post('/api/auth/register', async (req, res, next) => {
    if (!req.body || req.body.role !== 'rcl') return next();
    try {
      await ready();
      const t = tries.get(req.ip);
      if (t && Date.now() - t.t < 3600000 && t.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
      const name = String(req.body.name || '').trim().slice(0, 120), email = String(req.body.email || '').trim().toLowerCase();
      const pass = String(req.body.password || ''), a = Buffer.from(String(req.body.code || '')), b = Buffer.from(process.env.RCL_CODE || '');
      if (!process.env.RCL_CODE) return res.status(403).json({ error: 'RCL registration is not set up yet.' });
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || pass.length < 6)
        return res.status(400).json({ error: 'Name, email and password (6+ characters) are required.' });
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        tries.set(req.ip, { n: t && Date.now() - t.t < 3600000 ? t.n + 1 : 1, t: t && Date.now() - t.t < 3600000 ? t.t : Date.now() });
        return res.status(403).json({ error: 'Invalid RCL registration code.' });
      }
      if ((await pool.query('SELECT 1 FROM rise_users WHERE email=$1', [email])).rowCount)
        return res.status(409).json({ error: 'Email already registered.' });
      await pool.query("INSERT INTO rise_users(id,name,email,password_hash,role,status) VALUES($1,$2,$3,$4,'rcl','approved')",
        [id(), name, email, await bcrypt.hash(pass, 12)]);
      res.json({ ok: true, role: 'rcl', status: 'approved' });
    } catch (e) {
      console.error('rcl register:', e.message);
      res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  });
};
