// Added to app.js by secure.js: login check, RCL redirect, RCL option on the register form, RCL square on home pages.
(async () => {
  const u = session();
  if (!u) { fetch('/api/auth/logout', { method: 'POST' }); }
  else if ((await fetch('/api/auth/check')).status === 401) return logout();

  // The register form gets an RCL option (an existing learner with the access code)
  const sel = document.getElementById('roleSel');
  if (sel && !sel.querySelector('[value=rcl]')) {
    sel.insertBefore(new Option('RCL member', 'rcl'), (sel.querySelector('[value=tutor]') || {}).nextSibling || null);
    sel.addEventListener('change', () => setTimeout(() => {
      if (sel.value !== 'rcl') return;
      document.getElementById('regBtn').textContent = 'Register as RCL';
      document.getElementById('regNote').textContent = 'You must already be a registered learner. You become the RCL member of your own school. Enter your full name, your own student number and learner password, and the RCL access code.';
      const f = document.getElementById('rf').elements;
      document.getElementById('snBox').hidden = false; f.sn.required = true;
      document.getElementById('emBox').hidden = true; f.email.required = false;
      document.getElementById('codeBox').hidden = false;
      document.getElementById('snLbl').textContent = 'Your student number (10 digits)';
      document.getElementById('codeLbl').textContent = 'RCL access code';
      document.querySelector('[name=code]').required = true;
    }, 0));

    // Remember the answer of a successful RCL registration, so the person is told that it worked and for which school
    const realFetch = window.fetch;
    window.fetch = async (...a) => {
      const r = await realFetch(...a);
      try {
        if (/\/api\/auth\/register/.test(String((a[0] && a[0].url) || a[0]))) {
          const d = await r.clone().json();
          window.__rclDone = d && d.rcl ? d : null;
        }
      } catch (e) { /* not JSON: nothing to remember */ }
      return r;
    };
    const say = window.alert;
    window.alert = m => {
      const d = window.__rclDone;
      if (d && /^Account created/.test(String(m))) {
        window.__rclDone = null;
        return say('✔ Registration successful. You are now the RCL member for ' + d.school + '. Log in with your student number and your learner password.');
      }
      return say(m);
    };
  }
  if (!u) return;

  // Old RCL accounts (made before RCL members were learners) only use the RCL page
  if (u.role === 'rcl') {
    if (!/rcl\.html$/.test(location.pathname)) { guard = () => session(); location.replace('rcl.html'); }
    return;
  }
  if (!/(lecturer|learner)(\.html)?$/.test(location.pathname) || document.getElementById('rclBox')) return;
  const staff = ['admin', 'lecturer', 'tutor'].includes(u.role);
  const box = document.createElement('div');
  box.id = 'rclBox';
  box.className = 'card';
  box.style.maxWidth = '300px';
  let note = staff ? 'Send communications to the RCL of a school' : 'Announcements, and messages to the RCL of your school';
  let status = '';
  if (!staff) {
    try {
      const me = await api('/rcl/me');
      if (me.kind === 'rcl') {
        status = '<p><b>✔ Registered as RCL for ' + esc(me.school || 'your school') + '</b></p>';
        note = 'Messages from your tutors and learners';
      }
    } catch (e) { /* the square still opens the page */ }
  }
  box.innerHTML = '<h3>💬 RCL</h3>' + status + '<p>' + note + '</p><a class="btn sm" href="rcl.html">Open</a>' +
    (u.role === 'admin' ? ' <a class="btn sm" href="tutor-schools.html">Tutor schools</a>' : '');
  (document.getElementById('home')?.tagName === 'DIV' ? document.getElementById('home') : document.querySelector('main')).append(box);
})();
