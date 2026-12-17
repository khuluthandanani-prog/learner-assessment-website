// RCL square: one shared message board for RCL members and admins.
module.exports = ({ app, pool, id }) => {
  // Tables are prepared on the first request, after the main tables exist
  let p = null;
  const ready = () => p || (p = pool.query(`
    ALTER TABLE rise_users ADD COLUMN IF NOT EXISTS is_rcl BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE rise_users ADD COLUMN IF NOT EXISTS rcl_requested BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS rise_rcl_messages(
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES rise_users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      at TIMESTAMPTZ DEFAULT NOW()
    );`).catch(e => { p = null; throw e; }));

  // route(adminOnly, handler): only approved admins, or approved learners appointed to the RCL
  const route = (adminOnly, fn) => async (req, res) => {
    try {
      await ready();
      const r = await pool.query(
        "SELECT id,role,is_rcl FROM rise_users WHERE id=$1 AND status='approved'",
        [String(req.headers['x-admin-id'] || '')]);
      const me = r.rows[0];
      const isAdmin = !!me && me.role === 'admin';
      const isMember = !!me && me.role === 'learner' && me.is_rcl;
      if (!isAdmin && (adminOnly || !isMember))
        return res.status(403).json({ error: 'This area is for RCL members and admins.' });
      await fn(req, res, me, isAdmin);
    } catch (e) {
      console.error('rcl:', e.message);
      res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  };

  // A learner's own RCL status, and the request to join. Parents and staff are refused.
  const learner = fn => async (req, res) => {
    try {
      await ready();
      const r = await pool.query(
        "SELECT id,is_rcl,rcl_requested FROM rise_users WHERE id=$1 AND role='learner' AND status='approved'",
        [String(req.headers['x-admin-id'] || '')]);
      if (!r.rowCount) return res.status(403).json({ error: 'Only learners can register for the RCL.' });
      await fn(req, res, r.rows[0]);
    } catch (e) {
      console.error('rcl:', e.message);
      res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  };

  app.get('/api/rcl/status', learner(async (req, res, me) => {
    res.json({ status: me.is_rcl ? 'member' : me.rcl_requested ? 'pending' : 'none' });
  }));

  app.post('/api/rcl/register', learner(async (req, res, me) => {
    if (!me.is_rcl) await pool.query('UPDATE rise_users SET rcl_requested=TRUE WHERE id=$1', [me.id]);
    res.json({ ok: true });
  }));

  app.get('/api/rcl/messages', route(false, async (req, res, me, isAdmin) => {
    const r = await pool.query(`
      SELECT * FROM (
        SELECT m.id,m.text,m.at,u.name,u.role,u.school,u.grade,(u.id=$1) AS mine
        FROM rise_rcl_messages m JOIN rise_users u ON u.id=m.user_id
        ORDER BY m.at DESC LIMIT 200) x
      ORDER BY at`, [me.id]);
    res.json({ messages: r.rows, admin: isAdmin });
  }));

  app.post('/api/rcl/messages', route(false, async (req, res, me) => {
    const text = String(req.body.text || '').trim().slice(0, 1000);
    if (!text) return res.status(400).json({ error: 'Type a message first.' });
    await pool.query('INSERT INTO rise_rcl_messages(id,user_id,text) VALUES($1,$2,$3)', [id(), me.id, text]);
    res.json({ ok: true });
  }));

  app.delete('/api/rcl/messages/:id', route(true, async (req, res) => {
    await pool.query('DELETE FROM rise_rcl_messages WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  }));

  app.get('/api/rcl/members', route(true, async (req, res) => {
    const r = await pool.query(
      `SELECT id,name,school,grade,student_number AS "studentNumber",is_rcl AS "member"
       FROM rise_users WHERE role='learner' AND (is_rcl OR rcl_requested) ORDER BY is_rcl,school,name`);
    res.json({ members: r.rows });
  }));

  app.post('/api/rcl/members/:id', route(true, async (req, res) => {
    await pool.query(
      "UPDATE rise_users SET is_rcl=TRUE,rcl_requested=FALSE WHERE id=$1 AND role='learner' AND status='approved' AND rcl_requested",
      [req.params.id]);
    res.json({ ok: true });
  }));

  app.delete('/api/rcl/members/:id', route(true, async (req, res) => {
    await pool.query('UPDATE rise_users SET is_rcl=FALSE,rcl_requested=FALSE WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  }));
};
