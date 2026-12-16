// RCL square: admins and members open the board; other learners can register.
(async () => {
  const u = session();
  if (!u || u.parent || u.isParent || !['admin', 'learner'].includes(u.role)) return;
  const box = document.createElement('div');
  box.className = 'card';
  box.style.maxWidth = '300px';
  const open = note => box.innerHTML = '<h3>💬 RCL</h3><p>' + note + '</p><a class="btn sm" href="rcl.html">Open messages</a>';
  try {
    if (u.role === 'admin') {
      const n = (await api('/rcl/members')).members.filter(m => !m.member).length;
      open(n ? n + ' waiting for approval' : 'Messages and members');
    } else {
      const { status } = await api('/rcl/status');
      const waiting = '<h3>💬 RCL</h3><p>Your request is waiting for admin approval.</p>';
      if (status === 'member') open('Messages with the admins');
      else if (status === 'pending') box.innerHTML = waiting;
      else {
        box.innerHTML = '<h3>💬 RCL</h3><p>Are you on your school’s RCL?</p><button class="btn sm">Register as RCL</button>';
        box.querySelector('button').onclick = async () => {
          try { await api('/rcl/register', { method: 'POST' }); box.innerHTML = waiting; }
          catch (e) { alert(e.message); }
        };
      }
    }
    document.querySelector('main').prepend(box);
  } catch (e) { console.error(e); }
})();
