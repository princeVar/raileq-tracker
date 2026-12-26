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
import { buildCsvString, buildEQWorkbookBytes } from './xlsx-export.js';

const STATUS_META = {
  recommended: { label: 'Pending', cls: 'status-recommended' },
  done: { label: 'Done ✓', cls: 'status-done' },
  partial: { label: 'Partial ½', cls: 'status-partial' },
  not_done: { label: 'Not Done', cls: 'status-not_done' },
  cancelled: { label: 'Cancelled', cls: 'status-cancelled' }
};

let state = createEmptyState();
let activeTab = 'home';
let ledgerFilterStatus = 'all';
let ledgerFilterPeriod = 'all';
let ledgerFilterChannel = 'all';
let ledgerQuery = '';
let peopleDomainFilter = 'all';
let peopleQuery = '';
let peopleSort = 'done_desc';
let inlineSelectedDomains = new Set();
let personSelectedDomains = new Set();
let currentPinBuffer = '';
let toastTimer = null;

const $ = (id) => document.getElementById(id);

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
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateShort(iso) {
  if (!iso) return '—';
  const parts = iso.slice(0, 10).split('-');
  if (parts.length !== 3) return iso;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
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
  const custom = state.settings.customDomains || [];
  return [...new Set([...DEFAULT_DOMAINS, ...custom])];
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
  const paxHelped = eqs
    .filter((e) => e.status === 'done' || e.status === 'partial')
    .reduce((sum, e) => sum + Number(e.paxCount || 1), 0);
  const lastDate = eqs
    .map((e) => e.journeyDate || (e.createdAt || '').slice(0, 10))
    .filter(Boolean)
    .sort()
    .pop() || '';
  const favorsTaken = state.favorsTaken.filter((f) => f.contactId === contactId);
  const netGoodwill = effectiveDone - favorsTaken.length;
  return {
    eqs,
    recommended,
    done,
    partial,
    effectiveDone,
    pending,
    notDone,
    rate,
    paxHelped,
    lastDate,
    favorsTaken,
    netGoodwill
  };
}

function openModal(id) {
  $(id).classList.add('open');
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  $(id).classList.remove('open');
  const anyOpen = document.querySelector('.modal-backdrop.open');
  if (!anyOpen) document.body.style.overflow = '';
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
  $('headerTitle').textContent = name ? `${name} — RailEQ` : 'RailEQ Ledger';
  $('headerSubtitle').textContent = div || 'Private Offline EQ & Goodwill Bank';
  $('lockNowBtn').style.display = state.settings.pinHash ? 'grid' : 'none';
}

function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  const panel = $(`tab-${tabName}`);
  if (panel) panel.classList.add('active');
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  window.scrollTo({ top: 0, behavior: 'instant' });
  renderAll();
}

/* ==================== WHATSAPP REPLY HELPER ==================== */

function openWhatsAppStatus(eq) {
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
    statusLine = `EQ recommendation has been submitted for ${pnrTxt}${trainTxt}. Will update after charting.`;
  }

  if (phone.length >= 10) {
    const intl = phone.length === 10 ? `91${phone}` : phone;
    window.open(`https://wa.me/${intl}?text=${encodeURIComponent(statusLine)}`, '_blank', 'noopener');
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(statusLine).then(() => {
      showToast('WhatsApp update copied to clipboard');
    });
  } else {
    showToast(statusLine, 4000);
  }
}

