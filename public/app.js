'use strict';

const STORAGE_KEY_V3 = 'dutchdate_v3';
const LEGACY_STORAGE_KEY_V2 = 'dutchdate_v2';
const LEGACY_STORAGE_KEY_V1 = 'dutchdate_v1';
const ROOM_ID_STORAGE_KEY = 'dutchdate_room_id';
const DEFAULT_MEMBERS = { A: '自分', B: 'パートナー' };

// ---------- Pure Utility & Domain Logic ----------

/**
 * Format integer amount as Japanese Yen string.
 * @param {number} amount
 * @returns {string}
 */
function formatYen(amount) {
  const n = Math.round(Number(amount) || 0);
  return `¥${n.toLocaleString('ja-JP')}`;
}

/**
 * Format ISO timestamp into compact local display.
 * @param {string} iso
 * @param {boolean} [withYear=false]
 * @returns {string}
 */
function formatDateTime(iso, withYear = false) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return withYear ? `${y}/${m}/${d} ${hh}:${mm}` : `${m}/${d} ${hh}:${mm}`;
}

/**
 * Escape user-supplied text before inserting into HTML.
 * @param {unknown} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generate a compact unique ID for an entry or settlement record.
 * @returns {string}
 */
function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Compute settlement balance impact for a single entry.
 * Positive netA means B owes A; negative netA means A owes B.
 * @param {{ payer: 'A'|'B', target: 'both'|'A'|'B', amount: number }} entry
 * @returns {{ amount: number, netA: number, owedToPayer: number }}
 */
function getEntryDelta(entry) {
  const amount = Math.max(0, Math.round(Number(entry && entry.amount) || 0));
  const payer = entry && entry.payer === 'B' ? 'B' : 'A';
  const target = entry && (entry.target === 'A' || entry.target === 'B') ? entry.target : 'both';

  let netA = 0;
  if (target === 'both') {
    const half = Math.round(amount / 2);
    netA = payer === 'A' ? half : (half === 0 ? 0 : -half);
  } else if (target === 'B') {
    netA = payer === 'A' ? amount : 0;
  } else if (target === 'A') {
    netA = payer === 'B' ? (amount === 0 ? 0 : -amount) : 0;
  }

  return {
    amount,
    netA: netA === 0 ? 0 : netA,
    owedToPayer: Math.abs(netA)
  };
}

/**
 * Calculate aggregate settlement summary and totals from entries.
 * @param {Array<object>} entries
 * @returns {{ totalNetA: number, totalSpent: number, paidByA: number, paidByB: number, count: number }}
 */
function calculateSummary(entries) {
  let totalNetA = 0;
  let totalSpent = 0;
  let paidByA = 0;
  let paidByB = 0;

  for (const entry of entries) {
    const { amount, netA } = getEntryDelta(entry);
    totalNetA += netA;
    totalSpent += amount;
    if (entry.payer === 'A') {
      paidByA += amount;
    } else {
      paidByB += amount;
    }
  }

  return {
    totalNetA: totalNetA === 0 ? 0 : totalNetA,
    totalSpent,
    paidByA,
    paidByB,
    count: entries.length
  };
}

/**
 * Create a clean default v3 state object.
 * @param {{ A?: string, B?: string }} [members]
 * @returns {{ version: number, members: { A: string, B: string }, entries: Array<object>, pastSettlements: Array<object> }}
 */
function createDefaultState(members = DEFAULT_MEMBERS) {
  return {
    version: 3,
    members: {
      A: typeof members.A === 'string' && members.A.trim() ? members.A.trim().slice(0, 20) : DEFAULT_MEMBERS.A,
      B: typeof members.B === 'string' && members.B.trim() ? members.B.trim().slice(0, 20) : DEFAULT_MEMBERS.B
    },
    entries: [],
    pastSettlements: []
  };
}

/**
 * Normalize an array of entry objects.
 * @param {Array<unknown>} rawEntries
 * @returns {{ entries: Array<object> | null, error: string | null }}
 */
function normalizeEntryList(rawEntries) {
  const normalized = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    const item = rawEntries[i];
    if (!item || typeof item !== 'object') {
      return { entries: null, error: `${i + 1}件目のデータ形式が不正です。` };
    }
    if (item.payer !== 'A' && item.payer !== 'B') {
      return { entries: null, error: `${i + 1}件目の支払った人（payer）が不正です。` };
    }
    if (item.target !== 'both' && item.target !== 'A' && item.target !== 'B') {
      return { entries: null, error: `${i + 1}件目の対象（target）が不正です。` };
    }
    const amount = Number(item.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { entries: null, error: `${i + 1}件目の金額が不正です。` };
    }

    normalized.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : generateId(),
      payer: item.payer,
      target: item.target,
      title: typeof item.title === 'string' ? item.title.trim().slice(0, 40) : '',
      amount: Math.round(amount),
      createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : new Date().toISOString()
    });
  }
  return { entries: normalized, error: null };
}

/**
 * Validate and normalize a v2/v3 state object.
 * @param {unknown} raw
 * @returns {{ state: { version: number, members: { A: string, B: string }, entries: Array<object>, pastSettlements: Array<object> } | null, error: string | null }}
 */
function validateAndNormalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { state: null, error: 'データの形式が正しくありません（オブジェクトではありません）。' };
  }

  const rawMembers = raw.members;
  if (!rawMembers || typeof rawMembers !== 'object') {
    return { state: null, error: 'メンバー情報が見つかりません。' };
  }

  const nameA = typeof rawMembers.A === 'string' && rawMembers.A.trim()
    ? rawMembers.A.trim().slice(0, 20)
    : DEFAULT_MEMBERS.A;
  const nameB = typeof rawMembers.B === 'string' && rawMembers.B.trim()
    ? rawMembers.B.trim().slice(0, 20)
    : DEFAULT_MEMBERS.B;

  if (!Array.isArray(raw.entries)) {
    return { state: null, error: '立替データ（entries）の配列が見つかりません。' };
  }

  const { entries, error: entriesError } = normalizeEntryList(raw.entries);
  if (entriesError || !entries) {
    return { state: null, error: entriesError };
  }

  const pastSettlements = [];
  if (Array.isArray(raw.pastSettlements)) {
    for (const s of raw.pastSettlements.slice(0, 50)) {
      if (!s || typeof s !== 'object') continue;
      const archivedEntries = Array.isArray(s.entries) ? (normalizeEntryList(s.entries).entries || []) : [];
      const summary = calculateSummary(archivedEntries);
      pastSettlements.push({
        id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : generateId(),
        totalSpent: Number.isFinite(Number(s.totalSpent)) ? Math.round(Number(s.totalSpent)) : summary.totalSpent,
        paidByA: Number.isFinite(Number(s.paidByA)) ? Math.round(Number(s.paidByA)) : summary.paidByA,
        paidByB: Number.isFinite(Number(s.paidByB)) ? Math.round(Number(s.paidByB)) : summary.paidByB,
        netA: Number.isFinite(Number(s.netA)) ? Math.round(Number(s.netA)) : summary.totalNetA,
        entryCount: Number.isFinite(Number(s.entryCount)) ? Math.round(Number(s.entryCount)) : summary.count,
        settledAt: typeof s.settledAt === 'string' && s.settledAt ? s.settledAt : new Date().toISOString(),
        entries: archivedEntries
      });
    }
  }

  return {
    state: {
      version: 3,
      members: { A: nameA, B: nameB },
      entries,
      pastSettlements
    },
    error: null
  };
}

/**
 * Archive current entries into a new past settlement snapshot and return next state.
 * @param {{ version: number, members: { A: string, B: string }, entries: Array<object>, pastSettlements: Array<object> }} state
 * @param {string} [settledAt]
 * @returns {object}
 */
function archiveCurrentEntries(state, settledAt = new Date().toISOString()) {
  if (!state.entries || state.entries.length === 0) {
    return state;
  }
  const summary = calculateSummary(state.entries);
  const archived = {
    id: generateId(),
    totalSpent: summary.totalSpent,
    paidByA: summary.paidByA,
    paidByB: summary.paidByB,
    netA: summary.totalNetA,
    entryCount: summary.count,
    settledAt,
    entries: [...state.entries].reverse()
  };

  return {
    ...state,
    entries: [],
    pastSettlements: [archived, ...(state.pastSettlements || [])].slice(0, 50)
  };
}

/**
 * Human-readable target label for a given target key.
 * @param {'both'|'A'|'B'} target
 * @param {{ A: string, B: string }} members
 * @returns {string}
 */
function getTargetLabel(target, members) {
  if (target === 'A') return `${members.A}の分`;
  if (target === 'B') return `${members.B}の分`;
  return '2人分';
}

// ---------- Browser Application Controller ----------

