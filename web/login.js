(function () {
  'use strict';

  const form = document.getElementById('authForm');
  const tabs = Array.from(document.querySelectorAll('.auth-tabs button'));
  const nameField = document.getElementById('nameField');
  const nameInput = document.getElementById('nameInput');
  const emailInput = document.getElementById('emailInput');
  const passwordInput = document.getElementById('passwordInput');
  const pwToggle = document.getElementById('pwToggle');
  const submitBtn = document.getElementById('submitBtn');
  const submitLabel = document.getElementById('submitLabel');
  const spinner = document.getElementById('btnSpinner');
  const formMsg = document.getElementById('formMsg');
  const title = document.getElementById('authTitle');
  const sub = document.getElementById('authSub');
  const alt = document.getElementById('authAlt');

  let mode = (location.pathname === '/signup' || location.hash === '#signup') ? 'signup' : 'login';
  let busy = false;

  function showMessage(text, ok) {
    formMsg.textContent = text;
    formMsg.classList.toggle('ok', !!ok);
    formMsg.hidden = false;
  }

  function clearMessage() {
    formMsg.hidden = true;
    formMsg.textContent = '';
    formMsg.classList.remove('ok');
  }

  function setMode(next) {
    mode = next === 'signup' ? 'signup' : 'login';
    tabs.forEach((tab) => {
      const on = tab.dataset.tab === mode;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    nameField.hidden = mode !== 'signup';
    nameInput.required = mode === 'signup';
    passwordInput.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    submitLabel.textContent = mode === 'signup' ? 'Create account' : 'Login';
    title.textContent = mode === 'signup' ? 'Create your account' : 'Welcome back 👋';
    sub.textContent = mode === 'signup'
      ? 'Free account banao — 1 minute me ready.'
      : 'Apna email aur password daalo.';
    alt.innerHTML = mode === 'signup'
      ? 'Pehle se account hai? <button type="button" class="link-inline" data-goto="login">Login karein</button>'
      : 'Account nahi hai? <button type="button" class="link-inline" data-goto="signup">Create account</button>';
    clearMessage();
  }

  async function submit() {
    if (busy) return;
    clearMessage();

    const email = emailInput.value.trim().toLowerCase();
    const password = passwordInput.value;
    const name = nameInput.value.trim();

    if (!/^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(email)) {
      showMessage('Sahi email address daalein.', false);
      emailInput.focus();
      return;
    }
    if (password.length < 6) {
      showMessage('Password kam se kam 6 characters ka hona chahiye.', false);
      passwordInput.focus();
      return;
    }
    if (mode === 'signup' && name.length < 2) {
      showMessage('Apna naam likhein (kam se kam 2 letters).', false);
      nameInput.focus();
      return;
    }

    busy = true;
    submitBtn.disabled = true;
    spinner.hidden = false;
    submitLabel.textContent = mode === 'signup' ? 'Creating…' : 'Logging in…';

    try {
      const response = await fetch('/api/auth/' + mode, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, password, name }),
      });
      let data = {};
      try { data = await response.json(); } catch (err) { /* ignore */ }

      if (!response.ok) {
        showMessage(data.error || 'Kuch galat ho gaya. Dobara try karein.', false);
        return;
      }

      const daily = data && data.user && data.user.daily;
      const bonus = daily && daily.justClaimed
        ? '🎁 +' + daily.reward + ' daily coins (Day ' + daily.day + '/' + daily.days + ') — '
        : '';
      showMessage(bonus + (mode === 'signup'
        ? 'Account ban gaya — studio khul raha hai…'
        : 'Login ho gaya — studio khul raha hai…'), true);
      passwordInput.value = '';
      setTimeout(() => { location.href = '/app'; }, 450);
      return;
    } catch (err) {
      showMessage('Server se connect nahi ho paya. Internet check karein.', false);
    } finally {
      busy = false;
      spinner.hidden = true;
      submitBtn.disabled = false;
      submitLabel.textContent = mode === 'signup' ? 'Create account' : 'Login';
    }
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => setMode(tab.dataset.tab)));

  document.addEventListener('click', (event) => {
    const go = event.target.closest('[data-goto]');
    if (go) setMode(go.dataset.goto);
  });

  pwToggle.addEventListener('click', () => {
    const showing = passwordInput.type === 'text';
    passwordInput.type = showing ? 'password' : 'text';
    pwToggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    passwordInput.focus();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });

  // Already signed in? Go straight to the studio.
  fetch('/api/auth/me', { credentials: 'same-origin' })
    .then((r) => r.json())
    .then((data) => {
      if (data && data.user) location.replace('/app');
    })
    .catch(() => { /* stay on the login page */ });

  setMode(mode);
})();