/* ==================== RENDERING ==================== */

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
        <span>${last ? `Last backup was <strong>${daysAgo} days ago</strong>.` : 'No backup saved yet.'} Protect your local data.</span>
        <button class="banner-btn" id="bannerQuickBackup">Backup Now</button>
      `;
      $('bannerQuickBackup').addEventListener('click', exportJsonBackup);
    } else {
      backupBanner.classList.add('hidden');
    }
  } else {
    backupBanner.classList.add('hidden');
  }
}

function renderEQCard(eq, { showQuickResolve = false } = {}) {
  const contact = getContactById(eq.contactId);
  const personName = contact ? contact.name : (eq.contactNameSnapshot || 'Unknown Person');
  const subRole = contact
    ? [contact.designation, contact.org, contact.city].filter(Boolean).join(' · ')
    : '';
  const st = STATUS_META[eq.status] || STATUS_META.recommended;
  const today = todayIso();
  const isOverdue = eq.status === 'recommended' && eq.journeyDate && eq.journeyDate <= today;

  const metaTags = [];
  if (eq.pnr) metaTags.push(`<span class="meta-tag mono">PNR ${esc(eq.pnr)}</span>`);
  if (eq.trainNo) metaTags.push(`<span class="meta-tag">🚆 ${esc(eq.trainNo)}</span>`);
  if (eq.journeyDate) metaTags.push(`<span class="meta-tag">📅 ${esc(formatDateShort(eq.journeyDate))}</span>`);
  if (eq.travelClass) metaTags.push(`<span class="meta-tag">${esc(eq.travelClass)}</span>`);
  if (eq.paxCount) metaTags.push(`<span class="meta-tag">👤 ${Number(eq.paxCount)} pax</span>`);
  if (eq.route) metaTags.push(`<span class="meta-tag">${esc(eq.route)}</span>`);
  if (eq.channel) metaTags.push(`<span class="meta-tag">${esc(eq.channel)}</span>`);

  const passengerLine = eq.passengerName
    ? `<div class="eq-subline">Passenger: <strong>${esc(eq.passengerName)}</strong></div>`
    : '';
  const helpedByLine = eq.helpedBy
    ? `<div class="eq-subline">Via Colleague: <strong>${esc(eq.helpedBy)}</strong></div>`
    : '';

  const quickButtons = showQuickResolve
    ? `
      <div class="eq-actions">
        <button class="act-btn done" data-resolve-eq="${esc(eq.id)}" data-new-status="done">✓ Done</button>
        <button class="act-btn partial" data-resolve-eq="${esc(eq.id)}" data-new-status="partial">½ Partial</button>
        <button class="act-btn notdone" data-resolve-eq="${esc(eq.id)}" data-new-status="not_done">✕ Not Done</button>
      </div>
    `
    : `
      <div class="eq-actions">
        ${
          eq.status === 'recommended'
            ? `<button class="act-btn done" data-resolve-eq="${esc(eq.id)}" data-new-status="done">✓ Mark Done</button>`
            : `<button class="act-btn wa" data-wa-eq="${esc(eq.id)}">💬 WhatsApp Update</button>`
        }
        <button class="act-btn" data-edit-eq="${esc(eq.id)}">✎ Edit</button>
      </div>
    `;

  return `
    <article class="eq-card ${isOverdue ? 'overdue' : ''}" data-eq-card="${esc(eq.id)}">
      <div class="eq-top">
        <div style="min-width:0;flex:1;">
          <div class="eq-person">${esc(personName)}</div>
          ${subRole ? `<div class="eq-subline">${esc(subRole)}</div>` : ''}
          ${passengerLine}
          ${helpedByLine}
        </div>
        <span class="status-badge ${st.cls}">${st.label}</span>
      </div>
      ${metaTags.length ? `<div class="eq-meta">${metaTags.join('')}</div>` : ''}
      ${eq.notes ? `<div class="eq-notes">${esc(eq.notes)}</div>` : ''}
      ${quickButtons}
    </article>
  `;
}

function renderPersonCard(contact, stats = null) {
  const s = stats || getContactStats(contact.id);
  const roleParts = [contact.designation, contact.org, contact.city].filter(Boolean).join(' · ');
  const phoneDigits = (contact.phone || '').replace(/\D/g, '');
  const domainsHtml = (contact.domains || [])
    .map((d) => `<span class="domain-tag">${esc(d)}</span>`)
    .join('');
  const favorBadge = s.favorsTaken.length
    ? `<span class="domain-tag favor-tag">🤝 Help taken: ${s.favorsTaken.length}</span>`
    : '';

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
        ${phoneDigits ? `<a class="act-btn" href="tel:${esc(phoneDigits)}" data-stop-prop="1">📞 Call</a>` : ''}
        ${
          phoneDigits
            ? `<a class="act-btn wa" href="https://wa.me/${esc(phoneDigits.length === 10 ? '91' + phoneDigits : phoneDigits)}" target="_blank" rel="noopener" data-stop-prop="1">💬 WA</a>`
            : ''
        }
        <button class="act-btn" data-quick-eq-for="${esc(contact.id)}" data-stop-prop="1">+ EQ</button>
        <button class="act-btn" data-log-favor="${esc(contact.id)}" data-stop-prop="1">🤝 Help Taken</button>
      </div>
    </article>
  `;
}

function renderHome() {
  renderBanners();

  const totalRec = state.eqs.length;
  const totalDone = state.eqs.filter((e) => e.status === 'done').length;
  const totalPartial = state.eqs.filter((e) => e.status === 'partial').length;
  const totalPending = state.eqs.filter((e) => e.status === 'recommended').length;
  const totalNotDone = state.eqs.filter((e) => e.status === 'not_done').length;
  const resolved = totalDone + totalPartial + totalNotDone;
  const successPct = resolved ? Math.round(((totalDone + totalPartial) / resolved) * 100) : 0;

  const thisMonthPrefix = todayIso().slice(0, 7);
  const monthEqs = state.eqs.filter((e) => (e.journeyDate || e.createdAt || '').startsWith(thisMonthPrefix));
  const monthDone = monthEqs.filter((e) => e.status === 'done' || e.status === 'partial').length;

  $('kpiGrid').innerHTML = `
    <div class="kpi-card highlight">
      <div class="kpi-label">EQs Recommended</div>
      <div class="kpi-value">${totalRec}</div>
      <div class="kpi-sub">${monthEqs.length} this month</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">EQs Done</div>
      <div class="kpi-value" style="color:var(--done-text);">${totalDone + totalPartial}</div>
      <div class="kpi-sub">${resolved ? `${successPct}% success · ${monthDone} this mo` : 'No resolved yet'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Pending Charting</div>
      <div class="kpi-value" style="color:var(--pending-text);">${totalPending}</div>
      <div class="kpi-sub">${totalPending ? 'Tap Done / Not Done below' : 'All caught up'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">People Obliged</div>
      <div class="kpi-value">${state.contacts.length}</div>
      <div class="kpi-sub">${state.favorsTaken.length} favors taken back</div>
    </div>
  `;

  // Pending badge
  $('pendingCountPill').textContent = String(totalPending);
  const navBadge = $('navPendingBadge');
  navBadge.textContent = String(totalPending);
  navBadge.classList.toggle('visible', totalPending > 0);

  // Pending queue sorted by earliest journey date first
  const pendingList = state.eqs
    .filter((e) => e.status === 'recommended')
    .sort((a, b) => (a.journeyDate || '9999').localeCompare(b.journeyDate || '9999'));

  if (!pendingList.length) {
    if (!state.eqs.length) {
      $('pendingQueue').innerHTML = `
        <div class="empty-state">
          <h3>Welcome to RailEQ</h3>
          <p>Tap the gold <strong>+</strong> button below to paste a WhatsApp EQ request, or load realistic demo data to explore.</p>
          <div class="btn-row" style="max-width:340px;margin:0 auto;">
            <button class="primary-btn gold" id="emptyAddFirstBtn">+ Log First EQ</button>
            <button class="secondary-btn" id="emptyLoadSampleBtn">Try Demo Data</button>
          </div>
        </div>
      `;
      $('emptyAddFirstBtn')?.addEventListener('click', () => openEQModal());
      $('emptyLoadSampleBtn')?.addEventListener('click', handleLoadSampleData);
    } else {
      $('pendingQueue').innerHTML = `
        <div class="panel-card muted" style="text-align:center;padding:18px;">
          ✓ No pending EQs awaiting chart confirmation.
        </div>
      `;
    }
  } else {
    $('pendingQueue').innerHTML = pendingList
      .slice(0, 6)
      .map((e) => renderEQCard(e, { showQuickResolve: true }))
      .join('');
  }

  // Top goodwill contacts
  const ranked = state.contacts
    .map((c) => ({ contact: c, stats: getContactStats(c.id) }))
    .filter((x) => x.stats.recommended > 0)
    .sort((a, b) => b.stats.effectiveDone - a.stats.effectiveDone || b.stats.recommended - a.stats.recommended)
    .slice(0, 4);

  if (!ranked.length) {
    $('topContactsList').innerHTML = `
      <div class="panel-card muted" style="text-align:center;padding:16px;">
        People you oblige will automatically rank here by goodwill.
      </div>
    `;
  } else {
    $('topContactsList').innerHTML = ranked.map((x) => renderPersonCard(x.contact, x.stats)).join('');
  }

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
        .map(
          ([ch, v]) => `
        <div class="bar-row">
          <div class="bar-label" title="${esc(ch)}">${esc(ch)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round((v.rec / maxCh) * 100)}%"></div></div>
          <div class="bar-val">${v.done}/${v.rec}</div>
        </div>`
        )
        .join('')
    : '<div class="muted" style="text-align:center;">No channel data yet.</div>';
}

