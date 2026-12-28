let appState = null;
let publicConfig = null;
let sessionToken = null;
let discordSdk = null;
let activeParticipants = [];
let currentTab = 'bp';
let currentFilter = 'all';
let draggedTier = null;
let countdownTimer = null;
let autoRefreshPending = false;
let editingUserPermsDraft = {};

const ROLE_META = {
  administrator: { label: 'Administrator', icon: '/static/icons/ui/role_administrator.svg' },
  curator: { label: 'Curator', icon: '/static/icons/ui/role_curator.svg' },
  master: { label: 'Master', icon: '/static/icons/ui/role_master.svg' },
  moderator: { label: 'Moderator', icon: '/static/icons/ui/role_moderator.svg' },
};

const CAT_META = {
  reports: { label: 'Репорты', icon: '/static/icons/ui/cat_reports.svg' },
  calls: { label: 'Вызовы', icon: '/static/icons/ui/cat_calls.svg' },
  voice: { label: 'Войсы', icon: '/static/icons/ui/cat_voice.svg' },
  chat: { label: 'Чат', icon: '/static/icons/ui/cat_chat.svg' },
  special: { label: 'Особые', icon: '/static/icons/ui/cat_special.svg' },
};

const UI_SVG = {
  check: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  lock: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  edit: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  close: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  left: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
  right: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
  trash: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
  shield: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
};

function isRunningInDiscord() {
  const params = new URLSearchParams(window.location.search);
  return params.has('frame_id');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str ?? '').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function safeAvatarUrl(url) {
  if (!url || typeof url !== 'string') return '/static/icons/ui/role_moderator.svg';
  if (url.startsWith('/') || url.startsWith('https://')) return url;
  return '/static/icons/ui/role_moderator.svg';
}

function roleBadgeHtml(role) {
  const meta = ROLE_META[role] || ROLE_META.moderator;
  return `<img src="${meta.icon}" alt="" /><span>${escapeHtml(meta.label)}</span>`;
}

function renderRewardIconHtml(iconVal) {
  const val = String(iconVal || '').trim();
  if (val.startsWith('/static/') || val.startsWith('static/')) {
    const src = val.startsWith('/') ? val : `/${val}`;
    return `<img src="${escapeAttr(src)}" class="tier-icon-img" alt="" />`;
  }
  return `<span class="tier-icon-fallback">${escapeHtml(val || '*')}</span>`;
}

