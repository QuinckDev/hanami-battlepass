let appState = null;
let sessionToken = null;
let discordSdk = null;
let activeParticipants = [];
let currentFilter = 'all';
let draggedTier = null;
let countdownTimer = null;
let autoRefreshPending = false;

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

function showToast(msg, type = 'info') {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

// Внутриигровые замены confirm() / prompt() — системные диалоги в Discord Activity заблокированы
function openActivityDialog({ title, message, mode = 'confirm', placeholder = '', confirmText = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop open';
    backdrop.style.zIndex = '120';

    const inputHtml =
      mode === 'prompt'
        ? `<div class="form-group">
             <input id="activity-dialog-input" type="text" placeholder="${escapeAttr(placeholder)}" />
           </div>`
        : '';

    backdrop.innerHTML = `
      <div class="modal-box">
        <div class="section-title" style="margin-bottom:8px;">${escapeHtml(title)}</div>
        <div class="muted" style="margin-bottom:16px;">${escapeHtml(message)}</div>
        ${inputHtml}
        <div style="display:flex;gap:10px;justify-content:flex-end;">
          <button type="button" class="btn btn-ghost" data-dialog-cancel>Отмена</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-dialog-ok>${escapeHtml(confirmText)}</button>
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

async function api(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (sessionToken) {
    headers['Authorization'] = `Bearer ${sessionToken}`;
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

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

  // Подписка на список участников, которые сейчас в этой же Activity
  try {
    const res = await discordSdk.commands.getInstanceConnectedParticipants();
    activeParticipants = res?.participants || [];
    discordSdk.subscribe('ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE', (event) => {
      activeParticipants = event?.participants || [];
    });
  } catch (_) {
    // Не критично, если канал не поддерживает участников
  }
}

async function init() {
  initSnow();
  startCountdownLoop();

  const cfg = await api('/api/config').catch(() => ({
    dev_mode: false,
    oauth_configured: false,
    discord_client_id: '',
  }));

  // Скрываем старую браузерную кнопку OAuth — работаем строго под Activity
  const oauthBtn = document.getElementById('discord-oauth-btn');
  if (oauthBtn) oauthBtn.classList.add('hidden');
  const oauthHint = document.getElementById('oauth-hint');
  if (oauthHint) oauthHint.classList.add('hidden');

  if (isRunningInDiscord()) {
    try {
      if (!cfg.discord_client_id) {
        throw new Error('DISCORD_CLIENT_ID не задан на сервере');
      }
      await bootDiscordActivity(cfg.discord_client_id);
      await refreshState();
      return;
    } catch (err) {
      console.error('Activity boot error:', err);
      showLoginScreen(`Не удалось запустить Discord Activity: ${err.message}`);
      return;
    }
  }

  // Открыто в обычном браузере вне Discord
  if (cfg.dev_mode) {
    document.getElementById('dev-login-section').classList.remove('hidden');
    showLoginScreen('Режим локальной разработки (вне Discord). Выбери тестовую роль ниже.');
  } else {
    showLoginScreen(
      'Это приложение работает только как Discord Activity. Запусти его через кнопку активностей на сервере Hanami.'
    );
  }
}

function showLoginScreen(message = '') {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('main-app').classList.add('hidden');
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
    showToast('Вход выполнен в режиме разработчика', 'success');
  } catch (e) {
    showToast(e.message, 'error');
  }
}

async function logout() {
  sessionToken = null;
  showLoginScreen('Вы вышли из сессии.');
}

async function refreshState() {
  try {
    appState = await api('/api/state');
    autoRefreshPending = false;
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('main-app').classList.remove('hidden');
    renderAll();
    updateCountdowns();
  } catch (e) {
    // 401 уже обработан в api()
  }
}

function switchTab(tab) {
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
  if (days > 0) {
    return `${days}д ${pad(hours)}ч ${pad(mins)}м ${pad(secs)}с`;
  }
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

  // Header
  document.getElementById('hdr-avatar').src = user.avatar_url;
  document.getElementById('hdr-name').textContent = user.global_name;
  document.getElementById('hdr-id').textContent = `Discord ID: ${user.discord_id}`;
  const roleBadge = document.getElementById('hdr-role');
  roleBadge.textContent = ROLE_LABELS[user.role] || user.role;
  roleBadge.className = `role-badge role-${user.role}`;

  // Role-based tab visibility
  const isCuratorOrAdmin =
    user.role === 'curator' || user.role === 'administrator' || user.role === 'admin' || user.role === 'owner';
  const isAdministrator = user.role === 'administrator' || user.role === 'owner';
  document.getElementById('tab-btn-admin').classList.toggle('hidden', !isCuratorOrAdmin);
  document.getElementById('tab-btn-owner').classList.toggle('hidden', !isAdministrator);
  document.getElementById('rewards-admin-hint').classList.toggle('hidden', !isCuratorOrAdmin);

  // Dynamic Battle Pass Progress
  document.getElementById('bp-level').textContent = user.level;
  document.getElementById('bp-total-levels').textContent = `из ${rewards.length}`;
  document.getElementById('bp-xp').textContent = user.xp;

  const sortedRewards = [...rewards].sort((a, b) => a.tier - b.tier);
  const nextTier = sortedRewards.find((r) => user.xp < r.required_xp);
  const prevTier = [...sortedRewards].reverse().find((r) => user.xp >= r.required_xp);

  if (!sortedRewards.length) {
    document.getElementById('bp-progress-fill').style.width = '0%';
    document.getElementById('bp-stage-text').textContent = 'Уровни Баттл-пасса ещё не добавлены в БД';
    document.getElementById('bp-next-text').textContent = isCuratorOrAdmin ? 'Нажми «+» ниже, чтобы создать 1-й уровень' : 'Ожидаем настройку сезона';
  } else if (!nextTier) {
    document.getElementById('bp-progress-fill').style.width = '100%';
    document.getElementById('bp-stage-text').textContent = 'Все уровни сезона открыты!';
    document.getElementById('bp-next-text').textContent = 'Максимум достигнут 🏆';
  } else {
    const prevReq = prevTier ? prevTier.required_xp : 0;
    const span = Math.max(1, nextTier.required_xp - prevReq);
    const gainedInStage = Math.max(0, user.xp - prevReq);
    const pct = Math.min(100, Math.round((gainedInStage / span) * 100));
    const left = Math.max(0, nextTier.required_xp - user.xp);

    document.getElementById('bp-progress-fill').style.width = `${pct}%`;
    document.getElementById('bp-stage-text').textContent = `Этап к ${nextTier.tier} ур.: ${user.xp} / ${nextTier.required_xp} 🌸`;
    document.getElementById('bp-next-text').textContent = `До ${nextTier.tier} уровня: ${left} 🌸`;
  }

  // Rewards grid
  const rewardsGrid = document.getElementById('rewards-grid');
  const cardsHtml = sortedRewards
    .map((r, idx) => {
      const reqXp = Number(r.required_xp);
      const unlocked = user.xp >= reqXp;
      const claimed = user.claimed_tiers.includes(r.tier);

      let actionHtml = `<button class="btn btn-ghost btn-sm" disabled>Нужно ${reqXp} 🌸</button>`;
      if (claimed) {
        actionHtml = `<button class="btn btn-success btn-sm" disabled>✔ Получено</button>`;
      } else if (unlocked) {
        actionHtml = `<button class="btn btn-sakura btn-sm" onclick="claimReward(${r.tier})">Забрать награду</button>`;
      }

      const adminCornerHtml = isCuratorOrAdmin
        ? `
          <div class="tier-admin-corner">
            <button type="button" class="icon-ctrl-btn" title="Редактировать приз и цену" onclick="openEditRewardModal(${r.tier})">✏️</button>
            <button type="button" class="icon-ctrl-btn del-btn" title="Удалить уровень" onclick="deleteRewardTier(${r.tier})">✕</button>
          </div>
        `
        : '';

      const reorderBarHtml = isCuratorOrAdmin
        ? `
          <div class="tier-reorder-bar">
            <button type="button" class="icon-ctrl-btn" title="Поменять с предыдущим уровнем" ${idx === 0 ? 'disabled' : ''} onclick="swapRewards(${r.tier}, ${sortedRewards[idx - 1]?.tier || r.tier})">◀</button>
            <span class="muted" style="font-size:11px;">Место / Цена</span>
            <button type="button" class="icon-ctrl-btn" title="Поменять со следующим уровнем" ${idx === sortedRewards.length - 1 ? 'disabled' : ''} onclick="swapRewards(${r.tier}, ${sortedRewards[idx + 1]?.tier || r.tier})">▶</button>
          </div>
        `
        : '';

      const dragAttrs = isCuratorOrAdmin
        ? `draggable="true" ondragstart="onTierDragStart(event, ${r.tier})" ondragover="onTierDragOver(event)" ondragleave="onTierDragLeave(event)" ondrop="onTierDrop(event, ${r.tier})" ondragend="onTierDragEnd(event)"`
        : '';

      return `
        <div class="tier-card ${unlocked ? 'unlocked' : ''} ${claimed ? 'claimed' : ''} ${r.is_premium ? 'premium' : ''} ${isCuratorOrAdmin ? 'admin-editable' : ''}" ${dragAttrs}>
          ${adminCornerHtml}
          <div>
            <div class="tier-top">
              <span class="tier-num">УРОВЕНЬ ${r.tier}</span>
              <span class="tier-cost">${reqXp} 🌸</span>
            </div>
            <div style="font-size:28px;margin:10px 0 6px;">${r.icon}</div>
            <div style="font-weight:700;font-size:15px;margin-bottom:4px;">${escapeHtml(r.title)}</div>
            <div class="muted" style="font-size:12px;">${escapeHtml(r.description)}</div>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${actionHtml}
            ${reorderBarHtml}
          </div>
        </div>
      `;
    })
    .join('');

  const addSquareHtml = isCuratorOrAdmin
    ? `
      <div class="add-tier-card" onclick="openAddRewardModal()" title="Добавить следующий уровень Баттл-пасса">
        <div class="add-tier-plus">+</div>
        <div style="font-weight:700;font-size:14px;">Добавить уровень</div>
        <div class="muted" style="font-size:12px;">Уровень ${sortedRewards.length + 1}</div>
      </div>
    `
    : '';

  if (!sortedRewards.length) {
    const emptyMsgHtml = isCuratorOrAdmin
      ? `
        <div class="empty-rewards-box" style="margin-bottom:4px;">
          <div style="font-size:28px;margin-bottom:6px;">❄️</div>
          <div style="font-weight:700;font-size:15px;margin-bottom:4px;">Уровни Баттл-пасса пока отсутствуют</div>
          <div class="muted">База данных пуста. Создай первый уровень сезона через карточку «+» ниже — все уровни сохраняются в БД.</div>
        </div>
      `
      : `
        <div class="empty-rewards-box">
          <div style="font-size:32px;margin-bottom:8px;">❄️</div>
          <div style="font-weight:700;font-size:15px;margin-bottom:4px;">Уровни Баттл-пасса пока отсутствуют</div>
          <div class="muted">Сезон ещё не заполнен наградами. Как только администратор или куратор добавят уровни в базу данных, они появятся здесь.</div>
        </div>
      `;
    rewardsGrid.innerHTML = emptyMsgHtml + addSquareHtml;
  } else {
    rewardsGrid.innerHTML = cardsHtml + addSquareHtml;
  }

  // Leaderboard
  const lbEl = document.getElementById('leaderboard-list');
  lbEl.innerHTML = leaderboard
    .map(
      (item, idx) => `
      <div class="list-item">
        <div style="display:flex;align-items:center;gap:12px;">
          <strong style="width:26px;color:${idx === 0 ? 'var(--gold)' : 'var(--cyan-soft)'};">#${idx + 1}</strong>
          <img src="${item.avatar_url}" class="avatar-img" style="width:32px;height:32px;" />
          <div>
            <strong>${escapeHtml(item.global_name || item.username)}</strong>
            <span class="role-badge role-${item.role}" style="margin-left:6px;">${ROLE_LABELS[item.role] || item.role}</span>
          </div>
        </div>
        <div>
          <span class="muted">Ур. ${item.level}</span> • <strong style="color:#ff9ec5;">${item.xp} 🌸</strong>
        </div>
      </div>
    `
    )
    .join('');

  // Tasks list
  renderTasks();

  // My Submissions
  const mySubEl = document.getElementById('my-submissions-list');
  if (!my_submissions.length) {
    mySubEl.innerHTML = `<div class="muted">Вы ещё не отправляли отчёты по заданиям.</div>`;
  } else {
    mySubEl.innerHTML = my_submissions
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
              ${s.review_note ? `<div style="font-size:12px;color:var(--cyan-soft);margin-top:3px;">Комментарий проверяющего: ${escapeHtml(s.review_note)}</div>` : ''}
            </div>
            <span class="status-pill ${cls}">${label}</span>
          </div>
        `;
      })
      .join('');
  }

  // Curator & Administrator data
  if (admin) {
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
              <div style="flex:1;min-width:220px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                  <strong>${escapeHtml(s.user_global_name)}</strong>
                  <span class="muted" style="font-size:11px;">(${s.user_discord_id})</span>
                </div>
                <div style="font-weight:600;color:var(--cyan-soft);">${escapeHtml(s.task_title)} (+${s.task_reward} 🌸)</div>
                <div style="font-size:13px;margin-top:4px;word-break:break-all;">Пруф: <strong>${escapeHtml(s.proof)}</strong></div>
                ${s.comment ? `<div class="muted" style="font-size:12px;">Комментарий: ${escapeHtml(s.comment)}</div>` : ''}
              </div>
              <div>
                ${
                  isPending
                    ? `<div style="display:flex;gap:8px;">
                        <button class="btn btn-success btn-sm" onclick="reviewSub(${s.id}, 'approve')">✅ Одобрить</button>
                        <button class="btn btn-danger btn-sm" onclick="reviewSub(${s.id}, 'reject')">❌ Отклонить</button>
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

    // Manage tasks
    const manageEl = document.getElementById('admin-tasks-manage');
    manageEl.innerHTML = tasks
      .map((t) => {
        const metaParts = [CAT_LABELS[t.category] || t.category];
        if (t.is_daily) metaParts.push('☀️ Ежедневное');
        if (t.max_slots > 0) metaParts.push(`👥 Мест: ${t.occupied_slots}/${t.max_slots}`);
        if (t.expires_at) {
          metaParts.push(t.is_expired ? '⌛ Истекло' : `⏳ До ${new Date(t.expires_at).toLocaleString('ru-RU')}`);
        }
        metaParts.push(t.is_active ? 'Активно' : 'Скрыто');

        return `
          <div class="list-item">
            <div style="flex:1;min-width:200px;">
              <strong>${escapeHtml(t.title)}</strong> <span style="color:#ff9ec5;">(+${t.reward} 🌸)</span>
              <div class="muted" style="font-size:12px;">${metaParts.join(' • ')}</div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-ghost btn-sm" onclick="openEditTaskModal(${t.id})" title="Редактировать">✏️</button>
              <button class="btn btn-ghost btn-sm" onclick="toggleTask(${t.id})">${t.is_active ? 'Скрыть' : 'Включить'}</button>
            </div>
          </div>
        `;
      })
      .join('');

    // Administrator lists
    if (isAdministrator) {
      document.getElementById('owner-users-list').innerHTML = admin.users
        .map(
          (u) => `
          <div class="list-item">
            <div style="display:flex;align-items:center;gap:10px;">
              <img src="${u.avatar_url}" class="avatar-img" style="width:32px;height:32px;" />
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
          <div class="list-item" style="padding:10px 12px;">
            <div style="font-size:12px;">
              <strong style="color:var(--cyan-soft);">[${escapeHtml(l.action)}]</strong> ${escapeHtml(l.details)}
              <div class="muted" style="font-size:11px;">Actor: ${l.actor_discord_id} • ${new Date(l.created_at).toLocaleString()}</div>
            </div>
          </div>
        `
        )
        .join('');
    }
  }
}

// ==========================================
// REWARDS TRACK CURATOR / ADMINISTRATOR ACTIONS
// ==========================================

function pickRewardEmoji(emoji) {
  document.getElementById('reward-icon').value = emoji;
}

function openAddRewardModal() {
  const sorted = [...appState.rewards].sort((a, b) => a.tier - b.tier);
  const lastXp = sorted.length ? Number(sorted[sorted.length - 1].required_xp) : 0;

  document.getElementById('reward-edit-tier').value = '';
  document.getElementById('reward-modal-heading').textContent = `➕ Добавить уровень ${sorted.length + 1}`;
  document.getElementById('reward-title').value = '';
  document.getElementById('reward-desc').value = '';
  document.getElementById('reward-icon').value = '🎁';
  document.getElementById('reward-xp').value = sorted.length ? lastXp + 150 : 100;
  document.getElementById('reward-premium').checked = false;
  document.getElementById('reward-modal').classList.add('open');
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
  document.getElementById('reward-modal').classList.add('open');
}

function closeRewardModal() {
  document.getElementById('reward-modal').classList.remove('open');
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
      await api(`/api/admin/rewards/${editTier}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      showToast(`Уровень ${editTier} обновлён!`, 'success');
    } else {
      await api('/api/admin/rewards', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showToast('Новый уровень добавлен в Баттл-пасс!', 'success');
    }
    closeRewardModal();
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
  if (tierA === tierB) return;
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

function onTierDragStart(e, tier) {
  draggedTier = tier;
  e.currentTarget.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}

function onTierDragOver(e) {
  e.preventDefault();
  e.currentTarget.classList.add('drag-over');
}

function onTierDragLeave(e) {
  e.currentTarget.classList.remove('drag-over');
}

async function onTierDrop(e, targetTier) {
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  if (draggedTier && draggedTier !== targetTier) {
    const fromTier = draggedTier;
    draggedTier = null;
    await swapRewards(fromTier, targetTier);
  }
}

function onTierDragEnd(e) {
  e.currentTarget.classList.remove('dragging');
  document.querySelectorAll('.tier-card').forEach((c) => c.classList.remove('drag-over'));
}

// ==========================================
// TASKS & SUBMISSIONS
// ==========================================

function filterTasks(cat) {
  currentFilter = cat;
  document.querySelectorAll('#task-filter-bar button').forEach((btn) => {
    const isSelected = btn.dataset.cat === cat;
    btn.classList.toggle('btn-primary', isSelected);
    btn.classList.toggle('btn-ghost', !isSelected);
  });
  renderTasks();
  updateCountdowns();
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
            👥 Мест: ${t.occupied_slots}/${t.max_slots} (ост. ${t.slots_left})
          </span>
        `;
      }

      let timerHtml = '';
      if (t.expires_at) {
        if (t.is_expired) {
          timerHtml = `<div class="timer-strip timer-expired"><span>⌛ Срок действия задания истёк</span></div>`;
        } else {
          timerHtml = `
            <div class="timer-strip">
              <span>⏳ До окончания:</span>
              <strong data-countdown="${escapeAttr(t.expires_at)}" data-kind="expire">--:--:--</strong>
            </div>
          `;
        }
      } else if (t.is_daily && t.daily_reset_at) {
        timerHtml = `
          <div class="timer-strip timer-daily">
            <span>🔄 Обновление через:</span>
            <strong data-countdown="${escapeAttr(t.daily_reset_at)}" data-kind="daily">--:--:--</strong>
          </div>
        `;
      }

      const btnHtml = t.can_submit
        ? `<button class="btn btn-primary btn-sm" onclick="openSubmitModal(${t.id}, '${escapeAttr(t.title)}')">Сдать отчёт</button>`
        : `<button class="btn btn-ghost btn-sm" disabled>${escapeHtml(t.block_reason || 'Недоступно')}</button>`;

      return `
        <div class="task-card ${t.is_daily ? 'daily-card' : ''} ${t.is_expired ? 'expired-card' : ''}">
          <div>
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;">
              <div class="task-badges-row">
                <span class="cat-badge">${CAT_LABELS[t.category] || t.category} • ${modeLabel}</span>
                ${dailyBadgeHtml}
                ${slotsBadgeHtml}
              </div>
              <span class="reward-tag">+${t.reward} 🌸</span>
            </div>
            <div style="font-weight:700;font-size:16px;margin-bottom:6px;">${escapeHtml(t.title)}</div>
            <div class="muted" style="font-size:13px;">${escapeHtml(t.description)}</div>
            ${timerHtml}
          </div>
          ${btnHtml}
        </div>
      `;
    })
    .join('');
}

function toggleCustomDuration(prefix) {
  const select = document.getElementById(`${prefix}-task-duration`);
  const wrap = document.getElementById(`${prefix}-task-custom-exp-wrap`);
  wrap.classList.toggle('hidden', select.value !== 'custom');
}

function openSubmitModal(id, title) {
  document.getElementById('modal-task-id').value = id;
  document.getElementById('modal-task-title').textContent = title;
  document.getElementById('modal-proof').value = '';
  document.getElementById('modal-comment').value = '';
  document.getElementById('submit-modal').classList.add('open');
}

function closeSubmitModal() {
  document.getElementById('submit-modal').classList.remove('open');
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
    closeSubmitModal();
    showToast('Отчёт отправлен на проверку!', 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function claimReward(tier) {
  try {
    await api(`/api/rewards/${tier}/claim`, { method: 'POST' });
    showToast(`Награда ${tier} уровня получена!`, 'success');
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
    showToast('Задание добавлено в Баттл-пасс!', 'success');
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
  document.getElementById('edit-task-modal').classList.add('open');
}

function closeEditTaskModal() {
  document.getElementById('edit-task-modal').classList.remove('open');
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
    closeEditTaskModal();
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

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str ?? '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function initSnow() {
  const canvas = document.getElementById('snow-canvas');
  const ctx = canvas.getContext('2d');
  let w = (canvas.width = window.innerWidth);
  let h = (canvas.height = window.innerHeight);
  window.addEventListener('resize', () => {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  });
  const flakes = Array.from({ length: 48 }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: Math.random() * 2.2 + 0.8,
    s: Math.random() * 0.7 + 0.25,
  }));
  function draw() {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(200, 238, 255, 0.45)';
    ctx.beginPath();
    for (const f of flakes) {
      ctx.moveTo(f.x, f.y);
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      f.y += f.s;
      if (f.y > h) {
        f.y = -4;
        f.x = Math.random() * w;
      }
    }
    ctx.fill();
    requestAnimationFrame(draw);
  }
  draw();
}

init();