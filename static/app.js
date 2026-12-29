/* =========================================================
   HANAMI BATTLE PASS v3.0 — DISCORD ACTIVITY CLIENT
   - Proportional Auto-Scaling (Non-Fullscreen & Discord PiP)
   - Native Mobile Portrait Mode (iOS / Android)
   - 32 Custom Hanami Medallion Icons (Zero System Emojis)
   - 100% CSP-Safe (No Inline Event Handlers)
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
let currentStageScale = 1;
let bpTrackScale = 1;
let bpResizeObserver = null;

const ICON_VERSION = '3.8';

const ICON_LABELS = {
  // Призовые медальоны
  prize_hanami_coin: 'Монеты Ханами',
  prize_mod_points: 'Поинты модерации',
  prize_warn_clear: 'Снятие выговора',
  prize_norm_discount: 'Скидка на норму',
  prize_coupon: 'Купон в магазин',
  prize_kurilka: 'Комната Курилка',
  prize_avatar_decor: 'Украшение Discord',
  prize_sticker: 'Свой стикер / эмодзи',
  prize_tg_premium: 'Telegram Premium',
  prize_booster_2x: 'Бустер x2 поинтов',
  prize_roulette: 'Рулетка призов',
  prize_vacation: 'Отпуск / Выходной',
  prize_elite: 'Роль Elite',
  prize_nitro: 'Discord Nitro',
  prize_crown_role: 'Кастомная роль',
  prize_blessed: 'Роль Blessed',
  prize_master_shield: 'Роль Master',
  prize_rebrand: 'Ребрендинг комнаты',
  // Иконки активности и интерфейса (единый стиль)
  ui_sakura: 'Сакура Hanami',
  ui_chest: 'Сундук Ханами',
  ui_trophy: 'Кубок сезона',
  ui_fire: 'Огонь / Активность',
  ui_level_up: 'Уровень вверх',
  ui_target: 'Прицел / Репорты',
  ui_duel: 'Катаны / Особое',
  ui_mic: 'Микрофон / Вызовы',
  ui_bell: 'Задания / Уведомление',
  ui_timer: 'Таймер / Срочно',
};

const DEFAULT_ICON_KEYS = [
  'prize_hanami_coin',
  'prize_mod_points',
  'prize_warn_clear',
  'prize_norm_discount',
  'prize_coupon',
  'prize_kurilka',
  'prize_avatar_decor',
  'prize_sticker',
  'prize_tg_premium',
  'prize_booster_2x',
  'prize_roulette',
  'prize_vacation',
  'prize_elite',
  'prize_nitro',
  'prize_crown_role',
  'prize_blessed',
  'prize_master_shield',
  'prize_rebrand',
  'ui_sakura',
  'ui_chest',
  'ui_trophy',
  'ui_fire',
  'ui_level_up',
  'ui_target',
  'ui_duel',
  'ui_mic',
  'ui_bell',
  'ui_timer',
];

function getIconList() {
  const keys = Array.isArray(appState?.available_icons) && appState.available_icons.length
    ? appState.available_icons
    : DEFAULT_ICON_KEYS;
  return keys.map((key) => ({
    key,
    label: ICON_LABELS[key] || key.replace(/^(prize|ui)_/, '').replace(/[_-]+/g, ' '),
  }));
}

// Автоматический маппинг старых эмодзи и старых ключей иконок из БД на новые файлы
const LEGACY_ICON_MAP = {
  // Старые Unicode-эмодзи
  '\u2744\uFE0F': 'ui_sakura',
  '\u2744': 'ui_sakura',
  '\uD83D\uDEE1\uFE0F': 'prize_warn_clear',
  '\uD83D\uDEE1': 'prize_warn_clear',
  '\uD83C\uDF38': 'ui_sakura',
  '\uD83C\uDF19': 'prize_kurilka',
  '\uD83D\uDC8E': 'prize_nitro',
  '\uD83C\uDF81': 'ui_chest',
  '\u2696\uFE0F': 'ui_duel',
  '\u2696': 'ui_duel',
  '\uD83C\uDF1F': 'prize_mod_points',
  '\uD83D\uDC51': 'prize_crown_role',
  '\uD83C\uDFC6': 'ui_trophy',
  '\uD83D\uDD25': 'ui_fire',
  '\uD83C\uDFEE': 'ui_bell',
  '\u2694\uFE0F': 'ui_duel',
  '\u2694': 'ui_duel',
  '\uD83D\uDCA0': 'prize_elite',
  // Старые ключи v3.0 - v3.4
  sakura: 'ui_sakura',
  trophy: 'ui_trophy',
  bell: 'ui_bell',
  chest: 'ui_chest',
  timer: 'ui_timer',
  fire: 'ui_fire',
  target: 'ui_target',
  'level-up': 'ui_level_up',
  duel: 'ui_duel',
  mic: 'ui_mic',
  coin: 'prize_hanami_coin',
  shield: 'prize_warn_clear',
  crown: 'prize_crown_role',
  'xp-star': 'prize_mod_points',
  headphones: 'prize_kurilka',
  boost: 'prize_booster_2x',
  vip: 'prize_blessed',
  'double-sakura': 'prize_sticker',
  'rank-diamond': 'prize_nitro',
  wings: 'prize_blessed',
  heart: 'prize_master_shield',
  battlepass: 'prize_coupon',
  gamepad: 'prize_roulette',
  voice: 'ui_mic',
  'emoji-smile': 'prize_sticker',
  'emoji-laugh': 'prize_sticker',
  'emoji-wink': 'prize_sticker',
  'emoji-love': 'prize_master_shield',
  'emoji-cool': 'prize_elite',
  'emoji-shock': 'ui_fire',
  'emoji-angry': 'ui_fire',
  'emoji-skull': 'ui_duel',
};

const CAT_META = {
  reports: { label: 'Репорты', icon: 'ui_target' },
  calls: { label: 'Вызовы', icon: 'ui_mic' },
  voice: { label: 'Войсы', icon: 'prize_kurilka' },
  chat: { label: 'Чат', icon: 'ui_bell' },
  special: { label: 'Особые', icon: 'ui_duel' },
};

const ROLE_META = {
  administrator: { label: 'Administrator', icon: 'prize_crown_role' },
  curator: { label: 'Curator', icon: 'prize_warn_clear' },
  master: { label: 'Master', icon: 'prize_master_shield' },
  moderator: { label: 'Moderator', icon: 'ui_sakura' },
  owner: { label: 'Administrator', icon: 'prize_crown_role' },
  admin: { label: 'Curator', icon: 'prize_warn_clear' },
};

// Crisp geometric SVG UI controls (no system emojis)
const UI_SVG = {
  check: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  lock: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  edit: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  close: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  left: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
  right: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
  trash: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>',
  plus: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  key: '<svg viewBox="0 0 24 24" class="svg-ico-sm" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>',
};

const PERM_KEYS = ['review_submissions', 'manage_tasks', 'manage_rewards', 'adjust_xp'];
const PERM_SHORT_LABELS = {
  review_submissions: 'Проверка',
  manage_tasks: 'Задания',
  manage_rewards: 'Награды',
  adjust_xp: 'Сакура',
};

function sanitizeHexColor(raw, fallback = '#ffd166') {
  const val = String(raw ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(val) ? val : fallback;
}

function hexToRgbString(hex) {
  const clean = sanitizeHexColor(hex, '#ffd166').slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

function resolveIconKey(raw) {
  const val = String(raw ?? '').trim();
  if (LEGACY_ICON_MAP[val]) return LEGACY_ICON_MAP[val];
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(val)) {
    const avail = appState?.available_icons;
    if (!Array.isArray(avail) || avail.length === 0 || avail.includes(val)) {
      return val;
    }
  }
  return 'prize_hanami_coin';
}

function iconSrc(rawKey) {
  const key = resolveIconKey(rawKey);
  return `/static/assets/icons/${key}.png?v=${ICON_VERSION}`;
}

function iconHtml(rawKey, cls = 'ico ico-xs') {
  return `<img src="${iconSrc(rawKey)}" class="${cls}" alt="" />`;
}

function roleBadgeHtml(roleKey) {
  const meta = ROLE_META[roleKey] || { label: roleKey, icon: 'ui_sakura' };
  return `${iconHtml(meta.icon, 'ico')}<span>${escapeHtml(meta.label)}</span>`;
}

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

// ==========================================
// ADAPTIVE VIEWPORT AUTO-SCALER (Desktop, PiP, iPhone, Android)
// ==========================================

function updateViewportScale() {
  const stage = document.getElementById('stage-scaler');
  if (!stage) return;

  const vw = window.visualViewport ? window.visualViewport.width : window.innerWidth;
  const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const isTouch = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  const isPortraitMobile = vh > vw && vw <= 760;

  if (isPortraitMobile) {
    // Portrait iPhone / Android: native touch layout with bottom nav dock + dynamic card fit
    currentStageScale = 1;
    document.body.classList.add('is-mobile-portrait');
    document.body.classList.remove('is-pip');
    stage.style.width = `${vw}px`;
    stage.style.height = `${vh}px`;
    stage.style.transform = 'none';
    scheduleFitBattlePassTrack();
    return;
  }

  document.body.classList.remove('is-mobile-portrait');

  // Landscape (Desktop Fullscreen, Non-Fullscreen Discord, PiP Mini-Window, or Landscape Phone)
  // Tall enough logical height (750px) so header + season bar + admin hint + full cards + rail always fit cleanly
  const baseW = isTouch ? 1040 : 1220;
  const baseH = isTouch ? 660 : 750;
  const rawScale = Math.min(1, vw / baseW, vh / baseH);
  const scale = Math.max(0.22, Number(rawScale.toFixed(4)));
  currentStageScale = scale;

  document.body.classList.toggle('is-pip', scale < 0.46);

  if (scale < 0.999) {
    stage.style.width = `${Math.ceil(vw / scale)}px`;
    stage.style.height = `${Math.ceil(vh / scale)}px`;
    stage.style.transform = `scale(${scale})`;
  } else {
    stage.style.width = '100%';
    stage.style.height = '100%';
    stage.style.transform = 'none';
  }
  scheduleFitBattlePassTrack();
}

function fitBattlePassTrack() {
  const viewport = document.getElementById('bp-track-viewport');
  const fit = document.getElementById('bp-track-fit');
  const road = document.getElementById('bp-track-road');
  if (!viewport || !fit || !road) return;

  const vpStyle = window.getComputedStyle(viewport);
  const padTop = parseFloat(vpStyle.paddingTop) || 0;
  const padBottom = parseFloat(vpStyle.paddingBottom) || 0;
  const availH = viewport.clientHeight - padTop - padBottom - 8;
  if (availH <= 40) return;

  // Measure unscaled natural dimensions of the road
  road.style.transform = 'none';
  fit.style.width = 'auto';
  fit.style.height = 'auto';

  const naturalW = road.scrollWidth;
  const naturalH = road.scrollHeight;
  if (!naturalW || !naturalH) return;

  const scale = naturalH > availH ? Math.max(0.45, Math.min(1, Number((availH / naturalH).toFixed(4)))) : 1;
  bpTrackScale = scale;

  if (scale < 0.995) {
    road.style.transform = `scale(${scale})`;
    fit.style.width = `${Math.ceil(naturalW * scale)}px`;
    fit.style.height = `${Math.ceil(naturalH * scale)}px`;
  } else {
    road.style.transform = 'none';
    fit.style.width = `${naturalW}px`;
    fit.style.height = `${naturalH}px`;
  }
}

let _fitTrackRaf = null;
function scheduleFitBattlePassTrack() {
  if (_fitTrackRaf) cancelAnimationFrame(_fitTrackRaf);
  _fitTrackRaf = requestAnimationFrame(() => {
    _fitTrackRaf = null;
    fitBattlePassTrack();
  });
}

function showToast(msg, type = 'info') {
  const box = document.getElementById('toast-container');
  if (!box) return;
  const ico = type === 'success' ? 'ui_sakura' : type === 'error' ? 'ui_fire' : 'ui_bell';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${iconHtml(ico, 'ico ico-xs')}<span>${escapeHtml(msg)}</span>`;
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
    const stage = document.getElementById('stage-scaler') || document.body;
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
        <div class="section-title" style="margin-bottom:8px;">
          ${iconHtml(danger ? 'ui_fire' : 'prize_warn_clear', 'ico ico-md')}
          <span>${escapeHtml(title)}</span>
        </div>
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

    stage.appendChild(backdrop);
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

  // Allow both Portrait and Landscape on iOS & Android (non-blocking after auth)
  try {
    if (discordSdk.commands.setOrientationLockState) {
      discordSdk.commands.setOrientationLockState({
        lock_state: 1,
        picture_in_picture_lock_state: 1,
        grid_lock_state: 1,
      }).catch(() => {});
    }
  } catch (_) {}

  // React to Discord PiP / Focused layout switches immediately
  try {
    discordSdk.subscribe('ACTIVITY_LAYOUT_MODE_UPDATE', () => {
      setTimeout(updateViewportScale, 40);
    });
  } catch (_) {}

  try {
    const res = await discordSdk.commands.getInstanceConnectedParticipants();
    activeParticipants = res?.participants || [];
    renderParticipants();
    discordSdk.subscribe('ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE', (event) => {
      activeParticipants = event?.participants || [];
      renderParticipants();
    });
  } catch (_) {}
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
    updateViewportScale();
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
    scheduleFitBattlePassTrack();
    setTimeout(() => {
      fitBattlePassTrack();
      scrollToCurrentTier(false);
    }, 60);
  }
}

// ==========================================
// COUNTDOWNS
// ==========================================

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

// ==========================================
// RENDERING
// ==========================================

function renderAll() {
  const { user, tasks, rewards, leaderboard, my_submissions, admin } = appState;

  document.getElementById('hdr-avatar').src = safeAvatarUrl(user.avatar_url);
  document.getElementById('hdr-name').textContent = user.global_name;
  document.getElementById('hdr-id').textContent = `ID: ${user.discord_id}`;
  document.getElementById('hdr-level-chip').textContent = user.level;

  const roleBadge = document.getElementById('hdr-role');
  roleBadge.innerHTML = roleBadgeHtml(user.role);
  roleBadge.className = `role-badge role-${user.role}`;

  document.getElementById('bp-xp').textContent = user.xp;

  const perms = user.permissions || {};
  const isAdministrator = ['administrator', 'owner'].includes(user.role);
  const canReview = isAdministrator || Boolean(perms.review_submissions);
  const canManageTasks = isAdministrator || Boolean(perms.manage_tasks);
  const canManageRewards = isAdministrator || Boolean(perms.manage_rewards);
  const canAdjustXp = isAdministrator || Boolean(perms.adjust_xp);

  document.getElementById('tab-btn-admin').classList.toggle('hidden', !(canReview || canManageTasks));
  document.getElementById('tab-btn-owner').classList.toggle('hidden', !(isAdministrator || canAdjustXp));
  document.getElementById('rewards-admin-hint').classList.toggle('hidden', !canManageRewards);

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
    document.getElementById('bp-stage-text').textContent = 'Все уровни сезона открыты';
    document.getElementById('bp-next-text').innerHTML = `${iconHtml('ui_trophy', 'ico ico-xs')}<span>Максимум</span>`;
  } else {
    const prevReq = prevTier ? Number(prevTier.required_xp) : 0;
    const span = Math.max(1, Number(nextTier.required_xp) - prevReq);
    const gained = Math.max(0, user.xp - prevReq);
    const pct = Math.min(100, Math.round((gained / span) * 100));
    const left = Math.max(0, Number(nextTier.required_xp) - user.xp);

    document.getElementById('bp-progress-fill').style.width = `${pct}%`;
    document.getElementById('bp-stage-text').innerHTML = `${user.xp} / ${nextTier.required_xp} ${iconHtml('ui_sakura', 'ico ico-xs')}`;
    document.getElementById('bp-next-text').innerHTML = `До ${nextTier.tier} ур.: ${left} ${iconHtml('ui_sakura', 'ico ico-xs')}`;
  }

  const claimable = sortedRewards.filter(
    (r) => user.xp >= Number(r.required_xp) && !user.claimed_tiers.includes(r.tier)
  );
  const claimAllBtn = document.getElementById('btn-claim-all');
  document.getElementById('claim-all-count').textContent = claimable.length;
  claimAllBtn.classList.toggle('hidden', claimable.length === 0);

  renderBattlePassRoad(sortedRewards, user, canManageRewards);
  renderTasks();
  renderMySubmissions(my_submissions);
  renderLeaderboard(leaderboard);

  if (admin) {
    renderAdminSection(admin, tasks, { canReview, canManageTasks, canAdjustXp, isAdministrator });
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

      let actionBtnHtml = `<button type="button" class="btn btn-ghost btn-sm" style="width:100%;" disabled>${UI_SVG.lock}<span>${reqXp}</span>${iconHtml('ui_sakura', 'ico ico-xs')}</button>`;
      if (claimed) {
        actionBtnHtml = `<button type="button" class="btn btn-success btn-sm" style="width:100%;" disabled>${UI_SVG.check}<span>Получено</span></button>`;
      } else if (unlocked) {
        actionBtnHtml = `<button type="button" class="btn btn-crimson btn-pulse btn-sm" style="width:100%;" data-action="claim-reward" data-tier="${r.tier}">${iconHtml('ui_chest', 'ico ico-xs')}<span>Забрать</span></button>`;
      }

      const adminToolsHtml = isCuratorOrAdmin
        ? `
          <div class="bp-admin-tools">
            <button type="button" class="icon-ctrl-btn btn-insert-before" data-action="insert-reward-before" data-tier="${r.tier}" title="Вставить уровень перед ур. ${r.tier}">${UI_SVG.plus}</button>
            <button type="button" class="icon-ctrl-btn" data-action="edit-reward" data-tier="${r.tier}" title="Редактировать">${UI_SVG.edit}</button>
            <button type="button" class="icon-ctrl-btn" data-action="delete-reward" data-tier="${r.tier}" title="Удалить">${UI_SVG.close}</button>
          </div>
        `
        : '';

      const reorderHtml = isCuratorOrAdmin
        ? `
          <div class="bp-reorder-row">
            <button type="button" class="icon-ctrl-btn" data-action="swap-reward" data-tier-a="${r.tier}" data-tier-b="${sortedRewards[idx - 1]?.tier || r.tier}" ${idx === 0 ? 'disabled' : ''} title="Сдвинуть влево">${UI_SVG.left}</button>
            <span class="muted" style="font-size:10px;">Ур. ${r.tier}</span>
            <button type="button" class="icon-ctrl-btn" data-action="swap-reward" data-tier-a="${r.tier}" data-tier-b="${sortedRewards[idx + 1]?.tier || r.tier}" ${idx === sortedRewards.length - 1 ? 'disabled' : ''} title="Сдвинуть вправо">${UI_SVG.right}</button>
          </div>
        `
        : '';

      const badgeText = isEpic ? ((r.badge_text || '').trim() || 'ОСОБАЯ') : `УРОВЕНЬ ${r.tier}`;
      const badgeColor = isEpic ? sanitizeHexColor(r.badge_color, '#ffd166') : '';
      const epicStyleAttr = isEpic
        ? `style="--tier-accent:${badgeColor};--tier-accent-rgb:${hexToRgbString(badgeColor)};"`
        : '';
      const rarityHtml = `<span>${escapeHtml(badgeText)}</span>`;

      return `
        <div class="bp-tier-col ${isLast ? 'is-last-tier' : ''}" data-tier-col="${r.tier}">
          <div class="bp-card ${stateClass} ${isEpic ? 'is-epic' : ''}" ${epicStyleAttr} ${isCuratorOrAdmin ? `draggable="true" data-drag-tier="${r.tier}"` : ''}>
            <div>
              <div class="bp-card-top">
                <span class="bp-rarity-tag">${rarityHtml}</span>
                ${adminToolsHtml}
              </div>
              <div class="bp-card-icon-wrap">${iconHtml(r.icon, 'ico ico-reward')}</div>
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
            <div class="rail-node ${nodeClass}">${claimed ? UI_SVG.check : r.tier}</div>
            <div class="rail-xp-label"><span>${reqXp}</span>${iconHtml('ui_sakura', 'ico')}</div>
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
  scheduleFitBattlePassTrack();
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
  const scaledLeft = col.offsetLeft * bpTrackScale;
  const scaledWidth = col.clientWidth * bpTrackScale;
  const targetLeft = scaledLeft - viewport.clientWidth / 2 + scaledWidth / 2;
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
      const cat = CAT_META[t.category] || { label: t.category, icon: 'ui_duel' };
      const modeLabel = t.is_daily ? 'Ежедневное' : t.repeatable ? 'Многоразовое' : 'Разовое';
      const dailyBadgeHtml = t.is_daily
        ? `<span class="daily-badge">${iconHtml('prize_booster_2x', 'ico ico-xs')}<span>Ежедневное</span></span>`
        : '';

      let slotsBadgeHtml = '';
      if (t.max_slots > 0) {
        const isFull = t.slots_left <= 0;
        slotsBadgeHtml = `
          <span class="slots-badge ${isFull ? 'slots-full' : ''}">
            ${iconHtml('ui_fire', 'ico ico-xs')}
            <span>Мест: ${t.occupied_slots}/${t.max_slots}</span>
          </span>
        `;
      }

      let timerHtml = '';
      if (t.expires_at) {
        if (t.is_expired) {
          timerHtml = `<div class="timer-strip timer-expired"><span class="timer-strip-left">${iconHtml('ui_timer', 'ico ico-xs')}<span>Срок истёк</span></span></div>`;
        } else {
          timerHtml = `
            <div class="timer-strip">
              <span class="timer-strip-left">${iconHtml('ui_timer', 'ico ico-xs')}<span>Осталось:</span></span>
              <strong data-countdown="${escapeAttr(t.expires_at)}" data-kind="expire">--:--:--</strong>
            </div>
          `;
        }
      } else if (t.is_daily && t.daily_reset_at) {
        timerHtml = `
          <div class="timer-strip timer-daily">
            <span class="timer-strip-left">${iconHtml('ui_timer', 'ico ico-xs')}<span>Сброс через:</span></span>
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
                <span class="cat-badge">${iconHtml(cat.icon, 'ico ico-xs')}<span>${cat.label} • ${modeLabel}</span></span>
                ${dailyBadgeHtml}
                ${slotsBadgeHtml}
              </div>
              <span class="reward-tag">+${t.reward} ${iconHtml('ui_sakura', 'ico ico-xs')}</span>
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
        pending: ['st-pending', 'ui_timer', 'На проверке'],
        approved: ['st-approved', 'ui_sakura', `Одобрено (+${s.task_reward})`],
        rejected: ['st-rejected', 'ui_fire', 'Отклонено'],
      };
      const [cls, ico, label] = stMap[s.status] || ['st-pending', 'ui_timer', s.status];
      return `
        <div class="list-item">
          <div>
            <strong>${escapeHtml(s.task_title)}</strong>
            <div class="muted" style="font-size:12px;">Пруф: ${escapeHtml(s.proof)}</div>
            ${s.review_note ? `<div style="font-size:12px;color:#ff9eb0;margin-top:3px;">Комментарий: ${escapeHtml(s.review_note)}</div>` : ''}
          </div>
          <span class="status-pill ${cls}">${iconHtml(ico, 'ico ico-xs')}<span>${label}</span></span>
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
        <span class="banner-pill pill-crimson">${iconHtml('ui_fire', 'ico ico-xs')}<span>#Самый активный</span></span>
        <span class="banner-pill">${iconHtml('ui_sakura', 'ico ico-xs')}<span>#Сезон Ханами</span></span>
      </div>
      <div class="spotlight-grid">
        <div class="spotlight-user-box">
          <img src="${safeAvatarUrl(top1.avatar_url)}" class="spotlight-avatar" alt="leader" />
          <div>
            <div class="spotlight-name">${escapeHtml(top1.global_name || top1.username)}</div>
            <div class="spotlight-role-line">
              <span>Роль:</span>
              <span class="role-badge role-${top1.role}">${roleBadgeHtml(top1.role)}</span>
              <span>• Уровень ${top1.level}</span>
            </div>
          </div>
        </div>
        <div class="spotlight-score-box">
          <div class="spotlight-score-val">${top1.xp}</div>
          <div class="spotlight-score-sub">${iconHtml('ui_sakura', 'ico ico-xs')}<span>Валюта • Сакура</span></div>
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
            <span class="role-badge role-${item.role}" style="margin-left:6px;">${roleBadgeHtml(item.role)}</span>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="muted">Ур. ${item.level} •</span>
          <strong style="color:var(--crimson-soft);">${item.xp}</strong>
          ${iconHtml('ui_sakura', 'ico ico-xs')}
        </div>
      </div>
    `
    )
    .join('');
}

function renderAdminSection(admin, tasks, flags) {
  const { canReview, canManageTasks, canAdjustXp, isAdministrator } = flags;

  const splitGrid = document.getElementById('admin-split-grid');
  const queuePanel = document.getElementById('admin-queue-panel');
  const tasksCol = document.getElementById('admin-tasks-col');
  if (queuePanel) queuePanel.classList.toggle('hidden', !canReview);
  if (tasksCol) tasksCol.classList.toggle('hidden', !canManageTasks);
  if (splitGrid) splitGrid.classList.toggle('single-col', !(canReview && canManageTasks));

  // Owner tab visibility when non-admin has delegated adjust_xp
  const ownerSplit = document.getElementById('owner-split-grid');
  const ownerRolePanel = document.getElementById('owner-role-panel');
  const ownerRightCol = document.getElementById('owner-right-col');
  if (ownerRolePanel) ownerRolePanel.classList.toggle('hidden', !isAdministrator);
  if (ownerRightCol) ownerRightCol.classList.toggle('hidden', !isAdministrator);
  if (ownerSplit) ownerSplit.classList.toggle('single-col', !isAdministrator);

  const submissions = Array.isArray(admin.submissions) ? admin.submissions : [];
  const pending = canReview ? submissions.filter((s) => s.status === 'pending') : [];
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
            <div style="flex:1;min-width:190px;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:3px;">
                <strong>${escapeHtml(s.user_global_name)}</strong>
                <span class="muted" style="font-size:11px;">(${s.user_discord_id})</span>
              </div>
              <div style="font-weight:700;color:var(--crimson-soft);display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span>${escapeHtml(s.task_title)} (+${s.task_reward})</span>
                ${iconHtml('ui_sakura', 'ico ico-xs')}
              </div>
              <div style="font-size:12.5px;margin-top:4px;word-break:break-all;">Пруф: <strong>${escapeHtml(s.proof)}</strong></div>
              ${s.comment ? `<div class="muted" style="font-size:12px;">Комментарий: ${escapeHtml(s.comment)}</div>` : ''}
            </div>
            <div>
              ${
                isPending
                  ? `<div style="display:flex;gap:6px;">
                      <button type="button" class="btn btn-success btn-sm" data-action="review-sub" data-sub-id="${s.id}" data-review="approve">${UI_SVG.check}<span>Одобрить</span></button>
                      <button type="button" class="btn btn-danger btn-sm" data-action="review-sub" data-sub-id="${s.id}" data-review="reject">${UI_SVG.close}<span>Отклонить</span></button>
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

  if (isAdministrator) {
    document.getElementById('owner-users-list').innerHTML = admin.users
      .map((u) => {
        const canEdit = u.role !== 'administrator' && u.discord_id !== appState.user.discord_id;
        const overrides = u.custom_permissions || {};
        const overrideEntries = Object.entries(overrides);
        const overrideTagsHtml = overrideEntries.length
          ? `<div class="perm-override-tags">${overrideEntries
              .map(
                ([k, v]) =>
                  `<span class="perm-chip ${v ? 'perm-chip-grant' : 'perm-chip-revoke'}">${v ? '+' : '-'} ${escapeHtml(PERM_SHORT_LABELS[k] || k)}</span>`
              )
              .join('')}</div>`
          : '';
        const controlsHtml = canEdit
          ? `
            <div class="user-role-controls">
              <select class="inline-role-select" data-role-select-for="${escapeAttr(u.discord_id)}" aria-label="Роль пользователя">
                <option value="moderator" ${u.role === 'moderator' ? 'selected' : ''}>Moderator</option>
                <option value="master" ${u.role === 'master' ? 'selected' : ''}>Master</option>
                <option value="curator" ${u.role === 'curator' ? 'selected' : ''}>Curator</option>
              </select>
              <button type="button" class="btn btn-success btn-sm" data-action="inline-save-role" data-discord-id="${escapeAttr(u.discord_id)}" data-user-name="${escapeAttr(u.global_name || u.username)}" title="Применить роль">${UI_SVG.check}</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="open-user-perms" data-discord-id="${escapeAttr(u.discord_id)}" title="Индивидуальные права на действия">${UI_SVG.key}<span>Права</span></button>
              <button type="button" class="btn btn-danger btn-sm" data-action="delete-user" data-discord-id="${escapeAttr(u.discord_id)}" data-user-name="${escapeAttr(u.global_name || u.username)}" title="Удалить пользователя из базы и топа">${UI_SVG.trash}</button>
            </div>
          `
          : `<span class="role-badge role-${u.role}">${roleBadgeHtml(u.role)}</span>`;
        return `
        <div class="list-item">
          <div style="display:flex;align-items:center;gap:10px;">
            <img src="${safeAvatarUrl(u.avatar_url)}" class="avatar-sm" alt="" />
            <div>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <strong>${escapeHtml(u.global_name)}</strong>
                <span class="role-badge role-${u.role}">${roleBadgeHtml(u.role)}</span>
              </div>
              <div class="muted" style="font-size:11px;">ID: ${u.discord_id} • ${u.xp} Сакуры</div>
              ${overrideTagsHtml}
            </div>
          </div>
          ${controlsHtml}
        </div>
      `;
      })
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

// ==========================================
// ICON PICKER & MODALS
// ==========================================

function renderIconPicker(selectedKey) {
  const grid = document.getElementById('icon-picker-grid');
  if (!grid) return;
  const resolved = resolveIconKey(selectedKey);
  document.getElementById('reward-icon').value = resolved;
  const preview = document.getElementById('reward-modal-preview-ico');
  if (preview) preview.src = iconSrc(resolved);

  grid.innerHTML = getIconList().map(
    (ic) => `
      <button type="button" class="icon-pick-btn ${ic.key === resolved ? 'selected' : ''}" data-pick-icon="${ic.key}" title="${escapeAttr(ic.label)}">
        <img src="${iconSrc(ic.key)}" alt="${escapeAttr(ic.label)}" />
      </button>
    `
  ).join('');
}

function selectRewardIcon(key) {
  const resolved = resolveIconKey(key);
  document.getElementById('reward-icon').value = resolved;
  const preview = document.getElementById('reward-modal-preview-ico');
  if (preview) preview.src = iconSrc(resolved);
  document.querySelectorAll('#icon-picker-grid .icon-pick-btn').forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.pickIcon === resolved);
  });
}

function openModal(id) { document.getElementById(id)?.classList.add('open'); }
function closeModal(id) { document.getElementById(id)?.classList.remove('open'); }

function toggleCustomDuration(prefix) {
  const select = document.getElementById(`${prefix}-task-duration`);
  const wrap = document.getElementById(`${prefix}-task-custom-exp-wrap`);
  if (select && wrap) wrap.classList.toggle('hidden', select.value !== 'custom');
}

function openAddRewardModal(insertBeforeTier = null) {
  const sorted = [...appState.rewards].sort((a, b) => a.tier - b.tier);
  const posWrap = document.getElementById('reward-position-wrap');
  const posSelect = document.getElementById('reward-insert-before');

  if (posWrap) posWrap.classList.remove('hidden');
  if (posSelect) {
    const opts = [
      `<option value="">В конец ленты (Уровень ${sorted.length + 1})</option>`,
      ...sorted.map(
        (r) => `<option value="${r.tier}">Перед уровнем ${r.tier} («${escapeHtml(r.title)}»)</option>`
      ),
    ];
    posSelect.innerHTML = opts.join('');
    posSelect.value = insertBeforeTier ? String(insertBeforeTier) : '';
  }

  let suggestedXp = 100;
  if (insertBeforeTier) {
    const targetIdx = sorted.findIndex((r) => r.tier === insertBeforeTier);
    const targetXp = targetIdx >= 0 ? Number(sorted[targetIdx].required_xp) : 100;
    const prevXp = targetIdx > 0 ? Number(sorted[targetIdx - 1].required_xp) : 0;
    suggestedXp = Math.max(0, Math.round((prevXp + targetXp) / 2));
  } else {
    const lastXp = sorted.length ? Number(sorted[sorted.length - 1].required_xp) : 0;
    suggestedXp = lastXp + 150;
  }

  document.getElementById('reward-edit-tier').value = '';
  document.getElementById('reward-modal-heading').textContent = insertBeforeTier
    ? `Вставить уровень перед ур. ${insertBeforeTier}`
    : `Добавить уровень ${sorted.length + 1}`;
  document.getElementById('reward-title').value = '';
  document.getElementById('reward-desc').value = '';
  document.getElementById('reward-xp').value = suggestedXp;
  document.getElementById('reward-premium').checked = false;
  document.getElementById('reward-badge-text').value = 'ОСОБАЯ';
  document.getElementById('reward-badge-color').value = '#ffd166';
  syncRewardBadgeControls();
  renderIconPicker('prize_hanami_coin');
  openModal('reward-modal');
}

function openEditRewardModal(tier) {
  const item = appState.rewards.find((r) => r.tier === tier);
  if (!item) return;

  const posWrap = document.getElementById('reward-position-wrap');
  if (posWrap) posWrap.classList.add('hidden');

  document.getElementById('reward-edit-tier').value = String(tier);
  document.getElementById('reward-modal-heading').textContent = `Редактировать уровень ${tier}`;
  document.getElementById('reward-title').value = item.title;
  document.getElementById('reward-desc').value = item.description;
  document.getElementById('reward-xp').value = item.required_xp;
  document.getElementById('reward-premium').checked = Boolean(item.is_premium);
  document.getElementById('reward-badge-text').value = (item.badge_text || '').trim() || 'ОСОБАЯ';
  document.getElementById('reward-badge-color').value = sanitizeHexColor(item.badge_color, '#ffd166');
  syncRewardBadgeControls();
  renderIconPicker(item.icon);
  openModal('reward-modal');
}

function syncRewardBadgeControls() {
  const isPrem = Boolean(document.getElementById('reward-premium')?.checked);
  const wrap = document.getElementById('reward-badge-custom-wrap');
  if (wrap) wrap.classList.toggle('hidden', !isPrem);

  const textVal = (document.getElementById('reward-badge-text')?.value || '').trim() || 'ОСОБАЯ';
  const colorVal = sanitizeHexColor(document.getElementById('reward-badge-color')?.value, '#ffd166');
  const rgb = hexToRgbString(colorVal);
  const preview = document.getElementById('reward-badge-preview');
  if (preview) {
    preview.textContent = textVal;
    preview.style.color = colorVal;
    preview.style.background = `rgba(${rgb}, 0.2)`;
    preview.style.border = `1px solid rgba(${rgb}, 0.58)`;
    preview.style.textShadow = `0 0 10px rgba(${rgb}, 0.45)`;
  }
}

async function saveRewardTier(e) {
  e.preventDefault();
  const editTier = document.getElementById('reward-edit-tier').value.trim();
  const insertBeforeRaw = document.getElementById('reward-insert-before')?.value?.trim() || '';
  const isPremium = document.getElementById('reward-premium').checked;
  const badgeText = isPremium ? (document.getElementById('reward-badge-text').value.trim() || 'ОСОБАЯ') : '';
  const badgeColor = isPremium ? sanitizeHexColor(document.getElementById('reward-badge-color').value, '#ffd166') : '';
  const payload = {
    title: document.getElementById('reward-title').value.trim(),
    description: document.getElementById('reward-desc').value.trim(),
    icon: resolveIconKey(document.getElementById('reward-icon').value),
    required_xp: Number(document.getElementById('reward-xp').value),
    is_premium: isPremium,
    badge_text: badgeText,
    badge_color: badgeColor,
    insert_before_tier: !editTier && insertBeforeRaw ? Number(insertBeforeRaw) : null,
  };
  try {
    if (editTier) {
      await api(`/api/admin/rewards/${editTier}`, { method: 'PUT', body: JSON.stringify(payload) });
      showToast(`Уровень ${editTier} обновлён!`, 'success');
    } else {
      const res = await api('/api/admin/rewards', { method: 'POST', body: JSON.stringify(payload) });
      showToast(
        payload.insert_before_tier
          ? `Уровень вставлен на позицию ${res.tier}!`
          : `Новый уровень ${res.tier} добавлен!`,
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
    showToast(`Награда ${tier} уровня получена!`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function claimAllRewards() {
  try {
    const res = await api('/api/rewards/claim-all', { method: 'POST' });
    if (petalBurstCallback) petalBurstCallback();
    showToast(`Получено наград: ${res.count}!`, 'success');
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

async function deleteTask(taskId, taskTitle = '') {
  const confirmed = await openActivityDialog({
    title: 'Удалить задание?',
    message: `Задание «${taskTitle || '#' + taskId}» и связанные с ним заявки будут удалены. Уже начисленная модераторам Сакура сохранится.`,
    mode: 'confirm',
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

async function deleteUser(discordId, userName = '') {
  const confirmed = await openActivityDialog({
    title: 'Удалить пользователя?',
    message: `Пользователь ${userName || discordId} (ID: ${discordId}) будет полностью удалён из базы, очереди отчётов и топа.`,
    mode: 'confirm',
    confirmText: 'Удалить',
    danger: true,
  });
  if (!confirmed) return;

  try {
    await api(`/api/owner/users/${encodeURIComponent(discordId)}`, { method: 'DELETE' });
    showToast(`Пользователь ${userName || discordId} удалён из базы и топа`, 'success');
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

async function inlineSaveUserRole(discordId, userName = '') {
  const sel = document.querySelector(`select[data-role-select-for="${CSS.escape(discordId)}"]`);
  if (!sel) return;
  const newRole = sel.value;
  try {
    await api('/api/owner/roles', {
      method: 'POST',
      body: JSON.stringify({
        discord_id: discordId,
        display_name: userName,
        role: newRole,
      }),
    });
    const label = ROLE_META[newRole]?.label || newRole;
    showToast(`Роль для ${userName || discordId} изменена на ${label}`, 'success');
    await refreshState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openUserPermsModal(discordId) {
  const target = appState?.admin?.users?.find((u) => u.discord_id === discordId);
  if (!target) return;

  const roleDefaults = appState.role_defaults?.[target.role] || {};
  const effective = target.permissions || {};

  document.getElementById('perms-discord-id').value = target.discord_id;
  document.getElementById('perms-user-role').value = target.role;
  const roleLabel = ROLE_META[target.role]?.label || target.role;
  document.getElementById('perms-modal-user-meta').textContent =
    `${target.global_name || target.username} • Роль: ${roleLabel} (ID: ${target.discord_id})`;

  PERM_KEYS.forEach((k) => {
    const cb = document.getElementById(`perm-toggle-${k}`);
    if (cb) cb.checked = Boolean(effective[k]);
  });
  updatePermsHints(target.role);
  openModal('user-perms-modal');
}

function updatePermsHints(role) {
  const roleDefaults = appState?.role_defaults?.[role] || {};
  PERM_KEYS.forEach((k) => {
    const cb = document.getElementById(`perm-toggle-${k}`);
    const hint = document.getElementById(`perm-hint-${k}`);
    if (!cb || !hint) return;
    const defVal = Boolean(roleDefaults[k]);
    if (cb.checked === defVal) {
      hint.textContent = defVal ? 'Включено по роли' : 'Отключено по роли';
      hint.style.color = 'var(--text-muted)';
    } else {
      hint.textContent = cb.checked ? 'Выдано индивидуально (+)' : 'Забрано индивидуально (-)';
      hint.style.color = cb.checked ? 'var(--green)' : '#ff8ca1';
    }
  });
}

function resetUserPermsToRoleDefaults() {
  const role = document.getElementById('perms-user-role').value;
  const roleDefaults = appState?.role_defaults?.[role] || {};
  PERM_KEYS.forEach((k) => {
    const cb = document.getElementById(`perm-toggle-${k}`);
    if (cb) cb.checked = Boolean(roleDefaults[k]);
  });
  updatePermsHints(role);
}

async function saveUserPerms(e) {
  e.preventDefault();
  const discordId = document.getElementById('perms-discord-id').value.trim();
  if (!discordId) return;
  const permissions = {};
  PERM_KEYS.forEach((k) => {
    const cb = document.getElementById(`perm-toggle-${k}`);
    if (cb) permissions[k] = Boolean(cb.checked);
  });
  try {
    await api(`/api/owner/users/${encodeURIComponent(discordId)}/permissions`, {
      method: 'PUT',
      body: JSON.stringify({ permissions }),
    });
    closeModal('user-perms-modal');
    showToast('Индивидуальные права сохранены!', 'success');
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

// ==========================================
// HORIZONTAL TRACK WHEEL & DESKTOP DRAG-PAN (TOUCH USES NATIVE MOMENTUM)
// ==========================================

function setupBattlePassTrackScroll() {
  const viewport = document.getElementById('bp-track-viewport');
  if (!viewport) return;

  if (typeof ResizeObserver !== 'undefined' && !bpResizeObserver) {
    bpResizeObserver = new ResizeObserver(() => scheduleFitBattlePassTrack());
    bpResizeObserver.observe(viewport);
  }

  viewport.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        viewport.scrollLeft += (e.deltaY * 1.15) / currentStageScale;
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
    startX = e.pageX;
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
    const dx = (e.pageX - startX) / currentStageScale;
    viewport.scrollLeft = scrollStart - dx * 1.2;
  });

  document.getElementById('btn-scroll-left')?.addEventListener('click', () => {
    viewport.scrollBy({ left: -450, behavior: 'smooth' });
  });
  document.getElementById('btn-scroll-right')?.addEventListener('click', () => {
    viewport.scrollBy({ left: 450, behavior: 'smooth' });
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
  window.addEventListener('resize', updateViewportScale);
  window.addEventListener('orientationchange', () => setTimeout(updateViewportScale, 120));
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateViewportScale);
  }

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
  document.getElementById('form-save-user-perms')?.addEventListener('submit', saveUserPerms);
  document.getElementById('btn-reset-user-perms')?.addEventListener('click', resetUserPermsToRoleDefaults);
  document.getElementById('reward-premium')?.addEventListener('change', syncRewardBadgeControls);
  document.getElementById('reward-badge-text')?.addEventListener('input', syncRewardBadgeControls);
  document.getElementById('reward-badge-color')?.addEventListener('input', syncRewardBadgeControls);
  PERM_KEYS.forEach((k) => {
    document.getElementById(`perm-toggle-${k}`)?.addEventListener('change', () => {
      updatePermsHints(document.getElementById('perms-user-role')?.value || 'moderator');
    });
  });

  // Delegated clicks for all dynamic elements & icon picker
  document.addEventListener('click', (e) => {
    const pickBtn = e.target.closest('[data-pick-icon]');
    if (pickBtn) {
      selectRewardIcon(pickBtn.dataset.pickIcon);
      return;
    }

    const presetChip = e.target.closest('[data-badge-text]');
    if (presetChip) {
      const txtIn = document.getElementById('reward-badge-text');
      const colIn = document.getElementById('reward-badge-color');
      if (txtIn) txtIn.value = presetChip.dataset.badgeText || 'ОСОБАЯ';
      if (colIn && presetChip.dataset.badgeColor) colIn.value = presetChip.dataset.badgeColor;
      syncRewardBadgeControls();
      return;
    }

    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'claim-reward') {
      claimReward(Number(btn.dataset.tier));
    } else if (action === 'add-reward') {
      openAddRewardModal(null);
    } else if (action === 'insert-reward-before') {
      openAddRewardModal(Number(btn.dataset.tier));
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
    } else if (action === 'delete-task') {
      deleteTask(Number(btn.dataset.taskId), btn.dataset.taskTitle || '');
    } else if (action === 'inline-save-role') {
      inlineSaveUserRole(btn.dataset.discordId, btn.dataset.userName || '');
    } else if (action === 'open-user-perms') {
      openUserPermsModal(btn.dataset.discordId);
    } else if (action === 'delete-user') {
      deleteUser(btn.dataset.discordId, btn.dataset.userName || '');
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
    size: Math.random() * 4.8 + 3.2,
    speedY: Math.random() * 0.85 + 0.32,
    speedX: Math.random() * 0.55 - 0.15,
    angle: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.032,
    sway: Math.random() * 1.4,
    alpha: Math.random() * 0.42 + 0.34,
    color: colors[Math.floor(Math.random() * colors.length)],
    burst: false,
  });

  const petalCount = window.innerWidth < 768 ? 18 : 30;
  const petals = Array.from({ length: petalCount }, () => makePetal(true));

  petalBurstCallback = () => {
    for (let i = 0; i < 22; i++) {
      const p = makePetal(false);
      p.x = w * 0.5 + (Math.random() - 0.5) * 220;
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
  updateViewportScale();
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
