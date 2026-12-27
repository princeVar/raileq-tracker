import {
  DEFAULT_CHANNELS,
  DEFAULT_DOMAINS,
  buildSampleData,
  createEmptyState,
  hashPin,
  loadState,
  saveState,
  uid
} from './storage.js';
import { parseWhatsAppEQ } from './parser.js';
import { parsePnrPageText } from './pnr-parser.js';
import { buildCsvString, buildEQWorkbookBytes } from './xlsx-export.js';

const APP_VERSION = { versionCode: 7, versionName: '2.4.1' };
const VERSION_CHECK_URL = 'https://princevar.github.io/raileq-tracker/version.json';
const INDIANRAIL_PNR_URL = 'https://www.indianrail.gov.in/enquiry/PNR/PnrEnquiry.html';

function isResolvedStatus(status) {
  return status === 'done' || status === 'partial' || status === 'not_done';
}

function findDuplicatePnr(rawPnr, excludeEqId = '') {
  const digits = String(rawPnr || '').replace(/\D/g, '');
  if (digits.length !== 10) return null;
  return (
    state.eqs.find(
      (e) => e.id !== excludeEqId && String(e.pnr || '').replace(/\D/g, '') === digits
    ) || null
  );
}

const STATUS_META = {
  recommended: { label: 'Pending', cls: 'status-recommended' },
  done: { label: 'Done ✓', cls: 'status-done' },
  partial: { label: 'Partial ½', cls: 'status-partial' },
  not_done: { label: 'Not Done', cls: 'status-not_done' },
  cancelled: { label: 'Cancelled', cls: 'status-cancelled' }
};

let state = createEmptyState();
let activeTab = 'home';
let homeMode = 'pending'; // 'pending' | 'all_dates'
let ledgerFilterStatus = 'all';
let ledgerFilterPeriod = 'all';
let ledgerExactDate = '';
let ledgerQuery = '';
let peopleDomainFilter = 'all';
let peopleQuery = '';
let peopleSort = 'done_desc';
let inlineSelectedDomains = new Set();
let personSelectedDomains = new Set();
let expandedEqIds = new Set();
let currentPinBuffer = '';
let toastTimer = null;

// Native PNR Checker & Self-Updater state
let activePnrCheckResolver = null;
let activePnrLastResult = null;
let activeCheckingEqId = null;
let pendingUpdateInfo = null;
let contactAutoMatchedFromPaste = false;

const $ = (id) => document.getElementById(id);

