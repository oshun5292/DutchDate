'use strict';

const STORAGE_KEY = 'dutchdate_v1';
const DEFAULT_MEMBERS = { A: '自分', B: 'パートナー' };
const PRESET_RATIOS = [50, 60, 70, 100];

// ---------- Pure Utility & Domain Logic ----------

/**
 * Return local YYYY-MM-DD date string.
 * @param {Date} [dateObj]
 * @returns {string}
 */
function getTodayLocalString(dateObj = new Date()) {
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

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
 * Generate a compact unique ID for an expense record.
 * @returns {string}
 */
function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Validate YYYY-MM-DD date string.
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * Clamp an integer percentage to 0..100.
 * @param {unknown} value
 * @param {number} [fallback=50]
 * @returns {number}
 */
function clampShare(value, fallback = 50) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Calculate exact yen breakdown and net balance impact for a single expense.
 * Positive netA means B owes A; negative netA means A owes B.
 * @param {{ amount: number, payer: 'A'|'B', shareA: number }} expense
 * @returns {{ shareA: number, shareB: number, amountA: number, amountB: number, owedToPayer: number, netA: number }}
 */
function getExpenseBreakdown(expense) {
  const amount = Math.max(0, Math.round(Number(expense.amount) || 0));
  const shareA = clampShare(expense.shareA, 50);
  const shareB = 100 - shareA;
  const payer = expense.payer === 'B' ? 'B' : 'A';

  if (payer === 'A') {
    const owedToPayer = Math.round((amount * shareB) / 100);
    const amountB = owedToPayer;
    const amountA = amount - owedToPayer;
    return {
      shareA,
      shareB,
      amountA,
      amountB,
      owedToPayer,
      netA: owedToPayer
    };
  }

  const owedToPayer = Math.round((amount * shareA) / 100);
  const amountA = owedToPayer;
  const amountB = amount - owedToPayer;
  return {
    shareA,
    shareB,
    amountA,
    amountB,
    owedToPayer,
    netA: owedToPayer === 0 ? 0 : -owedToPayer
  };
}

/**
 * Calculate aggregate settlement summary and totals from expense list.
 * @param {Array<object>} expenses
 * @returns {{ totalNetA: number, totalSpent: number, paidByA: number, paidByB: number, expenseCount: number }}
 */
function calculateSummary(expenses) {
  let totalNetA = 0;
  let totalSpent = 0;
  let paidByA = 0;
  let paidByB = 0;
  let expenseCount = 0;

  for (const exp of expenses) {
    const { netA } = getExpenseBreakdown(exp);
    totalNetA += netA;

    if (!exp.isSettlement) {
      const amount = Math.max(0, Math.round(Number(exp.amount) || 0));
      totalSpent += amount;
      expenseCount += 1;
      if (exp.payer === 'A') {
        paidByA += amount;
      } else {
        paidByB += amount;
      }
    }
  }

  return {
    totalNetA,
    totalSpent,
    paidByA,
    paidByB,
    expenseCount
  };
}

/**
 * Create a clean default state object.
 * @returns {{ version: number, members: { A: string, B: string }, expenses: Array<object> }}
 */
function createDefaultState() {
  return {
    version: 1,
    members: { ...DEFAULT_MEMBERS },
    expenses: []
  };
}

/**
 * Normalize and validate an arbitrary state-like object.
 * @param {unknown} raw
 * @returns {{ state: { version: number, members: { A: string, B: string }, expenses: Array<object> } | null, error: string | null }}
 */
function validateAndNormalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { state: null, error: 'データの形式が正しくありません（オブジェクトではありません）。' };
  }

  const rawMembers = raw.members;
  if (!rawMembers || typeof rawMembers !== 'object') {
    return { state: null, error: 'メンバー情報が見つかりません。' };
  }

  const nameA = typeof rawMembers.A === 'string' && rawMembers.A.trim() ? rawMembers.A.trim().slice(0, 20) : DEFAULT_MEMBERS.A;
  const nameB = typeof rawMembers.B === 'string' && rawMembers.B.trim() ? rawMembers.B.trim().slice(0, 20) : DEFAULT_MEMBERS.B;

  if (!Array.isArray(raw.expenses)) {
    return { state: null, error: '支払い履歴（expenses）の配列が見つかりません。' };
  }

  const normalizedExpenses = [];
  for (let i = 0; i < raw.expenses.length; i += 1) {
    const item = raw.expenses[i];
    if (!item || typeof item !== 'object') {
      return { state: null, error: `${i + 1}件目のデータ形式が不正です。` };
    }
    if (!isValidDateString(item.date)) {
      return { state: null, error: `${i + 1}件目の日付（${String(item.date || '')}）が不正です。` };
    }
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 60) : '';
    if (!title) {
      return { state: null, error: `${i + 1}件目の項目名が空です。` };
    }
    const amount = Number(item.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { state: null, error: `${i + 1}件目の金額が不正です。` };
    }
    if (item.payer !== 'A' && item.payer !== 'B') {
      return { state: null, error: `${i + 1}件目の支払った人（payer）が不正です。` };
    }
    const shareA = Number(item.shareA);
    if (!Number.isFinite(shareA) || shareA < 0 || shareA > 100) {
      return { state: null, error: `${i + 1}件目の負担割合（shareA）が不正です。` };
    }

    normalizedExpenses.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : generateId(),
      date: item.date,
      title,
      amount: Math.round(amount),
      payer: item.payer,
      shareA: Math.round(shareA),
      isSettlement: Boolean(item.isSettlement),
      createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now() + i
    });
  }

  return {
    state: {
      version: 1,
      members: { A: nameA, B: nameB },
      expenses: normalizedExpenses
    },
    error: null
  };
}

/**
 * UTF-8 safe Base64URL encode for sharing state via URL hash.
 * @param {object} stateObj
 * @returns {string}
 */
