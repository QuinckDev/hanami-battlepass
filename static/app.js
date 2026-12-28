/* =========================================================
   HANAMI BATTLE PASS — DISCORD ACTIVITY CLIENT (CSP-SAFE)
   ========================================================= */
let appState = null;
let sessionToken = null;
let discordSdk = null;
let activeParticipants = [];
let currentFilter = 'all';
let currentTab = 'bp';
let draggedTier = null;
let countdownTimer = null;
let autoRefreshPending = false;
let hasAutoScrolledTrack = false;
let petalBurstCallback = null;

const CAT_LABELS = {
  reports: 'Репорты',
  calls: 'Вызовы',
  voice: 'Войсы',
  chat: 'Чат',
  special: 'Особые',
};

const ROLE_LABELS = {
  administrator: '👑 Administrator',
  curator: '🛡️ Curator',
  moderator: '🌸 Moderator',
  owner: '👑 Administrator',
  admin: '🛡️ Curator',
};

function isRunningInDiscord() {
  const params = new URLSearchParams(window.location.search);
  return params.has('frame_id');
}

function safeAvatarUrl(rawUrl) {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('https://cdn.discordapp.com/')) {
    return `/api/avatar-proxy?url=${encodeURIComponent(rawUrl)}`;
  }
  return rawUrl;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function showToast(msg, type = 'info') {
  const box = document.getElementById('toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function openActivityDialog({
  title,
  message,
  mode = 'confirm',
  placeholder = '',
  confirmText = 'Подтвердить',
  danger = false,
}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop open';
    backdrop.style.zIndex = '130';

    const inputHtml =
      mode === 'prompt'
        ? `<div class="form-group">
             <input id="activity-dialog-input" type="text" placeholder="${escapeAttr(placeholder)}" />
           </div>`
        : '';

    backdrop.innerHTML = `
      <div class="modal-box">
        <div class="section-title" style="margin-bottom:8px;">${escapeHtml(title)}</div>
        <div class="muted" style="margin-bottom:14px;">${escapeHtml(message)}</div>
        ${inputHtml}
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-dialog-cancel>Отмена</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-crimson'}" data-dialog-ok>${escapeHtml(confirmText)}</button>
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
        cleanup(backdrop.querySelector('#activity-dialog-input')?.value || '');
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
    showGateScreen('Сессия неактивна. Перезапустите Discord Activity.', true);
    throw new Error('Unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || 'Ошибка запроса');
  }
  return data;
}

function showGateScreen(message = '', isError = false) {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('main-app').classList.add('hidden');
  const statusEl = document.getElementById('gate-status-text');
  const errEl = document.getElementById('auth-error-banner');
  if (isError) {
    if (statusEl) statusEl.textContent = 'Требуется подключение через Discord';
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.remove('hidden');
    }
  } else {
    if (statusEl && message) statusEl.textContent = message;
    if (errEl) errEl.classList.add('hidden');
  }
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
    const res = await discordSdk.commands.getInstanceConnectedParticipants();
    activeParticipants = res?.participants || [];
    renderParticipants();
    discordSdk.subscribe('ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE', (event) => {
      activeParticipants = event?.participants || [];
      renderParticipants();
    });
  } catch (_) {
    // Опционально
  }
}

function renderParticipants() {
  const box = document.getElementById('live-participants-box');
  if (!box) return;
  if (!activeParticipants || activeParticipants.length <= 1) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = activeParticipants
    .slice(0, 5)
    .map((p) => {
      const url = p.avatar
        ? `https://cdn.discordapp.com/avatars/${p.id}/${p.avatar}.png?size=64`
        : `https://cdn.discordapp.com/embed/avatars/0.png`;
      return `<img class="participant-dot" src="${safeAvatarUrl(url)}" alt="${escapeAttr(p.global_name || p.username || 'Mod')}" title="${escapeAttr(p.global_name || p.username || '')}" />`;
    })
    .join('');
}

