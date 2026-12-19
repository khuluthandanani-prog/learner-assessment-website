// RCL (school based): staff <-> RCL channel, RCL announcements, learner/parent inboxes, file attachments.
// An RCL member only deals with the people of the school they registered for.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

module.exports = ({ app, pool, id }) => {
  let p = null;
  const ready = () => p || (p = pool.query(`
    ALTER TABLE rise_users ADD COLUMN IF NOT EXISTS is_rcl BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS rise_rcl_msgs(
      id TEXT PRIMARY KEY, channel TEXT NOT NULL, thread_user TEXT,
      user_id TEXT NOT NULL REFERENCES rise_users(id) ON DELETE CASCADE,
      text TEXT NOT NULL DEFAULT '', file_name TEXT, file_data TEXT, at TIMESTAMPTZ DEFAULT NOW());
    ALTER TABLE rise_rcl_msgs ADD COLUMN IF NOT EXISTS school TEXT;
    CREATE INDEX IF NOT EXISTS rise_rcl_msgs_ch ON rise_rcl_msgs(channel, thread_user, at);`
  ).catch(e => { p = null; throw e; }));

  const lc = s => String(s || '').trim().toLowerCase();

  // Who is asking: kind = rcl | staff (admin, lecturer, tutor) | learner | parent.
  // school = the learner's school (a parent has the school of the child). schools = the schools a tutor teaches at.
  // secret = the secret admin.
  async function who(req) {
    const r = await pool.query(
      `SELECT u.id,u.name,u.role,u.is_rcl,u.teaching,COALESCE(l.school,u.school) AS school
       FROM rise_users u LEFT JOIN rise_users l ON l.id=u.learner_id
       WHERE u.id=$1 AND u.status='approved'`, [String(req.headers['x-admin-id'] || '')]);
    const u = r.rows[0];
    if (!u) return null;
    const kind = u.role === 'rcl' || (u.role === 'learner' && u.is_rcl) ? 'rcl'
      : ['admin', 'lecturer', 'tutor'].includes(u.role) ? 'staff'
      : ['learner', 'parent'].includes(u.role) ? u.role : null;
    if (!kind) return null;
    let secret = false;
    if (u.role === 'admin') {
      const s = await pool.query("SELECT value FROM rise_settings WHERE key='secret_admin_used'");
      secret = !s.rowCount || s.rows[0].value === u.id;
    }
    const schools = u.role === 'tutor' && Array.isArray(u.teaching)
      ? u.teaching.map(e => String((e && e.school) || '').trim()).filter(Boolean) : [];
    return { id: u.id, name: u.name, role: u.role, kind, secret, school: String(u.school || '').trim(), schools };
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

  const seesAllStaff = me => me.secret || me.role === 'admin' || me.role === 'lecturer';
  const canRead = (me, ch) => ch === 'staff'
    ? ['rcl', 'staff'].includes(me.kind)
    : ch === 'announce' && (['rcl', 'learner', 'parent'].includes(me.kind) || me.secret);
  const canWrite = (me, ch) => ch === 'staff' ? ['rcl', 'staff'].includes(me.kind) : ch === 'announce' && me.kind === 'rcl';

  // Which messages of a channel this person may read (the school rules)
  function feedFilter(me, ch) {
    if (ch === 'staff') {
      if (me.kind === 'rcl') return ["m.channel='staff' AND (m.school IS NULL OR lower(trim(m.school))=$2)", [lc(me.school)]];
      if (seesAllStaff(me)) return ["m.channel='staff'", []];
      return ["m.channel='staff' AND (m.school IS NULL OR lower(trim(m.school))=ANY($2::text[]))", [me.schools.map(lc)]];
    }
    if (me.secret) return ["m.channel='announce'", []];
    return ["m.channel='announce' AND lower(trim(m.school))=$2", [lc(me.school)]];
  }
  const visible = (me, m) => {
    if (m.channel === 'staff') {
      if (me.kind === 'rcl') return !m.school || lc(m.school) === lc(me.school);
      if (seesAllStaff(me)) return true;
      return !m.school || me.schools.map(lc).includes(lc(m.school));
    }
    return me.secret || (lc(m.school) !== '' && lc(m.school) === lc(me.school));
  };

  // The school of a learner or parent (a parent has the school of the child)
  const schoolOfPerson = async uid => {
    const r = await pool.query(
      `SELECT COALESCE(l.school,u.school) AS school
       FROM rise_users u LEFT JOIN rise_users l ON l.id=u.learner_id
       WHERE u.id=$1 AND u.role IN ('learner','parent') AND u.status='approved'`, [uid]);
    return r.rowCount ? r.rows[0].school : null;
  };
  // Learners and parents open only their own conversation. An RCL member opens only people of the same school.
  const mayOpenThread = async (me, uid) => {
    if (['learner', 'parent'].includes(me.kind)) return uid === me.id;
    if (me.secret) return true;
    if (me.kind === 'rcl') {
      const s = await schoolOfPerson(uid);
      return !!s && lc(me.school) !== '' && lc(s) === lc(me.school);
    }
    return false;
  };

  const file = f => f && typeof f.name === 'string' && typeof f.data === 'string' && f.data.length > 20 && f.data.length < 2200000
    ? { name: f.name.slice(0, 200), data: f.data } : null;
  const list = (where, params) => pool.query(`
    SELECT * FROM (
      SELECT m.id,m.text,m.school,m.file_name AS "fileName",m.at,u.name,u.role,(m.user_id=$1) AS mine
      FROM rise_rcl_msgs m JOIN rise_users u ON u.id=m.user_id WHERE ${where} ORDER BY m.at DESC LIMIT 200) x
    ORDER BY at`, params);
  const add = async (ch, thread, me, body, school) => {
    const text = String(body.text || '').trim().slice(0, 2000), f = file(body.file);
    if (!text && !f) return false;
    await pool.query('INSERT INTO rise_rcl_msgs(id,channel,thread_user,school,user_id,text,file_name,file_data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [id(), ch, thread, school || null, me.id, text, f && f.name, f && f.data]);
    return true;
  };

  // Who am I, my school, and (for learners and parents) whether my school has an RCL member
  app.get('/api/rcl/me', route(async (req, res, me) => {
    let rclCount = null;
    if (['learner', 'parent'].includes(me.kind)) {
      const c = await pool.query(
        "SELECT COUNT(*)::int AS n FROM rise_users WHERE role='learner' AND is_rcl AND status='approved' AND lower(trim(school))=$1", [lc(me.school)]);
      rclCount = c.rows[0].n;
    }
    res.json({ kind: me.kind, secret: me.secret, name: me.name, role: me.role, school: me.school, schools: me.schools, rclCount });
  }));

  // The schools a staff member can write to: a tutor's own schools; admins and lecturers see every school that has an RCL member
  app.get('/api/rcl/schools', route(async (req, res, me) => {
    if (me.kind !== 'staff') return res.json({ schools: [], all: false });
    if (me.role === 'tutor') return res.json({ schools: me.schools, all: false });
    const r = await pool.query(
      `SELECT DISTINCT trim(school) AS school FROM rise_users
       WHERE role='learner' AND is_rcl AND status='approved' AND school IS NOT NULL AND trim(school)<>'' ORDER BY 1`);
    res.json({ schools: r.rows.map(x => x.school), all: true });
  }));

  app.get('/api/rcl/feed', route(async (req, res, me) => {
    const ch = String(req.query.channel || '');
    if (!canRead(me, ch)) return res.status(403).json({ error: 'Not allowed.' });
    const [where, extra] = feedFilter(me, ch);
    res.json({ messages: (await list(where, [me.id, ...extra])).rows, canWrite: canWrite(me, ch) });
  }));
  app.post('/api/rcl/feed', route(async (req, res, me) => {
    const ch = String(req.body.channel || '');
    if (!canWrite(me, ch)) return res.status(403).json({ error: 'Not allowed.' });
    let school = null;
    if (me.kind === 'rcl') {
      school = me.school;
      if (!school) return res.status(400).json({ error: 'Your school is not on file.' });
    } else {
      const want = String(req.body.school || '').trim().slice(0, 120);
      if (me.role === 'tutor') {
        school = want ? me.schools.find(s => lc(s) === lc(want)) : (me.schools.length === 1 ? me.schools[0] : null);
        if (!school) return res.status(400).json({ error: 'Choose one of the schools you teach at.' });
      } else {
        school = want || null; // admins and lecturers: empty means every school
      }
    }
    if (!(await add(ch, null, me, req.body, school))) return res.status(400).json({ error: 'Write a message or attach a file.' });
    res.json({ ok: true });
  }));

  // Learners and parents have one conversation with the RCL (their own). The RCL opens only people of its school.
  app.get('/api/rcl/thread', route(async (req, res, me) => {
    const t = ['learner', 'parent'].includes(me.kind) ? me.id : String(req.query.user || '');
    if (!t || !(await mayOpenThread(me, t))) return res.status(403).json({ error: 'Not allowed.' });
    res.json({ messages: (await list("m.channel='inbox' AND m.thread_user=$2", [me.id, t])).rows });
  }));
  app.post('/api/rcl/thread', route(async (req, res, me) => {
    let t = me.id;
    if (me.kind === 'rcl') {
      t = String(req.body.user || '');
      if (!(await mayOpenThread(me, t))) return res.status(404).json({ error: 'That person is not at your school.' });
    } else if (!['learner', 'parent'].includes(me.kind)) {
      return res.status(403).json({ error: 'Not allowed.' });
    }
    if (!(await add('inbox', t, me, req.body, null))) return res.status(400).json({ error: 'Write a message or attach a file.' });
    res.json({ ok: true });
  }));
  app.get('/api/rcl/threads', route(async (req, res, me) => {
    if (me.kind !== 'rcl' && !me.secret) return res.status(403).json({ error: 'Not allowed.' });
    const byRcl = me.kind === 'rcl';
    const r = await pool.query(
      `SELECT m.thread_user AS id,u.name,u.role,COUNT(*)::int AS n,MAX(m.at) AS last
       FROM rise_rcl_msgs m JOIN rise_users u ON u.id=m.thread_user LEFT JOIN rise_users l ON l.id=u.learner_id
       WHERE m.channel='inbox'${byRcl ? ' AND lower(trim(COALESCE(l.school,u.school)))=$1' : ''}
       GROUP BY m.thread_user,u.name,u.role ORDER BY last DESC LIMIT 200`, byRcl ? [lc(me.school)] : []);
    res.json({ threads: r.rows });
  }));
  // The RCL looks up a learner or parent of its own school to write to
  app.get('/api/rcl/people', route(async (req, res, me) => {
    const q = String(req.query.q || '').trim();
    if (me.kind !== 'rcl' || q.length < 2 || !lc(me.school)) return res.json({ people: [] });
    const r = await pool.query(
      `SELECT u.id,u.name,u.role,COALESCE(u.student_number,l.student_number) AS sn
       FROM rise_users u LEFT JOIN rise_users l ON l.id=u.learner_id
       WHERE u.role IN ('learner','parent') AND u.status='approved' AND u.id<>$3
         AND lower(trim(COALESCE(l.school,u.school)))=$2
         AND (u.name ILIKE $1 OR COALESCE(u.student_number,l.student_number) LIKE $1)
       ORDER BY u.name LIMIT 20`, ['%' + q.replace(/[%_]/g, '') + '%', lc(me.school), me.id]);
    res.json({ people: r.rows });
  }));

  app.get('/api/rcl/file/:id', route(async (req, res, me) => {
    const r = await pool.query('SELECT channel,thread_user,school,file_name,file_data FROM rise_rcl_msgs WHERE id=$1', [req.params.id]);
    const m = r.rows[0];
    let ok = false;
    if (m && m.file_data) {
      ok = m.channel === 'inbox' ? await mayOpenThread(me, m.thread_user) : canRead(me, m.channel) && visible(me, m);
    }
    if (!ok) return res.status(404).json({ error: 'File not found.' });
    res.json({ name: m.file_name, data: m.file_data });
  }));
  app.delete('/api/rcl/messages/:id', route(async (req, res, me) => {
    if (!me.secret) return res.status(403).json({ error: 'Only the secret admin can delete messages.' });
    await pool.query('DELETE FROM rise_rcl_msgs WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  }));

  // RCL registration: an EXISTING learner (own student number and password) plus the access code (RCL_CODE in Render > Environment).
  // The learner becomes the RCL member of the school on file. The answer says so, so the page can confirm it.
  const tries = new Map();
  app.post('/api/auth/register', async (req, res, next) => {
    if (!req.body || req.body.role !== 'rcl') return next();
    try {
      await ready();
      const t = tries.get(req.ip), fresh = !!t && Date.now() - t.t < 3600000;
      if (fresh && t.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
      if (!process.env.RCL_CODE) return res.status(403).json({ error: 'RCL registration is not set up yet.' });
      const sn = String(req.body.studentNumber || '').replace(/\D/g, '');
      const a = Buffer.from(String(req.body.code || '')), b = Buffer.from(process.env.RCL_CODE);
      const r = sn.length === 10
        ? await pool.query("SELECT id,password_hash,school FROM rise_users WHERE role='learner' AND status='approved' AND student_number=$1", [sn])
        : { rowCount: 0, rows: [] };
      const ok = a.length === b.length && crypto.timingSafeEqual(a, b) && r.rowCount &&
        await bcrypt.compare(String(req.body.password || ''), r.rows[0].password_hash);
      if (!ok) {
        tries.set(req.ip, { n: fresh ? t.n + 1 : 1, t: fresh ? t.t : Date.now() });
        return res.status(403).json({ error: 'The student number, password or RCL access code is wrong.' });
      }
      const school = String(r.rows[0].school || '').trim();
      if (!school) return res.status(400).json({ error: 'Your school is not on file yet. Ask the office to add it, then register again.' });
      await pool.query('UPDATE rise_users SET is_rcl=TRUE WHERE id=$1', [r.rows[0].id]);
      res.json({ ok: true, role: 'learner', status: 'approved', rcl: true, school });
    } catch (e) {
      console.error('rcl register:', e.message);
      res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  });
};