function encodeSharePayload(stateObj) {
  const json = JSON.stringify({
    version: 1,
    members: stateObj.members,
    expenses: stateObj.expenses
  });
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * UTF-8 safe Base64URL decode for URL hash/query payloads.
 * @param {string} encoded
 * @returns {unknown}
 */
function decodeSharePayload(encoded) {
  let b64 = String(encoded || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json);
}

/**
 * Parse raw pasted text (URL, LINE summary containing URL/JSON, or raw JSON).
 * @param {string} rawText
 * @returns {{ state: object | null, error: string | null }}
 */
function parseImportInput(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { state: null, error: '読み込むデータを入力してください。' };
  }

  // 1. Try extracting [#?]data=<token> from a shared URL or LINE message
  const urlMatch = trimmed.match(/[#?]data=([A-Za-z0-9_-]+)/);
  if (urlMatch && urlMatch[1]) {
    try {
      const parsed = decodeSharePayload(urlMatch[1]);
      return validateAndNormalizeState(parsed);
    } catch (_err) {
      return { state: null, error: '共有URLのデータ部分のデコードに失敗しました。' };
    }
  }

  // 2. Try direct JSON parse, or extract outermost {...} block from LINE text
  let jsonCandidate = trimmed;
  if (!trimmed.startsWith('{')) {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      jsonCandidate = trimmed.slice(firstBrace, lastBrace + 1);
    }
  }

  try {
    const parsed = JSON.parse(jsonCandidate);
    return validateAndNormalizeState(parsed);
  } catch (_err) {
    return { state: null, error: 'JSONまたは共有URLの形式を認識できませんでした。全文がコピーされているか確認してください。' };
  }
}

/**
 * Merge imported expenses into current state, skipping duplicate IDs or identical records.
 * @param {{ version: number, members: { A: string, B: string }, expenses: Array<object> }} currentState
 * @param {{ version: number, members: { A: string, B: string }, expenses: Array<object> }} incomingState
 * @returns {{ nextState: object, addedCount: number }}
 */
function mergeImportedData(currentState, incomingState) {
  const existingIds = new Set(currentState.expenses.map((e) => e.id));
  const existingSignatures = new Set(
    currentState.expenses.map(
      (e) => `${e.date}|${e.title}|${e.amount}|${e.payer}|${e.shareA}|${Boolean(e.isSettlement)}`
    )
  );

  const additions = [];
  for (const exp of incomingState.expenses) {
    const sig = `${exp.date}|${exp.title}|${exp.amount}|${exp.payer}|${exp.shareA}|${Boolean(exp.isSettlement)}`;
    if (existingIds.has(exp.id) || existingSignatures.has(sig)) {
      continue;
    }
    existingIds.add(exp.id);
    existingSignatures.add(sig);
    additions.push(exp);
  }

  return {
    nextState: {
      version: 1,
      members: { ...currentState.members },
      expenses: [...currentState.expenses, ...additions]
    },
    addedCount: additions.length
  };
}

/**
 * Sort expenses newest first (date DESC, then createdAt DESC).
 * @param {Array<object>} expenses
 * @returns {Array<object>}
 */
function sortExpensesNewestFirst(expenses) {
  return [...expenses].sort((a, b) => {
    if (a.date !== b.date) {
      return a.date < b.date ? 1 : -1;
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

// ---------- Browser Application Controller ----------

if (typeof document !== 'undefined') {
  const stateStore = {
    data: createDefaultState(),
    ui: {
      editingId: null,
      payer: 'A',
      shareA: 50,
      activePreset: 50,
      filterPayer: 'all',
      filterMonth: 'all',
      filterSearch: '',
      shareTab: 'export',
      pendingUrlState: null
    }
  };

  let confirmCallback = null;
  let storageWarned = false;

  // Cache DOM references
  const dom = {
    headerMembersPreview: document.getElementById('headerMembersPreview'),
    openMembersBtn: document.getElementById('openMembersBtn'),
    openShareBtn: document.getElementById('openShareBtn'),

    urlImportBanner: document.getElementById('urlImportBanner'),
    urlImportMeta: document.getElementById('urlImportMeta'),
    dismissUrlImportBtn: document.getElementById('dismissUrlImportBtn'),
    urlMergeBtn: document.getElementById('urlMergeBtn'),
    urlOverwriteBtn: document.getElementById('urlOverwriteBtn'),

    summarySection: document.getElementById('summarySection'),
    summaryStatusBadge: document.getElementById('summaryStatusBadge'),
    summaryHeroBox: document.getElementById('summaryHeroBox'),
    summaryDirectionRow: document.getElementById('summaryDirectionRow'),
    summaryDebtorPill: document.getElementById('summaryDebtorPill'),
    summaryCreditorPill: document.getElementById('summaryCreditorPill'),
    summaryAmountDisplay: document.getElementById('summaryAmountDisplay'),
    summarySubtitle: document.getElementById('summarySubtitle'),
    statTotalSpent: document.getElementById('statTotalSpent'),
    statPaidLabelA: document.getElementById('statPaidLabelA'),
    statPaidA: document.getElementById('statPaidA'),
    statPaidLabelB: document.getElementById('statPaidLabelB'),
    statPaidB: document.getElementById('statPaidB'),
    recordSettlementBtn: document.getElementById('recordSettlementBtn'),

    expenseFormCard: document.getElementById('expenseFormCard'),
    formHeading: document.getElementById('formHeading'),
    editingBadge: document.getElementById('editingBadge'),
    cancelEditBtn: document.getElementById('cancelEditBtn'),
    expenseForm: document.getElementById('expenseForm'),
    expenseDate: document.getElementById('expenseDate'),
    expenseAmount: document.getElementById('expenseAmount'),
    expenseTitle: document.getElementById('expenseTitle'),
    payerBtnA: document.getElementById('payerBtnA'),
    payerLabelA: document.getElementById('payerLabelA'),
    payerBtnB: document.getElementById('payerBtnB'),
    payerLabelB: document.getElementById('payerLabelB'),
    swapRatioBtn: document.getElementById('swapRatioBtn'),
    shareLabelA: document.getElementById('shareLabelA'),
    shareInputA: document.getElementById('shareInputA'),
    shareLabelB: document.getElementById('shareLabelB'),
    shareInputB: document.getElementById('shareInputB'),
    ratioSlider: document.getElementById('ratioSlider'),
    liveBreakdownPreview: document.getElementById('liveBreakdownPreview'),
    submitExpenseBtn: document.getElementById('submitExpenseBtn'),

    historySection: document.getElementById('historySection'),
    historySummaryMeta: document.getElementById('historySummaryMeta'),
    filterPayerBtnA: document.getElementById('filterPayerBtnA'),
    filterPayerBtnB: document.getElementById('filterPayerBtnB'),
    filterMonth: document.getElementById('filterMonth'),
    filterSearch: document.getElementById('filterSearch'),
    clearSearchBtn: document.getElementById('clearSearchBtn'),
    historyList: document.getElementById('historyList'),

    floatingAddBtn: document.getElementById('floatingAddBtn'),

    membersModal: document.getElementById('membersModal'),
    closeMembersBtn: document.getElementById('closeMembersBtn'),
    membersForm: document.getElementById('membersForm'),
    memberNameA: document.getElementById('memberNameA'),
    memberNameB: document.getElementById('memberNameB'),
    cancelMembersBtn: document.getElementById('cancelMembersBtn'),

    shareModal: document.getElementById('shareModal'),
    closeShareBtn: document.getElementById('closeShareBtn'),
    shareTabExport: document.getElementById('shareTabExport'),
    shareTabImport: document.getElementById('shareTabImport'),
    shareExportPanel: document.getElementById('shareExportPanel'),
    shareImportPanel: document.getElementById('shareImportPanel'),
    copyLineSummaryBtn: document.getElementById('copyLineSummaryBtn'),
    copyShareUrlBtn: document.getElementById('copyShareUrlBtn'),
    copyJsonBtn: document.getElementById('copyJsonBtn'),
    fileProtocolNotice: document.getElementById('fileProtocolNotice'),
    exportPreviewTextarea: document.getElementById('exportPreviewTextarea'),
    importTextarea: document.getElementById('importTextarea'),
    importErrorMsg: document.getElementById('importErrorMsg'),
    importMergeBtn: document.getElementById('importMergeBtn'),
    importOverwriteBtn: document.getElementById('importOverwriteBtn'),
    resetAllDataBtn: document.getElementById('resetAllDataBtn'),

    confirmModal: document.getElementById('confirmModal'),
    confirmTitle: document.getElementById('confirmTitle'),
    confirmMessage: document.getElementById('confirmMessage'),
    confirmCancelBtn: document.getElementById('confirmCancelBtn'),
    confirmOkBtn: document.getElementById('confirmOkBtn'),

    toastContainer: document.getElementById('toastContainer')
  };

  // ---------- Storage Helpers ----------

  function loadStateFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return createDefaultState();
      }
      const parsed = JSON.parse(raw);
      const { state } = validateAndNormalizeState(parsed);
      return state || createDefaultState();
    } catch (_err) {
      return createDefaultState();
    }
  }

  function saveStateToStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stateStore.data));
    } catch (_err) {
      if (!storageWarned) {
        storageWarned = true;
        showToast('ブラウザの保存領域（localStorage）に書き込めませんでした。', 'error');
      }
    }
  }

  // ---------- Toast & Confirm Dialog ----------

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

  function openConfirmDialog({ title, message, okLabel = '実行する', isDanger = false, onConfirm }) {
    dom.confirmTitle.textContent = title;
    dom.confirmMessage.textContent = message;
    dom.confirmOkBtn.textContent = okLabel;
    dom.confirmOkBtn.className = isDanger
      ? 'min-h-[46px] rounded-2xl bg-red-600 text-white text-sm font-bold hover:bg-red-700 transition'
      : 'min-h-[46px] rounded-2xl bg-coral text-white text-sm font-bold hover:bg-coral-deep transition';

    confirmCallback = onConfirm;
    dom.confirmModal.classList.remove('hidden');
  }

  function closeConfirmDialog() {
    dom.confirmModal.classList.add('hidden');
    confirmCallback = null;
  }

  // ---------- Clipboard Helper ----------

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
    helper.style.top = '0';
    document.body.appendChild(helper);
    helper.select();
    helper.setSelectionRange(0, helper.value.length);

    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_err) {
      ok = false;
    }
    document.body.removeChild(helper);
    return ok;
  }

  // ---------- Share Text Generators ----------

  function buildShareUrl() {
    const token = encodeSharePayload(stateStore.data);
    const base = window.location.href.split('#')[0].split('?')[0];
    return `${base}#data=${token}`;
  }

  function buildLineSummaryText() {
    const { members, expenses } = stateStore.data;
    const summary = calculateSummary(expenses);
    const lines = ['【DutchDate 割り勘精算】'];

    if (summary.totalNetA > 0) {
      lines.push(`精算：${members.B} → ${members.A} に ${formatYen(summary.totalNetA)}`);
    } else if (summary.totalNetA < 0) {
      lines.push(`精算：${members.A} → ${members.B} に ${formatYen(Math.abs(summary.totalNetA))}`);
    } else {
      lines.push('精算：現在精算完了（¥0）');
    }

    lines.push(`累計支出：${formatYen(summary.totalSpent)}（${summary.expenseCount}件）`);
    lines.push(`立替内訳：${members.A} ${formatYen(summary.paidByA)} / ${members.B} ${formatYen(summary.paidByB)}`);

    const recent = sortExpensesNewestFirst(expenses).slice(0, 5);
    if (recent.length > 0) {
      lines.push('');
      lines.push('最近の支払い：');
      for (const exp of recent) {
        const payerName = exp.payer === 'A' ? members.A : members.B;
        const shareB = 100 - exp.shareA;
        lines.push(`・${exp.date} ${exp.title} ${formatYen(exp.amount)}（${payerName}払 / ${exp.shareA}:${shareB}）`);
      }
    }

    if (window.location.protocol !== 'file:') {
      lines.push('');
      lines.push('▼ 相手への取り込みリンク');
      lines.push(buildShareUrl());
    } else {
      lines.push('');
      lines.push('▼ 同期用データ（このままコピーして読み込み欄へ貼り付け）');
      lines.push(JSON.stringify(stateStore.data));
    }

    return lines.join('\n');
  }

  // ---------- Rendering ----------

  function renderMemberLabels() {
    const { A, B } = stateStore.data.members;
    dom.headerMembersPreview.textContent = `${A} & ${B}`;
    dom.statPaidLabelA.textContent = `${A} 立替`;
    dom.statPaidLabelB.textContent = `${B} 立替`;
    dom.payerLabelA.textContent = A;
    dom.payerLabelB.textContent = B;
    dom.shareLabelA.textContent = `${A}の負担 (%)`;
    dom.shareLabelB.textContent = `${B}の負担 (%)`;
    dom.filterPayerBtnA.textContent = A;
    dom.filterPayerBtnB.textContent = B;
  }

  function renderSummary() {
    const { members, expenses } = stateStore.data;
    const summary = calculateSummary(expenses);

    dom.statTotalSpent.textContent = formatYen(summary.totalSpent);
    dom.statPaidA.textContent = formatYen(summary.paidByA);
    dom.statPaidB.textContent = formatYen(summary.paidByB);

    if (summary.totalNetA === 0) {
      dom.summaryStatusBadge.textContent = '精算完了';
      dom.summaryStatusBadge.className = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sage-soft text-sage-deep';
      dom.summaryDirectionRow.classList.add('hidden');
      dom.summaryDirectionRow.classList.remove('flex');
      dom.summaryAmountDisplay.textContent = '¥0';
      dom.summaryAmountDisplay.className = 'text-4xl font-extrabold tracking-tight text-sage-deep tabular-nums leading-tight';
      dom.summarySubtitle.textContent = summary.expenseCount === 0
        ? '支払いを登録すると自動で精算額を計算します'
        : 'すべての支払いがきれいに精算されています';
      dom.recordSettlementBtn.classList.add('hidden');
      return;
    }

    const debtor = summary.totalNetA > 0 ? 'B' : 'A';
    const creditor = summary.totalNetA > 0 ? 'A' : 'B';
    const settleAmount = Math.abs(summary.totalNetA);

    dom.summaryStatusBadge.textContent = '精算あり';
    dom.summaryStatusBadge.className = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-coral-soft text-coral-deep';

    dom.summaryDirectionRow.classList.remove('hidden');
    dom.summaryDirectionRow.classList.add('flex');

    dom.summaryDebtorPill.textContent = members[debtor];
    dom.summaryDebtorPill.className = debtor === 'A'
      ? 'px-3 py-1 rounded-full text-xs font-bold bg-coral-soft text-coral-deep border border-coral/25'
      : 'px-3 py-1 rounded-full text-xs font-bold bg-sage-soft text-sage-deep border border-sage/25';

    dom.summaryCreditorPill.textContent = members[creditor];
    dom.summaryCreditorPill.className = creditor === 'A'
      ? 'px-3 py-1 rounded-full text-xs font-bold bg-coral-soft text-coral-deep border border-coral/25'
      : 'px-3 py-1 rounded-full text-xs font-bold bg-sage-soft text-sage-deep border border-sage/25';

    dom.summaryAmountDisplay.textContent = formatYen(settleAmount);
    dom.summaryAmountDisplay.className = 'text-4xl font-extrabold tracking-tight text-ink tabular-nums leading-tight';
    dom.summarySubtitle.textContent = `${members[debtor]} が ${members[creditor]} に支払うと精算完了`;
    dom.recordSettlementBtn.classList.remove('hidden');
  }

  function renderPayerButtons() {
    const isA = stateStore.ui.payer === 'A';
    dom.payerBtnA.className = isA
      ? 'min-h-[44px] px-3 rounded-xl text-sm font-bold transition flex items-center justify-center gap-1.5 bg-white text-coral-deep border border-coral/40 shadow-sm'
      : 'min-h-[44px] px-3 rounded-xl text-sm font-bold transition flex items-center justify-center gap-1.5 text-mutedInk hover:text-ink border border-transparent';

    dom.payerBtnB.className = !isA
      ? 'min-h-[44px] px-3 rounded-xl text-sm font-bold transition flex items-center justify-center gap-1.5 bg-white text-sage-deep border border-sage/40 shadow-sm'
      : 'min-h-[44px] px-3 rounded-xl text-sm font-bold transition flex items-center justify-center gap-1.5 text-mutedInk hover:text-ink border border-transparent';
  }

  function detectMatchingPreset(payer, shareA) {
    const payerShare = payer === 'A' ? shareA : 100 - shareA;
    return PRESET_RATIOS.includes(payerShare) ? payerShare : null;
  }

  function renderRatioControls() {
    const shareA = stateStore.ui.shareA;
    const shareB = 100 - shareA;

    if (document.activeElement !== dom.shareInputA) {
      dom.shareInputA.value = String(shareA);
    }
    if (document.activeElement !== dom.shareInputB) {
      dom.shareInputB.value = String(shareB);
    }
    dom.ratioSlider.value = String(shareA);
    dom.ratioSlider.style.setProperty('--split-pct', `${shareA}%`);

    const presetButtons = document.querySelectorAll('.preset-btn');
    presetButtons.forEach((btn) => {
      const val = Number(btn.dataset.preset);
      const isActive = stateStore.ui.activePreset === val;
      btn.className = isActive
        ? 'preset-btn min-h-[44px] px-3 rounded-xl border text-xs font-bold tabular-nums transition bg-ink text-white border-ink shadow-sm'
        : 'preset-btn min-h-[44px] px-3 rounded-xl border text-xs font-bold tabular-nums transition bg-white text-ink border-warmBorder hover:bg-[#F7F1E8]';
    });

    renderLiveBreakdownPreview();
  }

  function renderLiveBreakdownPreview() {
    const rawAmount = Number(dom.expenseAmount.value);
    const { members } = stateStore.data;
    const payer = stateStore.ui.payer;
    const shareA = stateStore.ui.shareA;
    const shareB = 100 - shareA;

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      dom.liveBreakdownPreview.innerHTML = `<p class="text-mutedInk">現在の割合：<span class="font-bold text-ink tabular-nums">${escapeHtml(members.A)} ${shareA}% : ${escapeHtml(members.B)} ${shareB}%</span>（金額を入力すると円換算を表示）</p>`;
      return;
    }

    const amount = Math.round(rawAmount);
    const breakdown = getExpenseBreakdown({ amount, payer, shareA });

    let settleLine = '';
    if (breakdown.owedToPayer === 0) {
      settleLine = `<span class="font-bold text-sage-deep">おごり（相手への請求 ¥0）</span>`;
    } else if (payer === 'A') {
      settleLine = `<span class="font-bold text-coral-deep">${escapeHtml(members.B)} → ${escapeHtml(members.A)} に ${formatYen(breakdown.owedToPayer)}</span>`;
    } else {
      settleLine = `<span class="font-bold text-sage-deep">${escapeHtml(members.A)} → ${escapeHtml(members.B)} に ${formatYen(breakdown.owedToPayer)}</span>`;
    }

    dom.liveBreakdownPreview.innerHTML = `
      <div class="flex items-center justify-between gap-2 text-ink tabular-nums">
        <span>${escapeHtml(members.A)}：<strong>${formatYen(breakdown.amountA)}</strong> (${shareA}%)</span>
        <span>${escapeHtml(members.B)}：<strong>${formatYen(breakdown.amountB)}</strong> (${shareB}%)</span>
      </div>
      <div class="mt-1 pt-1 border-t border-warmBorder/70 flex items-center justify-between gap-2">
        <span class="text-mutedInk">この支払いの精算</span>
        ${settleLine}
      </div>
    `;
  }

  function renderFormMode() {
    const isEditing = Boolean(stateStore.ui.editingId);
    if (isEditing) {
      dom.formHeading.textContent = '履歴を編集中';
      dom.editingBadge.classList.remove('hidden');
      dom.cancelEditBtn.classList.remove('hidden');
      dom.expenseFormCard.classList.add('form-editing');
      dom.submitExpenseBtn.innerHTML = '<span>変更を保存する</span>';
    } else {
      dom.formHeading.textContent = '支払いを登録';
      dom.editingBadge.classList.add('hidden');
      dom.cancelEditBtn.classList.add('hidden');
      dom.expenseFormCard.classList.remove('form-editing');
      dom.submitExpenseBtn.innerHTML = '<span>支払いを登録する</span>';
    }
  }

  function renderMonthFilterOptions() {
    const monthsSet = new Set(stateStore.data.expenses.map((e) => e.date.slice(0, 7)));
    const months = Array.from(monthsSet).sort((a, b) => (a < b ? 1 : -1));
    const currentSelection = stateStore.ui.filterMonth;

    const optionsHtml = ['<option value="all">すべての月</option>'];
    for (const m of months) {
      const [y, mo] = m.split('-');
      optionsHtml.push(`<option value="${escapeHtml(m)}">${y}年${Number(mo)}月</option>`);
    }
    dom.filterMonth.innerHTML = optionsHtml.join('');

    if (currentSelection !== 'all' && monthsSet.has(currentSelection)) {
      dom.filterMonth.value = currentSelection;
    } else {
      stateStore.ui.filterMonth = 'all';
      dom.filterMonth.value = 'all';
    }
  }

  function renderFilterPayerChips() {
    const active = stateStore.ui.filterPayer;
    const buttons = document.querySelectorAll('.filter-payer-btn');
    buttons.forEach((btn) => {
      const val = btn.dataset.filterPayer;
      const isSelected = val === active;
      if (isSelected) {
        if (val === 'A') {
          btn.className = 'filter-payer-btn min-h-[40px] px-2 rounded-xl text-xs font-bold transition truncate bg-coral-soft text-coral-deep border border-coral/30';
        } else if (val === 'B') {
          btn.className = 'filter-payer-btn min-h-[40px] px-2 rounded-xl text-xs font-bold transition truncate bg-sage-soft text-sage-deep border border-sage/30';
        } else {
          btn.className = 'filter-payer-btn min-h-[40px] px-2 rounded-xl text-xs font-bold transition truncate bg-ink text-white';
        }
      } else {
        btn.className = 'filter-payer-btn min-h-[40px] px-2 rounded-xl text-xs font-bold transition truncate bg-[#FAF6F0] text-mutedInk hover:text-ink';
      }
    });
  }

  function getFilteredExpenses() {
    const { filterPayer, filterMonth, filterSearch } = stateStore.ui;
    const query = filterSearch.trim().toLowerCase();

    return sortExpensesNewestFirst(stateStore.data.expenses).filter((exp) => {
      if (filterPayer !== 'all' && exp.payer !== filterPayer) return false;
      if (filterMonth !== 'all' && !exp.date.startsWith(filterMonth)) return false;
      if (query && !exp.title.toLowerCase().includes(query)) return false;
      return true;
    });
  }

  function renderHistory() {
    renderMonthFilterOptions();
    renderFilterPayerChips();

    const { members, expenses } = stateStore.data;
    const filtered = getFilteredExpenses();
    const filteredTotal = filtered.reduce((acc, e) => acc + (e.isSettlement ? 0 : e.amount), 0);

    if (expenses.length === 0) {
      dom.historySummaryMeta.textContent = '0件';
      dom.historyList.innerHTML = `
        <div class="card-warm rounded-3xl p-8 text-center space-y-2">
          <div class="w-12 h-12 mx-auto rounded-2xl bg-[#FAF6F0] border border-warmBorder flex items-center justify-center text-coral">
            <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="16" y1="13" x2="8" y2="13"/>
              <line x1="16" y1="17" x2="8" y2="17"/>
            </svg>
          </div>
          <p class="text-sm font-bold text-ink">まだ支払い履歴がありません</p>
          <p class="text-xs text-mutedInk leading-relaxed">上のフォームからカフェ代やスーパーの買い物を登録してみましょう。</p>
        </div>
      `;
      return;
    }

    dom.historySummaryMeta.textContent = `${filtered.length}件 / ${formatYen(filteredTotal)}`;

    if (filtered.length === 0) {
      dom.historyList.innerHTML = `
        <div class="card-warm rounded-3xl p-6 text-center space-y-2">
          <p class="text-sm font-bold text-ink">条件に一致する履歴がありません</p>
          <p class="text-xs text-mutedInk">絞り込み条件や検索キーワードを変更してください。</p>
          <button
            type="button"
            data-action="clear-filters"
            class="mt-1 min-h-[40px] px-4 rounded-full bg-[#FAF6F0] border border-warmBorder text-xs font-bold text-ink hover:bg-[#EFE6DB] transition"
          >
            フィルターをリセット
          </button>
        </div>
      `;
      return;
    }

    const cardsHtml = filtered.map((exp) => {
      const breakdown = getExpenseBreakdown(exp);
      const payerName = members[exp.payer];
      const partnerKey = exp.payer === 'A' ? 'B' : 'A';
      const partnerName = members[partnerKey];
      const isPayerA = exp.payer === 'A';

      const payerBadgeClass = isPayerA
        ? 'bg-coral-soft text-coral-deep border-coral/25'
        : 'bg-sage-soft text-sage-deep border-sage/25';

      const settleSummary = exp.isSettlement
        ? `<span class="font-semibold text-sage-deep">精算記録（${escapeHtml(payerName)} → ${escapeHtml(partnerName)}）</span>`
        : breakdown.owedToPayer === 0
          ? `<span class="text-mutedInk">おごり（精算額 ¥0）</span>`
          : `<span class="font-semibold text-ink">${escapeHtml(partnerName)}の負担 ${formatYen(breakdown.owedToPayer)}</span>`;

      const settlementTag = exp.isSettlement
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FEF4E4] text-[#9A5B13] border border-[#F5D6A7]">精算</span>`
        : '';

      const isCurrentlyEditing = stateStore.ui.editingId === exp.id;
      const editingRing = isCurrentlyEditing ? 'ring-2 ring-coral' : '';

      return `
        <article class="card-warm rounded-3xl p-4 transition ${editingRing}" data-expense-id="${escapeHtml(exp.id)}">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap mb-1">
                <span class="text-[11px] font-semibold text-mutedInk tabular-nums">${escapeHtml(exp.date)}</span>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${payerBadgeClass} max-w-[120px] truncate">${escapeHtml(payerName)}払</span>
                ${settlementTag}
              </div>
              <h3 class="text-sm font-bold text-ink break-words">${escapeHtml(exp.title)}</h3>
            </div>
            <div class="text-right shrink-0">
              <p class="text-lg font-extrabold text-ink tabular-nums leading-tight">${formatYen(exp.amount)}</p>
              <p class="text-[11px] font-semibold text-mutedInk tabular-nums mt-0.5">${breakdown.shareA}:${breakdown.shareB}</p>
            </div>
          </div>

          <div class="mt-3 pt-2.5 border-t border-warmBorder/80 flex items-center justify-between gap-2">
            <div class="text-xs tabular-nums min-w-0 truncate">
              ${settleSummary}
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-action="edit"
                data-id="${escapeHtml(exp.id)}"
                class="min-h-[36px] px-3 rounded-xl bg-[#FAF6F0] border border-warmBorder text-xs font-bold text-ink hover:bg-[#EFE6DB] active:scale-95 transition"
              >
                編集
              </button>
              <button
                type="button"
                data-action="delete"
                data-id="${escapeHtml(exp.id)}"
                class="min-h-[36px] px-3 rounded-xl bg-red-50 border border-red-200/80 text-xs font-bold text-red-600 hover:bg-red-100 active:scale-95 transition"
              >
                削除
              </button>
            </div>
          </div>
        </article>
      `;
    });

    dom.historyList.innerHTML = cardsHtml.join('');
  }

  function renderAll() {
    renderMemberLabels();
    renderSummary();
    renderPayerButtons();
    renderRatioControls();
    renderFormMode();
    renderHistory();
  }

  // ---------- Form & Ratio Actions ----------

  function resetExpenseForm({ keepDate = true } = {}) {
    stateStore.ui.editingId = null;
    if (!keepDate || !dom.expenseDate.value) {
      dom.expenseDate.value = getTodayLocalString();
    }
    dom.expenseAmount.value = '';
    dom.expenseTitle.value = '';
    stateStore.ui.payer = 'A';
    stateStore.ui.activePreset = 50;
    stateStore.ui.shareA = 50;

    renderFormMode();
    renderPayerButtons();
    renderRatioControls();
  }

  function startEditingExpense(id) {
    const target = stateStore.data.expenses.find((e) => e.id === id);
    if (!target) return;

    stateStore.ui.editingId = target.id;
    dom.expenseDate.value = target.date;
    dom.expenseAmount.value = String(target.amount);
    dom.expenseTitle.value = target.title;
    stateStore.ui.payer = target.payer;
    stateStore.ui.shareA = target.shareA;
    stateStore.ui.activePreset = detectMatchingPreset(target.payer, target.shareA);

    renderFormMode();
    renderPayerButtons();
    renderRatioControls();
    renderHistory();

    dom.expenseFormCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => dom.expenseAmount.focus(), 250);
  }

  function handleExpenseSubmit(event) {
    event.preventDefault();

    const date = dom.expenseDate.value;
    const title = dom.expenseTitle.value.trim();
    const amount = Math.round(Number(dom.expenseAmount.value));

    if (!isValidDateString(date)) {
      showToast('正しい日付を入力してください。', 'error');
      dom.expenseDate.focus();
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('金額は1円以上の整数で入力してください。', 'error');
      dom.expenseAmount.focus();
      return;
    }
    if (!title) {
      showToast('項目名を入力してください。', 'error');
      dom.expenseTitle.focus();
      return;
    }

    const shareA = clampShare(stateStore.ui.shareA, 50);
    const payer = stateStore.ui.payer;

    if (stateStore.ui.editingId) {
      const idx = stateStore.data.expenses.findIndex((e) => e.id === stateStore.ui.editingId);
      if (idx !== -1) {
        const prev = stateStore.data.expenses[idx];
        stateStore.data.expenses[idx] = {
          ...prev,
          date,
          title: title.slice(0, 60),
          amount,
          payer,
          shareA
        };
        saveStateToStorage();
        resetExpenseForm({ keepDate: false });
        renderAll();
        showToast('支払いを更新しました。', 'success');
        return;
      }
    }

    stateStore.data.expenses.push({
      id: generateId(),
      date,
      title: title.slice(0, 60),
      amount,
      payer,
      shareA,
      isSettlement: false,
      createdAt: Date.now()
    });

    saveStateToStorage();
    resetExpenseForm({ keepDate: true });
    renderAll();
    showToast('支払いを登録しました。', 'success');
  }

  function handleRecordSettlement() {
    const { members, expenses } = stateStore.data;
    const summary = calculateSummary(expenses);
    if (summary.totalNetA === 0) return;

    const debtor = summary.totalNetA > 0 ? 'B' : 'A';
    const creditor = summary.totalNetA > 0 ? 'A' : 'B';
    const amount = Math.abs(summary.totalNetA);

    openConfirmDialog({
      title: '精算済みを記録',
      message: `${members[debtor]} から ${members[creditor]} への ${formatYen(amount)} の精算を記録しますか？（精算残高が ¥0 になります）`,
      okLabel: '精算を記録する',
      isDanger: false,
      onConfirm: () => {
        stateStore.data.expenses.push({
          id: generateId(),
          date: getTodayLocalString(),
          title: '精算',
          amount,
          payer: debtor,
          shareA: debtor === 'B' ? 100 : 0,
          isSettlement: true,
          createdAt: Date.now()
        });
        saveStateToStorage();
        renderAll();
        showToast('精算完了を記録しました。', 'success');
      }
    });
  }

  function handleDeleteExpense(id) {
    const target = stateStore.data.expenses.find((e) => e.id === id);
    if (!target) return;

    openConfirmDialog({
      title: '履歴を削除',
      message: `「${target.title}（${formatYen(target.amount)}）」を削除しますか？`,
      okLabel: '削除する',
      isDanger: true,
      onConfirm: () => {
        stateStore.data.expenses = stateStore.data.expenses.filter((e) => e.id !== id);
        if (stateStore.ui.editingId === id) {
          resetExpenseForm({ keepDate: false });
        }
        saveStateToStorage();
        renderAll();
        showToast('履歴を削除しました。');
      }
    });
  }

  // ---------- Modals (Members & Share) ----------

  function openMembersModal() {
    dom.memberNameA.value = stateStore.data.members.A;
    dom.memberNameB.value = stateStore.data.members.B;
    dom.membersModal.classList.remove('hidden');
    setTimeout(() => dom.memberNameA.focus(), 100);
  }

  function closeMembersModal() {
    dom.membersModal.classList.add('hidden');
  }

  function handleMembersSubmit(event) {
    event.preventDefault();
    const nameA = dom.memberNameA.value.trim().slice(0, 20) || DEFAULT_MEMBERS.A;
    const nameB = dom.memberNameB.value.trim().slice(0, 20) || DEFAULT_MEMBERS.B;

    stateStore.data.members = { A: nameA, B: nameB };
    saveStateToStorage();
    closeMembersModal();
    renderAll();
    showToast('メンバー名を更新しました。', 'success');
  }

  function switchShareTab(tab) {
    stateStore.ui.shareTab = tab;
    const isExport = tab === 'export';

    dom.shareTabExport.className = isExport
      ? 'min-h-[42px] rounded-xl text-xs font-bold transition bg-white text-ink shadow-sm'
      : 'min-h-[42px] rounded-xl text-xs font-bold transition text-mutedInk hover:text-ink';
    dom.shareTabImport.className = !isExport
      ? 'min-h-[42px] rounded-xl text-xs font-bold transition bg-white text-ink shadow-sm'
      : 'min-h-[42px] rounded-xl text-xs font-bold transition text-mutedInk hover:text-ink';

    dom.shareExportPanel.classList.toggle('hidden', !isExport);
    dom.shareImportPanel.classList.toggle('hidden', isExport);

    if (isExport) {
      dom.exportPreviewTextarea.value = buildLineSummaryText();
    }
  }

  function openShareModal(initialTab = 'export') {
    dom.fileProtocolNotice.classList.toggle('hidden', window.location.protocol !== 'file:');
    dom.importErrorMsg.classList.add('hidden');
    dom.importErrorMsg.textContent = '';
    switchShareTab(initialTab);
    dom.shareModal.classList.remove('hidden');
  }

  function closeShareModal() {
    dom.shareModal.classList.add('hidden');
  }

  function applyImportedState(incomingState, mode) {
    if (mode === 'merge') {
      const { nextState, addedCount } = mergeImportedData(stateStore.data, incomingState);
      stateStore.data = nextState;
      saveStateToStorage();
      renderAll();
      showToast(addedCount > 0 ? `${addedCount}件の履歴を追加しました。` : '新しい履歴はありませんでした。', 'success');
      return;
    }

    stateStore.data = incomingState;
    resetExpenseForm({ keepDate: false });
    saveStateToStorage();
    renderAll();
    showToast(`${incomingState.expenses.length}件のデータを読み込みました。`, 'success');
  }

  function handleImportAction(mode) {
    dom.importErrorMsg.classList.add('hidden');
    const { state: parsedState, error } = parseImportInput(dom.importTextarea.value);
    if (error || !parsedState) {
      dom.importErrorMsg.textContent = error || '読み込みに失敗しました。';
      dom.importErrorMsg.classList.remove('hidden');
      return;
    }

    if (mode === 'merge') {
      applyImportedState(parsedState, 'merge');
      dom.importTextarea.value = '';
      closeShareModal();
      return;
    }

    openConfirmDialog({
      title: 'データを上書き読み込み',
      message: `現在のデータを置き換えて、読み込んだデータ（${parsedState.members.A} & ${parsedState.members.B} / ${parsedState.expenses.length}件）を反映しますか？`,
      okLabel: '上書きする',
      isDanger: true,
      onConfirm: () => {
        applyImportedState(parsedState, 'overwrite');
        dom.importTextarea.value = '';
        closeShareModal();
      }
    });
  }

  function checkInitialUrlData() {
    const source = window.location.hash || window.location.search;
    if (!source) return;
    const match = source.match(/[#?]data=([A-Za-z0-9_-]+)/);
    if (!match || !match[1]) return;

    try {
      const decoded = decodeSharePayload(match[1]);
      const { state: parsedState, error } = validateAndNormalizeState(decoded);
      if (error || !parsedState) return;

      stateStore.ui.pendingUrlState = parsedState;
      dom.urlImportMeta.textContent = `${parsedState.members.A} & ${parsedState.members.B} の履歴 ${parsedState.expenses.length}件`;
      dom.urlImportBanner.classList.remove('hidden');
    } catch (_err) {
      // Ignore malformed URL payloads gracefully
    }
  }

  function clearUrlDataParam() {
    stateStore.ui.pendingUrlState = null;
    dom.urlImportBanner.classList.add('hidden');
    try {
      const cleanUrl = window.location.href.split('#')[0].split('?')[0];
      window.history.replaceState(null, '', cleanUrl);
    } catch (_err) {
      // Ignore if history API restricts file:// replacement
    }
  }

  // ---------- Event Bindings ----------

  function bindEvents() {
    // Form Date & Amount live preview
    dom.expenseAmount.addEventListener('input', renderLiveBreakdownPreview);

    // Title suggestion chips
    document.querySelectorAll('.title-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        dom.expenseTitle.value = chip.dataset.titleChip || '';
        dom.expenseTitle.focus();
      });
    });

    // Payer toggle
    [dom.payerBtnA, dom.payerBtnB].forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextPayer = btn.dataset.payer === 'B' ? 'B' : 'A';
        stateStore.ui.payer = nextPayer;
        if (stateStore.ui.activePreset !== null) {
          stateStore.ui.shareA = nextPayer === 'A'
            ? stateStore.ui.activePreset
            : 100 - stateStore.ui.activePreset;
        }
        renderPayerButtons();
        renderRatioControls();
      });
    });

    // Preset ratio buttons
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = Number(btn.dataset.preset);
        stateStore.ui.activePreset = preset;
        stateStore.ui.shareA = stateStore.ui.payer === 'A' ? preset : 100 - preset;
        renderRatioControls();
      });
    });

    // Free inputs & slider
    dom.shareInputA.addEventListener('input', () => {
      if (dom.shareInputA.value === '') return;
      const valA = clampShare(dom.shareInputA.value, 50);
      stateStore.ui.shareA = valA;
      stateStore.ui.activePreset = detectMatchingPreset(stateStore.ui.payer, valA);
      renderRatioControls();
    });

    dom.shareInputA.addEventListener('blur', () => {
      dom.shareInputA.value = String(stateStore.ui.shareA);
    });

    dom.shareInputB.addEventListener('input', () => {
      if (dom.shareInputB.value === '') return;
      const valB = clampShare(dom.shareInputB.value, 50);
      const valA = 100 - valB;
      stateStore.ui.shareA = valA;
      stateStore.ui.activePreset = detectMatchingPreset(stateStore.ui.payer, valA);
      renderRatioControls();
    });

    dom.shareInputB.addEventListener('blur', () => {
      dom.shareInputB.value = String(100 - stateStore.ui.shareA);
    });

    dom.ratioSlider.addEventListener('input', () => {
      const valA = clampShare(dom.ratioSlider.value, 50);
      stateStore.ui.shareA = valA;
      stateStore.ui.activePreset = detectMatchingPreset(stateStore.ui.payer, valA);
      renderRatioControls();
    });

    dom.swapRatioBtn.addEventListener('click', () => {
      const nextA = 100 - stateStore.ui.shareA;
      stateStore.ui.shareA = nextA;
      stateStore.ui.activePreset = detectMatchingPreset(stateStore.ui.payer, nextA);
      renderRatioControls();
    });

    // Form submit & cancel edit
    dom.expenseForm.addEventListener('submit', handleExpenseSubmit);
    dom.cancelEditBtn.addEventListener('click', () => {
      resetExpenseForm({ keepDate: false });
      renderHistory();
    });

    // Settlement record button
    dom.recordSettlementBtn.addEventListener('click', handleRecordSettlement);

    // History filters
    document.querySelectorAll('.filter-payer-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        stateStore.ui.filterPayer = btn.dataset.filterPayer || 'all';
        renderHistory();
      });
    });

    dom.filterMonth.addEventListener('change', () => {
      stateStore.ui.filterMonth = dom.filterMonth.value || 'all';
      renderHistory();
    });

    dom.filterSearch.addEventListener('input', () => {
      stateStore.ui.filterSearch = dom.filterSearch.value;
      dom.clearSearchBtn.classList.toggle('hidden', !dom.filterSearch.value);
      renderHistory();
    });

    dom.clearSearchBtn.addEventListener('click', () => {
      dom.filterSearch.value = '';
      stateStore.ui.filterSearch = '';
      dom.clearSearchBtn.classList.add('hidden');
      renderHistory();
    });

    // History card event delegation
    dom.historyList.addEventListener('click', (event) => {
      const target = event.target.closest('button[data-action]');
      if (!target) return;

      const action = target.dataset.action;
      const id = target.dataset.id;

      if (action === 'edit' && id) {
        startEditingExpense(id);
      } else if (action === 'delete' && id) {
        handleDeleteExpense(id);
      } else if (action === 'clear-filters') {
        stateStore.ui.filterPayer = 'all';
        stateStore.ui.filterMonth = 'all';
        stateStore.ui.filterSearch = '';
        dom.filterSearch.value = '';
        dom.clearSearchBtn.classList.add('hidden');
        renderHistory();
      }
    });

    // Floating quick-add button visibility
    window.addEventListener('scroll', () => {
      const rect = dom.expenseFormCard.getBoundingClientRect();
      const passedForm = rect.bottom < 80;
      dom.floatingAddBtn.classList.toggle('hidden', !passedForm);
    }, { passive: true });

    dom.floatingAddBtn.addEventListener('click', () => {
      dom.expenseFormCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setTimeout(() => dom.expenseAmount.focus(), 250);
    });

    // Member Settings Modal
    dom.openMembersBtn.addEventListener('click', openMembersModal);
    dom.closeMembersBtn.addEventListener('click', closeMembersModal);
    dom.cancelMembersBtn.addEventListener('click', closeMembersModal);
    dom.membersModal.addEventListener('click', (e) => {
      if (e.target === dom.membersModal) closeMembersModal();
    });
    dom.membersForm.addEventListener('submit', handleMembersSubmit);

    // Share Modal
    dom.openShareBtn.addEventListener('click', () => openShareModal('export'));
    dom.closeShareBtn.addEventListener('click', closeShareModal);
    dom.shareModal.addEventListener('click', (e) => {
      if (e.target === dom.shareModal) closeShareModal();
    });
    dom.shareTabExport.addEventListener('click', () => switchShareTab('export'));
    dom.shareTabImport.addEventListener('click', () => switchShareTab('import'));

    dom.copyLineSummaryBtn.addEventListener('click', async () => {
      const text = buildLineSummaryText();
      dom.exportPreviewTextarea.value = text;
      const ok = await copyText(text);
      showToast(ok ? 'LINE用サマリーをコピーしました！' : 'コピーに失敗しました。下の欄から手動コピーしてください。', ok ? 'success' : 'error');
    });

    dom.copyShareUrlBtn.addEventListener('click', async () => {
      const url = buildShareUrl();
      dom.exportPreviewTextarea.value = url;
      const ok = await copyText(url);
      if (window.location.protocol === 'file:') {
        showToast(ok ? 'URLをコピーしました（ローカル環境のためLINE用サマリーかJSON推奨）' : 'コピーに失敗しました。', ok ? 'info' : 'error');
      } else {
        showToast(ok ? '共有URLをコピーしました！' : 'コピーに失敗しました。', ok ? 'success' : 'error');
      }
    });

    dom.copyJsonBtn.addEventListener('click', async () => {
      const json = JSON.stringify(stateStore.data, null, 2);
      dom.exportPreviewTextarea.value = json;
      const ok = await copyText(json);
      showToast(ok ? '同期データ(JSON)をコピーしました！' : 'コピーに失敗しました。', ok ? 'success' : 'error');
    });

    dom.importMergeBtn.addEventListener('click', () => handleImportAction('merge'));
    dom.importOverwriteBtn.addEventListener('click', () => handleImportAction('overwrite'));

    dom.resetAllDataBtn.addEventListener('click', () => {
      openConfirmDialog({
        title: 'すべてのデータをリセット',
        message: '登録した支払い履歴とメンバー名が初期状態に戻ります。よろしいですか？',
        okLabel: 'リセットする',
        isDanger: true,
        onConfirm: () => {
          stateStore.data = createDefaultState();
          resetExpenseForm({ keepDate: false });
          saveStateToStorage();
          renderAll();
          closeShareModal();
          showToast('すべてのデータをリセットしました。');
        }
      });
    });

    // URL Import Banner Actions
    dom.dismissUrlImportBtn.addEventListener('click', clearUrlDataParam);
    dom.urlMergeBtn.addEventListener('click', () => {
      if (!stateStore.ui.pendingUrlState) return;
      applyImportedState(stateStore.ui.pendingUrlState, 'merge');
      clearUrlDataParam();
    });
    dom.urlOverwriteBtn.addEventListener('click', () => {
      const pending = stateStore.ui.pendingUrlState;
      if (!pending) return;
      openConfirmDialog({
        title: '共有リンクのデータで上書き',
        message: `現在のデータを置き換えて、${pending.members.A} & ${pending.members.B} の履歴（${pending.expenses.length}件）を読み込みますか？`,
        okLabel: '上書き読み込み',
        isDanger: true,
        onConfirm: () => {
          applyImportedState(pending, 'overwrite');
          clearUrlDataParam();
        }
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
      } else if (!dom.shareModal.classList.contains('hidden')) {
        closeShareModal();
      }
    });
  }

  function init() {
    stateStore.data = loadStateFromStorage();
    dom.expenseDate.value = getTodayLocalString();
    bindEvents();
    renderAll();
    checkInitialUrlData();
  }

  document.addEventListener('DOMContentLoaded', init);
}

// Export pure helpers for unit testing in Node.js (ignored in browser)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getExpenseBreakdown,
    calculateSummary,
    encodeSharePayload,
    decodeSharePayload,
    parseImportInput,
    mergeImportedData,
    validateAndNormalizeState,
    sortExpensesNewestFirst
  };
}