function renderHomeQuickSearch() {
  const q = $('homeQuickSearch').value.trim().toLowerCase();
  $('homeSearchClear').classList.toggle('visible', q.length > 0);
  const box = $('homeQuickResults');
  if (!q) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  const matches = state.contacts
    .filter((c) => {
      const hay = [c.name, c.designation, c.org, c.city, c.phone, c.notes, ...(c.domains || [])]
        .join(' ')
        .toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    })
    .map((c) => ({ contact: c, stats: getContactStats(c.id) }))
    .sort((a, b) => b.stats.effectiveDone - a.stats.effectiveDone);

  box.classList.remove('hidden');
  if (!matches.length) {
    box.innerHTML = `<div class="panel-card muted">No contacts matched "<strong>${esc(q)}</strong>".</div>`;
    return;
  }
  box.innerHTML = matches.slice(0, 5).map((x) => renderPersonCard(x.contact, x.stats)).join('');
}

function renderLedger() {
  // Populate channel select once keeping selection
  const chSelect = $('ledgerChannelFilter');
  const existingVal = ledgerFilterChannel;
  const channels = [...new Set([...DEFAULT_CHANNELS, ...state.eqs.map((e) => e.channel).filter(Boolean)])];
  chSelect.innerHTML =
    '<option value="all">All Channels</option>' +
    channels.map((ch) => `<option value="${esc(ch)}">${esc(ch)}</option>`).join('');
  chSelect.value = existingVal;

  const q = ledgerQuery.trim().toLowerCase();
  const now = new Date();
  const monthPrefix = todayIso().slice(0, 7);
  const yearPrefix = todayIso().slice(0, 4);
  const ninetyDaysAgo = new Date(now.getTime() - 90 * 86400000).toISOString().slice(0, 10);

  const filtered = state.eqs
    .filter((e) => {
      if (ledgerFilterStatus !== 'all' && e.status !== ledgerFilterStatus) return false;
      if (ledgerFilterChannel !== 'all' && (e.channel || 'Own Division') !== ledgerFilterChannel) return false;

      const refDate = (e.journeyDate || e.createdAt || '').slice(0, 10);
      if (ledgerFilterPeriod === 'month' && !refDate.startsWith(monthPrefix)) return false;
      if (ledgerFilterPeriod === 'year' && !refDate.startsWith(yearPrefix)) return false;
      if (ledgerFilterPeriod === '90d' && refDate < ninetyDaysAgo) return false;

      if (q) {
        const c = getContactById(e.contactId);
        const hay = [
          e.pnr,
          e.trainNo,
          e.route,
          e.passengerName,
          e.channel,
          e.helpedBy,
          e.notes,
          e.journeyDate,
          c?.name,
          c?.designation,
          c?.org,
          c?.city,
          ...(c?.domains || [])
        ]
          .join(' ')
          .toLowerCase();
        if (!q.split(/\s+/).every((tok) => hay.includes(tok))) return false;
      }
      return true;
    })
    .sort((a, b) => (b.journeyDate || b.createdAt || '').localeCompare(a.journeyDate || a.createdAt || ''));

  const doneCount = filtered.filter((e) => e.status === 'done' || e.status === 'partial').length;
  $('ledgerSummaryLine').textContent = `Showing ${filtered.length} EQ${filtered.length === 1 ? '' : 's'} · ${doneCount} done`;

  if (!filtered.length) {
    $('ledgerList').innerHTML = `
      <div class="empty-state">
        <h3>No matching EQs</h3>
        <p>Adjust your filters or tap <strong>+</strong> to log a new EQ request.</p>
      </div>
    `;
    return;
  }

  $('ledgerList').innerHTML = filtered.map((e) => renderEQCard(e)).join('');
}

