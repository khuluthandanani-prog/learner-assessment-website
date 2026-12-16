// Signed login cookie + RCL. The server no longer trusts any user ID sent by the browser.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

module.exports = ({ app, pool }) => {
  const SECRET = process.env.SESSION_SECRET ||
    crypto.createHash('sha256').update('rise-session:' + (process.env.DATABASE_URL || crypto.randomBytes(32))).digest('hex');
  const HOURS = 12;
  const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
  const cookie = req => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });

  // The logged-in user's ID from the cookie, or '' if missing, changed or expired
  const whoIs = req => {
    const m = /(?:^|;\s*)rise_token=([^;]+)/.exec(req.headers.cookie || '');
    if (!m) return '';
    const [uid, exp, sig] = m[1].split('.');
    const good = Buffer.from(sign(uid + '.' + exp)), got = Buffer.from(String(sig || ''));
    if (good.length !== got.length || !crypto.timingSafeEqual(good, got)) return '';
    return Number(exp) > Date.now() ? uid : '';
  };

  app.use('/api', (req, res, next) => {
    const uid = whoIs(req);
    req.headers['x-admin-id'] = uid; // replaces whatever the browser sent
    if (req.query.userId !== undefined) req.query.userId = uid;
    if (req.body && req.body.uid !== undefined) req.body.uid = uid;
    next();
  });

  // Give the cookie out on a successful login
  app.use('/api/auth/login', (req, res, next) => {
    const send = res.json.bind(res);
    res.json = body => {
      if (body && body.user) {
        const s = body.user.id + '.' + (Date.now() + HOURS * 3600000);
        res.cookie('rise_token', s + '.' + sign(s), { ...cookie(req), maxAge: HOURS * 3600000 });
      }
      return send(body);
    };
    next();
  });

  app.post('/api/auth/logout', (req, res) => {
    res.clearCookie('rise_token', cookie(req));
    res.json({ ok: true });
  });
  app.get('/api/auth/check', (req, res) => res.status(whoIs(req) ? 200 : 401).json({}));

  // app.js is sent with the session check and the RCL square added, so no page needs editing
  app.get('/app.js', (req, res, next) => {
    try {
      const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
      res.set('Cache-Control', 'no-cache').type('application/javascript')
        .send(read('app.js') + '\n;\n' + read('rcl-tile.js'));
    } catch (e) { next(e); }
  });

  require('./rcl')({ app, pool, id: () => crypto.randomUUID() });
};