function isNativeAndroid() {
  return Boolean(window.RailEQNative && typeof window.RailEQNative.checkPnr === 'function');
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function offsetIso(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toLocalIsoDate(isoOrDate) {
  if (!isoOrDate) return '';
  const s = String(isoOrDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDateShort(iso) {
  if (!iso) return '—';
  const parts = iso.slice(0, 10).split('-');
  if (parts.length !== 3) return iso;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
}

function formatDateGroupHeader(iso) {
  if (!iso || iso === 'undated') {
    return { title: 'No Journey Date', badge: '', badgeCls: '' };
  }
  const today = todayIso();
  const tomorrow = offsetIso(1);
  const yesterday = offsetIso(-1);
  const parts = iso.slice(0, 10).split('-');
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  const full = d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

  if (iso === today) return { title: `Today · ${d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })}`, badge: 'Today', badgeCls: 'today' };
  if (iso === tomorrow) return { title: `Tomorrow · ${d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })}`, badge: 'Upcoming', badgeCls: '' };
  if (iso === yesterday) return { title: `Yesterday · ${d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })}`, badge: 'Charted', badgeCls: 'overdue' };
  if (iso < today) return { title: full, badge: 'Past', badgeCls: 'overdue' };
  return { title: full, badge: 'Upcoming', badgeCls: '' };
}

function getInitials(name) {
  const cleaned = (name || '?')
    .replace(/\b(dr|mr|mrs|ms|shri|smt|prof|col|brig|capt|justice|adv)\.?\s+/gi, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function allDomains() {
  return [...new Set([...DEFAULT_DOMAINS, ...(state.settings.customDomains || [])])];
}

function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

async function persist() {
  await saveState(state);
}

function getContactById(id) {
  return state.contacts.find((c) => c.id === id) || null;
}

function getContactStats(contactId) {
  const eqs = state.eqs.filter((e) => e.contactId === contactId);
  const recommended = eqs.length;
  const done = eqs.filter((e) => e.status === 'done').length;
  const partial = eqs.filter((e) => e.status === 'partial').length;
  const pending = eqs.filter((e) => e.status === 'recommended').length;
  const notDone = eqs.filter((e) => e.status === 'not_done').length;
  const effectiveDone = done + partial;
  const resolved = done + partial + notDone;
  const rate = resolved ? Math.round((effectiveDone / resolved) * 100) : null;
  const lastDate = eqs
    .map((e) => e.journeyDate || (e.createdAt || '').slice(0, 10))
    .filter(Boolean)
    .sort()
    .pop() || '';
  const favorsTaken = state.favorsTaken.filter((f) => f.contactId === contactId);
  return {
    eqs,
    recommended,
    done,
    partial,
    effectiveDone,
    pending,
    notDone,
    rate,
    lastDate,
    favorsTaken,
    netGoodwill: effectiveDone - favorsTaken.length
  };
}

function openModal(id) {
  $(id).classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  $(id).classList.remove('open');
  if (!document.querySelector('.modal-backdrop.open')) document.body.style.overflow = '';
}

function applyTheme() {
  const theme = state.settings.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#07121c' : '#0F2537');
  const toggleBtn = $('themeToggleBtn');
  if (toggleBtn) {
    toggleBtn.innerHTML =
      theme === 'dark'
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
  }
}

function applyHeader() {
  const name = (state.settings.officerName || '').trim();
  const div = (state.settings.division || '').trim();
  $('headerTitle').textContent = name ? `${name} · RailEQ` : 'RailEQ';
  $('headerSubtitle').textContent = div || (isNativeAndroid() ? 'Android App · Offline EQ Ledger' : 'Daily EQ Register');
  $('lockNowBtn').style.display = state.settings.pinHash ? 'grid' : 'none';
}

function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  $(`tab-${tabName}`)?.classList.add('active');
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  window.scrollTo({ top: 0, behavior: 'instant' });
  renderAll();
}

function openExternal(url) {
  if (isNativeAndroid() && typeof window.RailEQNative.openExternal === 'function') {
    window.RailEQNative.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

/* ==================== PNR STATUS CHECKER (NATIVE APK + PWA FALLBACK) ==================== */

async function applyParsedPnrToEq(eqId, parsed) {
  const eq = state.eqs.find((e) => e.id === eqId);
  if (!eq || !parsed || !parsed.recognized) return { updated: false, eq };

  eq.lastCheckedAt = new Date().toISOString();
  eq.liveStatus = parsed.summary || '';

  if (parsed.invalid) {
    await persist();
    return { updated: true, statusChanged: false, summary: parsed.summary, eq };
  }

  let statusChanged = false;
  if (parsed.suggestedStatus && parsed.suggestedStatus !== eq.status) {
    eq.status = parsed.suggestedStatus;
    if (isResolvedStatus(eq.status)) {
      eq.notified = false;
      eq.notifiedAt = '';
    }
    eq.updatedAt = new Date().toISOString();
    statusChanged = true;
  }

  // Append berth info cleanly into notes if confirmed and not already present
  if (parsed.berths && parsed.berths.length) {
    const berthNote = `Berths: ${parsed.berths.join(', ')}`;
    if (!(eq.notes || '').includes(berthNote)) {
      eq.notes = eq.notes ? `${eq.notes} | ${berthNote}` : berthNote;
    }
  }

  await persist();
  return { updated: true, statusChanged, summary: parsed.summary, eq };
}

function triggerNativePnrCheck(pnr, eqId, autoCloseOnCapture = true) {
  return new Promise((resolve) => {
    activeCheckingEqId = eqId;
    activePnrLastResult = null;
    activePnrCheckResolver = resolve;
    renderAll();
    try {
      window.RailEQNative.checkPnr(pnr, eqId, autoCloseOnCapture ? 'auto' : 'manual');
    } catch (err) {
      activeCheckingEqId = null;
      activePnrCheckResolver = null;
      resolve({ ok: false, reason: String(err) });
    }
  });
}

// Native Android callback invoked by PnrCheckerDialog.kt (phase = 'captured' | 'closed')
window.onNativePnrResult = async (payloadJson) => {
  let payload = payloadJson;
  if (typeof payloadJson === 'string') {
    try {
      payload = JSON.parse(payloadJson);
    } catch {
      payload = { ok: false, phase: 'closed', reason: 'parse_error' };
    }
  }

  const phase = payload?.phase || (payload?.ok ? 'captured' : 'closed');

  if (phase === 'captured' && payload.ok && payload.eqId) {
    const domCurrent = Array.isArray(payload.currentStatuses) ? payload.currentStatuses : [];
    const parsed = parsePnrPageText(payload.pageText || '', payload.pnr || '', domCurrent);
    if (parsed.recognized) {
      const outcome = await applyParsedPnrToEq(payload.eqId, parsed);
      activePnrLastResult = { ok: true, parsed, outcome };
      renderAll();
      const statusLabel = STATUS_META[outcome.eq?.status]?.label || 'Checked';
      const bannerText = `✓ ${statusLabel} · ${parsed.summary}`;
      if (isNativeAndroid() && typeof window.RailEQNative.updatePnrDialogStatus === 'function') {
        window.RailEQNative.updatePnrDialogStatus(bannerText);
      }
      showToast(`PNR ${payload.pnr}: ${parsed.summary}`, 3200);
      return;
    }
    // Premature skeleton page with 0 passenger statuses -> tell Kotlin dialog to keep polling
    if (isNativeAndroid() && typeof window.RailEQNative.resumePnrPolling === 'function') {
      window.RailEQNative.resumePnrPolling();
    }
    return;
  }

  if (phase === 'closed') {
    const resolver = activePnrCheckResolver;
    const capturedResult = activePnrLastResult;
    activePnrCheckResolver = null;
    activePnrLastResult = null;
    activeCheckingEqId = null;
    renderAll();

    if (resolver) {
      if (capturedResult && payload?.reason !== 'closed_by_user') {
        resolver(capturedResult);
      } else if (capturedResult && payload?.reason === 'closed_by_user') {
        resolver({ ...capturedResult, stopBatch: true });
      } else {
        resolver({ ok: false, reason: payload?.reason || 'closed_by_user' });
      }
    }
  }
};

// Native Android Share-from-WhatsApp callback
window.onNativeSharedText = (sharedText) => {
  if (!sharedText || !String(sharedText).trim()) return;
  openEQModal();
  $('waRawInput').value = String(sharedText).trim();
  runSmartParse(String(sharedText).trim());
  showToast('Imported shared WhatsApp message');
};

// Native Android Back button support
window.onNativeBackPressed = () => {
  const openModals = [...document.querySelectorAll('.modal-backdrop.open')];
  if (openModals.length) {
    closeModal(openModals[openModals.length - 1].id);
    return true;
  }
  if (activeTab !== 'home') {
    switchTab('home');
    return true;
  }
  return false;
};

// Re-lock PIN when returning to RailEQ after switching away to another app
window.onNativeAppResumed = () => {
  if (state.settings.pinHash && !$('pinOverlay').classList.contains('open')) {
    showPinLock();
  }
};

async function checkSingleEQStatus(eqId) {
  const eq = state.eqs.find((e) => e.id === eqId);
  if (!eq) return;
  const pnr = (eq.pnr || '').replace(/\D/g, '');
  if (pnr.length !== 10) {
    showToast('Add a valid 10-digit PNR first (tap Edit)');
    return;
  }

  if (isNativeAndroid()) {
    const res = await triggerNativePnrCheck(pnr, eq.id, false);
    if (res.ok && res.parsed) {
      showToast(`PNR ${pnr}: ${res.parsed.summary}`, 3500);
    }
    return;
  }

  // Web/PWA fallback: copy PNR + open official Indian Railways PNR Enquiry
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(pnr);
  } catch {
    // Ignore clipboard failure
  }
  showToast(`PNR ${pnr} copied — paste on IndianRail & enter CAPTCHA`, 3500);
  openExternal(INDIANRAIL_PNR_URL);
}

/* ==================== APP SELF-UPDATER (GITHUB RELEASES) ==================== */

function getInstalledVersion() {
  if (isNativeAndroid() && typeof window.RailEQNative.getAppVersion === 'function') {
    try {
      const info = JSON.parse(window.RailEQNative.getAppVersion());
      if (info && info.versionCode) return info;
    } catch {
      // Fallback below
    }
  }
  return APP_VERSION;
}

async function checkForAppUpdates() {
  const statusEl = $('updateStatusText');
  const installBtn = $('installUpdateBtn');
  const checkBtn = $('checkUpdatesBtn');
  const progWrap = $('updateProgressWrap');

  statusEl.classList.remove('hidden');
  statusEl.style.color = 'var(--text-secondary)';
  statusEl.textContent = 'Checking for updates…';
  installBtn.classList.add('hidden');
  $('openUpdateBrowserBtn').classList.add('hidden');
  progWrap.classList.add('hidden');
  checkBtn.disabled = true;

  try {
    const res = await fetch(`${VERSION_CHECK_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    const local = getInstalledVersion();

    if (Number(remote.versionCode) > Number(local.versionCode)) {
      pendingUpdateInfo = remote;
      statusEl.style.color = 'var(--done-text)';
      statusEl.textContent = `New version v${remote.versionName} available! ${remote.notes || ''}`.trim();
      installBtn.classList.remove('hidden');
      installBtn.textContent = `⬇ Update to v${remote.versionName}`;
    } else {
      pendingUpdateInfo = null;
      statusEl.style.color = 'var(--done-text)';
      statusEl.textContent = `✓ You are on the latest version (v${local.versionName}).`;
      if (!isNativeAndroid() && 'serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) reg.update().catch(() => {});
      }
    }
  } catch {
    statusEl.style.color = 'var(--notdone-text)';
    statusEl.textContent = 'Could not check for updates. Check your internet connection.';
  } finally {
    checkBtn.disabled = false;
  }
}

function startInstallUpdate() {
  if (!pendingUpdateInfo || !pendingUpdateInfo.apkUrl) return;
  const apkUrl = pendingUpdateInfo.apkUrl;
  const fallbackUrl = pendingUpdateInfo.fallbackApkUrl || '';
  const verName = pendingUpdateInfo.versionName || 'latest';

  if (isNativeAndroid()) {
    $('updateProgressWrap').classList.remove('hidden');
    $('updateProgressFill').style.width = '5%';
    $('updateStatusText').classList.remove('hidden');
    $('updateStatusText').style.color = 'var(--text-secondary)';
    $('updateStatusText').textContent = `Downloading RailEQ v${verName}…`;
    $('openUpdateBrowserBtn').classList.add('hidden');
    $('installUpdateBtn').disabled = true;
    $('checkUpdatesBtn').disabled = true;
    if (typeof window.RailEQNative.downloadAndInstallUpdateWithFallback === 'function') {
      window.RailEQNative.downloadAndInstallUpdateWithFallback(apkUrl, fallbackUrl, verName);
    } else if (typeof window.RailEQNative.downloadAndInstallUpdate === 'function') {
      window.RailEQNative.downloadAndInstallUpdate(apkUrl, verName);
    }
    return;
  }

  openExternal(apkUrl);
}

window.onNativeUpdateProgress = (payloadJson) => {
  let info = payloadJson;
  if (typeof payloadJson === 'string') {
    try { info = JSON.parse(payloadJson); } catch { return; }
  }
  const statusEl = $('updateStatusText');
  const progWrap = $('updateProgressWrap');
  const progFill = $('updateProgressFill');
  statusEl.classList.remove('hidden');
  progWrap.classList.remove('hidden');
  progFill.style.width = `${Math.max(4, Number(info.percent || 0))}%`;
  statusEl.textContent = info.message || '';
  statusEl.style.color = info.error ? 'var(--notdone-text)' : (info.done ? 'var(--done-text)' : 'var(--text-secondary)');

  if (info.done) {
    $('installUpdateBtn').disabled = false;
    $('checkUpdatesBtn').disabled = false;
    if (info.error) {
      progWrap.classList.add('hidden');
      $('openUpdateBrowserBtn').classList.remove('hidden');
    }
  }
};

/* ==================== WHATSAPP REPLY & NOTIFIED TRACKER ==================== */

async function markEqNotified(eqId, value = true) {
  const eq = state.eqs.find((e) => e.id === eqId);
  if (!eq) return;
  eq.notified = Boolean(value);
  eq.notifiedAt = value ? new Date().toISOString() : '';
  await persist();
  renderAll();
  showToast(value ? 'Marked as informed ✓' : 'Marked as not yet informed');
}

async function openWhatsAppStatus(eq) {
  const contact = getContactById(eq.contactId);
  const phone = (contact?.phone || '').replace(/\D/g, '');
  const pnrTxt = eq.pnr ? `PNR ${eq.pnr}` : 'your EQ request';
  const trainTxt = eq.trainNo ? ` (Train ${eq.trainNo}${eq.journeyDate ? ', ' + formatDateShort(eq.journeyDate) : ''})` : '';
  let statusLine = '';
  if (eq.status === 'done') {
    statusLine = `EQ for ${pnrTxt}${trainTxt} has been confirmed. Wish a pleasant journey.`;
  } else if (eq.status === 'partial') {
    statusLine = `EQ for ${pnrTxt}${trainTxt} has been partially confirmed. Please check current PNR status.`;
  } else if (eq.status === 'not_done') {
    statusLine = `Regret that EQ for ${pnrTxt}${trainTxt} could not be accommodated due to heavy rush/quota constraints.`;
  } else {
    statusLine = `EQ recommendation submitted for ${pnrTxt}${trainTxt}. Will update after charting.`;
  }

  if (isResolvedStatus(eq.status) && !eq.notified) {
    eq.notified = true;
    eq.notifiedAt = new Date().toISOString();
    await persist();
    renderAll();
  }

  if (phone.length >= 10) {
    const intl = phone.length === 10 ? `91${phone}` : phone;
    openExternal(`https://wa.me/${intl}?text=${encodeURIComponent(statusLine)}`);
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(statusLine).then(() => showToast('WhatsApp update copied & marked informed ✓'));
  } else {
    showToast(statusLine, 4000);
  }
}

/* ==================== DATEWISE GROUPING & CLEAN CARDS ==================== */

function renderCompactEQCard(eq) {
  const contact = getContactById(eq.contactId);
  const personName = contact ? contact.name : (eq.contactNameSnapshot || 'Unknown');
  const roleShort = contact ? [contact.designation, contact.org].filter(Boolean).join(', ') : '';
  const st = STATUS_META[eq.status] || STATUS_META.recommended;
  const today = todayIso();
  const isOverdue = eq.status === 'recommended' && eq.journeyDate && eq.journeyDate <= today;
  const isExpanded = expandedEqIds.has(eq.id);
  const isChecking = activeCheckingEqId === eq.id;
  const hasValidPnr = (eq.pnr || '').replace(/\D/g, '').length === 10;

  const subParts = [];
  if (eq.trainNo) subParts.push(`🚆 ${esc(eq.trainNo)}`);
  if (eq.travelClass) subParts.push(esc(eq.travelClass));
  if (eq.paxCount) subParts.push(`${Number(eq.paxCount)}p`);
  if (eq.pnr) subParts.push(`<span class="mono-inline">${esc(eq.pnr)}</span>`);
  if (eq.route) subParts.push(esc(eq.route));

  const liveHtml = eq.liveStatus
    ? `<div class="live-chip ${eq.status === 'done' ? 'cnf' : ''}">● ${esc(eq.liveStatus)}</div>`
    : '';

  const resolved = isResolvedStatus(eq.status);
  const notifiedBadgeHtml = resolved
    ? (eq.notified
        ? `<div class="informed-pill">✓ Informed</div>`
        : `<div class="unnotified-pill">💬 Not yet informed</div>`)
    : '';

  let actionBar = '';
  if (eq.status === 'recommended') {
    actionBar = `
      <div class="eq-row-bar">
        ${
          hasValidPnr
            ? `<button class="act-btn check" data-check-pnr="${esc(eq.id)}">${isChecking ? '⏳ Checking…' : '🔍 Check Status'}</button>`
            : ''
        }
        <button class="act-btn done" data-resolve-eq="${esc(eq.id)}" data-new-status="done">✓ Done</button>
        <button class="act-btn compact-icon" data-toggle-expand="${esc(eq.id)}" aria-label="More options">${isExpanded ? '▴' : '⋯'}</button>
      </div>
    `;
  } else if (resolved && !eq.notified) {
    actionBar = `
      <div class="eq-row-bar">
        <button class="act-btn wa" data-wa-eq="${esc(eq.id)}">💬 Notify on WA</button>
        <button class="act-btn done" data-mark-notified="${esc(eq.id)}" data-notified-val="1">✓ Informed</button>
        <button class="act-btn compact-icon" data-toggle-expand="${esc(eq.id)}" aria-label="More options">${isExpanded ? '▴' : '⋯'}</button>
      </div>
    `;
  }

  return `
    <article class="eq-row-card ${isOverdue ? 'overdue' : ''} ${isExpanded ? 'expanded' : ''} ${isChecking ? 'checking' : ''}" data-eq-card="${esc(eq.id)}">
      <div class="eq-row-main" data-toggle-expand="${esc(eq.id)}">
        <div class="eq-row-top">
          <div class="eq-row-name">${esc(personName)}</div>
          <span class="status-badge ${st.cls}">${st.label}</span>
        </div>
        <div class="eq-row-sub">${subParts.join('<span class="dot-sep">·</span>') || '<span class="muted">No ticket details</span>'}</div>
        ${liveHtml}
        ${notifiedBadgeHtml}
      </div>

      ${actionBar}

      <div class="eq-details">
        ${roleShort ? `<div class="detail-line"><strong>Contact:</strong> ${esc(roleShort)}${contact?.city ? ` (${esc(contact.city)})` : ''}</div>` : ''}
        ${eq.passengerName ? `<div class="detail-line"><strong>Passenger:</strong> ${esc(eq.passengerName)}</div>` : ''}
        ${eq.channel ? `<div class="detail-line"><strong>Channel:</strong> ${esc(eq.channel)}${eq.helpedBy ? ` · Via ${esc(eq.helpedBy)}` : ''}</div>` : ''}
        ${eq.journeyDate ? `<div class="detail-line"><strong>Journey Date:</strong> ${esc(formatDateShort(eq.journeyDate))}</div>` : ''}
        ${eq.notes ? `<div class="eq-notes">${esc(eq.notes)}</div>` : ''}
        <div class="detail-actions">
          ${
            eq.status === 'recommended'
              ? `
                <button class="act-btn partial" data-resolve-eq="${esc(eq.id)}" data-new-status="partial">½ Partial</button>
                <button class="act-btn notdone" data-resolve-eq="${esc(eq.id)}" data-new-status="not_done">✕ Not Done</button>
              `
              : `<button class="act-btn wa" data-wa-eq="${esc(eq.id)}">💬 WA Update</button>`
          }
          ${
            resolved && eq.notified
              ? `<button class="act-btn" data-mark-notified="${esc(eq.id)}" data-notified-val="0">↺ Mark Unnotified</button>`
              : ''
          }
          ${hasValidPnr && eq.status !== 'recommended' ? `<button class="act-btn check" data-check-pnr="${esc(eq.id)}">🔍 Re-check</button>` : ''}
          <button class="act-btn" data-edit-eq="${esc(eq.id)}">✎ Edit</button>
        </div>
      </div>
    </article>
  `;
}

function renderDatewiseGroups(eqList, { ascending = true } = {}) {
  const groups = new Map();
  for (const eq of eqList) {
    const key = eq.journeyDate ? eq.journeyDate.slice(0, 10) : 'undated';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(eq);
  }

  const keys = [...groups.keys()].sort((a, b) => {
    if (a === 'undated') return 1;
    if (b === 'undated') return -1;
    return ascending ? a.localeCompare(b) : b.localeCompare(a);
  });

  return keys
    .map((dateKey) => {
      const items = groups.get(dateKey);
      const hdr = formatDateGroupHeader(dateKey);
      const doneInGroup = items.filter((e) => e.status === 'done' || e.status === 'partial').length;
      const pendingInGroup = items.filter((e) => e.status === 'recommended').length;
      const tallyParts = [`${items.length} EQ${items.length === 1 ? '' : 's'}`];
      if (pendingInGroup) tallyParts.push(`${pendingInGroup} pending`);
      else if (doneInGroup) tallyParts.push(`${doneInGroup} done`);

      return `
        <div class="date-group">
          <div class="date-header">
            <div class="date-header-left">
              <span class="date-title">${esc(hdr.title)}</span>
              ${hdr.badge ? `<span class="date-badge ${hdr.badgeCls}">${esc(hdr.badge)}</span>` : ''}
            </div>
            <span class="date-tally">${esc(tallyParts.join(' · '))}</span>
          </div>
          ${items.map((e) => renderCompactEQCard(e)).join('')}
        </div>
      `;
    })
    .join('');
}

function renderBanners() {
  const hasSample = state.contacts.some((c) => c.isSample) || state.eqs.some((e) => e.isSample);
  $('sampleBanner').classList.toggle('hidden', !hasSample);

  const backupBanner = $('backupBanner');
  if (state.eqs.length >= 5) {
    const last = state.settings.lastBackupAt ? new Date(state.settings.lastBackupAt) : null;
    const daysAgo = last ? Math.floor((Date.now() - last.getTime()) / 86400000) : 999;
    if (daysAgo >= 14) {
      backupBanner.classList.remove('hidden');
      backupBanner.innerHTML = `
        <span>${last ? `Last backup: <strong>${daysAgo}d ago</strong>.` : 'No backup saved yet.'}</span>
        <button class="banner-btn" id="bannerQuickBackup">Backup</button>
      `;
      $('bannerQuickBackup').addEventListener('click', exportJsonBackup);
    } else {
      backupBanner.classList.add('hidden');
    }
  } else {
    backupBanner.classList.add('hidden');
  }
}

function renderHome() {
  renderBanners();

  const totalRec = state.eqs.length;
  const totalDone = state.eqs.filter((e) => e.status === 'done' || e.status === 'partial').length;
  const totalPending = state.eqs.filter((e) => e.status === 'recommended').length;

  $('statStrip').innerHTML = `
    <button class="stat-cell" data-jump="pending">
      <div class="stat-num" style="color:var(--pending-text);">${totalPending}</div>
      <div class="stat-lbl">Pending</div>
    </button>
    <button class="stat-cell" data-jump="done">
      <div class="stat-num" style="color:var(--done-text);">${totalDone}</div>
      <div class="stat-lbl">Done</div>
    </button>
    <button class="stat-cell" data-jump="all">
      <div class="stat-num">${totalRec}</div>
      <div class="stat-lbl">Total</div>
    </button>
    <button class="stat-cell" data-jump="people">
      <div class="stat-num">${state.contacts.length}</div>
      <div class="stat-lbl">People</div>
    </button>
  `;

  const hintEl = $('pendingHeaderHint');
  if (hintEl) {
    hintEl.textContent = homeMode === 'pending'
      ? (totalPending ? `${totalPending} awaiting chart` : 'All clear')
      : `${totalRec} total`;
  }

  document.querySelectorAll('#homeViewToggle .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.homeMode === homeMode);
  });

  const unnotifiedEl = $('unnotifiedSection');

  if (!state.eqs.length) {
    unnotifiedEl.classList.add('hidden');
    unnotifiedEl.innerHTML = '';
    $('datewiseAgenda').innerHTML = `
      <div class="empty-state">
        <h3>Clean &amp; Ready</h3>
        <p>Tap the gold <strong>+</strong> button to paste a WhatsApp EQ message, or try demo data to preview the datewise agenda.</p>
        <div class="btn-row" style="max-width:320px;margin:0 auto;">
          <button class="primary-btn gold" id="emptyAddFirstBtn">+ Log EQ</button>
          <button class="secondary-btn" id="emptyLoadSampleBtn">Demo Data</button>
        </div>
      </div>
    `;
    $('emptyAddFirstBtn')?.addEventListener('click', () => openEQModal());
    $('emptyLoadSampleBtn')?.addEventListener('click', handleLoadSampleData);
    return;
  }

  const list =
    homeMode === 'pending'
      ? state.eqs.filter((e) => e.status === 'recommended')
      : state.eqs;

  if (!list.length) {
    $('datewiseAgenda').innerHTML = `
      <div class="empty-state">
        <h3>All Caught Up ✓</h3>
        <p>No pending EQs waiting for confirmation. Switch to <strong>All Dates</strong> to review your datewise register.</p>
      </div>
    `;
  } else {
    // Pending view: earliest journey dates first (overdue/today at top!). All dates view: newest dates first.
    $('datewiseAgenda').innerHTML = renderDatewiseGroups(list, { ascending: homeMode === 'pending' });
  }

  // On Pending view, show resolved EQs awaiting WhatsApp/Phone update so officer never forgets to inform
  const unnotifiedList =
    homeMode === 'pending'
      ? state.eqs
          .filter((e) => isResolvedStatus(e.status) && !e.notified)
          .sort((a, b) => (b.updatedAt || b.journeyDate || '').localeCompare(a.updatedAt || a.journeyDate || ''))
      : [];

  if (unnotifiedList.length) {
    unnotifiedEl.classList.remove('hidden');
    unnotifiedEl.innerHTML = `
      <div class="unnotified-header">
        <span class="unnotified-title">
          💬 Yet to Inform Requester
          <span class="date-badge overdue">${unnotifiedList.length}</span>
        </span>
      </div>
      ${unnotifiedList.map((e) => renderCompactEQCard(e)).join('')}
    `;
  } else {
    unnotifiedEl.classList.add('hidden');
    unnotifiedEl.innerHTML = '';
  }
}

function renderLedger() {
  const q = ledgerQuery.trim().toLowerCase();
  const monthPrefix = todayIso().slice(0, 7);
  const yearPrefix = todayIso().slice(0, 4);
  const ninetyDaysAgo = offsetIso(-90);

  $('ledgerDateClear').classList.toggle('hidden', !ledgerExactDate);

  const filtered = state.eqs.filter((e) => {
    if (ledgerFilterStatus !== 'all' && e.status !== ledgerFilterStatus) return false;
    const refDate = e.journeyDate ? e.journeyDate.slice(0, 10) : toLocalIsoDate(e.createdAt);
    if (ledgerExactDate && refDate !== ledgerExactDate) return false;
    if (!ledgerExactDate) {
      if (ledgerFilterPeriod === 'month' && !refDate.startsWith(monthPrefix)) return false;
      if (ledgerFilterPeriod === 'year' && !refDate.startsWith(yearPrefix)) return false;
      if (ledgerFilterPeriod === '90d' && refDate < ninetyDaysAgo) return false;
    }
    if (q) {
      const c = getContactById(e.contactId);
      const hay = [
        e.pnr, e.trainNo, e.route, e.passengerName, e.channel, e.helpedBy, e.notes, e.journeyDate, e.liveStatus,
        c?.name, c?.designation, c?.org, c?.city, ...(c?.domains || [])
      ].join(' ').toLowerCase();
      if (!q.split(/\s+/).every((tok) => hay.includes(tok))) return false;
    }
    return true;
  });

  const doneCount = filtered.filter((e) => e.status === 'done' || e.status === 'partial').length;
  $('ledgerSummaryLine').textContent = `${filtered.length} EQ${filtered.length === 1 ? '' : 's'} · ${doneCount} done`;

  if (!filtered.length) {
    $('ledgerList').innerHTML = `
      <div class="empty-state">
        <h3>No matching EQs</h3>
        <p>Try clearing filters or tap <strong>+</strong> to log an EQ.</p>
      </div>
    `;
    return;
  }

  $('ledgerList').innerHTML = renderDatewiseGroups(filtered, { ascending: false });
}

function renderPersonCard(contact, stats = null) {
  const s = stats || getContactStats(contact.id);
  const roleParts = [contact.designation, contact.org, contact.city].filter(Boolean).join(' · ');
  const phoneDigits = (contact.phone || '').replace(/\D/g, '');
  const domainsHtml = (contact.domains || []).map((d) => `<span class="domain-tag">${esc(d)}</span>`).join('');
  const favorBadge = s.favorsTaken.length ? `<span class="domain-tag favor-tag">🤝 Help taken: ${s.favorsTaken.length}</span>` : '';

  return `
    <article class="person-card" data-open-profile="${esc(contact.id)}">
      <div class="person-head">
        <div class="person-avatar">${esc(getInitials(contact.name))}</div>
        <div class="person-main">
          <div class="person-name">${esc(contact.name)}</div>
          ${roleParts ? `<div class="person-role">${esc(roleParts)}</div>` : ''}
        </div>
        <div class="score-pill">
          <div class="score-big">${s.effectiveDone} / ${s.recommended}</div>
          <div class="score-small">${s.rate !== null ? `${s.rate}% done` : (s.pending ? `${s.pending} pending` : '0 EQs')}</div>
        </div>
      </div>
      ${(domainsHtml || favorBadge) ? `<div class="domain-tags">${domainsHtml}${favorBadge}</div>` : ''}
      <div class="person-quick-bar">
        ${phoneDigits ? `<button class="act-btn" data-ext-url="tel:${esc(phoneDigits)}" data-stop-prop="1">📞 Call</button>` : ''}
        ${
          phoneDigits
            ? `<button class="act-btn wa" data-ext-url="https://wa.me/${esc(phoneDigits.length === 10 ? '91' + phoneDigits : phoneDigits)}" data-stop-prop="1">💬 WA</button>`
            : ''
        }
        <button class="act-btn" data-quick-eq-for="${esc(contact.id)}" data-stop-prop="1">+ EQ</button>
        <button class="act-btn" data-log-favor="${esc(contact.id)}" data-stop-prop="1">🤝 Help</button>
      </div>
    </article>
  `;
}

function renderPeople() {
  const usedDomains = new Set();
  state.contacts.forEach((c) => (c.domains || []).forEach((d) => usedDomains.add(d)));
  const uniqueChips = [
    ...new Set([
      'all',
      ...DEFAULT_DOMAINS.filter(
        (d) => usedDomains.has(d) || ['Medical / Hospital', 'Police (IPS)', 'Civil Admin (IAS)', 'Railways', 'Judiciary / Legal'].includes(d)
      ),
      ...[...usedDomains].filter((d) => !DEFAULT_DOMAINS.includes(d))
    ])
  ];

  $('domainChips').innerHTML = uniqueChips
    .map((d) => `<button class="chip ${peopleDomainFilter === d ? 'active' : ''}" data-domain="${esc(d)}">${d === 'all' ? 'All Domains' : esc(d)}</button>`)
    .join('');

  const q = peopleQuery.trim().toLowerCase();
  const rows = state.contacts
    .filter((c) => {
      if (peopleDomainFilter !== 'all' && !(c.domains || []).includes(peopleDomainFilter)) return false;
      if (q) {
        const hay = [c.name, c.designation, c.org, c.city, c.phone, c.notes, ...(c.domains || [])].join(' ').toLowerCase();
        if (!q.split(/\s+/).every((tok) => hay.includes(tok))) return false;
      }
      return true;
    })
    .map((c) => ({ contact: c, stats: getContactStats(c.id) }));

  rows.sort((a, b) => {
    switch (peopleSort) {
      case 'rec_desc': return b.stats.recommended - a.stats.recommended || b.stats.effectiveDone - a.stats.effectiveDone;
      case 'recent': return (b.stats.lastDate || '').localeCompare(a.stats.lastDate || '');
      case 'net_goodwill': return b.stats.netGoodwill - a.stats.netGoodwill || b.stats.effectiveDone - a.stats.effectiveDone;
      case 'name_asc': return (a.contact.name || '').localeCompare(b.contact.name || '');
      default: return b.stats.effectiveDone - a.stats.effectiveDone || b.stats.recommended - a.stats.recommended;
    }
  });

  $('peopleSummaryLine').textContent = `${rows.length} contact${rows.length === 1 ? '' : 's'} in your Goodwill Bank`;
  if (!rows.length) {
    $('peopleList').innerHTML = `
      <div class="empty-state">
        <h3>No contacts found</h3>
        <p>Add someone directly or log an EQ — contacts are saved automatically.</p>
        <button class="primary-btn" id="emptyAddPersonBtn">+ Add Person</button>
      </div>
    `;
    $('emptyAddPersonBtn')?.addEventListener('click', () => openPersonModal());
    return;
  }

  $('peopleList').innerHTML = rows.map((r) => renderPersonCard(r.contact, r.stats)).join('');
}

function renderStats() {
  const totalPax = state.eqs
    .filter((e) => e.status === 'done' || e.status === 'partial')
    .reduce((sum, e) => sum + Number(e.paxCount || 1), 0);
  const done = state.eqs.filter((e) => e.status === 'done').length;
  const partial = state.eqs.filter((e) => e.status === 'partial').length;
  const notDone = state.eqs.filter((e) => e.status === 'not_done').length;
  const resolved = done + partial + notDone;
  const rate = resolved ? Math.round(((done + partial) / resolved) * 100) : 0;

  $('statsKpiGrid').innerHTML = `
    <div class="kpi-card highlight">
      <div class="kpi-label">Success Rate</div>
      <div class="kpi-value">${rate}%</div>
      <div class="kpi-sub">${done} full + ${partial} partial / ${resolved} resolved</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Passengers Helped</div>
      <div class="kpi-value">${totalPax}</div>
      <div class="kpi-sub">Confirmed berths/seats</div>
    </div>
  `;

  // Monthly chart
  const monthMap = new Map();
  for (const e of state.eqs) {
    const key = (e.journeyDate || e.createdAt || '').slice(0, 7);
    if (!key) continue;
    if (!monthMap.has(key)) monthMap.set(key, { rec: 0, done: 0 });
    const m = monthMap.get(key);
    m.rec++;
    if (e.status === 'done' || e.status === 'partial') m.done++;
  }
  const months = [...monthMap.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 6);
  const maxM = Math.max(...months.map((m) => m[1].rec), 1);
  $('monthlyChart').innerHTML = months.length
    ? months
        .map(([ym, v]) => {
          const [y, mo] = ym.split('-');
          const label = new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
          return `<div class="bar-row"><div class="bar-label">${esc(label)}</div><div class="bar-track"><div class="bar-fill" style="width:${Math.round((v.rec / maxM) * 100)}%"></div></div><div class="bar-val">${v.done}/${v.rec}</div></div>`;
        })
        .join('')
    : '<div class="muted" style="text-align:center;">No monthly data yet.</div>';

  // Channel breakdown
  const channelCounts = new Map();
  for (const e of state.eqs) {
    const ch = e.channel || 'Own Division';
    if (!channelCounts.has(ch)) channelCounts.set(ch, { rec: 0, done: 0 });
    const entry = channelCounts.get(ch);
    entry.rec++;
    if (e.status === 'done' || e.status === 'partial') entry.done++;
  }
  const chArr = [...channelCounts.entries()].sort((a, b) => b[1].rec - a[1].rec);
  const maxCh = chArr[0]?.[1].rec || 1;
  $('channelBreakdown').innerHTML = chArr.length
    ? chArr
        .map(([ch, v]) => `<div class="bar-row"><div class="bar-label" title="${esc(ch)}">${esc(ch)}</div><div class="bar-track"><div class="bar-fill" style="width:${Math.round((v.rec / maxCh) * 100)}%"></div></div><div class="bar-val">${v.done}/${v.rec}</div></div>`)
        .join('')
    : '<div class="muted" style="text-align:center;">No channel data yet.</div>';

  // Goodwill by domain
  const domMap = new Map();
  for (const c of state.contacts) {
    const s = getContactStats(c.id);
    for (const d of (c.domains && c.domains.length ? c.domains : ['Untagged'])) {
      if (!domMap.has(d)) domMap.set(d, { people: 0, done: 0 });
      const entry = domMap.get(d);
      entry.people++;
      entry.done += s.effectiveDone;
    }
  }
  const domArr = [...domMap.entries()].sort((a, b) => b[1].done - a[1].done || b[1].people - a[1].people);
  const maxDom = Math.max(...domArr.map((d) => d[1].done), 1);
  $('domainChart').innerHTML = domArr.length
    ? domArr
        .map(([d, v]) => `<div class="bar-row"><div class="bar-label" title="${esc(d)}">${esc(d)}</div><div class="bar-track"><div class="bar-fill" style="width:${v.done ? Math.round((v.done / maxDom) * 100) : 0}%;${v.done ? '' : 'min-width:0;'}"></div></div><div class="bar-val">${v.done} EQ · ${v.people}p</div></div>`)
        .join('')
    : '<div class="muted" style="text-align:center;">Tag contacts to view domain reach.</div>';

  // Cross-zone colleagues
  const colMap = new Map();
  for (const e of state.eqs) {
    const helper = (e.helpedBy || '').trim();
    if (!helper) continue;
    if (!colMap.has(helper)) colMap.set(helper, { total: 0, done: 0 });
    const x = colMap.get(helper);
    x.total++;
    if (e.status === 'done' || e.status === 'partial') x.done++;
  }
  const colArr = [...colMap.entries()].sort((a, b) => b[1].total - a[1].total);
  $('colleaguesList').innerHTML = colArr.length
    ? colArr
        .map(([name, v]) => `<div class="bar-row"><div class="bar-label" style="width:auto;flex:1;"><strong>${esc(name)}</strong></div><div class="bar-val" style="width:auto;">${v.done}/${v.total} cleared</div></div>`)
        .join('')
    : '<div class="muted" style="text-align:center;">Colleagues who clear your cross-zone EQs appear here.</div>';
}

function renderAll() {
  applyHeader();
  if (activeTab === 'home') renderHome();
  else if (activeTab === 'ledger') renderLedger();
  else if (activeTab === 'people') renderPeople();
  else if (activeTab === 'stats') renderStats();

  const pendingCount = state.eqs.filter((e) => e.status === 'recommended').length;
  const navBadge = $('navPendingBadge');
  navBadge.textContent = String(pendingCount);
  navBadge.classList.toggle('visible', pendingCount > 0);
}

/* ==================== EQ MODAL & SMART PARSER ==================== */

function renderDomainPicker(containerId, selectedSet) {
  $(containerId).innerHTML = allDomains()
    .map((d) => `<button type="button" class="domain-opt ${selectedSet.has(d) ? 'selected' : ''}" data-pick-domain="${esc(d)}">${esc(d)}</button>`)
    .join('');
}

function populateChannelSelect(selected = 'Own Division') {
  const el = $('eqChannel');
  el.innerHTML = DEFAULT_CHANNELS.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  el.value = DEFAULT_CHANNELS.includes(selected) ? selected : 'Own Division';
  toggleHelpedByField();
}

function toggleHelpedByField() {
  const ch = $('eqChannel').value;
  const show = ch === 'Via Colleague (Other Zone)' || ch === 'Railway Board' || $('eqHelpedBy').value.trim().length > 0;
  $('helpedByWrap').style.opacity = show ? '1' : '0.65';
}

function setEqStatusPill(val) {
  $('eqStatus').value = val;
  document.querySelectorAll('#eqStatusPills .status-opt').forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.val === val);
  });
}

function checkDuplicatePnrUI() {
  const alertEl = $('duplicatePnrAlert');
  if (!alertEl) return;
  const pnr = $('eqPnr').value.replace(/\D/g, '');
  const currentId = $('eqId').value.trim();
  const dup = findDuplicatePnr(pnr, currentId);

  if (!dup) {
    alertEl.classList.add('hidden');
    alertEl.innerHTML = '';
    return;
  }

  const dupContact = getContactById(dup.contactId);
  const dupName = dupContact ? dupContact.name : (dup.contactNameSnapshot || 'Unknown');
  const dupStatus = STATUS_META[dup.status]?.label || dup.status;
  const dupDate = dup.journeyDate ? formatDateShort(dup.journeyDate) : 'no date';

  alertEl.classList.remove('hidden');
  alertEl.innerHTML = `
    <div class="dup-alert-head">⚠️ Duplicate PNR (${esc(pnr)}) Already Logged</div>
    <div>Already requested by <strong>${esc(dupName)}</strong> · ${esc(dupDate)} · <strong>${esc(dupStatus)}</strong>${dup.trainNo ? ` · Train ${esc(dup.trainNo)}` : ''}.</div>
    <div class="dup-alert-actions">
      <button type="button" class="dup-open-btn" data-open-dup-eq="${esc(dup.id)}">Open Existing Entry</button>
    </div>
  `;
}

function openEQModal({ eqId = '', preselectContactId = '' } = {}) {
  const isEdit = Boolean(eqId);
  const existing = isEdit ? state.eqs.find((e) => e.id === eqId) : null;

  $('eqModalTitle').textContent = isEdit ? 'Edit EQ Entry' : 'Log EQ Request';
  $('whatsappPasteSection').classList.toggle('hidden', isEdit);
  $('deleteEqBtn').classList.toggle('hidden', !isEdit);
  $('waRawInput').value = '';
  $('parseStatus').textContent = '';
  contactAutoMatchedFromPaste = false;
  $('inlineNewContactBox').classList.add('hidden');
  inlineSelectedDomains = new Set();
  renderDomainPicker('inlineDomainPicker', inlineSelectedDomains);
  $('inlineDesignation').value = '';
  $('inlineOrg').value = '';
  $('inlineCity').value = '';
  $('inlinePhone').value = '';

  if (existing) {
    const c = getContactById(existing.contactId);
    $('eqId').value = existing.id;
    $('eqContactId').value = existing.contactId || '';
    $('eqContactSearch').value = c ? c.name : (existing.contactNameSnapshot || '');
    $('eqPnr').value = existing.pnr || '';
    $('eqTrainNo').value = existing.trainNo || '';
    $('eqJourneyDate').value = existing.journeyDate || '';
    $('eqClass').value = existing.travelClass || '';
    $('eqPax').value = existing.paxCount || 1;
    $('eqRoute').value = existing.route || '';
    $('eqPassenger').value = existing.passengerName || '';
    populateChannelSelect(existing.channel || 'Own Division');
    $('eqHelpedBy').value = existing.helpedBy || '';
    setEqStatusPill(existing.status || 'recommended');
    $('eqNotes').value = existing.notes || '';
  } else {
    $('eqId').value = '';
    const preContact = preselectContactId ? getContactById(preselectContactId) : null;
    $('eqContactId').value = preContact ? preContact.id : '';
    $('eqContactSearch').value = preContact ? preContact.name : '';
    $('eqPnr').value = '';
    $('eqTrainNo').value = '';
    $('eqJourneyDate').value = todayIso();
    $('eqClass').value = '';
    $('eqPax').value = 1;
    $('eqRoute').value = '';
    $('eqPassenger').value = '';
    populateChannelSelect('Own Division');
    $('eqHelpedBy').value = '';
    setEqStatusPill('recommended');
    $('eqNotes').value = '';
  }

  $('contactAutocomplete').classList.remove('open');
  checkDuplicatePnrUI();
  openModal('eqModal');
}

function runSmartParse(rawText) {
  const parsed = parseWhatsAppEQ(rawText, state.contacts);
  const foundLabels = [];

  if (parsed.pnr) { $('eqPnr').value = parsed.pnr; foundLabels.push(`PNR ${parsed.pnr}`); }
  if (parsed.trainNo) { $('eqTrainNo').value = parsed.trainNo; foundLabels.push(`Train ${parsed.trainNo}`); }
  if (parsed.journeyDate) { $('eqJourneyDate').value = parsed.journeyDate; foundLabels.push(formatDateShort(parsed.journeyDate)); }
  if (parsed.travelClass) { $('eqClass').value = parsed.travelClass; foundLabels.push(parsed.travelClass); }
  if (parsed.paxCount && parsed.paxCount > 1) { $('eqPax').value = parsed.paxCount; foundLabels.push(`${parsed.paxCount} pax`); }
  if (parsed.route) { $('eqRoute').value = parsed.route; foundLabels.push(parsed.route); }
  if (parsed.passengerName) $('eqPassenger').value = parsed.passengerName;
  if (parsed.channel) {
    const mapped = parsed.channel === 'Via Colleague' ? 'Via Colleague (Other Zone)' : parsed.channel;
    if (DEFAULT_CHANNELS.includes(mapped)) { $('eqChannel').value = mapped; toggleHelpedByField(); }
  }
  if (parsed.phone && !$('inlinePhone').value) $('inlinePhone').value = parsed.phone;
  if (parsed.matchedContact && (!$('eqContactId').value || contactAutoMatchedFromPaste)) {
    $('eqContactId').value = parsed.matchedContact.id;
    $('eqContactSearch').value = parsed.matchedContact.name;
    contactAutoMatchedFromPaste = true;
    foundLabels.push(`Matched: ${parsed.matchedContact.name}`);
  }

  $('parseStatus').textContent = foundLabels.length
    ? `✓ Auto-filled: ${foundLabels.join(' · ')}`
    : rawText.trim() ? 'No standard PNR/Train pattern detected — fill manually below.' : '';
  checkDuplicatePnrUI();
}

function renderContactAutocomplete() {
  const q = $('eqContactSearch').value.trim();
  const qLower = q.toLowerCase();
  const list = $('contactAutocomplete');
  const matches = state.contacts
    .filter((c) => !qLower || [c.name, c.designation, c.org, c.city, ...(c.domains || [])].join(' ').toLowerCase().includes(qLower))
    .slice(0, 6);
  const exactMatch = state.contacts.some((c) => c.name.toLowerCase() === qLower);

  let html = matches
    .map((c) => `<button type="button" class="ac-item" data-pick-contact="${esc(c.id)}"><span class="ac-item-title">${esc(c.name)}</span><span class="ac-item-sub">${esc([c.designation, c.org, c.city].filter(Boolean).join(' · ') || 'Existing contact')}</span></button>`)
    .join('');

  if (q && !exactMatch) {
    html += `<button type="button" class="ac-item create-new" data-create-inline="${esc(q)}">+ Add "${esc(q)}" as a new person</button>`;
  }

  if (!html) { list.classList.remove('open'); return; }
  list.innerHTML = html;
  list.classList.add('open');
}

async function handleSaveEQ(e) {
  e.preventDefault();
  const nameInput = $('eqContactSearch').value.trim();
  if (!nameInput) { showToast('Enter the Obliged Person name'); $('eqContactSearch').focus(); return; }

  let contactId = $('eqContactId').value.trim();
  let contact = contactId ? getContactById(contactId) : null;

  if (!contact || contact.name.toLowerCase() !== nameInput.toLowerCase()) {
    const existingByName = state.contacts.find((c) => c.name.toLowerCase() === nameInput.toLowerCase());
    if (existingByName) {
      contact = existingByName;
      contactId = existingByName.id;
    } else {
      contact = {
        id: uid('ct'),
        name: nameInput,
        designation: $('inlineDesignation').value.trim(),
        org: $('inlineOrg').value.trim(),
        city: $('inlineCity').value.trim(),
        phone: $('inlinePhone').value.trim(),
        domains: [...inlineSelectedDomains],
        notes: '',
        createdAt: new Date().toISOString()
      };
      state.contacts.unshift(contact);
      contactId = contact.id;
    }
  }

  const eqId = $('eqId').value.trim();
  const cleanPnr = $('eqPnr').value.replace(/\D/g, '').slice(0, 10);
  const dup = findDuplicatePnr(cleanPnr, eqId);
  if (dup) {
    const dupContact = getContactById(dup.contactId);
    const dupName = dupContact ? dupContact.name : (dup.contactNameSnapshot || 'Unknown');
    const dupStatus = STATUS_META[dup.status]?.label || dup.status;
    if (!confirm(`Duplicate PNR Alert!\n\nPNR ${cleanPnr} is already logged for ${dupName} (${dupStatus}).\n\nSave a duplicate entry anyway?`)) {
      return;
    }
  }

  const payload = {
    contactId,
    contactNameSnapshot: contact.name,
    pnr: cleanPnr,
    trainNo: $('eqTrainNo').value.replace(/\D/g, '').slice(0, 5),
    journeyDate: $('eqJourneyDate').value || todayIso(),
    travelClass: $('eqClass').value,
    paxCount: Math.max(1, parseInt($('eqPax').value, 10) || 1),
    route: $('eqRoute').value.trim(),
    passengerName: $('eqPassenger').value.trim(),
    channel: $('eqChannel').value || 'Own Division',
    helpedBy: $('eqHelpedBy').value.trim(),
    status: $('eqStatus').value || 'recommended',
    notes: $('eqNotes').value.trim()
  };

  if (eqId) {
    const idx = state.eqs.findIndex((x) => x.id === eqId);
    if (idx !== -1) {
      const prev = state.eqs[idx];
      const clearLive = prev.pnr !== payload.pnr || prev.status !== payload.status;
      const statusChanged = prev.status !== payload.status;
      state.eqs[idx] = {
        ...prev,
        ...payload,
        notified: statusChanged ? false : Boolean(prev.notified),
        notifiedAt: statusChanged ? '' : (prev.notifiedAt || ''),
        liveStatus: clearLive ? '' : (prev.liveStatus || ''),
        lastCheckedAt: clearLive ? '' : (prev.lastCheckedAt || ''),
        updatedAt: new Date().toISOString()
      };
    }
    showToast('EQ updated');
  } else {
    state.eqs.unshift({ id: uid('eq'), ...payload, notified: false, notifiedAt: '', createdAt: new Date().toISOString() });
    showToast(`Logged EQ for ${contact.name}`);
  }

  await persist();
  closeModal('eqModal');
  renderAll();
}

async function handleQuickResolveEQ(eqId, newStatus) {
  const eq = state.eqs.find((e) => e.id === eqId);
  if (!eq) return;
  eq.status = newStatus;
  if (newStatus !== 'recommended') {
    eq.liveStatus = '';
  }
  if (isResolvedStatus(newStatus)) {
    eq.notified = false;
    eq.notifiedAt = '';
  }
  eq.updatedAt = new Date().toISOString();
  await persist();
  renderAll();
  showToast(`Marked as ${STATUS_META[newStatus]?.label || newStatus}`);
}

/* ==================== PERSON & PROFILE MODALS ==================== */

function openPersonModal(personId = '') {
  const existing = personId ? getContactById(personId) : null;
  $('personModalTitle').textContent = existing ? 'Edit Person' : 'Add Person';
  $('deletePersonBtn').classList.toggle('hidden', !existing);
  $('personId').value = existing ? existing.id : '';
  $('personName').value = existing ? existing.name : '';
  $('personDesignation').value = existing ? existing.designation || '' : '';
  $('personOrg').value = existing ? existing.org || '' : '';
  $('personCity').value = existing ? existing.city || '' : '';
  $('personPhone').value = existing ? existing.phone || '' : '';
  $('personNotes').value = existing ? existing.notes || '' : '';
  $('personCustomDomain').value = '';
  personSelectedDomains = new Set(existing?.domains || []);
  renderDomainPicker('personDomainPicker', personSelectedDomains);
  openModal('personModal');
}

async function handleSavePerson(e) {
  e.preventDefault();
  const name = $('personName').value.trim();
  if (!name) { showToast('Enter a name'); $('personName').focus(); return; }
  const id = $('personId').value.trim();
  const data = {
    name,
    designation: $('personDesignation').value.trim(),
    org: $('personOrg').value.trim(),
    city: $('personCity').value.trim(),
    phone: $('personPhone').value.trim(),
    domains: [...personSelectedDomains],
    notes: $('personNotes').value.trim()
  };

  if (id) {
    const idx = state.contacts.findIndex((c) => c.id === id);
    if (idx !== -1) {
      state.contacts[idx] = { ...state.contacts[idx], ...data, updatedAt: new Date().toISOString() };
      state.eqs.forEach((eq) => { if (eq.contactId === id) eq.contactNameSnapshot = name; });
    }
    showToast('Contact updated');
  } else {
    state.contacts.unshift({ id: uid('ct'), ...data, createdAt: new Date().toISOString() });
    showToast(`Added ${name}`);
  }

  await persist();
  closeModal('personModal');
  renderAll();
}

function openProfileModal(contactId) {
  const c = getContactById(contactId);
  if (!c) return;
  const s = getContactStats(c.id);
  const roleParts = [c.designation, c.org, c.city].filter(Boolean).join(' · ');
  const phoneDigits = (c.phone || '').replace(/\D/g, '');

  const eqHistoryHtml = s.eqs.length
    ? renderDatewiseGroups(s.eqs, { ascending: false })
    : '<div class="muted">No EQs logged for this person yet.</div>';

  const favorsHtml = s.favorsTaken.length
    ? s.favorsTaken
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
        .map((f) => `
          <div class="panel-card" style="padding:10px 12px;">
            <div style="display:flex;justify-content:space-between;gap:8px;">
              <strong>${esc(f.summary)}</strong>
              <span class="muted" style="font-size:12px;">${esc(formatDateShort(f.date))}</span>
            </div>
            ${f.notes ? `<div class="muted" style="margin-top:4px;">${esc(f.notes)}</div>` : ''}
            <div style="margin-top:6px;text-align:right;">
              <button class="muted" style="font-size:12px;color:var(--notdone-text);font-weight:700;" data-delete-favor="${esc(f.id)}" data-profile-id="${esc(c.id)}">Remove</button>
            </div>
          </div>`)
        .join('')
    : '<div class="muted">No favors taken back logged yet.</div>';

  $('profileBody').innerHTML = `
    <div class="profile-hero">
      <div class="person-avatar" style="width:50px;height:50px;font-size:17px;">${esc(getInitials(c.name))}</div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:17px;font-weight:800;">${esc(c.name)}</div>
        ${roleParts ? `<div class="muted">${esc(roleParts)}</div>` : ''}
        ${c.phone ? `<div class="muted" style="font-size:12px;">📞 ${esc(c.phone)}</div>` : ''}
      </div>
    </div>

    ${(c.domains || []).length ? `<div class="domain-tags" style="margin-bottom:13px;">${c.domains.map((d) => `<span class="domain-tag">${esc(d)}</span>`).join('')}</div>` : ''}

    <div class="profile-stats">
      <div class="mini-stat"><div class="num">${s.recommended}</div><div class="lbl">EQs Rec.</div></div>
      <div class="mini-stat"><div class="num" style="color:var(--done-text);">${s.effectiveDone}</div><div class="lbl">EQs Done</div></div>
      <div class="mini-stat"><div class="num" style="color:var(--partial-text);">${s.favorsTaken.length}</div><div class="lbl">Help Taken</div></div>
    </div>

    ${c.notes ? `<div class="eq-notes" style="margin-bottom:13px;">${esc(c.notes)}</div>` : ''}

    <div class="btn-row" style="margin-bottom:10px;">
      ${phoneDigits ? `<button class="secondary-btn" data-ext-url="tel:${esc(phoneDigits)}">📞 Call</button>` : ''}
      ${phoneDigits ? `<button class="secondary-btn" data-ext-url="https://wa.me/${esc(phoneDigits.length === 10 ? '91' + phoneDigits : phoneDigits)}">💬 WhatsApp</button>` : ''}
      <button class="primary-btn" id="profileAddEqBtn">+ Log EQ</button>
    </div>

    <div class="btn-row" style="margin-bottom:13px;">
      <button class="secondary-btn" id="profileLogFavorBtn">🤝 Help Taken</button>
      <button class="secondary-btn" id="profileEditPersonBtn">✎ Edit Details</button>
    </div>

    <div class="divider"></div>
    <h4 style="margin:0 0 9px;">Help Taken Back (${s.favorsTaken.length})</h4>
    <div class="card-list" style="margin-bottom:14px;">${favorsHtml}</div>

    <div class="divider"></div>
    <h4 style="margin:0 0 9px;">EQ History (${s.eqs.length})</h4>
    <div class="datewise-list">${eqHistoryHtml}</div>
  `;

  $('profileAddEqBtn').addEventListener('click', () => { closeModal('profileModal'); openEQModal({ preselectContactId: c.id }); });
  $('profileLogFavorBtn').addEventListener('click', () => { closeModal('profileModal'); openFavorModal(c.id); });
  $('profileEditPersonBtn').addEventListener('click', () => { closeModal('profileModal'); openPersonModal(c.id); });

  openModal('profileModal');
}

function openFavorModal(contactId) {
  const c = getContactById(contactId);
  if (!c) return;
  $('favorContactId').value = c.id;
  $('favorPersonLabel').textContent = `Recording help received from ${c.name}`;
  $('favorDate').value = todayIso();
  $('favorSummary').value = '';
  $('favorNotes').value = '';
  openModal('favorModal');
}

async function handleSaveFavor(e) {
  e.preventDefault();
  const contactId = $('favorContactId').value;
  const summary = $('favorSummary').value.trim();
  if (!summary) { showToast('Describe the help received'); return; }
  state.favorsTaken.unshift({
    id: uid('fv'),
    contactId,
    date: $('favorDate').value || todayIso(),
    summary,
    notes: $('favorNotes').value.trim(),
    createdAt: new Date().toISOString()
  });
  await persist();
  closeModal('favorModal');
  renderAll();
  showToast('Reciprocity entry saved');
}

/* ==================== EXPORT / BACKUP (NATIVE ANDROID + WEB) ==================== */

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function saveExportFile(bytesOrString, filename, mimeType) {
  const bytes = typeof bytesOrString === 'string' ? new TextEncoder().encode(bytesOrString) : bytesOrString;
  if (isNativeAndroid() && typeof window.RailEQNative.saveBase64File === 'function') {
    window.RailEQNative.saveBase64File(filename, mimeType, bytesToBase64(bytes));
    return;
  }
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
}

async function exportXlsx() {
  const bytes = buildEQWorkbookBytes(state);
  saveExportFile(bytes, `RailEQ_Ledger_${todayIso()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  state.settings.lastBackupAt = new Date().toISOString();
  await persist();
  renderBanners();
  showToast('Excel workbook (.xlsx) saved');
}

function exportCsv() {
  const contactMap = new Map(state.contacts.map((c) => [c.id, c]));
  const rows = [
    ['Logged Date', 'Obliged Person', 'Designation', 'Org', 'City', 'PNR', 'Train No', 'Journey Date', 'Class', 'Pax', 'Route', 'Passenger', 'Channel', 'Helped By', 'Status', 'Notified', 'Live Status', 'Notes'],
    ...state.eqs.map((e) => {
      const c = contactMap.get(e.contactId);
      return [
        toLocalIsoDate(e.createdAt), c?.name || e.contactNameSnapshot || '', c?.designation || '', c?.org || '', c?.city || '',
        e.pnr || '', e.trainNo || '', e.journeyDate || '', e.travelClass || '', e.paxCount || 1, e.route || '',
        e.passengerName || '', e.channel || '', e.helpedBy || '', e.status || '',
        isResolvedStatus(e.status) ? (e.notified ? 'Yes' : 'No') : '',
        e.liveStatus || '', e.notes || ''
      ];
    })
  ];
  saveExportFile(buildCsvString(rows), `RailEQ_Ledger_${todayIso()}.csv`, 'text/csv;charset=utf-8');
  showToast('CSV exported');
}

async function exportJsonBackup() {
  state.settings.lastBackupAt = new Date().toISOString();
  await persist();
  saveExportFile(JSON.stringify(state, null, 2), `RailEQ_Backup_${todayIso()}.json`, 'application/json');
  renderBanners();
  refreshSettingsUI();
  showToast('JSON backup saved');
}

async function handleImportJson(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed.contacts) || !Array.isArray(parsed.eqs)) { showToast('Invalid backup file'); return; }
    const replace = confirm(`Backup has ${parsed.eqs.length} EQs and ${parsed.contacts.length} people.\n\nOK = Replace current data\nCancel = Merge with current data`);
    if (replace) {
      // Preserve current device's PIN lock so restoring an older backup never locks the officer out
      const currentPinHash = state.settings.pinHash || '';
      const currentPinSalt = state.settings.pinSalt || '';
      state = {
        ...createEmptyState(),
        ...parsed,
        settings: {
          ...state.settings,
          ...(parsed.settings || {}),
          pinHash: currentPinHash,
          pinSalt: currentPinSalt
        }
      };
    } else {
      const cIds = new Set(state.contacts.map((c) => c.id));
      const eIds = new Set(state.eqs.map((e) => e.id));
      const fIds = new Set(state.favorsTaken.map((f) => f.id));
      parsed.contacts.forEach((c) => { if (!cIds.has(c.id)) state.contacts.push(c); });
      parsed.eqs.forEach((e) => { if (!eIds.has(e.id)) state.eqs.push(e); });
      (parsed.favorsTaken || []).forEach((f) => { if (!fIds.has(f.id)) state.favorsTaken.push(f); });
    }
    await persist();
    applyTheme();
    renderAll();
    closeModal('settingsModal');
    showToast('Backup restored');
  } catch {
    showToast('Could not read backup file');
  }
}

function refreshSettingsUI() {
  $('setOfficerName').value = state.settings.officerName || '';
  $('setDivision').value = state.settings.division || '';
  $('lastBackupLabel').textContent = state.settings.lastBackupAt
    ? `Last backup: ${new Date(state.settings.lastBackupAt).toLocaleString('en-IN')}`
    : 'No backup created yet. Download a JSON or Excel copy regularly.';
  const hasPin = Boolean(state.settings.pinHash);
  $('pinStatusLabel').textContent = hasPin
    ? 'PIN Lock is ACTIVE.'
    : 'No PIN set. Add a 4-digit PIN to keep your EQ & contact list private.';
  $('removePinBtn').classList.toggle('hidden', !hasPin);
  $('newPinInput').value = '';

  const ver = getInstalledVersion();
  const modeLabel = isNativeAndroid() ? 'Android App' : 'Web PWA';
  $('appVersionLabel').textContent = `RailEQ ${modeLabel} · v${ver.versionName} (Build ${ver.versionCode})`;
}

async function handleLoadSampleData() {
  const sample = buildSampleData();
  state.contacts = [...sample.contacts, ...state.contacts.filter((c) => !c.isSample)];
  state.eqs = [...sample.eqs, ...state.eqs.filter((e) => !e.isSample)];
  state.favorsTaken = [...sample.favorsTaken, ...state.favorsTaken.filter((f) => !f.isSample)];
  await persist();
  closeModal('settingsModal');
  renderAll();
  showToast('Demo data loaded');
}

async function handleClearSampleData() {
  state.eqs = state.eqs.filter((e) => !e.isSample);
  state.favorsTaken = state.favorsTaken.filter((f) => !f.isSample);
  const referencedIds = new Set([...state.eqs.map((e) => e.contactId), ...state.favorsTaken.map((f) => f.contactId)]);
  state.contacts = state.contacts
    .filter((c) => !c.isSample || referencedIds.has(c.id))
    .map((c) => (c.isSample && referencedIds.has(c.id) ? { ...c, isSample: false } : c));
  await persist();
  renderAll();
  showToast('Demo data cleared');
}

/* ==================== PIN LOCK ==================== */

function showPinLock() {
  if (!state.settings.pinHash) return;
  currentPinBuffer = '';
  updatePinDots();
  $('pinError').textContent = '';
  $('pinOverlay').classList.add('open');
}

function updatePinDots() {
  $('pinDots').querySelectorAll('.pin-dot').forEach((d, idx) => d.classList.toggle('filled', idx < currentPinBuffer.length));
}

async function handlePinDigit(digit) {
  if (currentPinBuffer.length >= 4) return;
  currentPinBuffer += digit;
  updatePinDots();
  if (currentPinBuffer.length === 4) {
    const hashed = await hashPin(currentPinBuffer, state.settings.pinSalt || '');
    if (hashed === state.settings.pinHash) {
      $('pinOverlay').classList.remove('open');
      currentPinBuffer = '';
      updatePinDots();
    } else {
      $('pinError').textContent = 'Incorrect PIN';
      currentPinBuffer = '';
      setTimeout(updatePinDots, 200);
    }
  }
}

/* ==================== EVENT WIRING ==================== */

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('fabAddEQ').addEventListener('click', () => openEQModal());
  $('quickFindPeopleBtn').addEventListener('click', () => {
    switchTab('people');
    setTimeout(() => $('peopleSearch').focus(), 80);
  });

  // Home view toggle
  $('homeViewToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    homeMode = btn.dataset.homeMode;
    renderHome();
  });

  // Stat strip shortcuts
  $('statStrip').addEventListener('click', (e) => {
    const cell = e.target.closest('[data-jump]');
    if (!cell) return;
    const j = cell.dataset.jump;
    if (j === 'pending') { homeMode = 'pending'; renderHome(); }
    else if (j === 'people') { switchTab('people'); }
    else {
      ledgerFilterStatus = j === 'done' ? 'done' : 'all';
      document.querySelectorAll('#ledgerStatusChips .chip').forEach((c) => c.classList.toggle('active', c.dataset.status === ledgerFilterStatus));
      switchTab('ledger');
    }
  });

  // Header actions
  $('themeToggleBtn').addEventListener('click', async () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    await persist();
  });
  $('lockNowBtn').addEventListener('click', showPinLock);
  $('openSettingsBtn').addEventListener('click', () => { refreshSettingsUI(); openModal('settingsModal'); });
  $('clearSampleBannerBtn').addEventListener('click', handleClearSampleData);

  // Ledger filters
  $('ledgerSearch').addEventListener('input', (e) => {
    ledgerQuery = e.target.value;
    $('ledgerSearchClear').classList.toggle('visible', ledgerQuery.length > 0);
    renderLedger();
  });
  $('ledgerSearchClear').addEventListener('click', () => {
    ledgerQuery = '';
    $('ledgerSearch').value = '';
    $('ledgerSearchClear').classList.remove('visible');
    renderLedger();
  });
  $('ledgerStatusChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    ledgerFilterStatus = chip.dataset.status;
    document.querySelectorAll('#ledgerStatusChips .chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    renderLedger();
  });
  $('ledgerPeriodFilter').addEventListener('change', (e) => { ledgerFilterPeriod = e.target.value; renderLedger(); });
  $('ledgerDateJump').addEventListener('change', (e) => { ledgerExactDate = e.target.value; renderLedger(); });
  $('ledgerDateClear').addEventListener('click', () => { ledgerExactDate = ''; $('ledgerDateJump').value = ''; renderLedger(); });

  // People filters
  $('peopleSearch').addEventListener('input', (e) => {
    peopleQuery = e.target.value;
    $('peopleSearchClear').classList.toggle('visible', peopleQuery.length > 0);
    renderPeople();
  });
  $('peopleSearchClear').addEventListener('click', () => {
    peopleQuery = '';
    $('peopleSearch').value = '';
    $('peopleSearchClear').classList.remove('visible');
    renderPeople();
  });
  $('domainChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    peopleDomainFilter = chip.dataset.domain;
    renderPeople();
  });
  $('peopleSort').addEventListener('change', (e) => { peopleSort = e.target.value; renderPeople(); });
  $('addPersonBtn').addEventListener('click', () => openPersonModal());

  // Stats quick export
  $('quickExportXlsxBtn').addEventListener('click', exportXlsx);
  $('quickBackupJsonBtn').addEventListener('click', exportJsonBackup);

  // Delegated clicks
  document.addEventListener('click', async (e) => {
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) { closeModal(closeBtn.dataset.close); return; }
    if (e.target.classList.contains('modal-backdrop')) { closeModal(e.target.id); return; }

    const extBtn = e.target.closest('[data-ext-url]');
    if (extBtn) { e.stopPropagation(); openExternal(extBtn.dataset.extUrl); return; }

    const checkBtn = e.target.closest('[data-check-pnr]');
    if (checkBtn) { e.stopPropagation(); await checkSingleEQStatus(checkBtn.dataset.checkPnr); return; }

    const resolveBtn = e.target.closest('[data-resolve-eq]');
    if (resolveBtn) { e.stopPropagation(); await handleQuickResolveEQ(resolveBtn.dataset.resolveEq, resolveBtn.dataset.newStatus); return; }

    const waBtn = e.target.closest('[data-wa-eq]');
    if (waBtn) { e.stopPropagation(); const eq = state.eqs.find((x) => x.id === waBtn.dataset.waEq); if (eq) await openWhatsAppStatus(eq); return; }

    const markNotifiedBtn = e.target.closest('[data-mark-notified]');
    if (markNotifiedBtn) {
      e.stopPropagation();
      await markEqNotified(markNotifiedBtn.dataset.markNotified, markNotifiedBtn.dataset.notifiedVal === '1');
      return;
    }

    const openDupBtn = e.target.closest('[data-open-dup-eq]');
    if (openDupBtn) {
      e.stopPropagation();
      openEQModal({ eqId: openDupBtn.dataset.openDupEq });
      return;
    }

    const editEqBtn = e.target.closest('[data-edit-eq]');
    if (editEqBtn) { e.stopPropagation(); closeModal('profileModal'); openEQModal({ eqId: editEqBtn.dataset.editEq }); return; }

    const expandBtn = e.target.closest('[data-toggle-expand]');
    if (expandBtn) {
      e.stopPropagation();
      const id = expandBtn.dataset.toggleExpand;
      if (expandedEqIds.has(id)) expandedEqIds.delete(id);
      else expandedEqIds.add(id);
      const isNowExpanded = expandedEqIds.has(id);
      // Toggle ALL copies of this card (both background list and open Goodwill Profile modal)
      document.querySelectorAll(`[data-eq-card="${CSS.escape(id)}"]`).forEach((card) => {
        card.classList.toggle('expanded', isNowExpanded);
      });
      return;
    }

    const delFavBtn = e.target.closest('[data-delete-favor]');
    if (delFavBtn) {
      e.stopPropagation();
      state.favorsTaken = state.favorsTaken.filter((f) => f.id !== delFavBtn.dataset.deleteFavor);
      await persist();
      renderAll();
      openProfileModal(delFavBtn.dataset.profileId);
      showToast('Entry removed');
      return;
    }

    const quickEqBtn = e.target.closest('[data-quick-eq-for]');
    if (quickEqBtn) { e.stopPropagation(); openEQModal({ preselectContactId: quickEqBtn.dataset.quickEqFor }); return; }

    const favorBtn = e.target.closest('[data-log-favor]');
    if (favorBtn) { e.stopPropagation(); openFavorModal(favorBtn.dataset.logFavor); return; }

    if (e.target.closest('[data-stop-prop]')) return;

    const personCard = e.target.closest('[data-open-profile]');
    if (personCard) openProfileModal(personCard.dataset.openProfile);
  });

  // WhatsApp Smart Paste & live Duplicate PNR check
  $('waRawInput').addEventListener('input', (e) => runSmartParse(e.target.value));
  $('eqPnr').addEventListener('input', checkDuplicatePnrUI);
  $('clipboardPasteBtn').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) { showToast('Clipboard is empty'); return; }
      $('waRawInput').value = text;
      runSmartParse(text);
    } catch {
      showToast('Tap inside the box and paste');
      $('waRawInput').focus();
    }
  });

  // Autocomplete
  $('eqContactSearch').addEventListener('focus', renderContactAutocomplete);
  $('eqContactSearch').addEventListener('input', () => {
    $('eqContactId').value = '';
    contactAutoMatchedFromPaste = false;
    renderContactAutocomplete();
  });
  $('contactAutocomplete').addEventListener('click', (e) => {
    const pick = e.target.closest('[data-pick-contact]');
    if (pick) {
      const c = getContactById(pick.dataset.pickContact);
      if (c) {
        $('eqContactId').value = c.id;
        $('eqContactSearch').value = c.name;
        contactAutoMatchedFromPaste = false;
        $('inlineNewContactBox').classList.add('hidden');
      }
      $('contactAutocomplete').classList.remove('open');
      return;
    }
    const createBtn = e.target.closest('[data-create-inline]');
    if (createBtn) {
      $('eqContactId').value = '';
      $('eqContactSearch').value = createBtn.dataset.createInline;
      $('inlineNewContactBox').classList.remove('hidden');
      $('contactAutocomplete').classList.remove('open');
      $('inlineDesignation').focus();
    }
  });
  $('cancelInlineContact').addEventListener('click', () => $('inlineNewContactBox').classList.add('hidden'));

  // Domain pickers
  $('inlineDomainPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-domain]');
    if (!btn) return;
    const d = btn.dataset.pickDomain;
    if (inlineSelectedDomains.has(d)) inlineSelectedDomains.delete(d); else inlineSelectedDomains.add(d);
    btn.classList.toggle('selected');
  });
  $('personDomainPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-domain]');
    if (!btn) return;
    const d = btn.dataset.pickDomain;
    if (personSelectedDomains.has(d)) personSelectedDomains.delete(d); else personSelectedDomains.add(d);
    btn.classList.toggle('selected');
  });
  $('addCustomDomainBtn').addEventListener('click', async () => {
    const val = $('personCustomDomain').value.trim();
    if (!val) return;
    if (!allDomains().includes(val)) {
      state.settings.customDomains = [...(state.settings.customDomains || []), val];
      await persist();
    }
    personSelectedDomains.add(val);
    $('personCustomDomain').value = '';
    renderDomainPicker('personDomainPicker', personSelectedDomains);
  });

  // Forms
  $('eqStatusPills').addEventListener('click', (e) => { const btn = e.target.closest('.status-opt'); if (btn) setEqStatusPill(btn.dataset.val); });
  $('eqChannel').addEventListener('change', toggleHelpedByField);
  $('eqForm').addEventListener('submit', handleSaveEQ);
  $('deleteEqBtn').addEventListener('click', async () => {
    const id = $('eqId').value;
    if (!id || !confirm('Delete this EQ entry permanently?')) return;
    state.eqs = state.eqs.filter((e) => e.id !== id);
    await persist();
    closeModal('eqModal');
    renderAll();
    showToast('EQ deleted');
  });

  $('personForm').addEventListener('submit', handleSavePerson);
  $('deletePersonBtn').addEventListener('click', async () => {
    const id = $('personId').value;
    if (!id) return;
    if (!confirm('Delete this person from your directory? Their past EQ records remain in the Ledger.')) return;
    state.contacts = state.contacts.filter((c) => c.id !== id);
    state.favorsTaken = state.favorsTaken.filter((f) => f.contactId !== id);
    await persist();
    closeModal('personModal');
    renderAll();
    showToast('Person deleted');
  });

  $('favorForm').addEventListener('submit', handleSaveFavor);

  // Settings
  $('saveProfileSettingsBtn').addEventListener('click', async () => {
    state.settings.officerName = $('setOfficerName').value.trim();
    state.settings.division = $('setDivision').value.trim();
    await persist();
    applyHeader();
    showToast('Profile updated');
  });
  $('exportXlsxBtn').addEventListener('click', exportXlsx);
  $('exportCsvBtn').addEventListener('click', exportCsv);
  $('exportJsonBtn').addEventListener('click', exportJsonBackup);
  $('importJsonTriggerBtn').addEventListener('click', () => $('importJsonInput').click());
  $('importJsonInput').addEventListener('change', (e) => { handleImportJson(e.target.files?.[0]); e.target.value = ''; });

  $('setPinBtn').addEventListener('click', async () => {
    const pin = $('newPinInput').value.replace(/\D/g, '');
    if (pin.length !== 4) { showToast('Enter exactly 4 digits'); return; }
    const salt = uid('salt');
    state.settings.pinSalt = salt;
    state.settings.pinHash = await hashPin(pin, salt);
    await persist();
    applyHeader();
    refreshSettingsUI();
    showToast('4-digit privacy PIN enabled');
  });
  $('removePinBtn').addEventListener('click', async () => {
    if (!confirm('Disable the 4-digit PIN lock?')) return;
    state.settings.pinHash = '';
    state.settings.pinSalt = '';
    await persist();
    applyHeader();
    refreshSettingsUI();
    showToast('PIN lock disabled');
  });

  $('pinPad').addEventListener('click', (e) => {
    const key = e.target.closest('.pin-key');
    if (!key) return;
    if (key.dataset.digit !== undefined) handlePinDigit(key.dataset.digit);
    else if (key.dataset.action === 'clear') { currentPinBuffer = ''; updatePinDots(); }
    else if (key.dataset.action === 'back') { currentPinBuffer = currentPinBuffer.slice(0, -1); updatePinDots(); }
  });

  $('loadSampleBtn').addEventListener('click', handleLoadSampleData);
  $('checkUpdatesBtn').addEventListener('click', checkForAppUpdates);
  $('installUpdateBtn').addEventListener('click', startInstallUpdate);
  $('openUpdateBrowserBtn').addEventListener('click', () => {
    if (pendingUpdateInfo?.apkUrl) openExternal(pendingUpdateInfo.apkUrl);
  });
  $('wipeAllBtn').addEventListener('click', async () => {
    if (!confirm('Wipe ALL EQ records and contacts from this device?')) return;
    const theme = state.settings.theme;
    state = createEmptyState();
    state.settings.theme = theme;
    await persist();
    closeModal('settingsModal');
    renderAll();
    showToast('All data cleared');
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.autocomplete-wrap')) $('contactAutocomplete').classList.remove('open');
  });
}

function registerServiceWorker() {
  if (!isNativeAndroid() && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

async function init() {
  state = await loadState();
  applyTheme();
  applyHeader();
  bindEvents();
  renderAll();
  if (state.settings.pinHash) showPinLock();
  registerServiceWorker();
}

init();