if (typeof document !== 'undefined') {
  const stateStore = {
    mode: 'local', // 'cloud' | 'local'
    roomId: null,
    data: createDefaultState(),
    ui: {
      payer: 'A',
      target: 'both',
      historyTab: 'current',
      isBusy: false
    }
  };

  let confirmCallback = null;
  let storageWarned = false;
  let lastSyncAt = 0;

  const dom = {
    openMembersBtn: document.getElementById('openMembersBtn'),
    openHistoryBtn: document.getElementById('openHistoryBtn'),

    summarySection: document.getElementById('summarySection'),
    summaryStatusBadge: document.getElementById('summaryStatusBadge'),
    summaryDirectionRow: document.getElementById('summaryDirectionRow'),
    summaryDebtorPill: document.getElementById('summaryDebtorPill'),
    summaryCreditorPill: document.getElementById('summaryCreditorPill'),
    summaryAmountDisplay: document.getElementById('summaryAmountDisplay'),
    statTotalSpent: document.getElementById('statTotalSpent'),
    statPaidLabelA: document.getElementById('statPaidLabelA'),
    statPaidA: document.getElementById('statPaidA'),
    statPaidLabelB: document.getElementById('statPaidLabelB'),
    statPaidB: document.getElementById('statPaidB'),
    lastEntryHint: document.getElementById('lastEntryHint'),
    undoBtn: document.getElementById('undoBtn'),
    resetSettlementBtn: document.getElementById('resetSettlementBtn'),

    entryFormCard: document.getElementById('entryFormCard'),
    entryForm: document.getElementById('entryForm'),
    payerToggle: document.getElementById('payerToggle'),
    payerBtnA: document.getElementById('payerBtnA'),
    payerLabelA: document.getElementById('payerLabelA'),
    payerBtnB: document.getElementById('payerBtnB'),
    payerLabelB: document.getElementById('payerLabelB'),
    targetBtnBoth: document.getElementById('targetBtnBoth'),
    targetBtnB: document.getElementById('targetBtnB'),
    targetLabelB: document.getElementById('targetLabelB'),
    targetBtnA: document.getElementById('targetBtnA'),
    targetLabelA: document.getElementById('targetLabelA'),
    entryTitle: document.getElementById('entryTitle'),
    entryAmount: document.getElementById('entryAmount'),
    liveSentencePreview: document.getElementById('liveSentencePreview'),
    submitEntryBtn: document.getElementById('submitEntryBtn'),

    membersModal: document.getElementById('membersModal'),
    closeMembersBtn: document.getElementById('closeMembersBtn'),
    membersForm: document.getElementById('membersForm'),
    memberNameA: document.getElementById('memberNameA'),
    memberNameB: document.getElementById('memberNameB'),
    roomSyncSection: document.getElementById('roomSyncSection'),
    copyRoomLinkBtn: document.getElementById('copyRoomLinkBtn'),
    cancelMembersBtn: document.getElementById('cancelMembersBtn'),

    historyModal: document.getElementById('historyModal'),
    closeHistoryBtn: document.getElementById('closeHistoryBtn'),
    historyTabCurrent: document.getElementById('historyTabCurrent'),
    historyTabPast: document.getElementById('historyTabPast'),
    historyCurrentBadge: document.getElementById('historyCurrentBadge'),
    historyPastBadge: document.getElementById('historyPastBadge'),
    historyCurrentPanel: document.getElementById('historyCurrentPanel'),
    historyPastPanel: document.getElementById('historyPastPanel'),
    historyCurrentList: document.getElementById('historyCurrentList'),
    historyPastList: document.getElementById('historyPastList'),

    confirmModal: document.getElementById('confirmModal'),
    confirmTitle: document.getElementById('confirmTitle'),
    confirmMessage: document.getElementById('confirmMessage'),
    confirmCancelBtn: document.getElementById('confirmCancelBtn'),
    confirmOkBtn: document.getElementById('confirmOkBtn'),

    toastContainer: document.getElementById('toastContainer')
  };

  // ---------- Storage Helpers ----------

  function loadLocalState() {
    try {
      const rawV3 = localStorage.getItem(STORAGE_KEY_V3);
      if (rawV3) {
        const parsed = JSON.parse(rawV3);
        const { state } = validateAndNormalizeState(parsed);
        if (state) return state;
      }

      const rawV2 = localStorage.getItem(LEGACY_STORAGE_KEY_V2);
      if (rawV2) {
        const parsedV2 = JSON.parse(rawV2);
        const { state } = validateAndNormalizeState(parsedV2);
        if (state) {
          saveLocalState(state);
          return state;
        }
      }

      const rawV1 = localStorage.getItem(LEGACY_STORAGE_KEY_V1);
      if (rawV1) {
        const parsedV1 = JSON.parse(rawV1);
        if (parsedV1 && parsedV1.members && typeof parsedV1.members === 'object') {
          return createDefaultState(parsedV1.members);
        }
      }
      return createDefaultState();
    } catch (_err) {
      return createDefaultState();
    }
  }

  function saveLocalState(state = stateStore.data) {
    try {
      localStorage.setItem(STORAGE_KEY_V3, JSON.stringify(state));
    } catch (_err) {
      if (!storageWarned) {
        storageWarned = true;
        showToast('ブラウザの保存領域に書き込めませんでした', 'error');
      }
    }
  }

  function applyCloudPayload(payload, { animate = false } = {}) {
    if (!payload || !payload.room) return;
    stateStore.roomId = payload.room.id;
    stateStore.data = {
      version: 3,
      members: payload.room.members,
      entries: Array.isArray(payload.entries) ? payload.entries : [],
      pastSettlements: Array.isArray(payload.pastSettlements) ? payload.pastSettlements : []
    };
    saveLocalState();

    try {
      localStorage.setItem(ROOM_ID_STORAGE_KEY, payload.room.id);
      const url = new URL(window.location.href);
      if (url.searchParams.get('room') !== payload.room.id) {
        url.searchParams.set('room', payload.room.id);
        window.history.replaceState(null, '', url.toString());
      }
    } catch (_err) {
      // Ignore URL update errors
    }

    lastSyncAt = Date.now();
    renderAll({ animate });
  }

  async function apiRequest(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 6000);
    try {
      const response = await fetch(path, {
        method: options.method || 'GET',
        headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const err = new Error((data && data.error) || `HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function initCloudOrLocal() {
    if (window.location.protocol === 'file:') {
      return;
    }

    try {
      const health = await apiRequest('/api/health', { timeoutMs: 1800 });
      if (!health || !health.ok) return;
    } catch (_err) {
      return;
    }

    stateStore.mode = 'cloud';
    dom.roomSyncSection.classList.remove('hidden');

    const urlParams = new URLSearchParams(window.location.search);
    const paramRoomId = urlParams.get('room');
    let savedRoomId = null;
    try {
      savedRoomId = localStorage.getItem(ROOM_ID_STORAGE_KEY);
    } catch (_err) {
      savedRoomId = null;
    }

    const candidateRoomId = paramRoomId || savedRoomId;
    if (candidateRoomId) {
      try {
        const payload = await apiRequest(`/api/rooms/${encodeURIComponent(candidateRoomId)}`);
        applyCloudPayload(payload);
        return;
      } catch (err) {
        if (err && err.status !== 404) {
          showToast('同期データの取得に失敗しました', 'error');
          return;
        }
      }
    }

    // Create a new synced room (migrating any local entries & member names once)
    try {
      const payload = await apiRequest('/api/rooms', {
        method: 'POST',
        body: {
          members: stateStore.data.members,
          entries: stateStore.data.entries
        }
      });
      applyCloudPayload(payload);
    } catch (_err) {
      stateStore.mode = 'local';
      dom.roomSyncSection.classList.add('hidden');
    }
  }

  async function syncFromCloud({ silent = true } = {}) {
    if (stateStore.mode !== 'cloud' || !stateStore.roomId || stateStore.ui.isBusy) return;
    if (Date.now() - lastSyncAt < 3000) return;

    try {
      const prevCount = stateStore.data.entries.length;
      const prevPastCount = stateStore.data.pastSettlements.length;
      const payload = await apiRequest(`/api/rooms/${encodeURIComponent(stateStore.roomId)}`);
      const changed = (payload.entries && payload.entries.length !== prevCount) ||
        (payload.pastSettlements && payload.pastSettlements.length !== prevPastCount);
      applyCloudPayload(payload, { animate: changed });
    } catch (_err) {
      if (!silent) {
        showToast('同期に失敗しました', 'error');
      }
    }
  }

  // ---------- Toast, Clipboard & Confirm Dialog ----------

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    let colors = 'bg-ink text-white';
    if (type === 'success') colors = 'bg-sage-deep text-white';
    if (type === 'error') colors = 'bg-red-600 text-white';

    toast.className = `toast-item px-4 py-2.5 rounded-full shadow-lg text-xs font-bold tracking-wide text-center pointer-events-auto ${colors}`;
    toast.textContent = message;
    dom.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      toast.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
      setTimeout(() => toast.remove(), 220);
    }, 2600);
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_err) {
        // Fallback below
      }
    }

    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.left = '-9999px';
    document.body.appendChild(helper);
    helper.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_err) {
      ok = false;
    }
    document.body.removeChild(helper);
    return ok;
  }

  function openConfirmDialog({ title, message, okLabel = '実行する', isDanger = false, onConfirm }) {
    dom.confirmTitle.textContent = title;
    dom.confirmMessage.textContent = message;
    dom.confirmOkBtn.textContent = okLabel;
    dom.confirmOkBtn.className = isDanger
      ? 'min-h-[46px] rounded-full bg-red-600 text-white text-sm font-bold hover:bg-red-700 transition'
      : 'min-h-[46px] rounded-full bg-coral text-white text-sm font-bold hover:bg-coral-deep transition';

    confirmCallback = onConfirm;
    dom.confirmModal.classList.remove('hidden');
  }

  function closeConfirmDialog() {
    dom.confirmModal.classList.add('hidden');
    confirmCallback = null;
  }

  // ---------- Rendering ----------

  function triggerAmountPop() {
    dom.summaryAmountDisplay.classList.remove('amount-pop');
    void dom.summaryAmountDisplay.offsetWidth;
    dom.summaryAmountDisplay.classList.add('amount-pop');
  }

  function renderMemberLabels() {
    const { A, B } = stateStore.data.members;
    dom.statPaidLabelA.textContent = A;
    dom.statPaidLabelB.textContent = B;
    dom.payerLabelA.textContent = A;
    dom.payerLabelB.textContent = B;
    dom.targetLabelA.textContent = `${A}の分`;
    dom.targetLabelB.textContent = `${B}の分`;
  }

  function renderSummary({ animate = false } = {}) {
    const { members, entries } = stateStore.data;
    const summary = calculateSummary(entries);

    dom.statTotalSpent.textContent = formatYen(summary.totalSpent);
    dom.statPaidA.textContent = formatYen(summary.paidByA);
    dom.statPaidB.textContent = formatYen(summary.paidByB);

    const hasEntries = entries.length > 0;
    dom.undoBtn.disabled = !hasEntries || stateStore.ui.isBusy;
    dom.resetSettlementBtn.disabled = !hasEntries || stateStore.ui.isBusy;

    if (hasEntries) {
      const latest = entries[entries.length - 1];
      const latestPayer = members[latest.payer];
      const latestTarget = getTargetLabel(latest.target, members);
      const titlePart = latest.title ? `「${latest.title}」` : ' ';
      dom.lastEntryHint.textContent = `直前：${latestPayer} → ${latestTarget}${titlePart}${formatYen(latest.amount)}`;
      dom.lastEntryHint.classList.remove('hidden');
    } else {
      dom.lastEntryHint.textContent = '';
      dom.lastEntryHint.classList.add('hidden');
    }

    if (summary.totalNetA === 0) {
      dom.summaryStatusBadge.textContent = summary.count === 0 ? '精算なし' : '精算完了';
      dom.summaryStatusBadge.className = 'inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-sage-soft text-sage-deep';
      dom.summaryDirectionRow.classList.add('hidden');
      dom.summaryDirectionRow.classList.remove('flex');
      dom.summaryAmountDisplay.textContent = '¥0';
      dom.summaryAmountDisplay.className = 'text-5xl font-extrabold tracking-tight text-sage-deep tabular-nums leading-none';
    } else {
      const debtor = summary.totalNetA > 0 ? 'B' : 'A';
      const creditor = summary.totalNetA > 0 ? 'A' : 'B';
      const settleAmount = Math.abs(summary.totalNetA);

      dom.summaryStatusBadge.className = 'hidden';

      dom.summaryDirectionRow.classList.remove('hidden');
      dom.summaryDirectionRow.classList.add('flex');

      dom.summaryDebtorPill.textContent = members[debtor];
      dom.summaryDebtorPill.className = debtor === 'A'
        ? 'px-3.5 py-1 rounded-full text-xs font-bold bg-coral-soft text-coral-deep'
        : 'px-3.5 py-1 rounded-full text-xs font-bold bg-sage-soft text-sage-deep';

      dom.summaryCreditorPill.textContent = members[creditor];
      dom.summaryCreditorPill.className = creditor === 'A'
        ? 'px-3.5 py-1 rounded-full text-xs font-bold bg-coral-soft text-coral-deep'
        : 'px-3.5 py-1 rounded-full text-xs font-bold bg-sage-soft text-sage-deep';

      dom.summaryAmountDisplay.textContent = formatYen(settleAmount);
      dom.summaryAmountDisplay.className = 'text-5xl font-extrabold tracking-tight text-ink tabular-nums leading-none';
    }

    if (animate) {
      triggerAmountPop();
    }
  }

  function renderPayerButtons() {
    const isA = stateStore.ui.payer === 'A';
    dom.payerToggle.dataset.active = stateStore.ui.payer;
    dom.payerBtnA.setAttribute('aria-pressed', isA ? 'true' : 'false');
    dom.payerBtnB.setAttribute('aria-pressed', !isA ? 'true' : 'false');
  }

  function renderTargetButtons() {
    const { target } = stateStore.ui;
    const isBoth = target === 'both';
    const isB = target === 'B';
    const isA = target === 'A';

    dom.targetBtnBoth.dataset.active = isBoth ? 'true' : 'false';
    dom.targetBtnBoth.setAttribute('aria-pressed', isBoth ? 'true' : 'false');

    dom.targetBtnB.dataset.active = isB ? 'true' : 'false';
    dom.targetBtnB.setAttribute('aria-pressed', isB ? 'true' : 'false');

    dom.targetBtnA.dataset.active = isA ? 'true' : 'false';
    dom.targetBtnA.setAttribute('aria-pressed', isA ? 'true' : 'false');
  }

  function renderLiveSentencePreview() {
    const { members } = stateStore.data;
    const { payer, target } = stateStore.ui;
    const rawAmount = Number(dom.entryAmount.value);

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      dom.liveSentencePreview.classList.add('hidden');
      dom.liveSentencePreview.innerHTML = '';
      return;
    }

    dom.liveSentencePreview.classList.remove('hidden');
    const amount = Math.round(rawAmount);
    const { netA, owedToPayer } = getEntryDelta({ payer, target, amount });

    if (owedToPayer === 0) {
      dom.liveSentencePreview.innerHTML = `<span class="font-bold text-sage-deep">精算変動なし（¥0）</span>`;
      return;
    }

    const debtor = netA > 0 ? members.B : members.A;
    const creditor = netA > 0 ? members.A : members.B;
    const deltaColor = netA > 0 ? 'text-coral-deep' : 'text-sage-deep';

    dom.liveSentencePreview.innerHTML = `<span class="font-bold ${deltaColor}">${escapeHtml(debtor)} → ${escapeHtml(creditor)}  +${formatYen(owedToPayer)}</span>`;
  }

  function renderHistoryEntryRow(entry, members, { allowDelete = false } = {}) {
    const isA = entry.payer === 'A';
    const dotColor = isA ? 'bg-coral' : 'bg-sage';
    const payerName = members[entry.payer];
    const targetName = getTargetLabel(entry.target, members);
    const titleHtml = entry.title
      ? `<span class="font-bold text-ink">${escapeHtml(entry.title)}</span>`
      : `<span class="text-mutedInk">${escapeHtml(targetName)}</span>`;
    const timeStr = formatDateTime(entry.createdAt, false);

    const deleteBtnHtml = allowDelete
      ? `<button type="button" data-action="delete-entry" data-id="${escapeHtml(entry.id)}"
          class="min-w-[36px] min-h-[36px] rounded-full text-mutedInk hover:text-red-600 hover:bg-red-50 flex items-center justify-center shrink-0 transition"
          aria-label="削除">
          <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>`
      : '';

    return `
      <div class="py-3 flex items-center justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 text-[11px] text-mutedInk">
            <span class="w-2 h-2 rounded-full ${dotColor} shrink-0" aria-hidden="true"></span>
            <span class="font-semibold text-ink truncate max-w-[90px]">${escapeHtml(payerName)}</span>
            <span>→</span>
            <span class="truncate">${escapeHtml(targetName)}</span>
            ${timeStr ? `<span class="opacity-40">·</span><span class="tabular-nums shrink-0">${escapeHtml(timeStr)}</span>` : ''}
          </div>
          <p class="text-sm mt-0.5 truncate">${titleHtml}</p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="text-sm font-extrabold text-ink tabular-nums">${formatYen(entry.amount)}</span>
          ${deleteBtnHtml}
        </div>
      </div>
    `;
  }

  function renderHistoryModal() {
    const { members, entries, pastSettlements } = stateStore.data;
    dom.historyCurrentBadge.textContent = String(entries.length);
    dom.historyPastBadge.textContent = String(pastSettlements.length);

    if (entries.length === 0) {
      dom.historyCurrentList.innerHTML = `<p class="py-10 text-center text-xs text-mutedInk">今回の立替はありません</p>`;
    } else {
      const newestFirst = [...entries].reverse();
      dom.historyCurrentList.innerHTML = newestFirst
        .map((entry) => renderHistoryEntryRow(entry, members, { allowDelete: true }))
        .join('');
    }

    if (pastSettlements.length === 0) {
      dom.historyPastList.innerHTML = `<p class="py-10 text-center text-xs text-mutedInk">過去の精算履歴はありません</p>`;
    } else {
      dom.historyPastList.innerHTML = pastSettlements
        .map((s) => {
          const settledDate = formatDateTime(s.settledAt, true) || '精算済み';
          let pillHtml = '';
          if (s.netA === 0) {
            pillHtml = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sage-soft text-sage-deep">精算完了 ¥0</span>`;
          } else {
            const debtor = s.netA > 0 ? members.B : members.A;
            const creditor = s.netA > 0 ? members.A : members.B;
            const pillColor = s.netA > 0 ? 'bg-coral-soft text-coral-deep' : 'bg-sage-soft text-sage-deep';
            pillHtml = `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${pillColor} tabular-nums">${escapeHtml(debtor)} → ${escapeHtml(creditor)} ${formatYen(Math.abs(s.netA))}</span>`;
          }

          const innerEntries = Array.isArray(s.entries) && s.entries.length > 0
            ? s.entries.map((entry) => renderHistoryEntryRow(entry, members, { allowDelete: false })).join('')
            : `<p class="py-3 text-xs text-mutedInk text-center">内訳データなし</p>`;

          return `
            <details class="past-settlement-item py-3">
              <summary class="cursor-pointer flex items-center justify-between gap-2 select-none">
                <div class="min-w-0 space-y-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-[11px] font-semibold text-mutedInk tabular-nums">${escapeHtml(settledDate)}</span>
                    ${pillHtml}
                  </div>
                  <p class="text-xs text-mutedInk tabular-nums">支出合計 ${formatYen(s.totalSpent)}</p>
                </div>
                <svg class="past-chevron w-4 h-4 text-mutedInk shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </summary>
              <div class="mt-2 pl-3 border-l-2 border-warmBorder divide-y divide-warmBorder/60">
                ${innerEntries}
              </div>
            </details>
          `;
        })
        .join('');
    }
  }

  function renderAll({ animate = false } = {}) {
    renderMemberLabels();
    renderSummary({ animate });
    renderPayerButtons();
    renderTargetButtons();
    renderLiveSentencePreview();
    if (!dom.historyModal.classList.contains('hidden')) {
      renderHistoryModal();
    }
  }

  // ---------- Form, Undo, Delete & Reset Actions ----------

  function setBusy(busy) {
    stateStore.ui.isBusy = busy;
    dom.submitEntryBtn.disabled = busy;
    dom.undoBtn.disabled = busy || stateStore.data.entries.length === 0;
    dom.resetSettlementBtn.disabled = busy || stateStore.data.entries.length === 0;
  }

  async function handleEntrySubmit(event) {
    event.preventDefault();
    if (stateStore.ui.isBusy) return;

    const amount = Math.round(Number(dom.entryAmount.value));
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('金額を入力してください', 'error');
      dom.entryAmount.focus();
      return;
    }

    const title = dom.entryTitle.value.trim().slice(0, 40);
    const payer = stateStore.ui.payer;
    const target = stateStore.ui.target;

    if (stateStore.mode === 'cloud' && stateStore.roomId) {
      setBusy(true);
      try {
        const payload = await apiRequest(`/api/rooms/${encodeURIComponent(stateStore.roomId)}/entries`, {
          method: 'POST',
          body: { payer, target, title, amount }
        });
        dom.entryTitle.value = '';
        dom.entryAmount.value = '';
        stateStore.ui.target = 'both';
        applyCloudPayload(payload, { animate: true });
        showToast('追加しました', 'success');
      } catch (_err) {
        showToast('保存に失敗しました', 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    stateStore.data.entries.push({
      id: generateId(),
      payer,
      target,
      title,
      amount,
      createdAt: new Date().toISOString()
    });
    saveLocalState();

    dom.entryTitle.value = '';
    dom.entryAmount.value = '';
    stateStore.ui.target = 'both';
    renderAll({ animate: true });
    showToast('追加しました', 'success');
  }

  async function deleteEntryById(entryId, toastMessage) {
    if (stateStore.ui.isBusy) return;

    if (stateStore.mode === 'cloud' && stateStore.roomId) {
      setBusy(true);
      try {
        const payload = await apiRequest(
          `/api/rooms/${encodeURIComponent(stateStore.roomId)}/entries/${encodeURIComponent(entryId)}`,
          { method: 'DELETE' }
        );
        applyCloudPayload(payload, { animate: true });
        showToast(toastMessage);
      } catch (_err) {
        showToast('削除に失敗しました', 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    stateStore.data.entries = stateStore.data.entries.filter((e) => e.id !== entryId);
    saveLocalState();
    renderAll({ animate: true });
    showToast(toastMessage);
  }

  function handleUndo() {
    if (stateStore.data.entries.length === 0 || stateStore.ui.isBusy) return;
    const latest = stateStore.data.entries[stateStore.data.entries.length - 1];
    deleteEntryById(latest.id, '1つ戻しました');
  }

  function handleResetSettlement() {
    if (stateStore.data.entries.length === 0 || stateStore.ui.isBusy) return;

    openConfirmDialog({
      title: 'リセット',
      message: '今回の精算を完了して履歴に残し、精算額を ¥0 にリセットしますか？',
      okLabel: 'リセット',
      isDanger: false,
      onConfirm: async () => {
        if (stateStore.mode === 'cloud' && stateStore.roomId) {
          setBusy(true);
          try {
            const payload = await apiRequest(`/api/rooms/${encodeURIComponent(stateStore.roomId)}/reset`, {
              method: 'POST'
            });
            applyCloudPayload(payload, { animate: true });
            showToast('リセットしました', 'success');
          } catch (_err) {
            showToast('リセットに失敗しました', 'error');
          } finally {
            setBusy(false);
          }
          return;
        }

        stateStore.data = archiveCurrentEntries(stateStore.data);
        saveLocalState();
        renderAll({ animate: true });
        showToast('リセットしました', 'success');
      }
    });
  }

  // ---------- Modals (Members & History) ----------

  function openMembersModal() {
    dom.memberNameA.value = stateStore.data.members.A;
    dom.memberNameB.value = stateStore.data.members.B;
    dom.membersModal.classList.remove('hidden');
    setTimeout(() => dom.memberNameA.focus(), 100);
  }

  function closeMembersModal() {
    dom.membersModal.classList.add('hidden');
  }

  async function handleMembersSubmit(event) {
    event.preventDefault();
    const nameA = dom.memberNameA.value.trim().slice(0, 20) || DEFAULT_MEMBERS.A;
    const nameB = dom.memberNameB.value.trim().slice(0, 20) || DEFAULT_MEMBERS.B;

    if (stateStore.mode === 'cloud' && stateStore.roomId) {
      setBusy(true);
      try {
        const payload = await apiRequest(`/api/rooms/${encodeURIComponent(stateStore.roomId)}/members`, {
          method: 'PATCH',
          body: { A: nameA, B: nameB }
        });
        applyCloudPayload(payload);
        closeMembersModal();
        showToast('保存しました', 'success');
      } catch (_err) {
        showToast('保存に失敗しました', 'error');
      } finally {
        setBusy(false);
      }
      return;
    }

    stateStore.data.members = { A: nameA, B: nameB };
    saveLocalState();
    closeMembersModal();
    renderAll();
    showToast('保存しました', 'success');
  }

  function switchHistoryTab(tab) {
    stateStore.ui.historyTab = tab === 'past' ? 'past' : 'current';
    const isCurrent = stateStore.ui.historyTab === 'current';

    dom.historyTabCurrent.dataset.active = isCurrent ? 'true' : 'false';
    dom.historyTabPast.dataset.active = !isCurrent ? 'true' : 'false';
    dom.historyCurrentPanel.classList.toggle('hidden', !isCurrent);
    dom.historyPastPanel.classList.toggle('hidden', isCurrent);
  }

  function openHistoryModal() {
    switchHistoryTab(stateStore.ui.historyTab);
    renderHistoryModal();
    dom.historyModal.classList.remove('hidden');
    syncFromCloud({ silent: true });
  }

  function closeHistoryModal() {
    dom.historyModal.classList.add('hidden');
  }

  // ---------- Event Bindings ----------

  function selectPayer(nextPayer) {
    if (stateStore.ui.payer === nextPayer) return;
    stateStore.ui.payer = nextPayer;
    renderPayerButtons();
    if (dom.entryAmount.value) {
      renderLiveSentencePreview();
    }
  }

  function selectTarget(nextTarget) {
    const normalized = nextTarget === 'A' || nextTarget === 'B' ? nextTarget : 'both';
    if (stateStore.ui.target === normalized) return;
    stateStore.ui.target = normalized;
    renderTargetButtons();
    if (dom.entryAmount.value) {
      renderLiveSentencePreview();
    }
  }

  function bindEvents() {
    // Payer toggle: respond immediately on pointerdown, keep click for keyboard
    [dom.payerBtnA, dom.payerBtnB].forEach((btn) => {
      const nextPayer = btn.dataset.payer === 'B' ? 'B' : 'A';
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        selectPayer(nextPayer);
      });
      btn.addEventListener('click', () => {
        selectPayer(nextPayer);
      });
    });

    // Target toggle (both / B / A)
    [dom.targetBtnBoth, dom.targetBtnB, dom.targetBtnA].forEach((btn) => {
      const nextTarget = btn.dataset.target;
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        selectTarget(nextTarget);
      });
      btn.addEventListener('click', () => {
        selectTarget(nextTarget);
      });
    });

    // Amount input live sentence preview
    dom.entryAmount.addEventListener('input', renderLiveSentencePreview);

    // Form submit
    dom.entryForm.addEventListener('submit', handleEntrySubmit);

    // Undo & Reset
    dom.undoBtn.addEventListener('click', handleUndo);
    dom.resetSettlementBtn.addEventListener('click', handleResetSettlement);

    // Member Settings Modal
    dom.openMembersBtn.addEventListener('click', openMembersModal);
    dom.closeMembersBtn.addEventListener('click', closeMembersModal);
    dom.cancelMembersBtn.addEventListener('click', closeMembersModal);
    dom.membersModal.addEventListener('click', (e) => {
      if (e.target === dom.membersModal) closeMembersModal();
    });
    dom.membersForm.addEventListener('submit', handleMembersSubmit);

    dom.copyRoomLinkBtn.addEventListener('click', async () => {
      if (!stateStore.roomId) return;
      const url = new URL(window.location.href);
      url.searchParams.set('room', stateStore.roomId);
      const ok = await copyText(url.toString());
      showToast(ok ? '同期リンクをコピーしました' : 'コピーに失敗しました', ok ? 'success' : 'error');
    });

    // History Modal
    dom.openHistoryBtn.addEventListener('click', openHistoryModal);
    dom.closeHistoryBtn.addEventListener('click', closeHistoryModal);
    dom.historyModal.addEventListener('click', (e) => {
      if (e.target === dom.historyModal) closeHistoryModal();
    });
    dom.historyTabCurrent.addEventListener('click', () => switchHistoryTab('current'));
    dom.historyTabPast.addEventListener('click', () => switchHistoryTab('past'));

    dom.historyCurrentList.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action="delete-entry"]');
      if (!btn) return;
      const entryId = btn.dataset.id;
      const target = stateStore.data.entries.find((item) => item.id === entryId);
      if (!target) return;

      const label = target.title || getTargetLabel(target.target, stateStore.data.members);
      openConfirmDialog({
        title: '削除',
        message: `「${label}（${formatYen(target.amount)}）」を削除しますか？`,
        okLabel: '削除',
        isDanger: true,
        onConfirm: () => deleteEntryById(entryId, '削除しました')
      });
    });

    // Confirm Modal
    dom.confirmCancelBtn.addEventListener('click', closeConfirmDialog);
    dom.confirmModal.addEventListener('click', (e) => {
      if (e.target === dom.confirmModal) closeConfirmDialog();
    });
    dom.confirmOkBtn.addEventListener('click', () => {
      const cb = confirmCallback;
      closeConfirmDialog();
      if (typeof cb === 'function') cb();
    });

    // Escape key closes open modals
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!dom.confirmModal.classList.contains('hidden')) {
        closeConfirmDialog();
      } else if (!dom.membersModal.classList.contains('hidden')) {
        closeMembersModal();
      } else if (!dom.historyModal.classList.contains('hidden')) {
        closeHistoryModal();
      }
    });

    // Auto-sync when returning to the app/tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        syncFromCloud({ silent: true });
      }
    });
    window.addEventListener('focus', () => {
      syncFromCloud({ silent: true });
    });
  }

  async function init() {
    stateStore.data = loadLocalState();
    bindEvents();
    renderAll();
    await initCloudOrLocal();
  }

  document.addEventListener('DOMContentLoaded', init);
}

// Export pure helpers for unit testing in Node.js (ignored in browser)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getEntryDelta,
    calculateSummary,
    validateAndNormalizeState,
    createDefaultState,
    archiveCurrentEntries
  };
}