function renderPeople() {
  // Domain filter chips
  const usedDomains = new Set();
  state.contacts.forEach((c) => (c.domains || []).forEach((d) => usedDomains.add(d)));
  const chipList = ['all', ...DEFAULT_DOMAINS.filter((d) => usedDomains.has(d) || ['Medical / Hospital', 'Police (IPS)', 'Civil Admin (IAS)', 'Railways', 'Judiciary / Legal'].includes(d)), ...[...usedDomains].filter((d) => !DEFAULT_DOMAINS.includes(d))];
  const uniqueChips = [...new Set(chipList)];

  $('domainChips').innerHTML = uniqueChips
    .map(
      (d) =>
        `<button class="chip ${peopleDomainFilter === d ? 'active' : ''}" data-domain="${esc(d)}">${
          d === 'all' ? 'All Domains' : esc(d)
        }</button>`
    )
    .join('');

  const q = peopleQuery.trim().toLowerCase();
  const rows = state.contacts
    .filter((c) => {
      if (peopleDomainFilter !== 'all' && !(c.domains || []).includes(peopleDomainFilter)) return false;
      if (q) {
        const hay = [c.name, c.designation, c.org, c.city, c.phone, c.notes, ...(c.domains || [])]
          .join(' ')
          .toLowerCase();
        if (!q.split(/\s+/).every((tok) => hay.includes(tok))) return false;
      }
      return true;
    })
    .map((c) => ({ contact: c, stats: getContactStats(c.id) }));

  rows.sort((a, b) => {
    switch (peopleSort) {
      case 'rec_desc':
        return b.stats.recommended - a.stats.recommended || b.stats.effectiveDone - a.stats.effectiveDone;
      case 'recent':
        return (b.stats.lastDate || '').localeCompare(a.stats.lastDate || '');
      case 'net_goodwill':
        return b.stats.netGoodwill - a.stats.netGoodwill || b.stats.effectiveDone - a.stats.effectiveDone;
      case 'name_asc':
        return (a.contact.name || '').localeCompare(b.contact.name || '');
      case 'done_desc':
      default:
        return b.stats.effectiveDone - a.stats.effectiveDone || b.stats.recommended - a.stats.recommended;
    }
  });

  $('peopleSummaryLine').textContent = `${rows.length} contact${rows.length === 1 ? '' : 's'} in your Goodwill Bank`;

  if (!rows.length) {
    $('peopleList').innerHTML = `
      <div class="empty-state">
        <h3>No contacts found</h3>
        <p>Add someone directly or log an EQ — contacts are built automatically.</p>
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
      <div class="kpi-label">Overall Success Rate</div>
      <div class="kpi-value">${rate}%</div>
      <div class="kpi-sub">${done} full + ${partial} partial / ${resolved} resolved</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Passengers Helped</div>
      <div class="kpi-value">${totalPax}</div>
      <div class="kpi-sub">Confirmed berths/seats</div>
    </div>
  `;

  // Monthly chart (last 6 months with data)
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
          const label = new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString('en-IN', {
            month: 'short',
            year: 'numeric'
          });
          return `
            <div class="bar-row">
              <div class="bar-label">${esc(label)}</div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.round((v.rec / maxM) * 100)}%"></div></div>
              <div class="bar-val">${v.done}/${v.rec}</div>
            </div>`;
        })
        .join('')
    : '<div class="muted" style="text-align:center;">Log EQs to see monthly trends.</div>';

  // Goodwill by domain
  const domMap = new Map();
  for (const c of state.contacts) {
    const s = getContactStats(c.id);
    const doms = (c.domains && c.domains.length) ? c.domains : ['Untagged'];
    for (const d of doms) {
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
        .map(
          ([d, v]) => `
        <div class="bar-row">
          <div class="bar-label" title="${esc(d)}">${esc(d)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${v.done ? Math.round((v.done / maxDom) * 100) : 0}%;${v.done ? '' : 'min-width:0;'}"></div></div>
          <div class="bar-val">${v.done} EQ · ${v.people}p</div>
        </div>`
        )
        .join('')
    : '<div class="muted" style="text-align:center;">Tag contacts with help domains to view your network reach.</div>';

  // Cross-zone colleagues who helped you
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
        .map(
          ([name, v]) => `
        <div class="bar-row" style="margin-bottom:6px;">
          <div class="bar-label" style="width:auto;flex:1;"><strong>${esc(name)}</strong></div>
          <div class="bar-val" style="width:auto;">${v.done}/${v.total} cleared</div>
        </div>`
        )
        .join('')
    : '<div class="muted" style="text-align:center;">When you log an EQ via another zone/colleague, their name appears here so you remember who helped you.</div>';
}

function renderAll() {
  applyHeader();
  if (activeTab === 'home') {
    renderHome();
    renderHomeQuickSearch();
  } else if (activeTab === 'ledger') {
    renderLedger();
  } else if (activeTab === 'people') {
    renderPeople();
  } else if (activeTab === 'stats') {
    renderStats();
  }
  // Always keep pending nav badge updated
  const pendingCount = state.eqs.filter((e) => e.status === 'recommended').length;
  const navBadge = $('navPendingBadge');
  navBadge.textContent = String(pendingCount);
  navBadge.classList.toggle('visible', pendingCount > 0);
}

/* ==================== EQ MODAL & SMART PARSER ==================== */

function renderDomainPicker(containerId, selectedSet) {
  const container = $(containerId);
  container.innerHTML = allDomains()
    .map(
      (d) =>
        `<button type="button" class="domain-opt ${selectedSet.has(d) ? 'selected' : ''}" data-pick-domain="${esc(d)}">${esc(d)}</button>`
    )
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

function openEQModal({ eqId = '', preselectContactId = '' } = {}) {
  const isEdit = Boolean(eqId);
  const existing = isEdit ? state.eqs.find((e) => e.id === eqId) : null;

  $('eqModalTitle').textContent = isEdit ? 'Edit EQ Entry' : 'Log EQ Request';
  $('whatsappPasteSection').classList.toggle('hidden', isEdit);
  $('deleteEqBtn').classList.toggle('hidden', !isEdit);
  $('waRawInput').value = '';
  $('parseStatus').textContent = '';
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
  openModal('eqModal');
}

function runSmartParse(rawText) {
  const parsed = parseWhatsAppEQ(rawText, state.contacts);
  const foundLabels = [];

  if (parsed.pnr) {
    $('eqPnr').value = parsed.pnr;
    foundLabels.push(`PNR ${parsed.pnr}`);
  }
  if (parsed.trainNo) {
    $('eqTrainNo').value = parsed.trainNo;
    foundLabels.push(`Train ${parsed.trainNo}`);
  }
  if (parsed.journeyDate) {
    $('eqJourneyDate').value = parsed.journeyDate;
    foundLabels.push(formatDateShort(parsed.journeyDate));
  }
  if (parsed.travelClass) {
    $('eqClass').value = parsed.travelClass;
    foundLabels.push(parsed.travelClass);
  }
  if (parsed.paxCount && parsed.paxCount > 1) {
    $('eqPax').value = parsed.paxCount;
    foundLabels.push(`${parsed.paxCount} pax`);
  }
  if (parsed.route) {
    $('eqRoute').value = parsed.route;
    foundLabels.push(parsed.route);
  }
  if (parsed.passengerName) {
    $('eqPassenger').value = parsed.passengerName;
  }
  if (parsed.channel) {
    const mapped = parsed.channel === 'Via Colleague' ? 'Via Colleague (Other Zone)' : parsed.channel;
    if (DEFAULT_CHANNELS.includes(mapped)) {
      $('eqChannel').value = mapped;
      toggleHelpedByField();
    }
  }
  if (parsed.phone && !$('inlinePhone').value) {
    $('inlinePhone').value = parsed.phone;
  }
  if (parsed.matchedContact && !$('eqContactId').value) {
    $('eqContactId').value = parsed.matchedContact.id;
    $('eqContactSearch').value = parsed.matchedContact.name;
    foundLabels.push(`Matched: ${parsed.matchedContact.name}`);
  }

  $('parseStatus').textContent = foundLabels.length
    ? `✓ Auto-filled: ${foundLabels.join(' · ')}`
    : rawText.trim()
      ? 'No standard PNR/Train pattern detected — fill manually below.'
      : '';
}

function renderContactAutocomplete() {
  const q = $('eqContactSearch').value.trim();
  const qLower = q.toLowerCase();
  const list = $('contactAutocomplete');

  const matches = state.contacts
    .filter((c) => {
      if (!qLower) return true;
      return [c.name, c.designation, c.org, c.city, ...(c.domains || [])]
        .join(' ')
        .toLowerCase()
        .includes(qLower);
    })
    .slice(0, 6);

  const exactMatch = state.contacts.some((c) => c.name.toLowerCase() === qLower);

  let html = matches
    .map(
      (c) => `
      <button type="button" class="ac-item" data-pick-contact="${esc(c.id)}">
        <span class="ac-item-title">${esc(c.name)}</span>
        <span class="ac-item-sub">${esc([c.designation, c.org, c.city].filter(Boolean).join(' · ') || 'Existing contact')}</span>
      </button>`
    )
    .join('');

  if (q && !exactMatch) {
    html += `
      <button type="button" class="ac-item create-new" data-create-inline="${esc(q)}">
        + Add "${esc(q)}" as a new person
      </button>
    `;
  }

  if (!html) {
    list.classList.remove('open');
    return;
  }

  list.innerHTML = html;
  list.classList.add('open');
}

async function handleSaveEQ(e) {
  e.preventDefault();
  const nameInput = $('eqContactSearch').value.trim();
  if (!nameInput) {
    showToast('Please enter the Obliged Person name');
    $('eqContactSearch').focus();
    return;
  }

  let contactId = $('eqContactId').value.trim();
  let contact = contactId ? getContactById(contactId) : null;

  // If typed name doesn't match selected contact, try exact match or create new person automatically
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
  const payload = {
    contactId,
    contactNameSnapshot: contact.name,
    pnr: $('eqPnr').value.replace(/\D/g, '').slice(0, 10),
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
      state.eqs[idx] = { ...state.eqs[idx], ...payload, updatedAt: new Date().toISOString() };
    }
    showToast('EQ updated');
  } else {
    state.eqs.unshift({
      id: uid('eq'),
      ...payload,
      createdAt: new Date().toISOString()
    });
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
  eq.updatedAt = new Date().toISOString();
  await persist();
  renderAll();
  const label = STATUS_META[newStatus]?.label || newStatus;
  showToast(`Marked as ${label}`);
}

/* ==================== PERSON & PROFILE MODALS ==================== */

function openPersonModal(personId = '') {
  const existing = personId ? getContactById(personId) : null;
  $('personModalTitle').textContent = existing ? 'Edit Person' : 'Add Person to Goodwill Bank';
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
  if (!name) {
    showToast('Please enter a name');
    $('personName').focus();
    return;
  }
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
      // Update name snapshot on linked EQs
      state.eqs.forEach((eq) => {
        if (eq.contactId === id) eq.contactNameSnapshot = name;
      });
    }
    showToast('Contact updated');
  } else {
    state.contacts.unshift({
      id: uid('ct'),
      ...data,
      createdAt: new Date().toISOString()
    });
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
    ? s.eqs
        .sort((a, b) => (b.journeyDate || b.createdAt || '').localeCompare(a.journeyDate || a.createdAt || ''))
        .map((eq) => renderEQCard(eq))
        .join('')
    : '<div class="muted">No EQs logged for this person yet.</div>';

  const favorsHtml = s.favorsTaken.length
    ? s.favorsTaken
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
        .map(
          (f) => `
        <div class="panel-card" style="padding:10px 12px;">
          <div style="display:flex;justify-content:space-between;gap:8px;">
            <strong>${esc(f.summary)}</strong>
            <span class="muted" style="font-size:12px;">${esc(formatDateShort(f.date))}</span>
          </div>
          ${f.notes ? `<div class="muted" style="margin-top:4px;">${esc(f.notes)}</div>` : ''}
          <div style="margin-top:6px;text-align:right;">
            <button class="muted" style="font-size:12px;color:var(--notdone-text);font-weight:700;" data-delete-favor="${esc(f.id)}" data-profile-id="${esc(c.id)}">Remove</button>
          </div>
        </div>`
        )
        .join('')
    : '<div class="muted">No favors taken back logged yet.</div>';

  $('profileBody').innerHTML = `
    <div class="profile-hero">
      <div class="person-avatar" style="width:52px;height:52px;font-size:18px;">${esc(getInitials(c.name))}</div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:18px;font-weight:800;">${esc(c.name)}</div>
        ${roleParts ? `<div class="muted">${esc(roleParts)}</div>` : ''}
        ${c.phone ? `<div class="muted" style="font-size:12.5px;">📞 ${esc(c.phone)}</div>` : ''}
      </div>
    </div>

    ${
      (c.domains || []).length
        ? `<div class="domain-tags" style="margin-bottom:14px;">${c.domains
            .map((d) => `<span class="domain-tag">${esc(d)}</span>`)
            .join('')}</div>`
        : ''
    }

    <div class="profile-stats">
      <div class="mini-stat">
        <div class="num">${s.recommended}</div>
        <div class="lbl">EQs Rec.</div>
      </div>
      <div class="mini-stat">
        <div class="num" style="color:var(--done-text);">${s.effectiveDone}</div>
        <div class="lbl">EQs Done</div>
      </div>
      <div class="mini-stat">
        <div class="num" style="color:var(--partial-text);">${s.favorsTaken.length}</div>
        <div class="lbl">Help Taken</div>
      </div>
    </div>

    ${c.notes ? `<div class="eq-notes" style="margin-bottom:14px;">${esc(c.notes)}</div>` : ''}

    <div class="btn-row" style="margin-bottom:14px;">
      ${phoneDigits ? `<a class="secondary-btn" href="tel:${esc(phoneDigits)}">📞 Call</a>` : ''}
      ${
        phoneDigits
          ? `<a class="secondary-btn" href="https://wa.me/${esc(phoneDigits.length === 10 ? '91' + phoneDigits : phoneDigits)}" target="_blank" rel="noopener">💬 WhatsApp</a>`
          : ''
      }
      <button class="primary-btn" id="profileAddEqBtn">+ Log EQ</button>
    </div>

    <div class="btn-row" style="margin-bottom:14px;">
      <button class="secondary-btn" id="profileLogFavorBtn">🤝 Log Help Taken</button>
      <button class="secondary-btn" id="profileEditPersonBtn">✎ Edit Details</button>
    </div>

    <div class="divider"></div>
    <h4 style="margin:0 0 10px;">Help Taken Back (${s.favorsTaken.length})</h4>
    <div class="card-list" style="margin-bottom:16px;">${favorsHtml}</div>

    <div class="divider"></div>
    <h4 style="margin:0 0 10px;">EQ History (${s.eqs.length})</h4>
    <div class="card-list">${eqHistoryHtml}</div>
  `;

  $('profileAddEqBtn').addEventListener('click', () => {
    closeModal('profileModal');
    openEQModal({ preselectContactId: c.id });
  });
  $('profileLogFavorBtn').addEventListener('click', () => {
    closeModal('profileModal');
    openFavorModal(c.id);
  });
  $('profileEditPersonBtn').addEventListener('click', () => {
    closeModal('profileModal');
    openPersonModal(c.id);
  });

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
  if (!summary) {
    showToast('Please describe the help received');
    return;
  }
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

/* ==================== EXPORT / BACKUP / SETTINGS / PIN ==================== */

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 500);
}

