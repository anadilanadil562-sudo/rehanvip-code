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

  if (!modal || !qrBox) return;

  let lastFocus = null;
  let currentUri = '';
  let closeTimer = 0;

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

    lastFocus = button;
    window.clearTimeout(closeTimer);
    title.textContent = plan + ' plan';
    amountEl.textContent = formatRupees(price);
    periodEl.textContent = period ? '/ ' + period : '';
    upiIdEl.textContent = UPI_ID;

    currentUri = upiUri(price, 'REHANVIP CODE ' + plan + ' plan');
    launch.setAttribute('href', currentUri);
    renderQr(currentUri);

    copyBtn.textContent = 'Copy';
    copyBtn.classList.remove('copied');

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
})();