async function devLogin(role) {
  try {
    const res = await api('/auth/dev-login', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
    sessionToken = res.session_token;
    document.getElementById('btn-logout').classList.remove('hidden');
    await refreshState();
    showToast('Вход выполнен (DEV)', 'success');
  } catch (e) {
    showToast(e.message, 'error');
  }
}

async function refreshState(silent = false) {
  try {
    appState = await api('/api/state');
    autoRefreshPending = false;
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('main-app').classList.remove('hidden');
    renderAll();
    updateCountdowns();
    if (!hasAutoScrolledTrack) {
      hasAutoScrolledTrack = true;
      setTimeout(() => scrollToCurrentTier(false), 120);
    }
    if (silent) showToast('Данные обновлены', 'info');
  } catch (e) {
    // 401 handled
  }
}

function switchTab(tab) {
  currentTab = tab;
  ['bp', 'tasks', 'top', 'admin', 'owner'].forEach((t) => {
    const sec = document.getElementById(`tab-${t}`);
    if (sec) sec.classList.toggle('hidden', t !== tab);
  });
  document.querySelectorAll('.hud-nav .nav-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  if (tab === 'bp') {
    setTimeout(() => scrollToCurrentTier(false), 60);
  }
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

  document.getElementById('hdr-avatar').src = safeAvatarUrl(user.avatar_url);
  document.getElementById('hdr-name').textContent = user.global_name;
  document.getElementById('hdr-id').textContent = `ID: ${user.discord_id}`;
  document.getElementById('hdr-level-chip').textContent = user.level;

  const roleBadge = document.getElementById('hdr-role');
  roleBadge.textContent = ROLE_LABELS[user.role] || user.role;
  roleBadge.className = `role-badge role-${user.role}`;

  document.getElementById('bp-xp').textContent = user.xp;

  const isCuratorOrAdmin = ['curator', 'administrator', 'admin', 'owner'].includes(user.role);
  const isAdministrator = ['administrator', 'owner'].includes(user.role);
  document.getElementById('tab-btn-admin').classList.toggle('hidden', !isCuratorOrAdmin);
  document.getElementById('tab-btn-owner').classList.toggle('hidden', !isAdministrator);
  document.getElementById('rewards-admin-hint').classList.toggle('hidden', !isCuratorOrAdmin);

  const sortedRewards = [...rewards].sort((a, b) => a.tier - b.tier);
  document.getElementById('bp-rank-pill').textContent = `#Уровень ${user.level} из ${sortedRewards.length}`;

  const nextTier = sortedRewards.find((r) => user.xp < r.required_xp);
  const prevTier = [...sortedRewards].reverse().find((r) => user.xp >= r.required_xp);

  if (!sortedRewards.length) {
    document.getElementById('bp-progress-fill').style.width = '0%';
    document.getElementById('bp-stage-text').textContent = 'Награды ещё не настроены';
    document.getElementById('bp-next-text').textContent = '';
  } else if (!nextTier) {
    document.getElementById('bp-progress-fill').style.width = '100%';
    document.getElementById('bp-stage-text').textContent = 'Все уровни сезона открыты!';
    document.getElementById('bp-next-text').textContent = 'Максимум 🏆';
  } else {
    const prevReq = prevTier ? Number(prevTier.required_xp) : 0;
    const span = Math.max(1, Number(nextTier.required_xp) - prevReq);
    const gained = Math.max(0, user.xp - prevReq);
    const pct = Math.min(100, Math.round((gained / span) * 100));
    const left = Math.max(0, Number(nextTier.required_xp) - user.xp);

    document.getElementById('bp-progress-fill').style.width = `${pct}%`;
    document.getElementById('bp-stage-text').textContent = `${user.xp} / ${nextTier.required_xp} 🌸`;
    document.getElementById('bp-next-text').textContent = `До ${nextTier.tier} ур.: ${left} 🌸`;
  }

  const claimable = sortedRewards.filter(
    (r) => user.xp >= Number(r.required_xp) && !user.claimed_tiers.includes(r.tier)
  );
  const claimAllBtn = document.getElementById('btn-claim-all');
  document.getElementById('claim-all-count').textContent = claimable.length;
  claimAllBtn.classList.toggle('hidden', claimable.length === 0);

  renderBattlePassRoad(sortedRewards, user, isCuratorOrAdmin);
  renderTasks();
  renderMySubmissions(my_submissions);
  renderLeaderboard(leaderboard);

  if (admin) {
    renderAdminSection(admin, tasks, isAdministrator);
  }
}

function renderBattlePassRoad(sortedRewards, user, isCuratorOrAdmin) {
  const road = document.getElementById('bp-track-road');
  const nextTargetTier = sortedRewards.find((r) => user.xp < Number(r.required_xp))?.tier || null;

  const cardsHtml = sortedRewards
    .map((r, idx) => {
      const reqXp = Number(r.required_xp);
      const prevReq = idx === 0 ? 0 : Number(sortedRewards[idx - 1].required_xp);
      const nextReq = idx < sortedRewards.length - 1 ? Number(sortedRewards[idx + 1].required_xp) : reqXp;

      const unlocked = user.xp >= reqXp;
      const claimed = user.claimed_tiers.includes(r.tier);
      const isEpic = Boolean(r.is_premium);
      const isLast = idx === sortedRewards.length - 1 && !isCuratorOrAdmin;

      let leftFill = 0;
      if (user.xp >= reqXp) {
        leftFill = 100;
      } else if (user.xp > prevReq) {
        const halfSpan = Math.max(1, reqXp - prevReq);
        const ratio = (user.xp - prevReq) / halfSpan;
        leftFill = Math.max(0, Math.min(100, Math.round((ratio - 0.5) * 200)));
      }

      let rightFill = 0;
      if (idx < sortedRewards.length - 1) {
        if (user.xp >= nextReq) {
          rightFill = 100;
        } else if (user.xp > reqXp) {
          const halfSpan = Math.max(1, nextReq - reqXp);
          const ratio = (user.xp - reqXp) / halfSpan;
          rightFill = Math.max(0, Math.min(100, Math.round(ratio * 200)));
        }
      }

      const stateClass = claimed ? 'state-claimed' : unlocked ? 'state-ready' : 'state-locked';
      const nodeClass = claimed
        ? 'claimed'
        : unlocked
          ? 'reached'
          : r.tier === nextTargetTier
            ? 'is-current-target'
            : '';

      let actionBtnHtml = `<button type="button" class="btn btn-ghost btn-sm" style="width:100%;" disabled>🔒 ${reqXp} 🌸</button>`;
      if (claimed) {
        actionBtnHtml = `<button type="button" class="btn btn-success btn-sm" style="width:100%;" disabled>✔ Получено</button>`;
      } else if (unlocked) {
        actionBtnHtml = `<button type="button" class="btn btn-crimson btn-pulse btn-sm" style="width:100%;" data-action="claim-reward" data-tier="${r.tier}">Забрать</button>`;
      }

      const adminToolsHtml = isCuratorOrAdmin
        ? `
          <div class="bp-admin-tools">
            <button type="button" class="icon-ctrl-btn" data-action="edit-reward" data-tier="${r.tier}" title="Редактировать">✏️</button>
            <button type="button" class="icon-ctrl-btn" data-action="delete-reward" data-tier="${r.tier}" title="Удалить">✕</button>
          </div>
        `
        : '';

      const reorderHtml = isCuratorOrAdmin
        ? `
          <div class="bp-reorder-row">
            <button type="button" class="icon-ctrl-btn" data-action="swap-reward" data-tier-a="${r.tier}" data-tier-b="${sortedRewards[idx - 1]?.tier || r.tier}" ${idx === 0 ? 'disabled' : ''} title="Сдвинуть влево">◀</button>
            <span class="muted" style="font-size:10px;">Ур. ${r.tier}</span>
            <button type="button" class="icon-ctrl-btn" data-action="swap-reward" data-tier-a="${r.tier}" data-tier-b="${sortedRewards[idx + 1]?.tier || r.tier}" ${idx === sortedRewards.length - 1 ? 'disabled' : ''} title="Сдвинуть вправо">▶</button>
          </div>
        `
        : '';

      const rarityLabel = isEpic ? '★ ОСОБАЯ' : `УРОВЕНЬ ${r.tier}`;

      return `
        <div class="bp-tier-col ${isLast ? 'is-last-tier' : ''}" data-tier-col="${r.tier}">
          <div class="bp-card ${stateClass} ${isEpic ? 'is-epic' : ''}" ${isCuratorOrAdmin ? `draggable="true" data-drag-tier="${r.tier}"` : ''}>
            <div>
              <div class="bp-card-top">
                <span class="bp-rarity-tag">${rarityLabel}</span>
                ${adminToolsHtml}
              </div>
              <div class="bp-card-icon-wrap">${escapeHtml(r.icon)}</div>
              <div class="bp-card-body">
                <div class="bp-card-title">${escapeHtml(r.title)}</div>
                <div class="bp-card-desc">${escapeHtml(r.description)}</div>
              </div>
            </div>
            <div class="bp-card-footer">
              ${actionBtnHtml}
              ${reorderHtml}
            </div>
          </div>

          <div class="bp-rail-zone">
            <div class="rail-seg rail-seg-left">
              <div class="rail-seg-fill" style="width:${leftFill}%"></div>
            </div>
            <div class="rail-seg rail-seg-right">
              <div class="rail-seg-fill" style="width:${rightFill}%"></div>
            </div>
            <div class="rail-node ${nodeClass}">${claimed ? '✓' : r.tier}</div>
            <div class="rail-xp-label">${reqXp} 🌸</div>
          </div>
        </div>
      `;
    })
    .join('');

  const addColHtml = isCuratorOrAdmin
    ? `
      <div class="bp-add-col">
        <button type="button" class="bp-add-card" data-action="add-reward">
          <div class="bp-add-plus">+</div>
          <div style="font-weight:800;font-size:14px;">Добавить уровень</div>
          <div class="muted" style="font-size:12px;">Уровень ${sortedRewards.length + 1}</div>
        </button>
      </div>
    `
    : '';

  road.innerHTML = cardsHtml + addColHtml;
}

function scrollToCurrentTier(smooth = true) {
  if (!appState) return;
  const viewport = document.getElementById('bp-track-viewport');
  if (!viewport) return;

  const { user, rewards } = appState;
  const sorted = [...rewards].sort((a, b) => a.tier - b.tier);
  const firstReady = sorted.find((r) => user.xp >= Number(r.required_xp) && !user.claimed_tiers.includes(r.tier));
  const nextLocked = sorted.find((r) => user.xp < Number(r.required_xp));
  const target = firstReady || nextLocked || sorted[sorted.length - 1];
  if (!target) return;

  const col = viewport.querySelector(`[data-tier-col="${target.tier}"]`);
  if (!col) return;
  const targetLeft = col.offsetLeft - viewport.clientWidth / 2 + col.clientWidth / 2;
  viewport.scrollTo({
    left: Math.max(0, targetLeft),
    behavior: smooth ? 'smooth' : 'auto',
  });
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
    grid.innerHTML = `<div class="muted">В этой категории пока нет активных заданий.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((t) => {
      const modeLabel = t.is_daily ? 'Ежедневное' : t.repeatable ? 'Многоразовое' : 'Разовое';
      const dailyBadgeHtml = t.is_daily ? `<span class="daily-badge">☀️ Ежедневное</span>` : '';

      let slotsBadgeHtml = '';
      if (t.max_slots > 0) {
        const isFull = t.slots_left <= 0;
        slotsBadgeHtml = `
          <span class="slots-badge ${isFull ? 'slots-full' : ''}">
            👥 Мест: ${t.occupied_slots}/${t.max_slots}
          </span>
        `;
      }

      let timerHtml = '';
      if (t.expires_at) {
        if (t.is_expired) {
          timerHtml = `<div class="timer-strip timer-expired"><span>⌛ Срок истёк</span></div>`;
        } else {
          timerHtml = `
            <div class="timer-strip">
              <span>⏳ Осталось:</span>
              <strong data-countdown="${escapeAttr(t.expires_at)}" data-kind="expire">--:--:--</strong>
            </div>
          `;
        }
      } else if (t.is_daily && t.daily_reset_at) {
        timerHtml = `
          <div class="timer-strip timer-daily">
            <span>🔄 Сброс через:</span>
            <strong data-countdown="${escapeAttr(t.daily_reset_at)}" data-kind="daily">--:--:--</strong>
          </div>
        `;
      }

      const btnHtml = t.can_submit
        ? `<button type="button" class="btn btn-crimson btn-sm" data-action="open-submit" data-task-id="${t.id}" data-task-title="${escapeAttr(t.title)}">Сдать отчёт</button>`
        : `<button type="button" class="btn btn-ghost btn-sm" disabled>${escapeHtml(t.block_reason || 'Недоступно')}</button>`;

      return `
        <div class="task-card ${t.is_daily ? 'daily-card' : ''} ${t.is_expired ? 'expired-card' : ''}">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px;">
              <div class="task-badges-row">
                <span class="cat-badge">${CAT_LABELS[t.category] || t.category} • ${modeLabel}</span>
                ${dailyBadgeHtml}
                ${slotsBadgeHtml}
              </div>
              <span class="reward-tag">+${t.reward} 🌸</span>
            </div>
            <div style="font-weight:800;font-size:15px;margin-bottom:5px;color:#fff;">${escapeHtml(t.title)}</div>
            <div class="muted" style="font-size:12.5px;">${escapeHtml(t.description)}</div>
            ${timerHtml}
          </div>
          ${btnHtml}
        </div>
      `;
    })
    .join('');
}

function renderMySubmissions(my_submissions) {
  const el = document.getElementById('my-submissions-list');
  if (!my_submissions.length) {
    el.innerHTML = `<div class="muted">Вы ещё не отправляли отчёты по заданиям.</div>`;
    return;
  }
  el.innerHTML = my_submissions
    .map((s) => {
      const stMap = {
        pending: ['st-pending', '⏳ На проверке'],
        approved: ['st-approved', `✅ Одобрено (+${s.task_reward} 🌸)`],
        rejected: ['st-rejected', '❌ Отклонено'],
      };
      const [cls, label] = stMap[s.status] || ['st-pending', s.status];
      return `
        <div class="list-item">
          <div>
            <strong>${escapeHtml(s.task_title)}</strong>
            <div class="muted" style="font-size:12px;">Пруф: ${escapeHtml(s.proof)}</div>
            ${s.review_note ? `<div style="font-size:12px;color:#ff9eb0;margin-top:3px;">Комментарий: ${escapeHtml(s.review_note)}</div>` : ''}
          </div>
          <span class="status-pill ${cls}">${label}</span>
        </div>
      `;
    })
    .join('');
}

function renderLeaderboard(leaderboard) {
  const spotlightBox = document.getElementById('top-spotlight-container');
  const lbEl = document.getElementById('leaderboard-list');

  if (!leaderboard.length) {
    spotlightBox.innerHTML = '';
    lbEl.innerHTML = `<div class="muted">Рейтинг пока пуст.</div>`;
    return;
  }

  const top1 = leaderboard[0];
  spotlightBox.innerHTML = `
    <div class="spotlight-banner">
      <div class="spotlight-pills">
        <span class="banner-pill pill-crimson">#Самый активный 🔥</span>
        <span class="banner-pill">#Сезон Ханами 🌸</span>
      </div>
      <div class="spotlight-grid">
        <div class="spotlight-user-box">
          <img src="${safeAvatarUrl(top1.avatar_url)}" class="spotlight-avatar" alt="leader" />
          <div>
            <div class="spotlight-name">${escapeHtml(top1.global_name || top1.username)}</div>
            <div class="spotlight-role-line">
              Роль: <span class="role-badge role-${top1.role}">${ROLE_LABELS[top1.role] || top1.role}</span>
              • Уровень ${top1.level}
            </div>
          </div>
        </div>
        <div class="spotlight-score-box">
          <div class="spotlight-score-val">${top1.xp}</div>
          <div class="spotlight-score-sub">Валюта • Сакура 🌸</div>
        </div>
      </div>
    </div>
  `;

  lbEl.innerHTML = leaderboard
    .map(
      (item, idx) => `
      <div class="list-item">
        <div style="display:flex;align-items:center;gap:12px;">
          <strong style="width:28px;color:${idx === 0 ? 'var(--gold)' : idx < 3 ? 'var(--crimson-soft)' : 'var(--text-muted)'};">#${idx + 1}</strong>
          <img src="${safeAvatarUrl(item.avatar_url)}" class="avatar-sm" alt="" />
          <div>
            <strong>${escapeHtml(item.global_name || item.username)}</strong>
            <span class="role-badge role-${item.role}" style="margin-left:6px;">${ROLE_LABELS[item.role] || item.role}</span>
          </div>
        </div>
        <div>
          <span class="muted">Ур. ${item.level}</span> • <strong style="color:var(--crimson-soft);">${item.xp} 🌸</strong>
        </div>
      </div>
    `
    )
    .join('');
}

function renderAdminSection(admin, tasks, isAdministrator) {
  const pending = admin.submissions.filter((s) => s.status === 'pending');
  const counter = document.getElementById('pending-counter');
  counter.textContent = pending.length;
  counter.classList.toggle('hidden', pending.length === 0);

  const queueEl = document.getElementById('admin-queue-list');
  if (!admin.submissions.length) {
    queueEl.innerHTML = `<div class="muted">Заявок пока нет.</div>`;
  } else {
    queueEl.innerHTML = admin.submissions
      .map((s) => {
        const isPending = s.status === 'pending';
        return `
          <div class="list-item" style="align-items:flex-start;">
            <div style="flex:1;min-width:200px;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:3px;">
                <strong>${escapeHtml(s.user_global_name)}</strong>
                <span class="muted" style="font-size:11px;">(${s.user_discord_id})</span>
              </div>
              <div style="font-weight:700;color:var(--crimson-soft);">${escapeHtml(s.task_title)} (+${s.task_reward} 🌸)</div>
              <div style="font-size:12.5px;margin-top:4px;word-break:break-all;">Пруф: <strong>${escapeHtml(s.proof)}</strong></div>
              ${s.comment ? `<div class="muted" style="font-size:12px;">Комментарий: ${escapeHtml(s.comment)}</div>` : ''}
            </div>
            <div>
              ${
                isPending
                  ? `<div style="display:flex;gap:6px;">
                      <button type="button" class="btn btn-success btn-sm" data-action="review-sub" data-sub-id="${s.id}" data-review="approve">✅ Одобрить</button>
                      <button type="button" class="btn btn-danger btn-sm" data-action="review-sub" data-sub-id="${s.id}" data-review="reject">❌ Отклонить</button>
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

  const manageEl = document.getElementById('admin-tasks-manage');
  manageEl.innerHTML = tasks
    .map((t) => {
      const metaParts = [CAT_LABELS[t.category] || t.category];
      if (t.is_daily) metaParts.push('☀️ Ежедневное');
      if (t.max_slots > 0) metaParts.push(`👥 ${t.occupied_slots}/${t.max_slots}`);
      if (t.expires_at) {
        metaParts.push(t.is_expired ? '⌛ Истекло' : `⏳ До ${new Date(t.expires_at).toLocaleString('ru-RU')}`);
      }
      metaParts.push(t.is_active ? 'Активно' : 'Скрыто');

      return `
        <div class="list-item">
          <div style="flex:1;min-width:180px;">
            <strong>${escapeHtml(t.title)}</strong> <span style="color:var(--crimson-soft);">(+${t.reward} 🌸)</span>
            <div class="muted" style="font-size:11.5px;">${metaParts.join(' • ')}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-ghost btn-sm" data-action="edit-task" data-task-id="${t.id}" title="Редактировать">✏️</button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-task" data-task-id="${t.id}">${t.is_active ? 'Скрыть' : 'Включить'}</button>
          </div>
        </div>
      `;
    })
    .join('');

  if (isAdministrator) {
    document.getElementById('owner-users-list').innerHTML = admin.users
      .map(
        (u) => `
        <div class="list-item">
          <div style="display:flex;align-items:center;gap:10px;">
            <img src="${safeAvatarUrl(u.avatar_url)}" class="avatar-sm" alt="" />
            <div>
              <strong>${escapeHtml(u.global_name)}</strong>
              <div class="muted" style="font-size:11px;">ID: ${u.discord_id} • ${u.xp} 🌸</div>
            </div>
          </div>
          <span class="role-badge role-${u.role}">${ROLE_LABELS[u.role] || u.role}</span>
        </div>
      `
      )
      .join('');

    document.getElementById('owner-audit-list').innerHTML = admin.audit_logs
      .map(
        (l) => `
        <div class="list-item" style="padding:9px 12px;">
          <div style="font-size:12px;">
            <strong style="color:var(--crimson-soft);">[${escapeHtml(l.action)}]</strong> ${escapeHtml(l.details)}
            <div class="muted" style="font-size:11px;">Actor: ${l.actor_discord_id} • ${new Date(l.created_at).toLocaleString('ru-RU')}</div>
          </div>
        </div>
      `
      )
      .join('');
  }
}

function openModal(id) { document.getElementById(id)?.classList.add('open'); }
function closeModal(id) { document.getElementById(id)?.classList.remove('open'); }

function toggleCustomDuration(prefix) {
  const select = document.getElementById(`${prefix}-task-duration`);
  const wrap = document.getElementById(`${prefix}-task-custom-exp-wrap`);
  if (select && wrap) wrap.classList.toggle('hidden', select.value !== 'custom');
}

function openAddRewardModal() {
  const sorted = [...appState.rewards].sort((a, b) => a.tier - b.tier);
  const lastXp = sorted.length ? Number(sorted[sorted.length - 1].required_xp) : 0;

  document.getElementById('reward-edit-tier').value = '';
  document.getElementById('reward-modal-heading').textContent = `➕ Добавить уровень ${sorted.length + 1}`;
  document.getElementById('reward-title').value = '';
  document.getElementById('reward-desc').value = '';
  document.getElementById('reward-icon').value = '🎁';
  document.getElementById('reward-xp').value = lastXp + 150;
  document.getElementById('reward-premium').checked = false;
  openModal('reward-modal');
}

function openEditRewardModal(tier) {
  const item = appState.rewards.find((r) => r.tier === tier);
  if (!item) return;

  document.getElementById('reward-edit-tier').value = String(tier);
  document.getElementById('reward-modal-heading').textContent = `✏️ Редактировать уровень ${tier}`;
  document.getElementById('reward-title').value = item.title;
  document.getElementById('reward-desc').value = item.description;
  document.getElementById('reward-icon').value = item.icon;
  document.getElementById('reward-xp').value = item.required_xp;
  document.getElementById('reward-premium').checked = Boolean(item.is_premium);
  openModal('reward-modal');
}

async function saveRewardTier(e) {
  e.preventDefault();
  const editTier = document.getElementById('reward-edit-tier').value.trim();
  const payload = {
    title: document.getElementById('reward-title').value.trim(),
    description: document.getElementById('reward-desc').value.trim(),
    icon: document.getElementById('reward-icon').value.trim() || '🎁',
    required_xp: Number(document.getElementById('reward-xp').value),
    is_premium: document.getElementById('reward-premium').checked,
  };
  try {
    if (editTier) {
      await api(`/api/admin/rewards/${editTier}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast(`Уровень ${editTier} обновлён!`, 'success');
    } else {
      await api('/api/admin/rewards', { method: 'POST', body: JSON.stringify(payload) });
      showToast('Новый уровень добавлен!', 'success');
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
    mode: 'confirm',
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
    showToast(`Уровни ${tierA} и ${tierB} поменялись местами!`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function claimReward(tier) {
  try {
    await api(`/api/rewards/${tier}/claim`, { method: 'POST' });
    if (petalBurstCallback) petalBurstCallback();
    showToast(`Награда ${tier} уровня получена! 🌸`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function claimAllRewards() {
  try {
    const res = await api('/api/rewards/claim-all', { method: 'POST' });
    if (petalBurstCallback) petalBurstCallback();
    showToast(`Получено наград: ${res.count}! 🌸`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openSubmitModal(taskId, taskTitle) {
  document.getElementById('modal-task-id').value = taskId;
  document.getElementById('modal-task-title').textContent = taskTitle;
  document.getElementById('modal-proof').value = '';
  document.getElementById('modal-comment').value = '';
  openModal('submit-modal');
}

async function confirmSubmitTask(e) {
  e.preventDefault();
  const taskId = document.getElementById('modal-task-id').value;
  const proof = document.getElementById('modal-proof').value;
  const comment = document.getElementById('modal-comment').value;
  try {
    await api(`/api/tasks/${taskId}/submit`, {
      method: 'POST',
      body: JSON.stringify({ proof, comment }),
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
    showToast('Задание опубликовано!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openEditTaskModal(taskId) {
  const t = appState.tasks.find((item) => item.id === taskId);
  if (!t) return;
  document.getElementById('edit-task-id').value = t.id;
  document.getElementById('edit-task-title').value = t.title;
  document.getElementById('edit-task-desc').value = t.description;
  document.getElementById('edit-task-cat').value = t.category;
  document.getElementById('edit-task-reward').value = t.reward;
  document.getElementById('edit-task-mode').value = t.is_daily ? 'daily' : t.repeatable ? 'repeatable' : 'once';
  document.getElementById('edit-task-slots').value = t.max_slots || 0;
  document.getElementById('edit-task-duration').value = 'keep';
  document.getElementById('edit-task-custom-exp').value = '';
  toggleCustomDuration('edit');
  openModal('edit-task-modal');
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

async function assignRole(e) {
  e.preventDefault();
  try {
    await api('/api/owner/roles', {
      method: 'POST',
      body: JSON.stringify({
        discord_id: document.getElementById('role-discord-id').value.trim(),
        display_name: document.getElementById('role-display-name').value.trim(),
        role: document.getElementById('role-select').value,
      }),
    });
    e.target.reset();
    showToast('Права доступа обновлены!', 'success');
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

function filterTasks(cat) {
  currentFilter = cat;
  document.querySelectorAll('#task-filter-bar button').forEach((btn) => {
    const selected = btn.dataset.cat === cat;
    btn.classList.toggle('btn-crimson', selected);
    btn.classList.toggle('btn-ghost', !selected);
  });
  renderTasks();
  updateCountdowns();
}

function setupBattlePassTrackScroll() {
  const viewport = document.getElementById('bp-track-viewport');
  if (!viewport) return;

  viewport.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        viewport.scrollLeft += e.deltaY * 1.15;
      }
    },
    { passive: false }
  );

  let isDown = false;
  let startX = 0;
  let scrollStart = 0;

  viewport.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('button, input, [draggable="true"]')) return;
    isDown = true;
    startX = e.pageX - viewport.offsetLeft;
    scrollStart = viewport.scrollLeft;
    viewport.classList.add('is-panning');
  });

  window.addEventListener('mouseup', () => {
    if (!isDown) return;
    isDown = false;
    viewport.classList.remove('is-panning');
  });

  viewport.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    e.preventDefault();
    const x = e.pageX - viewport.offsetLeft;
    viewport.scrollLeft = scrollStart - (x - startX) * 1.25;
  });

  document.getElementById('btn-scroll-left')?.addEventListener('click', () => {
    viewport.scrollBy({ left: -460, behavior: 'smooth' });
  });
  document.getElementById('btn-scroll-right')?.addEventListener('click', () => {
    viewport.scrollBy({ left: 460, behavior: 'smooth' });
  });
  document.getElementById('btn-jump-current')?.addEventListener('click', () => {
    scrollToCurrentTier(true);
  });

  const road = document.getElementById('bp-track-road');
  road.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.bp-card[data-drag-tier]');
    if (!card) return;
    draggedTier = Number(card.dataset.dragTier);
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  road.addEventListener('dragover', (e) => {
    const card = e.target.closest('.bp-card[data-drag-tier]');
    if (!card) return;
    e.preventDefault();
    card.classList.add('drag-over');
  });
  road.addEventListener('dragleave', (e) => {
    const card = e.target.closest('.bp-card[data-drag-tier]');
    if (card) card.classList.remove('drag-over');
  });
  road.addEventListener('drop', async (e) => {
    const card = e.target.closest('.bp-card[data-drag-tier]');
    if (!card) return;
    e.preventDefault();
    card.classList.remove('drag-over');
    const targetTier = Number(card.dataset.dragTier);
    if (draggedTier && draggedTier !== targetTier) {
      const from = draggedTier;
      draggedTier = null;
      await swapRewards(from, targetTier);
    }
  });
  road.addEventListener('dragend', () => {
    draggedTier = null;
    road.querySelectorAll('.bp-card').forEach((c) => c.classList.remove('dragging', 'drag-over'));
  });
}

function bindAllEvents() {
  document.querySelectorAll('.hud-nav .nav-pill').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll('[data-dev-role]').forEach((btn) => {
    btn.addEventListener('click', () => devLogin(btn.dataset.devRole));
  });

  document.getElementById('btn-refresh-state')?.addEventListener('click', () => refreshState(true));
  document.getElementById('btn-logout')?.addEventListener('click', () => {
    sessionToken = null;
    hasAutoScrolledTrack = false;
    showGateScreen('Вы вышли из тестовой сессии.', false);
  });
  document.getElementById('btn-claim-all')?.addEventListener('click', claimAllRewards);

  document.querySelectorAll('#task-filter-bar button').forEach((btn) => {
    btn.addEventListener('click', () => filterTasks(btn.dataset.cat));
  });

  document.getElementById('new-task-duration')?.addEventListener('change', () => toggleCustomDuration('new'));
  document.getElementById('edit-task-duration')?.addEventListener('change', () => toggleCustomDuration('edit'));

  document.querySelectorAll('#emoji-picker-row .emoji-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.getElementById('reward-icon').value = chip.dataset.emoji;
    });
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) bd.classList.remove('open');
    });
  });

  document.getElementById('form-create-task')?.addEventListener('submit', createTask);
  document.getElementById('form-edit-task')?.addEventListener('submit', saveEditedTask);
  document.getElementById('form-submit-task')?.addEventListener('submit', confirmSubmitTask);
  document.getElementById('form-save-reward')?.addEventListener('submit', saveRewardTier);
  document.getElementById('form-assign-role')?.addEventListener('submit', assignRole);
  document.getElementById('form-adjust-xp')?.addEventListener('submit', adjustXp);

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'claim-reward') {
      claimReward(Number(btn.dataset.tier));
    } else if (action === 'add-reward') {
      openAddRewardModal();
    } else if (action === 'edit-reward') {
      openEditRewardModal(Number(btn.dataset.tier));
    } else if (action === 'delete-reward') {
      deleteRewardTier(Number(btn.dataset.tier));
    } else if (action === 'swap-reward') {
      swapRewards(Number(btn.dataset.tierA), Number(btn.dataset.tierB));
    } else if (action === 'open-submit') {
      openSubmitModal(Number(btn.dataset.taskId), btn.dataset.taskTitle || '');
    } else if (action === 'review-sub') {
      reviewSub(Number(btn.dataset.subId), btn.dataset.review);
    } else if (action === 'edit-task') {
      openEditTaskModal(Number(btn.dataset.taskId));
    } else if (action === 'toggle-task') {
      toggleTask(Number(btn.dataset.taskId));
    }
  });

  document.addEventListener('keydown', (e) => {
    if (currentTab !== 'bp') return;
    if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    const viewport = document.getElementById('bp-track-viewport');
    if (!viewport) return;
    if (e.key === 'ArrowRight') viewport.scrollBy({ left: 260, behavior: 'smooth' });
    if (e.key === 'ArrowLeft') viewport.scrollBy({ left: -260, behavior: 'smooth' });
  });

  setupBattlePassTrackScroll();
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

  const colors = ['#ff2e55', '#e6193c', '#ff5c7c', '#b80c2c', '#ff8fa3'];
  const makePetal = (randomY = true) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : -20,
    size: Math.random() * 5 + 3.5,
    speedY: Math.random() * 0.9 + 0.35,
    speedX: Math.random() * 0.6 - 0.15,
    angle: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.035,
    sway: Math.random() * 1.4,
    alpha: Math.random() * 0.45 + 0.35,
    color: colors[Math.floor(Math.random() * colors.length)],
    burst: false,
  });

  const petals = Array.from({ length: 34 }, () => makePetal(true));

  petalBurstCallback = () => {
    for (let i = 0; i < 24; i++) {
      const p = makePetal(false);
      p.x = w * 0.5 + (Math.random() - 0.5) * 260;
      p.y = h * 0.45 + (Math.random() - 0.5) * 80;
      p.speedX = (Math.random() - 0.5) * 5;
      p.speedY = Math.random() * -3.5 - 0.8;
      p.alpha = 0.95;
      p.burst = true;
      petals.push(p);
    }
  };

  function drawPetal(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    ctx.globalAlpha = p.alpha;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.moveTo(0, -p.size);
    ctx.bezierCurveTo(p.size * 0.9, -p.size * 0.6, p.size * 0.85, p.size * 0.7, 0, p.size);
    ctx.bezierCurveTo(-p.size * 0.85, p.size * 0.7, -p.size * 0.9, -p.size * 0.6, 0, -p.size);
    ctx.fill();
    ctx.restore();
  }

  function frame() {
    ctx.clearRect(0, 0, w, h);
    for (let i = petals.length - 1; i >= 0; i--) {
      const p = petals[i];
      p.angle += p.spin;
      if (p.burst) {
        p.speedY += 0.09;
        p.x += p.speedX;
        p.y += p.speedY;
        p.alpha -= 0.012;
        if (p.alpha <= 0.02) {
          petals.splice(i, 1);
          continue;
        }
      } else {
        p.x += p.speedX + Math.sin(p.angle) * 0.35 * p.sway;
        p.y += p.speedY;
        if (p.y > h + 20 || p.x > w + 25 || p.x < -25) {
          Object.assign(p, makePetal(false));
        }
      }
      drawPetal(p);
    }
    requestAnimationFrame(frame);
  }
  frame();
}

async function init() {
  bindAllEvents();
  initSakuraCanvas();
  startCountdownLoop();

  const cfg = await api('/api/config').catch(() => ({
    dev_mode: false,
    oauth_configured: false,
    discord_client_id: '',
  }));

  if (isRunningInDiscord()) {
    try {
      showGateScreen('Авторизация в Discord Activity...');
      if (!cfg.discord_client_id) {
        throw new Error('DISCORD_CLIENT_ID не задан на сервере');
      }
      await bootDiscordActivity(cfg.discord_client_id);
      await refreshState();
      return;
    } catch (err) {
      console.error('Activity boot error:', err);
      showGateScreen(`Не удалось запустить Discord Activity: ${err.message}`, true);
      return;
    }
  }

  if (cfg.dev_mode) {
    document.getElementById('dev-login-section').classList.remove('hidden');
    showGateScreen('Локальный просмотр (вне Discord). Выбери роль для теста:', false);
  } else {
    showGateScreen(
      'Это приложение работает строго как Discord Activity. Открой его через кнопку активностей в канале сервера Hanami.',
      true
    );
  }
}

init();