async function exportXlsx() {
  const bytes = buildEQWorkbookBytes(state);
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  downloadBlob(blob, `RailEQ_Ledger_${todayIso()}.xlsx`);
  state.settings.lastBackupAt = new Date().toISOString();
  await persist();
  renderBanners();
  showToast('Excel workbook (.xlsx) downloaded');
}

function exportCsv() {
  const contactMap = new Map(state.contacts.map((c) => [c.id, c]));
  const rows = [
    ['Logged Date', 'Obliged Person', 'Designation', 'Org', 'City', 'PNR', 'Train No', 'Journey Date', 'Class', 'Pax', 'Route', 'Passenger', 'Channel', 'Helped By', 'Status', 'Notes'],
    ...state.eqs.map((e) => {
      const c = contactMap.get(e.contactId);
      return [
        (e.createdAt || '').slice(0, 10),
        c?.name || e.contactNameSnapshot || '',
        c?.designation || '',
        c?.org || '',
        c?.city || '',
        e.pnr || '',
        e.trainNo || '',
        e.journeyDate || '',
        e.travelClass || '',
        e.paxCount || 1,
        e.route || '',
        e.passengerName || '',
        e.channel || '',
        e.helpedBy || '',
        e.status || '',
        e.notes || ''
      ];
    })
  ];
  const csv = buildCsvString(rows);
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `RailEQ_Ledger_${todayIso()}.csv`);
  showToast('CSV exported');
}

