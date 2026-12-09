/* REHANVIP CODE — admin panel (payments + plan activation). */
(function () {
  'use strict';

  const TOKEN_KEY = 'rv_admin_token';

  const tokenInput = document.getElementById('tokenInput');
  const loadBtn = document.getElementById('loadBtn');
  const statusMsg = document.getElementById('statusMsg');
  const panel = document.getElementById('panel');
  const claims = document.getElementById('claims');
  const empty = document.getElementById('empty');
  const pendingCount = document.getElementById('pendingCount');
  const refreshBtn = document.getElementById('refreshBtn');
  const logoutBtn = document.getElementById('logoutBtn');

  function esc(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function showStatus(text, ok) {
    statusMsg.textContent = text || '';
    statusMsg.classList.toggle('ok', !!ok);
    statusMsg.hidden = !text;
  }

  function token() {
    return tokenInput.value.trim() || sessionStorage.getItem(TOKEN_KEY) || '';
  }

  function stamp(seconds) {
    if (!seconds) return '—';
    try {
      return new Date(seconds * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    } catch (err) {
      return '—';
    }
  }

  function claimCard(item) {
    const status = item.status || 'pending';
    const card = document.createElement('article');
    card.className = 'claim';
    card.dataset.id = item.id;

    card.innerHTML =
      '<div class="claim-top">' +
        '<div class="claim-plan"><b>' + esc(item.planName || item.plan) + '</b>' +
          '<span class="claim-status ' + esc(status) + '">' + esc(status) + '</span></div>' +
        '<span class="claim-meta">₹' + esc(item.amount) + ' · ' + esc(item.coins) + ' coins</span>' +
      '</div>' +
      '<div class="claim-meta">' +
        '<span>Email: <b>' + esc(item.email) + '</b></span>' +
        '<span>Name: <b>' + esc(item.name || '—') + '</b></span>' +
        '<span>UTR: <code>' + esc(item.utr) + '</code></span>' +
        '<span>Claimed: <b>' + esc(stamp(item.created)) + '</b></span>' +
      '</div>' +
      '<div class="claim-actions"></div>' +
      '<p class="claim-result" hidden></p>';

    const actions = card.querySelector('.claim-actions');
    if (status === 'pending') {
      const approve = document.createElement('button');
      approve.type = 'button';
      approve.className = 'btn ok';
      approve.textContent = '✓ Approve & activate';
      const reject = document.createElement('button');
      reject.type = 'button';
      reject.className = 'btn danger';
      reject.textContent = 'Reject';

      approve.addEventListener('click', () => decide(item, 'approve', card, approve, reject));
      reject.addEventListener('click', () => decide(item, 'reject', card, approve, reject));
      actions.append(approve, reject);
    } else {
      const done = document.createElement('span');
      done.className = 'claim-result';
      done.textContent = status === 'approved'
        ? 'Activated ' + stamp(item.approvedAt)
        : 'Rejected ' + stamp(item.rejectedAt);
      done.hidden = false;
      actions.append(done);
    }

    return card;
  }

  async function decide(item, action, card, approveBtn, rejectBtn) {
    approveBtn.disabled = true;
    rejectBtn.disabled = true;
    const result = card.querySelector('.claim-result');
    try {
      const res = await fetch('/api/admin/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token() },
        body: JSON.stringify({ id: item.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        result.textContent = '⚠ ' + (data.error || 'Action failed');
        result.hidden = false;
        approveBtn.disabled = false;
        rejectBtn.disabled = false;
        return;
      }
      if (action === 'approve') {
        const user = data.user || {};
        result.textContent = '✓ Activated — ' + (user.planName || item.planName) +
          ' · ' + (user.coins != null ? user.coins : '?') + ' coins';
      } else {
        result.textContent = 'Claim rejected.';
      }
      result.hidden = false;
      const status = card.querySelector('.claim-status');
      status.className = 'claim-status ' + (action === 'approve' ? 'approved' : 'rejected');
      status.textContent = action === 'approve' ? 'approved' : 'rejected';
      approveBtn.remove();
      rejectBtn.remove();
      load();
    } catch (err) {
      result.textContent = '⚠ Server se connect nahi hua.';
      result.hidden = false;
      approveBtn.disabled = false;
      rejectBtn.disabled = false;
    }
  }

  async function load() {
    const value = token();
    if (!value) {
      showStatus('Admin token daalein.', false);
      tokenInput.focus();
      return;
    }
    loadBtn.disabled = true;
    showStatus('Loading…', true);
    try {
      const res = await fetch('/api/admin/payments', { headers: { 'X-Admin-Token': value } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        panel.hidden = true;
        showStatus(data.error || 'Admin token galat hai.', false);
        return;
      }

      sessionStorage.setItem(TOKEN_KEY, value);
      showStatus('', true);
      panel.hidden = false;

      const items = data.payments || [];
      claims.innerHTML = '';
      items.forEach((item) => claims.appendChild(claimCard(item)));
      empty.hidden = items.length > 0;
      pendingCount.textContent = (data.pending || 0) + ' pending';
    } catch (err) {
      showStatus('Server se connect nahi hua. Internet check karein.', false);
    } finally {
      loadBtn.disabled = false;
    }
  }

  loadBtn.addEventListener('click', load);
  refreshBtn.addEventListener('click', load);
  tokenInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') load();
  });
  logoutBtn.addEventListener('click', () => {
    sessionStorage.removeItem(TOKEN_KEY);
    tokenInput.value = '';
    panel.hidden = true;
    showStatus('Locked. Token dobara daalein.', true);
  });

  const saved = sessionStorage.getItem(TOKEN_KEY);
  if (saved) {
    tokenInput.value = saved;
    load();
  }
})();
