/**
 * Local-First Storage Engine (IndexedDB primary + localStorage mirror/fallback)
 * 100% private: data never leaves the user's device unless exported manually.
 */

const DB_NAME = 'RailEQ_DB_v1';
const DB_VERSION = 1;
const STORE_NAME = 'state';
const STATE_KEY = 'raileq_app_state';
const LS_KEY = 'raileq_app_state_mirror_v1';

export const DEFAULT_DOMAINS = [
  'Medical / Hospital',
  'Civil Admin (IAS)',
  'Police (IPS)',
  'Railways',
  'Judiciary / Legal',
  'Banking / Finance',
  'Education / Admissions',
  'Tax / Revenue (IRS)',
  'Defence / Armed Forces',
  'Politics / Public Rep',
  'Corporate / Business',
  'Media / Press',
  'Personal / Family',
  'Other'
];

export const DEFAULT_CHANNELS = [
  'Own Division',
  'HQ Quota',
  'Via Colleague (Other Zone)',
  'Railway Board',
  'Other'
];

export function createEmptyState() {
  return {
    version: 1,
    contacts: [],
    eqs: [],
    favorsTaken: [],
    settings: {
      officerName: '',
      division: '',
      theme: 'light', // 'light' | 'dark'
      pinHash: '',
      pinSalt: '',
      lastBackupAt: '',
      customDomains: []
    }
  };
}

export function uid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function normalizeState(raw) {
  const base = createEmptyState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    version: 1,
    contacts: Array.isArray(raw.contacts) ? raw.contacts : [],
    eqs: Array.isArray(raw.eqs) ? raw.eqs : [],
    favorsTaken: Array.isArray(raw.favorsTaken) ? raw.favorsTaken : [],
    settings: {
      ...base.settings,
      ...(raw.settings || {}),
      customDomains: Array.isArray(raw.settings?.customDomains) ? raw.settings.customDomains : []
    }
  };
}

export async function loadState() {
  try {
    const db = await openDB();
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (result) return normalizeState(result);
  } catch {
    // Fallback to localStorage below
  }

  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return normalizeState(JSON.parse(raw));
  } catch {
    // Ignore storage errors
  }

  return createEmptyState();
}

export async function saveState(state) {
  const normalized = normalizeState(state);
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(normalized));
  } catch {
    // Quota or private mode
  }

  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(normalized, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // localStorage mirror already written
  }
}