async function exportJsonBackup() {
  state.settings.lastBackupAt = new Date().toISOString();
  await persist();
  const payload = JSON.stringify(state, null, 2);
  downloadBlob(new Blob([payload], { type: 'application/json' }), `RailEQ_Backup_${todayIso()}.json`);
  renderBanners();
  refreshSettingsUI();
  showToast('Full JSON backup downloaded');
}

async function handleImportJson(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed.contacts) || !Array.isArray(parsed.eqs)) {
      showToast('Invalid RailEQ backup file');
      return;
    }
    const replace = confirm(
      `Backup contains ${parsed.eqs.length} EQs and ${parsed.contacts.length} people.\n\nPress OK to REPLACE current data, or Cancel to MERGE with current data.`
    );
    if (replace) {
      state = {
        ...createEmptyState(),
        ...parsed,
        settings: { ...state.settings, ...(parsed.settings || {}) }
      };
    } else {
      const existingContactIds = new Set(state.contacts.map((c) => c.id));
      const existingEqIds = new Set(state.eqs.map((e) => e.id));
      const existingFavorIds = new Set(state.favorsTaken.map((f) => f.id));
      parsed.contacts.forEach((c) => {
        if (!existingContactIds.has(c.id)) state.contacts.push(c);
      });
      parsed.eqs.forEach((e) => {
        if (!existingEqIds.has(e.id)) state.eqs.push(e);
      });
      (parsed.favorsTaken || []).forEach((f) => {
        if (!existingFavorIds.has(f.id)) state.favorsTaken.push(f);
      });
    }
    await persist();
    applyTheme();
    renderAll();
    closeModal('settingsModal');
    showToast('Backup restored successfully');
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
    ? 'PIN Lock is ACTIVE. App locks when reopened or via the lock icon.'
    : 'No PIN set. Add a 4-digit PIN to keep your EQ & contact list private.';
  $('removePinBtn').classList.toggle('hidden', !hasPin);
  $('newPinInput').value = '';
}

