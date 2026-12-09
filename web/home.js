/* REHANVIP CODE — home page: pricing + UPI QR payments. Zero dependencies
   besides web/vendor/qrcode.js (loaded before this file). */
(function () {
  'use strict';

  const UPI_ID = 'mddilmohamad01@ybl';
  const PAYEE = 'REHANVIP CODE';

  const modal = document.getElementById('payModal');
  const qrBox = document.getElementById('qrBox');
  const title = document.getElementById('payTitle');
  const amountEl = document.getElementById('payAmount');
  const periodEl = document.getElementById('payPeriod');
  const upiIdEl = document.getElementById('upiId');
  const copyBtn = document.getElementById('copyUpi');
  const launch = document.getElementById('upiLaunch');
  const coinsEl = document.getElementById('payCoins');
  const claimGuest = document.getElementById('claimGuest');
  const claimForm = document.getElementById('claimForm');
  const claimBtn = document.getElementById('claimBtn');
  const claimMsg = document.getElementById('claimMsg');
  const utrInput = document.getElementById('utrInput');
  const navLogin = document.getElementById('navLogin');

  if (!modal || !qrBox) return;

  let lastFocus = null;
  let currentUri = '';
  let closeTimer = 0;
  let currentPlan = '';
  let account = null;

  function claimMessage(text, kind) {
    if (!claimMsg) return;
    claimMsg.textContent = text;
    claimMsg.className = 'claim-msg' + (kind ? ' ' + kind : '');
    claimMsg.hidden = !text;
  }

  function syncClaimUi() {
    if (!claimForm) return;
    const signedIn = !!(account && account.email);
    claimForm.hidden = !signedIn;
    if (claimGuest) claimGuest.hidden = signedIn;
    claimMessage('', '');
  }

  function syncNavAuth() {
    if (!navLogin) return;
    if (account && account.email) {
      navLogin.textContent = 'My Studio';
      navLogin.href = '/app';
      navLogin.title = account.email + ' · ' + (account.planName || 'Free') + ' · ' +
        Number(account.coins || 0).toLocaleString('en-IN') + ' coins';
    } else {
      navLogin.textContent = 'Login';
      navLogin.href = '/login';
      navLogin.removeAttribute('title');
    }
  }

  function loadAccount() {
    if (typeof fetch !== 'function') {
      syncClaimUi();
      return Promise.resolve(null);
    }
    return fetch('/api/auth/me', { headers: { 'Content-Type': 'application/json' } })
      .then((res) => (res.ok ? res.json() : {}))
      .then((data) => {
        account = (data && data.user) || null;
        syncClaimUi();
        syncNavAuth();
        return account;
      })
      .catch(() => {
        account = null;
        syncClaimUi();
        syncNavAuth();
        return null;
      });
  }

  function formatRupees(value) {
    return '₹' + Number(value).toLocaleString('en-IN');
  }

  function upiUri(amount, note) {
    const params = [
      'pa=' + encodeURIComponent(UPI_ID),
      'pn=' + encodeURIComponent(PAYEE),
      'am=' + encodeURIComponent(Number(amount).toFixed(2)),
      'cu=INR',
      'tn=' + encodeURIComponent(note),
    ];
    return 'upi://pay?' + params.join('&');
  }

  function renderQr(text) {
    qrBox.innerHTML = '';
    if (typeof window.qrcode !== 'function') {
      qrBox.textContent = 'QR library load nahi hui — UPI ID copy karke pay karein.';
      return;
    }
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      qrBox.innerHTML = qr.createSvgTag(5, 4);
      const svg = qrBox.querySelector('svg');
      if (svg) {
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', 'UPI payment QR code for ' + PAYEE);
      }
    } catch (err) {
      qrBox.textContent = 'QR generate nahi hua — UPI ID copy karke pay karein.';
    }
  }

  function openModal(button) {
    const plan = button.getAttribute('data-plan') || 'Premium';
    const price = Number(button.getAttribute('data-price') || 0);
    const period = button.getAttribute('data-period') || '';
    const coins = Number(button.getAttribute('data-coins') || 0);

    lastFocus = button;
    window.clearTimeout(closeTimer);
    currentPlan = button.getAttribute('data-plan-id') || '';
    title.textContent = plan + ' plan';
    amountEl.textContent = formatRupees(price);
    periodEl.textContent = period ? '/ ' + period : '';
    if (coinsEl) coinsEl.textContent = coins ? coins.toLocaleString('en-IN') + ' AI coins add honge' : '';
    upiIdEl.textContent = UPI_ID;

    currentUri = upiUri(price, 'REHANVIP CODE ' + plan + ' plan');
    launch.setAttribute('href', currentUri);
    renderQr(currentUri);

    copyBtn.textContent = 'Copy';
    copyBtn.classList.remove('copied');
    if (claimBtn) {
      claimBtn.disabled = false;
      claimBtn.textContent = 'Submit claim';
    }
    syncClaimUi();

    modal.hidden = false;
    document.body.classList.add('pay-open');
    modal.querySelector('.pay-card').focus({ preventScroll: true });
    requestAnimationFrame(() => modal.classList.add('open'));
  }

  function closeModal() {
    modal.classList.remove('open');
    document.body.classList.remove('pay-open');
    const finish = () => {
      modal.hidden = true;
      if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus({ preventScroll: true });
    };
    closeTimer = window.setTimeout(finish, 160);
    qrBox.innerHTML = '';
  }

  document.querySelectorAll('.plan-btn').forEach((button) => {
    button.addEventListener('click', () => openModal(button));
  });

  modal.addEventListener('click', (event) => {
    if (event.target.closest('[data-close-pay]')) closeModal();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.hidden) closeModal();
  });

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(UPI_ID);
    } catch (err) {
      const temp = document.createElement('textarea');
      temp.value = UPI_ID;
      document.body.appendChild(temp);
      temp.select();
      try { document.execCommand('copy'); } catch (_) { /* ignore */ }
      temp.remove();
    }
    copyBtn.textContent = 'Copied ✓';
    copyBtn.classList.add('copied');
    window.setTimeout(() => {
      copyBtn.textContent = 'Copy';
      copyBtn.classList.remove('copied');
    }, 1600);
  });

  // Deep-link buttons on mobile open the UPI app directly.
  launch.addEventListener('click', () => {
    if (!currentUri) {
      currentUri = upiUri(199, 'REHANVIP CODE plan');
      launch.setAttribute('href', currentUri);
    }
  });

  if (claimForm) {
    claimForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const utr = (utrInput.value || '').replace(/\s+/g, '');
      if (!/^[0-9]{12}$/.test(utr)) {
        claimMessage('12-digit UPI UTR / transaction ID daalein.', 'err');
        utrInput.focus();
        return;
      }
      if (!currentPlan) {
        claimMessage('Plan select karke dobara try karein.', 'err');
        return;
      }

      claimBtn.disabled = true;
      claimBtn.textContent = 'Submitting…';
      claimMessage('', '');

      try {
        const res = await fetch('/api/payment/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ plan: currentPlan, utr }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          claimMessage(data.error || 'Claim submit nahi hua. Dobara try karein.', 'err');
          claimBtn.disabled = false;
          claimBtn.textContent = 'Submit claim';
          return;
        }
        claimMessage('✓ Claim received — verify hote hi plan + coins activate ho jayenge.', 'ok');
        claimBtn.textContent = 'Claim submitted';
        utrInput.value = '';
      } catch (err) {
        claimMessage('Server se connect nahi hua. Internet check karein.', 'err');
        claimBtn.disabled = false;
        claimBtn.textContent = 'Submit claim';
      }
    });
  }

  loadAccount();
  window.addEventListener('focus', loadAccount);
})();
