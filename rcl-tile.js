// Added to app.js by secure.js: login check, RCL redirect, RCL option on the register form, RCL square on home pages.
(async () => {
  const u = session();
  if (!u) { fetch('/api/auth/logout', { method: 'POST' }); }
  else if ((await fetch('/api/auth/check')).status === 401) return logout();

  // The register form gets an RCL option (access code, like lecturers)
  const sel = document.getElementById('roleSel');
  if (sel && !sel.querySelector('[value=rcl]')) {
    sel.insertBefore(new Option('RCL member', 'rcl'), (sel.querySelector('[value=tutor]') || {}).nextSibling || null);
    sel.addEventListener('change', () => setTimeout(() => {
      if (sel.value !== 'rcl') return;
      document.getElementById('regBtn').textContent = 'Register as RCL';
      document.getElementById('regNote').textContent = 'You must already be a registered learner. Enter your full name, your own student number and learner password, and the RCL access code.';
      const f = document.getElementById('rf').elements;
      document.getElementById('snBox').hidden = false; f.sn.required = true;
      document.getElementById('emBox').hidden = true; f.email.required = false;
      document.getElementById('codeBox').hidden = false;
      document.getElementById('snLbl').textContent = 'Your student number (10 digits)';
      document.getElementById('codeLbl').textContent = 'RCL access code';
      document.querySelector('[name=code]').required = true;
    }, 0));
    const say = window.alert;
    window.alert = m => say(sel.value === 'rcl' && /^Account created/.test(m) ? 'You are now registered as RCL. Log in with your student number and password.' : m);
  }
  if (!u) return;

  // RCL members only use the RCL page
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
  box.innerHTML = '<h3>💬 RCL</h3><p>' + (staff ? 'Send communications to the RCL' : 'Announcements, and messages to the RCL') +
    '</p><a class="btn sm" href="rcl.html">Open</a>' +
    (u.role === 'admin' ? ' <a class="btn sm" href="tutor-schools.html">Tutor schools</a>' : '');
  (document.getElementById('home')?.tagName === 'DIV' ? document.getElementById('home') : document.querySelector('main')).append(box);
})();