function showToast(msg, type = 'info') {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function openActivityDialog({ title, message, mode = 'confirm', placeholder = '', confirmText = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop open';
    backdrop.style.zIndex = '160';

    const inputHtml =
      mode === 'prompt'
        ? `<div class="form-group">
             <input id="activity-dialog-input" type="text" placeholder="${escapeAttr(placeholder)}" />
           </div>`
        : '';

    backdrop.innerHTML = `
      <div class="modal-box">
        <div class="section-title" style="margin-bottom:8px;">${escapeHtml(title)}</div>
        <div class="muted" style="margin-bottom:14px;font-size:13px;">${escapeHtml(message)}</div>
        ${inputHtml}
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-dialog-cancel>Отмена</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-sakura'}" data-dialog-ok>${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    const cleanup = (result) => {
      backdrop.remove();
      resolve(result);
    };

    backdrop.querySelector('[data-dialog-cancel]').addEventListener('click', () => {
      cleanup(mode === 'prompt' ? null : false);
    });

    backdrop.querySelector('[data-dialog-ok]').addEventListener('click', () => {
      if (mode === 'prompt') {
        const val = backdrop.querySelector('#activity-dialog-input')?.value || '';
        cleanup(val);
      } else {
        cleanup(true);
      }
    });

    document.body.appendChild(backdrop);
    const inputEl = backdrop.querySelector('#activity-dialog-input');
    if (inputEl) {
      inputEl.focus();
      inputEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          cleanup(inputEl.value || '');
        }
      });
    }
  });
}

function updateViewportScale() {
  const frame = document.getElementById('main-app');
  if (!frame) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw < 520 || vh < 380) {
    const scaleX = vw / 560;
    const scaleY = vh / 420;
    const scale = Math.max(0.58, Math.min(1, Math.min(scaleX, scaleY)));
    frame.style.width = `${Math.round(vw / scale)}px`;
    frame.style.height = `${Math.round(vh / scale)}px`;
    frame.style.transform = `scale(${scale})`;
  } else {
    frame.style.width = '100%';
    frame.style.height = '100%';
    frame.style.transform = 'none';
  }
}

async function api(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (sessionToken) {
    headers['Authorization'] = `Bearer ${sessionToken}`;
  }

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401) {
    showLoginScreen('Сессия неактивна. Перезапустите Discord Activity.');
    throw new Error('Unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || 'Ошибка запроса');
  }
  return data;
}

async function bootDiscordActivity(clientId) {
  const { DiscordSDK } = await import('/static/vendor/discord-sdk.mjs');
  discordSdk = new DiscordSDK(clientId);
  await discordSdk.ready();

  const { code } = await discordSdk.commands.authorize({
    client_id: clientId,
    response_type: 'code',
    state: '',
    prompt: 'none',
    scope: ['identify'],
  });

  const tokenData = await api('/auth/activity/token', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });

  sessionToken = tokenData.session_token;

  await discordSdk.commands.authenticate({
    access_token: tokenData.access_token,
  });

  try {
    if (discordSdk.commands.setOrientationLockState) {
      discordSdk.commands.setOrientationLockState({
        lock_state: 1,
        picture_in_picture_lock_state: 1,
        grid_lock_state: 1,
      }).catch(() => {});
    }
  } catch (_) {}

  try {
    discordSdk.subscribe('ACTIVITY_LAYOUT_MODE_UPDATE', () => {
      setTimeout(updateViewportScale, 40);
    });
  } catch (_) {}

  try {
    const res = await discordSdk.commands.getInstanceConnectedParticipants();
    activeParticipants = res?.participants || [];
    updateOnlinePill();
    discordSdk.subscribe('ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE', (event) => {
      activeParticipants = event?.participants || [];
      updateOnlinePill();
    });
  } catch (_) {}
}

function updateOnlinePill() {
  const pill = document.getElementById('hdr-online-pill');
  const countEl = document.getElementById('hdr-online-count');
  if (!pill || !countEl) return;
  if (activeParticipants.length > 0) {
    countEl.textContent = String(activeParticipants.length);
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
  }
}

function showLoginScreen(message = '') {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app-viewport-shell').classList.add('hidden');
  const errEl = document.getElementById('auth-error-banner');
  if (errEl && message) {
    errEl.textContent = message;
    errEl.classList.remove('hidden');
  }
}

async function devLogin(role) {
  try {
    const res = await api('/auth/dev-login', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
    sessionToken = res.session_token;
    await refreshState();
    showToast(`Вход выполнен: ${ROLE_META[role]?.label || role}`, 'success');
  } catch (e) {
    showToast(e.message, 'error');
  }
}

async function refreshState() {
  try {
    appState = await api('/api/state');
    autoRefreshPending = false;
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('app-viewport-shell').classList.remove('hidden');
    updateViewportScale();
    renderAll();
    updateCountdowns();
  } catch (_) {}
}

function switchTab(tab) {
  currentTab = tab;
  ['bp', 'tasks', 'admin', 'owner'].forEach((t) => {
    const sec = document.getElementById(`tab-${t}`);
    if (sec) sec.classList.toggle('hidden', t !== tab);
  });
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
}

function formatDuration(ms) {
  if (ms <= 0) return '00:00:00';
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (days > 0) return `${days}д ${pad(hours)}ч ${pad(mins)}м`;
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

function startCountdownLoop() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(updateCountdowns, 1000);
}

function updateCountdowns() {
  const now = Date.now();
  let needsSync = false;

  document.querySelectorAll('[data-countdown]').forEach((el) => {
    const targetIso = el.getAttribute('data-countdown');
    const kind = el.getAttribute('data-kind') || 'expire';
    if (!targetIso) return;
    const diff = Date.parse(targetIso) - now;

    if (diff <= 0) {
      el.textContent = kind === 'daily' ? 'Обновляется...' : 'Время вышло';
      needsSync = true;
    } else {
      el.textContent = formatDuration(diff);
    }
  });

  if (needsSync && appState && !autoRefreshPending) {
    autoRefreshPending = true;
    setTimeout(() => refreshState(), 1200);
  }
}

function renderAll() {
  const { user, tasks, rewards, leaderboard, my_submissions, admin } = appState;
  const perms = user.permissions || {};

  document.getElementById('hdr-avatar').src = safeAvatarUrl(user.avatar_url);
  document.getElementById('hdr-name').textContent = user.global_name;
  document.getElementById('hdr-id').textContent = `ID: ${user.discord_id}`;
  const roleBadge = document.getElementById('hdr-role');
  roleBadge.innerHTML = roleBadgeHtml(user.role);
  roleBadge.className = `role-badge role-${user.role}`;

  const canReview = Boolean(perms.review_submissions);
  const canManageTasks = Boolean(perms.manage_tasks);
  const canManageRewards = Boolean(perms.manage_rewards);
  const canManageUsers = Boolean(perms.manage_users);
  const canViewAudit = Boolean(perms.view_audit || perms.manage_users);

  const showStaffTab = canReview || canManageTasks;
  const showOwnerTab = canManageUsers || canViewAudit;

  document.getElementById('tab-btn-admin').classList.toggle('hidden', !showStaffTab);
  document.getElementById('tab-btn-owner').classList.toggle('hidden', !showOwnerTab);
  document.getElementById('rewards-admin-hint').classList.toggle('hidden', !canManageRewards);

  if ((currentTab === 'admin' && !showStaffTab) || (currentTab === 'owner' && !showOwnerTab)) {
    switchTab('bp');
  }

  document.getElementById('bp-level').textContent = user.level;
  document.getElementById('bp-total-levels').textContent = `из ${rewards.length}`;
  document.getElementById('bp-xp').textContent = user.xp;

  const sortedRewards = [...rewards].sort((a, b) => a.tier - b.tier);
  const nextTier = sortedRewards.find((r) => user.xp < r.required_xp);
  const prevTier = [...sortedRewards].reverse().find((r) => user.xp >= r.required_xp);

  if (!sortedRewards.length) {
    document.getElementById('bp-progress-fill').style.width = '0%';
    document.getElementById('bp-stage-text').textContent = 'Награды сезона ещё не настроены';
    document.getElementById('bp-next-text').textContent = '';
  } else if (!nextTier) {
    document.getElementById('bp-progress-fill').style.width = '100%';
    document.getElementById('bp-stage-text').textContent = 'Все уровни сезона открыты!';
    document.getElementById('bp-next-text').textContent = 'Максимум достигнут';
  } else {
    const prevReq = prevTier ? prevTier.required_xp : 0;
    const span = Math.max(1, nextTier.required_xp - prevReq);
    const gained = Math.max(0, user.xp - prevReq);
    const pct = Math.min(100, Math.round((gained / span) * 100));
    const left = Math.max(0, nextTier.required_xp - user.xp);

    document.getElementById('bp-progress-fill').style.width = `${pct}%`;
    document.getElementById('bp-stage-text').textContent = `Этап к ${nextTier.tier} ур.: ${user.xp} / ${nextTier.required_xp} Сакуры`;
    document.getElementById('bp-next-text').textContent = `До ${nextTier.tier} ур.: ${left} Сакуры`;
  }

  const rewardsGrid = document.getElementById('rewards-grid');
  const trackParts = sortedRewards.map((r, idx) => {
    const reqXp = Number(r.required_xp);
    const unlocked = user.xp >= reqXp;
    const claimed = user.claimed_tiers.includes(r.tier);

    let actionHtml = `<button type="button" class="btn btn-ghost btn-sm" disabled>${UI_SVG.lock} ${reqXp} Сакуры</button>`;
    if (claimed) {
      actionHtml = `<button type="button" class="btn btn-success btn-sm" disabled>${UI_SVG.check} Получено</button>`;
    } else if (unlocked) {
      actionHtml = `<button type="button" class="btn btn-sakura btn-sm" data-action="claim-reward" data-tier="${r.tier}">Забрать награду</button>`;
    }

    const insertSlotHtml = canManageRewards
      ? `
        <button type="button" class="tier-insert-slot" data-action="insert-reward-before" data-tier="${r.tier}" title="Вставить новый уровень перед уровнем ${r.tier}">
          <span class="tier-insert-plus">+</span>
          <span class="tier-insert-hint">до ${r.tier}</span>
        </button>
      `
      : '';

    const prevTierNum = idx > 0 ? sortedRewards[idx - 1].tier : r.tier;
    const nextTierNum = idx < sortedRewards.length - 1 ? sortedRewards[idx + 1].tier : r.tier;

    const adminRowHtml = canManageRewards
      ? `
        <div class="tier-admin-row">
          <button type="button" class="icon-ctrl-btn" data-action="swap-reward" data-tier-a="${r.tier}" data-tier-b="${prevTierNum}" ${idx === 0 ? 'disabled' : ''} title="Сдвинуть влево">${UI_SVG.left}</button>
          <button type="button" class="icon-ctrl-btn" data-action="edit-reward" data-tier="${r.tier}" title="Редактировать уровень">${UI_SVG.edit}</button>
          <button type="button" class="icon-ctrl-btn del-btn" data-action="delete-reward" data-tier="${r.tier}" title="Удалить уровень">${UI_SVG.close}</button>
          <button type="button" class="icon-ctrl-btn" data-action="swap-reward" data-tier-a="${r.tier}" data-tier-b="${nextTierNum}" ${idx === sortedRewards.length - 1 ? 'disabled' : ''} title="Сдвинуть вправо">${UI_SVG.right}</button>
        </div>
      `
      : '';

    return `
      ${insertSlotHtml}
      <div class="tier-card ${unlocked ? 'unlocked' : ''} ${claimed ? 'claimed' : ''} ${r.is_premium ? 'premium' : ''}" data-tier-card="${r.tier}" ${canManageRewards ? 'draggable="true"' : ''}>
        <div>
          <div class="tier-top">
            <span class="tier-num">УРОВЕНЬ ${r.tier}</span>
            <span class="tier-cost"><img src="/static/icons/ui/sakura_currency.svg" alt="" />${reqXp}</span>
          </div>
          <div class="tier-icon-wrap">${renderRewardIconHtml(r.icon)}</div>
          <div class="tier-title">${escapeHtml(r.title)}</div>
          <div class="muted tier-desc">${escapeHtml(r.description)}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:7px;">
          ${actionHtml}
          ${adminRowHtml}
        </div>
      </div>
    `;
  });

  const addEndCardHtml = canManageRewards
    ? `
      <button type="button" class="add-tier-card" data-action="open-add-reward" title="Добавить следующий уровень в конец">
        <span class="add-tier-plus">+</span>
        <strong style="font-size:13.5px;">Добавить уровень</strong>
        <span class="muted" style="font-size:11.5px;">Уровень ${sortedRewards.length + 1}</span>
      </button>
    `
    : '';

  rewardsGrid.innerHTML = trackParts.join('') + addEndCardHtml;

  const lbEl = document.getElementById('leaderboard-list');
  if (!leaderboard.length) {
    lbEl.innerHTML = `<div class="muted" style="font-size:13px;">В рейтинге пока нет модераторов.</div>`;
  } else {
    lbEl.innerHTML = leaderboard
      .map(
        (item, idx) => `
        <div class="list-item">
          <div style="display:flex;align-items:center;gap:10px;">
            <strong style="width:28px;color:${idx === 0 ? 'var(--gold)' : idx < 3 ? 'var(--crimson-soft)' : 'var(--text-muted)'};">#${idx + 1}</strong>
            <img src="${safeAvatarUrl(item.avatar_url)}" class="avatar-sm" alt="" />
            <div>
              <strong>${escapeHtml(item.global_name || item.username)}</strong>
              <span class="role-badge role-${item.role}" style="margin-left:6px;">${roleBadgeHtml(item.role)}</span>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="muted" style="font-size:12px;">Ур. ${item.level}</span>
            <strong style="color:#ff9ec5;">${item.xp} Сакуры</strong>
          </div>
        </div>
      `
      )
      .join('');
  }

  renderTasks();

  const mySubEl = document.getElementById('my-submissions-list');
  if (!my_submissions.length) {
    mySubEl.innerHTML = `<div class="muted" style="font-size:13px;">Вы ещё не отправляли отчёты по заданиям.</div>`;
  } else {
    mySubEl.innerHTML = my_submissions
      .map((s) => {
        const stMap = {
          pending: ['st-pending', 'На проверке'],
          approved: ['st-approved', `Одобрено (+${s.task_reward})`],
          rejected: ['st-rejected', 'Отклонено'],
        };
        const [cls, label] = stMap[s.status] || ['st-pending', s.status];
        return `
          <div class="list-item">
            <div>
              <strong>${escapeHtml(s.task_title)}</strong>
              <div class="muted" style="font-size:12px;">Пруф: ${escapeHtml(s.proof)}</div>
              ${s.review_note ? `<div style="font-size:12px;color:var(--master-pink-soft);margin-top:3px;">Комментарий проверяющего: ${escapeHtml(s.review_note)}</div>` : ''}
            </div>
            <span class="status-pill ${cls}">${label}</span>
          </div>
        `;
      })
      .join('');
  }

  document.getElementById('review-queue-panel').classList.toggle('hidden', !canReview);
  document.getElementById('tasks-manage-section').classList.toggle('hidden', !canManageTasks);
  document.getElementById('owner-manage-users-grid').classList.toggle('hidden', !canManageUsers);
  document.getElementById('owner-users-panel').classList.toggle('hidden', !canManageUsers);
  document.getElementById('owner-audit-panel').classList.toggle('hidden', !canViewAudit);

  const counter = document.getElementById('pending-counter');
  if (admin && canReview) {
    const pending = admin.submissions.filter((s) => s.status === 'pending');
    counter.textContent = String(pending.length);
    counter.classList.toggle('hidden', pending.length === 0);

    const queueEl = document.getElementById('admin-queue-list');
    if (!admin.submissions.length) {
      queueEl.innerHTML = `<div class="muted" style="font-size:13px;">Заявок пока нет.</div>`;
    } else {
      queueEl.innerHTML = admin.submissions
        .map((s) => {
          const isPending = s.status === 'pending';
          return `
            <div class="list-item" style="align-items:flex-start;">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                  <strong>${escapeHtml(s.user_global_name || s.user_username)}</strong>
                  <span class="muted mono-id">(${escapeHtml(s.user_discord_id)})</span>
                </div>
                <div style="font-weight:700;color:var(--crimson-soft);">${escapeHtml(s.task_title)} (+${s.task_reward} Сакуры)</div>
                <div style="font-size:12.5px;margin-top:4px;word-break:break-all;">Пруф: <strong>${escapeHtml(s.proof)}</strong></div>
                ${s.comment ? `<div class="muted" style="font-size:12px;">Комментарий: ${escapeHtml(s.comment)}</div>` : ''}
                ${s.review_note ? `<div style="font-size:11.5px;color:var(--master-pink-soft);margin-top:3px;">Вердикт: ${escapeHtml(s.review_note)}</div>` : ''}
              </div>
              <div>
                ${
                  isPending
                    ? `<div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-success btn-sm" data-action="review-sub" data-sub-id="${s.id}" data-review-action="approve">${UI_SVG.check} Одобрить</button>
                        <button type="button" class="btn btn-danger btn-sm" data-action="review-sub" data-sub-id="${s.id}" data-review-action="reject">${UI_SVG.close} Отклонить</button>
                       </div>`
                    : `<span class="status-pill ${s.status === 'approved' ? 'st-approved' : 'st-rejected'}">${
                        s.status === 'approved' ? 'Одобрено' : 'Отклонено'
                      }</span>`
                }
              </div>
            </div>
          `;
        })
        .join('');
    }
  } else {
    counter.classList.add('hidden');
  }

  if (canManageTasks) {
    const manageEl = document.getElementById('admin-tasks-manage');
    manageEl.innerHTML = tasks
      .map((t) => {
        const cat = CAT_META[t.category] || { label: t.category };
        const metaParts = [cat.label];
        if (t.is_daily) metaParts.push('Ежедневное');
        if (t.max_slots > 0) metaParts.push(`Мест: ${t.occupied_slots}/${t.max_slots}`);
        if (t.expires_at) {
          metaParts.push(t.is_expired ? 'Истекло' : `До ${new Date(t.expires_at).toLocaleString('ru-RU')}`);
        }
        metaParts.push(t.is_active ? 'Активно' : 'Скрыто');

        return `
          <div class="list-item">
            <div style="flex:1;min-width:170px;">
              <strong>${escapeHtml(t.title)}</strong> <span style="color:var(--crimson-soft);">(+${t.reward})</span>
              <div class="muted" style="font-size:11.5px;">${metaParts.join(' • ')}</div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              <button type="button" class="btn btn-ghost btn-sm" data-action="edit-task" data-task-id="${t.id}" title="Редактировать">${UI_SVG.edit}</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-task" data-task-id="${t.id}">${t.is_active ? 'Скрыть' : 'Включить'}</button>
              <button type="button" class="btn btn-danger btn-sm" data-action="delete-task" data-task-id="${t.id}" data-task-title="${escapeAttr(t.title)}" title="Удалить задание">${UI_SVG.trash}</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  if (admin && canManageUsers) {
    renderAssignRoleQuickPerms();

    const permsLabels = {};
    (appState.permissions_meta || []).forEach((p) => {
      permsLabels[p.key] = p.short;
    });

    document.getElementById('owner-users-list').innerHTML = admin.users
      .map((u) => {
        const canDelete = u.role !== 'administrator' && u.discord_id !== appState.user.discord_id;
        const customMap = u.custom_permissions || {};
        const customPills = Object.entries(customMap)
          .map(([k, v]) => {
            const lbl = permsLabels[k] || k;
            return `<span class="perm-pill ${v ? 'perm-pill-add' : 'perm-pill-deny'}">${v ? '+' : '-'}${escapeHtml(lbl)}</span>`;
          })
          .join('');

        return `
          <div class="list-item">
            <div style="display:flex;align-items:center;gap:10px;min-width:210px;flex:1;">
              <img src="${safeAvatarUrl(u.avatar_url)}" class="avatar-sm" alt="" />
              <div>
                <strong>${escapeHtml(u.global_name || u.username)}</strong>
                <div class="muted mono-id">ID: ${escapeHtml(u.discord_id)} • ${u.xp} Сакуры</div>
                ${customPills ? `<div class="user-perm-pills">${customPills}</div>` : ''}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="role-badge role-${u.role}">${roleBadgeHtml(u.role)}</span>
              <button type="button" class="btn btn-pink btn-sm" data-action="edit-user-perms" data-discord-id="${escapeAttr(u.discord_id)}" title="Изменить роль и индивидуальные права">
                ${UI_SVG.shield} Права
              </button>
              ${
                canDelete
                  ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-user" data-discord-id="${escapeAttr(u.discord_id)}" data-user-name="${escapeAttr(u.global_name || u.username)}" title="Удалить пользователя">${UI_SVG.trash}</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');
  }

  if (admin && canViewAudit) {
    document.getElementById('owner-audit-list').innerHTML = admin.audit_logs
      .map(
        (l) => `
        <div class="list-item" style="padding:8px 11px;">
          <div style="font-size:12px;">
            <strong style="color:var(--crimson-soft);">[${escapeHtml(l.action)}]</strong> ${escapeHtml(l.details)}
            <div class="muted" style="font-size:11px;">Actor: ${escapeHtml(l.actor_discord_id)} • ${new Date(l.created_at).toLocaleString('ru-RU')}</div>
          </div>
        </div>
      `
      )
      .join('');
  }
}

function renderTasks() {
  const activeTasks = appState.tasks.filter((t) => t.is_active === 1);
  let filtered = activeTasks;
  if (currentFilter === 'daily') {
    filtered = activeTasks.filter((t) => t.is_daily === 1);
  } else if (currentFilter === 'limited') {
    filtered = activeTasks.filter((t) => t.max_slots > 0 || Boolean(t.expires_at));
  } else if (currentFilter !== 'all') {
    filtered = activeTasks.filter((t) => t.category === currentFilter);
  }

  const grid = document.getElementById('tasks-grid');
  if (!filtered.length) {
    grid.innerHTML = `<div class="muted" style="font-size:13px;">В этой категории пока нет активных заданий.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((t) => {
      const cat = CAT_META[t.category] || { label: t.category, icon: '/static/icons/ui/cat_chat.svg' };
      const modeLabel = t.is_daily ? 'Ежедневное' : t.repeatable ? 'Многоразовое' : 'Разовое';
      const dailyBadgeHtml = t.is_daily ? `<span class="daily-badge">Ежедневное</span>` : '';

      let slotsBadgeHtml = '';
      if (t.max_slots > 0) {
        const isFull = t.slots_left <= 0;
        slotsBadgeHtml = `<span class="slots-badge ${isFull ? 'slots-full' : ''}">Мест: ${t.occupied_slots}/${t.max_slots}</span>`;
      }

      let timerHtml = '';
      if (t.expires_at) {
        if (t.is_expired) {
          timerHtml = `<div class="timer-strip timer-expired"><span>Срок действия задания истёк</span></div>`;
        } else {
          timerHtml = `<div class="timer-strip"><span>До окончания:</span><strong data-countdown="${escapeAttr(t.expires_at)}" data-kind="expire">--:--:--</strong></div>`;
        }
      } else if (t.is_daily && t.daily_reset_at) {
        timerHtml = `<div class="timer-strip timer-daily"><span>Сброс через:</span><strong data-countdown="${escapeAttr(t.daily_reset_at)}" data-kind="daily">--:--:--</strong></div>`;
      }

      const btnHtml = t.can_submit
        ? `<button type="button" class="btn btn-sakura btn-sm" data-action="open-submit-task" data-task-id="${t.id}" data-task-title="${escapeAttr(t.title)}">Сдать отчёт</button>`
        : `<button type="button" class="btn btn-ghost btn-sm" disabled>${escapeHtml(t.block_reason || 'Недоступно')}</button>`;

      return `
        <div class="task-card ${t.is_daily ? 'daily-card' : ''} ${t.is_expired ? 'expired-card' : ''}">
          <div>
            <div class="task-card-top">
              <div class="task-badges-row">
                <span class="cat-badge"><img src="${cat.icon}" alt="" />${cat.label} • ${modeLabel}</span>
                ${dailyBadgeHtml}
                ${slotsBadgeHtml}
              </div>
              <span class="reward-tag"><img src="/static/icons/ui/sakura_currency.svg" alt="" />+${t.reward}</span>
            </div>
            <div style="font-weight:700;font-size:15px;margin-bottom:5px;">${escapeHtml(t.title)}</div>
            <div class="muted" style="font-size:12.5px;line-height:1.4;">${escapeHtml(t.description)}</div>
            ${timerHtml}
          </div>
          ${btnHtml}
        </div>
      `;
    })
    .join('');
}

function renderRewardIconPicker(selectedPath) {
  const picker = document.getElementById('reward-icon-picker');
  const icons = appState?.prize_icons || publicConfig?.prize_icons || [];
  const current = selectedPath || (icons[0]?.path || '/static/icons/prizes/prize_sakura_points.png');
  document.getElementById('reward-icon').value = current;

  picker.innerHTML = icons
    .map(
      (ico) => `
      <button type="button" class="icon-pick-btn ${ico.path === current ? 'selected' : ''}" data-pick-icon="${escapeAttr(ico.path)}" title="${escapeAttr(ico.label)}">
        <img src="${escapeAttr(ico.path)}" alt="${escapeAttr(ico.label)}" />
        <span>${escapeHtml(ico.label)}</span>
      </button>
    `
    )
    .join('');
}

function openAddRewardModal(insertBeforeTier = null) {
  const sorted = [...appState.rewards].sort((a, b) => a.tier - b.tier);
  const posWrap = document.getElementById('reward-insert-pos-wrap');
  const posSelect = document.getElementById('reward-insert-before');

  const options = [
    `<option value="">В конец (Уровень ${sorted.length + 1})</option>`,
    ...sorted.map(
      (r) => `<option value="${r.tier}">Перед уровнем ${r.tier} («${escapeHtml(r.title)}» — ${r.required_xp} Сакуры)</option>`
    ),
  ];
  posSelect.innerHTML = options.join('');
  posSelect.value = insertBeforeTier ? String(insertBeforeTier) : '';
  posWrap.classList.remove('hidden');

  let suggestedXp = 150;
  if (insertBeforeTier) {
    const target = sorted.find((r) => r.tier === insertBeforeTier);
    const prev = sorted.find((r) => r.tier === insertBeforeTier - 1);
    if (target && prev) {
      suggestedXp = Math.round((Number(prev.required_xp) + Number(target.required_xp)) / 2);
    } else if (target) {
      suggestedXp = Math.max(0, Math.round(Number(target.required_xp) / 2));
    }
  } else if (sorted.length) {
    suggestedXp = Number(sorted[sorted.length - 1].required_xp) + 150;
  }

  document.getElementById('reward-edit-tier').value = '';
  document.getElementById('reward-modal-heading').textContent = insertBeforeTier
    ? `Вставить уровень перед Ур. ${insertBeforeTier}`
    : `Добавить уровень ${sorted.length + 1}`;
  document.getElementById('reward-title').value = '';
  document.getElementById('reward-desc').value = '';
  document.getElementById('reward-xp').value = String(suggestedXp);
  document.getElementById('reward-premium').checked = false;
  renderRewardIconPicker('/static/icons/prizes/prize_sakura_points.png');
  document.getElementById('reward-modal').classList.add('open');
}

function openEditRewardModal(tier) {
  const item = appState.rewards.find((r) => r.tier === tier);
  if (!item) return;

  document.getElementById('reward-edit-tier').value = String(tier);
  document.getElementById('reward-insert-pos-wrap').classList.add('hidden');
  document.getElementById('reward-modal-heading').textContent = `Редактировать уровень ${tier}`;
  document.getElementById('reward-title').value = item.title;
  document.getElementById('reward-desc').value = item.description;
  document.getElementById('reward-xp').value = String(item.required_xp);
  document.getElementById('reward-premium').checked = Boolean(item.is_premium);
  renderRewardIconPicker(item.icon);
  document.getElementById('reward-modal').classList.add('open');
}

async function saveRewardTier(e) {
  e.preventDefault();
  const editTier = document.getElementById('reward-edit-tier').value.trim();
  const insertBeforeVal = document.getElementById('reward-insert-before').value.trim();

  const payload = {
    title: document.getElementById('reward-title').value.trim(),
    description: document.getElementById('reward-desc').value.trim(),
    icon: document.getElementById('reward-icon').value.trim() || '/static/icons/prizes/prize_sakura_points.png',
    required_xp: Number(document.getElementById('reward-xp').value),
    is_premium: document.getElementById('reward-premium').checked,
    insert_before_tier: !editTier && insertBeforeVal ? Number(insertBeforeVal) : null,
  };

  try {
    if (editTier) {
      await api(`/api/admin/rewards/${editTier}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast(`Уровень ${editTier} обновлён!`, 'success');
    } else {
      const res = await api('/api/admin/rewards', { method: 'POST', body: JSON.stringify(payload) });
      showToast(
        res.inserted_before ? `Новый уровень вставлен на позицию ${res.tier}!` : `Уровень ${res.tier} добавлен!`,
        'success'
      );
    }
    closeModal('reward-modal');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteRewardTier(tier) {
  const confirmed = await openActivityDialog({
    title: `Удалить уровень ${tier}?`,
    message: 'Последующие уровни Баттл-пасса сдвинутся по порядку.',
    confirmText: 'Удалить',
    danger: true,
  });
  if (!confirmed) return;

  try {
    await api(`/api/admin/rewards/${tier}`, { method: 'DELETE' });
    showToast(`Уровень ${tier} удалён`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function swapRewards(tierA, tierB) {
  if (!tierA || !tierB || tierA === tierB) return;
  try {
    await api('/api/admin/rewards/swap', {
      method: 'POST',
      body: JSON.stringify({ tier_a: tierA, tier_b: tierB }),
    });
    showToast(`Уровни ${tierA} и ${tierB} поменялись местами`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function claimReward(tier) {
  try {
    await api(`/api/rewards/${tier}/claim`, { method: 'POST' });
    showToast(`Награда уровня ${tier} получена!`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openSubmitModal(id, title) {
  document.getElementById('modal-task-id').value = String(id);
  document.getElementById('modal-task-title').textContent = title;
  document.getElementById('modal-proof').value = '';
  document.getElementById('modal-comment').value = '';
  document.getElementById('submit-modal').classList.add('open');
}

async function confirmSubmitTask(e) {
  e.preventDefault();
  const taskId = document.getElementById('modal-task-id').value;
  try {
    await api(`/api/tasks/${taskId}/submit`, {
      method: 'POST',
      body: JSON.stringify({
        proof: document.getElementById('modal-proof').value,
        comment: document.getElementById('modal-comment').value,
      }),
    });
    closeModal('submit-modal');
    showToast('Отчёт отправлен на проверку!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function reviewSub(subId, action) {
  let review_note = '';
  if (action === 'reject') {
    const res = await openActivityDialog({
      title: 'Отклонить заявку',
      message: 'Укажи причину отклонения (необязательно):',
      mode: 'prompt',
      placeholder: 'Например: нет скриншота доказательства',
      confirmText: 'Отклонить',
      danger: true,
    });
    if (res === null) return;
    review_note = res;
  }
  try {
    await api(`/api/admin/submissions/${subId}/review`, {
      method: 'POST',
      body: JSON.stringify({ action, review_note }),
    });
    showToast(action === 'approve' ? 'Заявка одобрена, Сакура начислена!' : 'Заявка отклонена', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function toggleCustomDuration(prefix) {
  const sel = document.getElementById(`${prefix}-task-duration`);
  const wrap = document.getElementById(`${prefix}-task-custom-exp-wrap`);
  if (sel && wrap) wrap.classList.toggle('hidden', sel.value !== 'custom');
}

async function createTask(e) {
  e.preventDefault();
  try {
    await api('/api/admin/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: document.getElementById('new-task-title').value,
        description: document.getElementById('new-task-desc').value,
        category: document.getElementById('new-task-cat').value,
        reward: Number(document.getElementById('new-task-reward').value),
        task_mode: document.getElementById('new-task-mode').value,
        max_slots: Number(document.getElementById('new-task-slots').value || 0),
        duration_preset: document.getElementById('new-task-duration').value,
        custom_expires_at: document.getElementById('new-task-custom-exp').value || null,
      }),
    });
    e.target.reset();
    toggleCustomDuration('new');
    showToast('Задание добавлено!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openEditTaskModal(taskId) {
  const t = appState.tasks.find((item) => item.id === taskId);
  if (!t) return;
  document.getElementById('edit-task-id').value = String(t.id);
  document.getElementById('edit-task-title').value = t.title;
  document.getElementById('edit-task-desc').value = t.description;
  document.getElementById('edit-task-cat').value = t.category;
  document.getElementById('edit-task-reward').value = String(t.reward);
  document.getElementById('edit-task-mode').value = t.is_daily ? 'daily' : t.repeatable ? 'repeatable' : 'once';
  document.getElementById('edit-task-slots').value = String(t.max_slots || 0);
  document.getElementById('edit-task-duration').value = 'keep';
  document.getElementById('edit-task-custom-exp').value = '';
  toggleCustomDuration('edit');
  document.getElementById('edit-task-modal').classList.add('open');
}

async function saveEditedTask(e) {
  e.preventDefault();
  const taskId = document.getElementById('edit-task-id').value;
  try {
    await api(`/api/admin/tasks/${taskId}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: document.getElementById('edit-task-title').value,
        description: document.getElementById('edit-task-desc').value,
        category: document.getElementById('edit-task-cat').value,
        reward: Number(document.getElementById('edit-task-reward').value),
        task_mode: document.getElementById('edit-task-mode').value,
        max_slots: Number(document.getElementById('edit-task-slots').value || 0),
        duration_preset: document.getElementById('edit-task-duration').value,
        custom_expires_at: document.getElementById('edit-task-custom-exp').value || null,
      }),
    });
    closeModal('edit-task-modal');
    showToast('Задание обновлено!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function toggleTask(taskId) {
  try {
    await api(`/api/admin/tasks/${taskId}/toggle`, { method: 'PATCH' });
    showToast('Статус задания обновлён', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteTask(taskId, taskTitle = '') {
  const confirmed = await openActivityDialog({
    title: 'Удалить задание?',
    message: `Задание «${taskTitle || '#' + taskId}» и связанные с ним заявки будут удалены. Уже начисленная Сакура сохранится.`,
    confirmText: 'Удалить задание',
    danger: true,
  });
  if (!confirmed) return;

  try {
    await api(`/api/admin/tasks/${taskId}`, { method: 'DELETE' });
    showToast('Задание удалено', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderAssignRoleQuickPerms() {
  const box = document.getElementById('assign-role-perms-box');
  if (!box || box.dataset.ready === '1') return;
  const meta = appState?.permissions_meta || [];
  box.innerHTML = meta
    .map(
      (p) => `
      <label class="perm-quick-item" title="${escapeAttr(p.description)}">
        <input type="checkbox" data-quick-perm="${escapeAttr(p.key)}" />
        <span>+${escapeHtml(p.short)}</span>
      </label>
    `
    )
    .join('');
  box.dataset.ready = '1';
}

async function assignRole(e) {
  e.preventDefault();
  const custom_permissions = {};
  document.querySelectorAll('#assign-role-perms-box input[data-quick-perm]').forEach((cb) => {
    if (cb.checked) {
      custom_permissions[cb.dataset.quickPerm] = true;
    }
  });

  try {
    await api('/api/owner/roles', {
      method: 'POST',
      body: JSON.stringify({
        discord_id: document.getElementById('role-discord-id').value.trim(),
        display_name: document.getElementById('role-display-name').value.trim(),
        role: document.getElementById('role-select').value,
        custom_permissions,
      }),
    });
    e.target.reset();
    showToast('Роль и права пользователя сохранены!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openUserPermsModal(discordId) {
  const u = appState?.admin?.users?.find((item) => item.discord_id === discordId);
  if (!u) return;

  document.getElementById('perms-user-discord-id').value = u.discord_id;
  document.getElementById('perms-user-avatar').src = safeAvatarUrl(u.avatar_url);
  document.getElementById('perms-user-name').textContent = u.global_name || u.username;
  document.getElementById('perms-user-id-label').textContent = `ID: ${u.discord_id}`;
  document.getElementById('perms-user-role').value = u.role;

  editingUserPermsDraft = {};
  const existingCustom = u.custom_permissions || {};
  (appState.permissions_meta || []).forEach((p) => {
    if (typeof existingCustom[p.key] === 'boolean') {
      editingUserPermsDraft[p.key] = existingCustom[p.key];
    } else {
      editingUserPermsDraft[p.key] = null;
    }
  });

  renderPermsMatrix();
  document.getElementById('user-perms-modal').classList.add('open');
}

function renderPermsMatrix() {
  const selectedRole = document.getElementById('perms-user-role').value;
  const roleDefaults = (appState.role_defaults || {})[selectedRole] || {};
  const isAdminRole = selectedRole === 'administrator';

  document.getElementById('perms-admin-note').classList.toggle('hidden', !isAdminRole);
  const listEl = document.getElementById('perms-matrix-list');
  listEl.classList.toggle('hidden', isAdminRole);
  if (isAdminRole) return;

  listEl.innerHTML = (appState.permissions_meta || [])
    .map((p) => {
      const val = editingUserPermsDraft[p.key];
      const defAllowed = Boolean(roleDefaults[p.key]);
      const defLabel = defAllowed ? 'По роли (Да)' : 'По роли (Нет)';

      return `
        <div class="perm-row">
          <div class="perm-row-info">
            <div class="perm-row-title">${escapeHtml(p.label)}</div>
            <div class="perm-row-desc">${escapeHtml(p.description)}</div>
          </div>
          <div class="perm-seg-group">
            <button type="button" class="perm-seg-btn ${val === null ? 'active-inherit' : ''}" data-set-perm="${escapeAttr(p.key)}" data-perm-val="inherit">${defLabel}</button>
            <button type="button" class="perm-seg-btn ${val === true ? 'active-allow' : ''}" data-set-perm="${escapeAttr(p.key)}" data-perm-val="allow">Выдать</button>
            <button type="button" class="perm-seg-btn ${val === false ? 'active-deny' : ''}" data-set-perm="${escapeAttr(p.key)}" data-perm-val="deny">Запретить</button>
          </div>
        </div>
      `;
    })
    .join('');
}

async function saveUserPermissions(e) {
  e.preventDefault();
  const discordId = document.getElementById('perms-user-discord-id').value;
  const role = document.getElementById('perms-user-role').value;
  const custom_permissions = {};
  if (role !== 'administrator') {
    Object.entries(editingUserPermsDraft).forEach(([k, v]) => {
      if (typeof v === 'boolean') {
        custom_permissions[k] = v;
      }
    });
  }

  try {
    await api(`/api/owner/users/${encodeURIComponent(discordId)}/permissions`, {
      method: 'PUT',
      body: JSON.stringify({ role, custom_permissions }),
    });
    closeModal('user-perms-modal');
    showToast('Права пользователя обновлены!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function adjustXp(e) {
  e.preventDefault();
  try {
    await api('/api/owner/adjust-xp', {
      method: 'POST',
      body: JSON.stringify({
        discord_id: document.getElementById('xp-discord-id').value.trim(),
        delta: Number(document.getElementById('xp-delta').value),
        reason: document.getElementById('xp-reason').value.trim(),
      }),
    });
    e.target.reset();
    showToast('Баланс Сакуры обновлён!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteUser(discordId, userName = '') {
  const confirmed = await openActivityDialog({
    title: 'Удалить пользователя?',
    message: `Пользователь ${userName || discordId} (ID: ${discordId}) будет полностью удалён из базы, очереди отчётов и топа.`,
    confirmText: 'Удалить',
    danger: true,
  });
  if (!confirmed) return;

  try {
    await api(`/api/owner/users/${encodeURIComponent(discordId)}`, { method: 'DELETE' });
    showToast(`Пользователь ${userName || discordId} удалён`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

function setupEvents() {
  window.addEventListener('resize', updateViewportScale);

  document.getElementById('submit-task-form').addEventListener('submit', confirmSubmitTask);
  document.getElementById('reward-form').addEventListener('submit', saveRewardTier);
  document.getElementById('create-task-form').addEventListener('submit', createTask);
  document.getElementById('edit-task-form').addEventListener('submit', saveEditedTask);
  document.getElementById('assign-role-form').addEventListener('submit', assignRole);
  document.getElementById('adjust-xp-form').addEventListener('submit', adjustXp);
  document.getElementById('user-perms-form').addEventListener('submit', saveUserPermissions);

  document.getElementById('new-task-duration').addEventListener('change', () => toggleCustomDuration('new'));
  document.getElementById('edit-task-duration').addEventListener('change', () => toggleCustomDuration('edit'));
  document.getElementById('perms-user-role').addEventListener('change', renderPermsMatrix);

  document.addEventListener('click', (e) => {
    const devBtn = e.target.closest('[data-dev-role]');
    if (devBtn) {
      devLogin(devBtn.dataset.devRole);
      return;
    }

    const tabBtn = e.target.closest('.tab-btn[data-tab]');
    if (tabBtn) {
      switchTab(tabBtn.dataset.tab);
      return;
    }

    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.closeModal);
      return;
    }

    const filterBtn = e.target.closest('[data-filter-cat]');
    if (filterBtn) {
      currentFilter = filterBtn.dataset.filterCat;
      document.querySelectorAll('#task-filter-bar button').forEach((b) => {
        const active = b.dataset.filterCat === currentFilter;
        b.classList.toggle('btn-primary', active);
        b.classList.toggle('btn-ghost', !active);
      });
      renderTasks();
      updateCountdowns();
      return;
    }

    const iconPickBtn = e.target.closest('[data-pick-icon]');
    if (iconPickBtn) {
      const path = iconPickBtn.dataset.pickIcon;
      document.getElementById('reward-icon').value = path;
      document.querySelectorAll('#reward-icon-picker .icon-pick-btn').forEach((b) => {
        b.classList.toggle('selected', b.dataset.pickIcon === path);
      });
      return;
    }

    const permSegBtn = e.target.closest('[data-set-perm]');
    if (permSegBtn) {
      const key = permSegBtn.dataset.setPerm;
      const val = permSegBtn.dataset.permVal;
      editingUserPermsDraft[key] = val === 'allow' ? true : val === 'deny' ? false : null;
      renderPermsMatrix();
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'scroll-track-left') {
      document.getElementById('bp-track-viewport')?.scrollBy({ left: -320, behavior: 'smooth' });
    } else if (action === 'scroll-track-right') {
      document.getElementById('bp-track-viewport')?.scrollBy({ left: 320, behavior: 'smooth' });
    } else if (action === 'open-add-reward') {
      openAddRewardModal(null);
    } else if (action === 'insert-reward-before') {
      openAddRewardModal(Number(btn.dataset.tier));
    } else if (action === 'edit-reward') {
      openEditRewardModal(Number(btn.dataset.tier));
    } else if (action === 'delete-reward') {
      deleteRewardTier(Number(btn.dataset.tier));
    } else if (action === 'swap-reward') {
      swapRewards(Number(btn.dataset.tierA), Number(btn.dataset.tierB));
    } else if (action === 'claim-reward') {
      claimReward(Number(btn.dataset.tier));
    } else if (action === 'open-submit-task') {
      openSubmitModal(Number(btn.dataset.taskId), btn.dataset.taskTitle || '');
    } else if (action === 'review-sub') {
      reviewSub(Number(btn.dataset.subId), btn.dataset.reviewAction);
    } else if (action === 'edit-task') {
      openEditTaskModal(Number(btn.dataset.taskId));
    } else if (action === 'toggle-task') {
      toggleTask(Number(btn.dataset.taskId));
    } else if (action === 'delete-task') {
      deleteTask(Number(btn.dataset.taskId), btn.dataset.taskTitle || '');
    } else if (action === 'edit-user-perms') {
      openUserPermsModal(btn.dataset.discordId);
    } else if (action === 'delete-user') {
      deleteUser(btn.dataset.discordId, btn.dataset.userName || '');
    }
  });

  const grid = document.getElementById('rewards-grid');
  grid.addEventListener('dragstart', (e) => {
    const card = e.target.closest('[data-tier-card]');
    if (!card) return;
    draggedTier = Number(card.dataset.tierCard);
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  grid.addEventListener('dragover', (e) => {
    const card = e.target.closest('[data-tier-card]');
    if (!card) return;
    e.preventDefault();
    card.classList.add('drag-over');
  });
  grid.addEventListener('dragleave', (e) => {
    const card = e.target.closest('[data-tier-card]');
    if (card) card.classList.remove('drag-over');
  });
  grid.addEventListener('drop', (e) => {
    const card = e.target.closest('[data-tier-card]');
    if (!card) return;
    e.preventDefault();
    card.classList.remove('drag-over');
    const targetTier = Number(card.dataset.tierCard);
    if (draggedTier && draggedTier !== targetTier) {
      const fromTier = draggedTier;
      draggedTier = null;
      swapRewards(fromTier, targetTier);
    }
  });
  grid.addEventListener('dragend', () => {
    draggedTier = null;
    document.querySelectorAll('.tier-card').forEach((c) => c.classList.remove('dragging', 'drag-over'));
  });

  const trackViewport = document.getElementById('bp-track-viewport');
  trackViewport.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      trackViewport.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    if (currentTab !== 'bp') return;
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.key === 'ArrowRight') trackViewport.scrollBy({ left: 260, behavior: 'smooth' });
    if (e.key === 'ArrowLeft') trackViewport.scrollBy({ left: -260, behavior: 'smooth' });
  });
}

function initSakuraCanvas() {
  const canvas = document.getElementById('sakura-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  let w = (canvas.width = window.innerWidth);
  let h = (canvas.height = window.innerHeight);
  window.addEventListener('resize', () => {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  });

  const colors = ['#ff2e55', '#e6193c', '#ff5ca8', '#b80c2c', '#ff8fb8'];
  const makePetal = (randomY = true) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : -14,
    size: Math.random() * 5.5 + 4,
    speedY: Math.random() * 0.85 + 0.35,
    speedX: Math.random() * 0.55 - 0.15,
    angle: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.03,
    alpha: Math.random() * 0.45 + 0.25,
    color: colors[Math.floor(Math.random() * colors.length)],
  });

  const petals = Array.from({ length: 34 }, () => makePetal(true));

  function draw() {
    ctx.clearRect(0, 0, w, h);
    for (const p of petals) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(0, -p.size);
      ctx.bezierCurveTo(p.size * 0.8, -p.size * 0.6, p.size * 0.7, p.size * 0.6, 0, p.size);
      ctx.bezierCurveTo(-p.size * 0.7, p.size * 0.6, -p.size * 0.8, -p.size * 0.6, 0, -p.size);
      ctx.fill();
      ctx.restore();

      p.y += p.speedY;
      p.x += p.speedX + Math.sin(p.y * 0.012) * 0.28;
      p.angle += p.spin;

      if (p.y > h + 20 || p.x > w + 20 || p.x < -20) {
        Object.assign(p, makePetal(false));
      }
    }
    requestAnimationFrame(draw);
  }
  draw();
}

async function init() {
  initSakuraCanvas();
  setupEvents();
  startCountdownLoop();

  publicConfig = await api('/api/config').catch(() => ({
    dev_mode: false,
    oauth_configured: false,
    discord_client_id: '',
    prize_icons: [],
  }));

  if (isRunningInDiscord()) {
    try {
      if (!publicConfig.discord_client_id) {
        throw new Error('DISCORD_CLIENT_ID не задан на сервере');
      }
      await bootDiscordActivity(publicConfig.discord_client_id);
      await refreshState();
      return;
    } catch (err) {
      console.error('Activity boot error:', err);
      showLoginScreen(`Не удалось запустить Discord Activity: ${err.message}`);
      return;
    }
  }

  const statusEl = document.getElementById('auth-status-text');
  if (publicConfig.dev_mode) {
    statusEl.textContent = 'Локальный режим разработки (вне Discord).';
    document.getElementById('dev-login-section').classList.remove('hidden');
  } else {
    statusEl.textContent = 'Приложение работает как Discord Activity. Запустите его через кнопку активностей на сервере Hanami.';
  }
}

init();