export async function hashPin(pin, salt) {
  const input = `${salt}:${pin}:RailEQ`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic hash when Web Crypto unavailable (e.g. insecure HTTP origin)
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function buildSampleData() {
  const today = new Date();
  const isoOffset = (days) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const c1 = uid('ct');
  const c2 = uid('ct');
  const c3 = uid('ct');
  const c4 = uid('ct');
  const c5 = uid('ct');

  const contacts = [
    {
      id: c1,
      name: 'Dr. Anil Sharma',
      designation: 'Senior Cardiologist',
      org: 'AIIMS',
      city: 'New Delhi',
      phone: '9811223344',
      domains: ['Medical / Hospital'],
      notes: 'Very helpful for OPD appointments & emergency admissions at AIIMS.',
      isSample: true,
      createdAt: new Date(Date.now() - 45 * 86400000).toISOString()
    },
    {
      id: c2,
      name: 'Vikramaditya Singh',
      designation: 'SSP',
      org: 'UP Police (IPS 2015)',
      city: 'Lucknow',
      phone: '9415001122',
      domains: ['Police (IPS)'],
      notes: 'LBSNAA foundation course batchmate. Very responsive.',
      isSample: true,
      createdAt: new Date(Date.now() - 40 * 86400000).toISOString()
    },
    {
      id: c3,
      name: 'Meenakshi Iyer',
      designation: 'District Magistrate',
      org: 'IAS (2016)',
      city: 'Pune',
      phone: '9822334455',
      domains: ['Civil Admin (IAS)'],
      notes: 'Helps with district coordination & land matters.',
      isSample: true,
      createdAt: new Date(Date.now() - 32 * 86400000).toISOString()
    },
    {
      id: c4,
      name: 'Rajeshwar Rao',
      designation: 'Sr. DCM',
      org: 'Central Railway (IRTS)',
      city: 'Mumbai',
      phone: '9769112233',
      domains: ['Railways'],
      notes: 'Key contact for Mumbai / CR & WR zone EQs.',
      isSample: true,
      createdAt: new Date(Date.now() - 25 * 86400000).toISOString()
    },
    {
      id: c5,
      name: 'Prof. S. K. Banerjee',
      designation: 'Dean of Admissions',
      org: 'Delhi University',
      city: 'New Delhi',
      phone: '9810445566',
      domains: ['Education / Admissions'],
      notes: 'Family acquaintance; great guide for college admissions.',
      isSample: true,
      createdAt: new Date(Date.now() - 15 * 86400000).toISOString()
    }
  ];

  const eqs = [
    {
      id: uid('eq'),
      contactId: c1,
      contactNameSnapshot: 'Dr. Anil Sharma',
      pnr: '8241928374',
      trainNo: '12951',
      journeyDate: isoOffset(0),
      travelClass: '2A',
      paxCount: 2,
      route: 'NDLS → MMCT',
      passengerName: 'Ramesh Sharma (Brother)',
      channel: 'Own Division',
      helpedBy: '',
      status: 'recommended',
      notes: 'Charting tonight — follow up with EQ cell.',
      isSample: true,
      createdAt: new Date(Date.now() - 1 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c2,
      contactNameSnapshot: 'Vikramaditya Singh',
      pnr: '4512398765',
      trainNo: '12429',
      journeyDate: isoOffset(-1),
      travelClass: '1A',
      paxCount: 2,
      route: 'LKO → NDLS',
      passengerName: 'Self & Spouse',
      channel: 'HQ Quota',
      helpedBy: '',
      status: 'recommended',
      notes: 'Verify final chart confirmation.',
      isSample: true,
      createdAt: new Date(Date.now() - 2 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c1,
      contactNameSnapshot: 'Dr. Anil Sharma',
      pnr: '6341827465',
      trainNo: '12302',
      journeyDate: isoOffset(-6),
      travelClass: '2A',
      paxCount: 1,
      route: 'NDLS → HWH',
      passengerName: 'Dr. Anil Sharma',
      channel: 'Own Division',
      helpedBy: '',
      status: 'done',
      notified: false,
      notes: 'Confirmed H1/B2 lower berth.',
      isSample: true,
      createdAt: new Date(Date.now() - 7 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c1,
      contactNameSnapshot: 'Dr. Anil Sharma',
      pnr: '8123948571',
      trainNo: '12002',
      journeyDate: isoOffset(-18),
      travelClass: 'EC',
      paxCount: 2,
      route: 'NDLS → RKMP',
      passengerName: 'Mrs. Sharma & Daughter',
      channel: 'Own Division',
      helpedBy: '',
      status: 'done',
      notified: true,
      notes: 'Smooth confirmation.',
      isSample: true,
      createdAt: new Date(Date.now() - 19 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c3,
      contactNameSnapshot: 'Meenakshi Iyer',
      pnr: '8621459012',
      trainNo: '12124',
      journeyDate: isoOffset(-11),
      travelClass: 'CC',
      paxCount: 3,
      route: 'PUNE → CSMT',
      passengerName: 'Parents & Aunt',
      channel: 'Via Colleague (Other Zone)',
      helpedBy: 'Rajeshwar Rao (Sr. DCM CR)',
      status: 'done',
      notified: true,
      notes: 'Got cleared through Rajeshwar in CR.',
      isSample: true,
      createdAt: new Date(Date.now() - 12 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c2,
      contactNameSnapshot: 'Vikramaditya Singh',
      pnr: '2748192034',
      trainNo: '12229',
      journeyDate: isoOffset(-24),
      travelClass: '2A',
      paxCount: 4,
      route: 'LKO → NDLS',
      passengerName: 'In-laws family',
      channel: 'HQ Quota',
      helpedBy: '',
      status: 'partial',
      notified: true,
      notes: '2 out of 4 berths confirmed in EQ.',
      isSample: true,
      createdAt: new Date(Date.now() - 25 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c5,
      contactNameSnapshot: 'Prof. S. K. Banerjee',
      pnr: '6491827364',
      trainNo: '12301',
      journeyDate: isoOffset(-14),
      travelClass: '3A',
      paxCount: 2,
      route: 'HWH → NDLS',
      passengerName: 'Nephew',
      channel: 'Own Division',
      helpedBy: '',
      status: 'not_done',
      notified: true,
      notes: 'Heavy festival rush; VIP quota full.',
      isSample: true,
      createdAt: new Date(Date.now() - 15 * 86400000).toISOString()
    },
    {
      id: uid('eq'),
      contactId: c4,
      contactNameSnapshot: 'Rajeshwar Rao',
      pnr: '2345617890',
      trainNo: '12952',
      journeyDate: isoOffset(-8),
      travelClass: '2A',
      paxCount: 2,
      route: 'NDLS → MMCT',
      passengerName: 'Batchmate Parents',
      channel: 'Own Division',
      helpedBy: '',
      status: 'done',
      notified: true,
      notes: 'Reciprocal favor for Mumbai help.',
      isSample: true,
      createdAt: new Date(Date.now() - 9 * 86400000).toISOString()
    }
  ];

  const favorsTaken = [
    {
      id: uid('fv'),
      contactId: c1,
      date: isoOffset(-10),
      summary: 'Priority cardiology consultation for father at AIIMS',
      notes: 'Arranged within 24 hours.',
      isSample: true,
      createdAt: new Date(Date.now() - 10 * 86400000).toISOString()
    }
  ];

  return { contacts, eqs, favorsTaken };
}