async function handleLoadSampleData() {
  const sample = buildSampleData();
  state.contacts = [...sample.contacts, ...state.contacts.filter((c) => !c.isSample)];
  state.eqs = [...sample.eqs, ...state.eqs.filter((e) => !e.isSample)];
  state.favorsTaken = [...sample.favorsTaken, ...state.favorsTaken.filter((f) => !f.isSample)];
  await persist();
  closeModal('settingsModal');
  renderAll();
  showToast('Demo data loaded — explore freely!');
}

async function handleClearSampleData() {
  state.eqs = state.eqs.filter((e) => !e.isSample);
  state.favorsTaken = state.favorsTaken.filter((f) => !f.isSample);
  const referencedIds = new Set([
    ...state.eqs.map((e) => e.contactId),
    ...state.favorsTaken.map((f) => f.contactId)
  ]);
  state.contacts = state.contacts
    .filter((c) => !c.isSample || referencedIds.has(c.id))
    .map((c) => (c.isSample && referencedIds.has(c.id) ? { ...c, isSample: false } : c));
  await persist();
  renderAll();
  showToast('Sample data cleared');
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
  const dots = $('pinDots').querySelectorAll('.pin-dot');
  dots.forEach((d, idx) => d.classList.toggle('filled', idx < currentPinBuffer.length));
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
      $('pinError').textContent = 'Incorrect PIN. Try again.';
      currentPinBuffer = '';
      setTimeout(updatePinDots, 200);
    }
  }
}

/* ==================== EVENT WIRING ==================== */

function bindEvents() {
  // Bottom nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  $('fabAddEQ').addEventListener('click', () => openEQModal());
  $('viewAllPendingBtn').addEventListener('click', () => {
    ledgerFilterStatus = 'recommended';
    document.querySelectorAll('#ledgerStatusChips .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.status === 'recommended');
    });
    switchTab('ledger');
  });
  $('viewAllPeopleBtn').addEventListener('click', () => switchTab('people'));

  // Header actions
  $('themeToggleBtn').addEventListener('click', async () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    await persist();
  });
  $('lockNowBtn').addEventListener('click', showPinLock);
  $('openSettingsBtn').addEventListener('click', () => {
    refreshSettingsUI();
    openModal('settingsModal');
  });
  $('clearSampleBannerBtn').addEventListener('click', handleClearSampleData);

  // Home quick search
  $('homeQuickSearch').addEventListener('input', renderHomeQuickSearch);
  $('homeSearchClear').addEventListener('click', () => {
    $('homeQuickSearch').value = '';
    renderHomeQuickSearch();
  });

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
  $('ledgerPeriodFilter').addEventListener('change', (e) => {
    ledgerFilterPeriod = e.target.value;
    renderLedger();
  });
  $('ledgerChannelFilter').addEventListener('change', (e) => {
    ledgerFilterChannel = e.target.value;
    renderLedger();
  });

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
  $('peopleSort').addEventListener('change', (e) => {
    peopleSort = e.target.value;
    renderPeople();
  });
  $('addPersonBtn').addEventListener('click', () => openPersonModal());

  // Stats quick export
  $('quickExportXlsxBtn').addEventListener('click', exportXlsx);
  $('quickBackupJsonBtn').addEventListener('click', exportJsonBackup);

  // Delegated card actions across app + profile modal
  document.addEventListener('click', async (e) => {
    // Modal close buttons & backdrop click
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.close);
      return;
    }
    if (e.target.classList.contains('modal-backdrop')) {
      closeModal(e.target.id);
      return;
    }

    // Quick resolve EQ
    const resolveBtn = e.target.closest('[data-resolve-eq]');
    if (resolveBtn) {
      e.stopPropagation();
      await handleQuickResolveEQ(resolveBtn.dataset.resolveEq, resolveBtn.dataset.newStatus);
      return;
    }

    // WhatsApp update for EQ
    const waBtn = e.target.closest('[data-wa-eq]');
    if (waBtn) {
      e.stopPropagation();
      const eq = state.eqs.find((x) => x.id === waBtn.dataset.waEq);
      if (eq) openWhatsAppStatus(eq);
      return;
    }

    // Edit EQ
    const editEqBtn = e.target.closest('[data-edit-eq]');
    if (editEqBtn) {
      e.stopPropagation();
      closeModal('profileModal');
      openEQModal({ eqId: editEqBtn.dataset.editEq });
      return;
    }

    // Delete favor entry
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

    // Quick + EQ for person
    const quickEqBtn = e.target.closest('[data-quick-eq-for]');
    if (quickEqBtn) {
      e.stopPropagation();
      openEQModal({ preselectContactId: quickEqBtn.dataset.quickEqFor });
      return;
    }

    // Log help taken
    const favorBtn = e.target.closest('[data-log-favor]');
    if (favorBtn) {
      e.stopPropagation();
      openFavorModal(favorBtn.dataset.logFavor);
      return;
    }

    // Stop propagation on tel/wa links inside person cards
    if (e.target.closest('[data-stop-prop]')) {
      return;
    }

    // Open person profile
    const personCard = e.target.closest('[data-open-profile]');
    if (personCard) {
      openProfileModal(personCard.dataset.openProfile);
    }
  });

  // WhatsApp Smart Paste
  $('waRawInput').addEventListener('input', (e) => runSmartParse(e.target.value));
  $('clipboardPasteBtn').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        showToast('Clipboard is empty');
        return;
      }
      $('waRawInput').value = text;
      runSmartParse(text);
    } catch {
      showToast('Tap inside the box and paste directly');
      $('waRawInput').focus();
    }
  });

  // Contact autocomplete in EQ modal
  $('eqContactSearch').addEventListener('focus', renderContactAutocomplete);
  $('eqContactSearch').addEventListener('input', () => {
    $('eqContactId').value = '';
    renderContactAutocomplete();
  });
  $('contactAutocomplete').addEventListener('click', (e) => {
    const pick = e.target.closest('[data-pick-contact]');
    if (pick) {
      const c = getContactById(pick.dataset.pickContact);
      if (c) {
        $('eqContactId').value = c.id;
        $('eqContactSearch').value = c.name;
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
  $('cancelInlineContact').addEventListener('click', () => {
    $('inlineNewContactBox').classList.add('hidden');
  });

  // Domain pickers
  $('inlineDomainPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-domain]');
    if (!btn) return;
    const d = btn.dataset.pickDomain;
    if (inlineSelectedDomains.has(d)) inlineSelectedDomains.delete(d);
    else inlineSelectedDomains.add(d);
    btn.classList.toggle('selected');
  });
  $('personDomainPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-domain]');
    if (!btn) return;
    const d = btn.dataset.pickDomain;
    if (personSelectedDomains.has(d)) personSelectedDomains.delete(d);
    else personSelectedDomains.add(d);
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

  // EQ Form status pills & channel
  $('eqStatusPills').addEventListener('click', (e) => {
    const btn = e.target.closest('.status-opt');
    if (btn) setEqStatusPill(btn.dataset.val);
  });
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

  // Person Form
  $('personForm').addEventListener('submit', handleSavePerson);
  $('deletePersonBtn').addEventListener('click', async () => {
    const id = $('personId').value;
    if (!id) return;
    const linked = state.eqs.filter((e) => e.contactId === id).length;
    const msg = linked
      ? `Delete this person? Their ${linked} EQ record(s) will remain in the Ledger with their name saved.`
      : 'Delete this person from your directory?';
    if (!confirm(msg)) return;
    state.contacts = state.contacts.filter((c) => c.id !== id);
    state.favorsTaken = state.favorsTaken.filter((f) => f.contactId !== id);
    await persist();
    closeModal('personModal');
    renderAll();
    showToast('Person deleted');
  });

  // Favor Form
  $('favorForm').addEventListener('submit', handleSaveFavor);

  // Settings Actions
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
  $('importJsonInput').addEventListener('change', (e) => {
    handleImportJson(e.target.files?.[0]);
    e.target.value = '';
  });

  // PIN Settings
  $('setPinBtn').addEventListener('click', async () => {
    const pin = $('newPinInput').value.replace(/\D/g, '');
    if (pin.length !== 4) {
      showToast('Enter exactly 4 digits');
      return;
    }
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

  // PIN keypad
  $('pinPad').addEventListener('click', (e) => {
    const key = e.target.closest('.pin-key');
    if (!key) return;
    if (key.dataset.digit !== undefined) {
      handlePinDigit(key.dataset.digit);
    } else if (key.dataset.action === 'clear') {
      currentPinBuffer = '';
      updatePinDots();
    } else if (key.dataset.action === 'back') {
      currentPinBuffer = currentPinBuffer.slice(0, -1);
      updatePinDots();
    }
  });

  // Sample & Wipe
  $('loadSampleBtn').addEventListener('click', handleLoadSampleData);
  $('wipeAllBtn').addEventListener('click', async () => {
    if (!confirm('Wipe ALL EQ records and contacts from this device? Make sure you downloaded a backup first.')) return;
    const theme = state.settings.theme;
    state = createEmptyState();
    state.settings.theme = theme;
    await persist();
    closeModal('settingsModal');
    renderAll();
    showToast('All data cleared');
  });

  // Close autocomplete on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.autocomplete-wrap')) {
      $('contactAutocomplete').classList.remove('open');
    }
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Non-fatal in dev
    });
  }
}

async function init() {
  state = await loadState();
  applyTheme();
  applyHeader();
  bindEvents();
  renderAll();
  if (state.settings.pinHash) {
    showPinLock();
  }
  registerServiceWorker();
}

init();
