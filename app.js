'use strict';
(() => {
  const MAGIC = 'DLVM01';
  const PBKDF2_ROUNDS = 200000;
  const IDB_NAME = 'benhan_mobile_vault';
  const IDB_STORE = 'files';
  const WEB_CLIENT_ID = '602962042249-481deu453g3hgt0q04nrq4m7gim3kp97.apps.googleusercontent.com';
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email';
  const SYNC_FILE_NAME = 'BenhAn-Sync.json';
  const REDIRECT_URI = 'https://lamdr.github.io/benh-an-thong-minh/';
  const TOKEN_KEY = 'benhan_drive_token';

  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fold = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').trim().replace(/\s+/g, ' ');
  const pad = n => ('0' + n).slice(-2);
  const iso = d => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
  const today = () => iso(new Date());
  const vn = d => d ? d.split('-').reverse().join('/') : '';
  const shortD = d => vn(d).slice(0, 5);
  const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d);
  const age = d => Number(today().slice(0, 4)) - Number(d.slice(0, 4)) - (today().slice(5) < d.slice(5) ? 1 : 0);
  const code = p => 'BA-' + String(p.id).padStart(4, '0');
  const formatNum = n => String(n).replace('.', ',');
  const numeric = v => /^[+-]?(?:\d+[.,]?\d*|[.,]\d+)$/.test(String(v || '').trim()) && Number.isFinite(Number(String(v).replace(',', '.'))) ? Number(String(v).replace(',', '.')) : null;

  let toastTimer = null;
  function toast(msg) {
    clearTimeout(toastTimer);
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
  }

  // --- IndexedDB for storing encrypted .drview bytes locally (never plaintext) ---
  function openIDB() {
    return new Promise((res, rej) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }
  async function saveCachedData(key, record) {
    const db = await openIDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }
  async function loadCachedData(key) {
    try {
      const db = await openIDB();
      return await new Promise((res, rej) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => res(req.result || null);
        req.onerror = () => rej(req.error);
      });
    } catch { return null; }
  }
  async function deleteCachedData(key) {
    try {
      const db = await openIDB();
      await new Promise((res, rej) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    } catch {}
  }
  const saveCachedVault = r => saveCachedData('latest', r);
  const loadCachedVault = () => loadCachedData('latest');
  const clearCachedVault = () => deleteCachedData('latest');

  // --- Google Drive OAuth2 + appDataFolder Sync (PIN-free) ---
  function getStoredToken() {
    try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch { return null; }
  }
  function saveStoredToken(tok) {
    try { localStorage.setItem(TOKEN_KEY, JSON.stringify(tok)); } catch {}
  }
  function clearStoredToken() {
    try { localStorage.removeItem(TOKEN_KEY); } catch {}
  }
  function startGoogleLogin(hintEmail = '') {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { sessionStorage.setItem('benhan_oauth_state', state); } catch {}
    const redirect = location.origin.startsWith('https://lamdr.github.io')
      ? REDIRECT_URI
      : (location.origin + location.pathname);
    const params = new URLSearchParams({
      client_id: WEB_CLIENT_ID,
      redirect_uri: redirect,
      response_type: 'token',
      scope: DRIVE_SCOPE,
      include_granted_scopes: 'true',
      prompt: hintEmail ? 'consent' : 'select_account',
      state
    });
    if (hintEmail) params.set('login_hint', hintEmail);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
  }
  function consumeOAuthHash() {
    if (!location.hash || !location.hash.includes('access_token=')) return null;
    const params = new URLSearchParams(location.hash.slice(1));
    const accessToken = params.get('access_token');
    const expiresIn = Number(params.get('expires_in') || 3500);
    const state = params.get('state') || '';
    history.replaceState(null, '', location.pathname + location.search);
    let expected = '';
    try { expected = sessionStorage.getItem('benhan_oauth_state') || ''; sessionStorage.removeItem('benhan_oauth_state'); } catch {}
    if (!accessToken || (expected && state && expected !== state)) return null;
    const tok = { accessToken, expiresAt: Date.now() + Math.max(60, expiresIn - 60) * 1000, email: getStoredToken()?.email || '' };
    saveStoredToken(tok);
    return tok;
  }
  async function fetchFromGoogleDrive(accessToken) {
    let email = getStoredToken()?.email || '';
    try {
      const uResp = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: 'Bearer ' + accessToken }
      });
      if (uResp.ok) {
        const u = await uResp.json();
        if (u?.email) email = u.email;
      }
    } catch {}
    const q = encodeURIComponent(`name='${SYNC_FILE_NAME}' and trashed=false`);
    const listResp = await fetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime,size)&pageSize=1`, {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    if (listResp.status === 401) throw Object.assign(Error('Phiên Google đã hết hạn, hãy bấm Đăng nhập lại.'), { authExpired: true });
    if (!listResp.ok) throw Error('Không đọc được Google Drive (mã ' + listResp.status + ').');
    const listJson = await listResp.json();
    const file = listJson?.files?.[0];
    if (!file?.id) {
      throw Error('Chưa thấy dữ liệu bệnh án trên Google Drive (' + (email || 'tài khoản này') + '). Hãy mở app trên máy tính → bấm "Đồng bộ Drive" trước rồi quay lại bấm Làm mới!');
    }
    const dlResp = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, {
      headers: { Authorization: 'Bearer ' + accessToken }
    });
    if (dlResp.status === 401) throw Object.assign(Error('Phiên Google đã hết hạn, hãy bấm Đăng nhập lại.'), { authExpired: true });
    if (!dlResp.ok) throw Error('Không tải được dữ liệu bệnh án từ Google Drive.');
    const parsed = await dlResp.json();
    if (!parsed?.db || !Array.isArray(parsed.db.patients)) throw Error('Dữ liệu đồng bộ trên Google Drive không hợp lệ.');
    parsed.db.patients.forEach(p => (p.visits || []).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id));
    parsed._driveEmail = email;
    parsed._syncedAt = new Date().toISOString();
    const tok = getStoredToken();
    if (tok && email) { tok.email = email; saveStoredToken(tok); }
    await saveCachedData('drive_snapshot', parsed).catch(() => {});
    return parsed;
  }

  // --- Web Crypto AES-256-GCM Decryptor (DLVM01) ---
  async function decryptDrview(buffer, password) {
    const bytes = new Uint8Array(buffer);
    const headerLen = MAGIC.length;
    if (bytes.length < headerLen + 16 + 12 + 16) throw Error('Tệp không phải định dạng .drview hợp lệ.');
    const magic = new TextDecoder().decode(bytes.slice(0, headerLen));
    if (magic !== MAGIC) throw Error('Tệp không đúng định dạng .drview (hãy dùng nút Xuất bản xem trên điện thoại trong app máy tính).');
    const prefix = bytes.slice(0, headerLen + 16);
    const salt = bytes.slice(headerLen, headerLen + 16);
    const iv = bytes.slice(headerLen + 16, headerLen + 28);
    const ciphertext = bytes.slice(headerLen + 28);

    const pwdBytes = new TextEncoder().encode(String(password || '').trim().normalize('NFC'));
    const baseKey = await crypto.subtle.importKey('raw', pwdBytes, 'PBKDF2', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ROUNDS, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: prefix },
        aesKey,
        ciphertext
      );
    } catch {
      throw Error('Sai mã PIN / mật khẩu hoặc tệp đã bị hỏng.');
    }
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    if (!parsed?.db || !Array.isArray(parsed.db.patients)) throw Error('Dữ liệu bên trong tệp không hợp lệ.');
    return parsed;
  }

  // --- Shared Clinical & Lab Normalization Logic ---
  const unitKey = s => String(s || '').trim().replace(/μ/g, 'µ').replace(/^u(?=mol|g\/|L\/)/, 'µ').replace(/\s/g, '');
  const labGroupNames = { blood: 'Xét nghiệm máu', urine: 'Xét nghiệm nước tiểu', other: 'Huyết áp / Khác' };
  const labGroupShort = { blood: 'Máu', urine: 'Nước tiểu', other: 'Khác' };
  const vitalRe = /huy[eế]t [aá]p|blood pressure|\b(?:bp|spo2|bmi)\b|nh[iị]p tim|c[aâ]n n[aặ]ng/i;
  const urineNameRe = /\b(?:ery|bld|ubg|urobilinogen|nit|nitrit(?:e)?|ket|keton(?:e)?|leu|leukocytes?|sg|specific gravity|mau|acr|micro\s*albumin|microalbumin|ph)\b|n[uư][oớ]c ti[eể]u|ni[eệ]u|urine/i;
  const urineUnitRe = /^(?:ery|cells?)\s*\/\s*[uµμ]l$|\b(?:mg\/24h|mg\/g\s*cre)/i;
  const bloodOnlyRe = /kh[ií] m[aá]u|huy[eế]t thanh|m[aá]u|hba1c|cholesterol|triglyceride|ldl|hdl|ast|alt|ggt|crp|wbc|rbc|hgb|hct|mcv|mch|plt|ferritin|tsh|ft3|ft4|vitamin|kali|natri|clo|calci|ure|urea|acid uric/i;
  const qualVal = /^(?:negative|positive|normal|abnormal|trace|âm tính|dương tính|bình thường|vết|[+-]{1,4}|\d\+|±)$/i;

  function inferLabGroup(l) {
    const name = (l?.name || '').trim(), unit = (l?.unit || '').trim(), val = (l?.value || '').trim();
    if (vitalRe.test(name) || /^mmhg$/i.test(unit)) return 'other';
    if (/ni[eệ]u|n[uư][oớ]c ti[eể]u|urine/i.test(name) || urineUnitRe.test(unit)) return 'urine';
    if (/^(?:glu|pro|bil|ket|glucose|protein|bilirubin|ketone)$/i.test(name)) return qualVal.test(val) ? 'urine' : 'blood';
    if (bloodOnlyRe.test(name)) return 'blood';
    if (urineNameRe.test(name)) return 'urine';
    return 'blood';
  }
  const labGroup = l => ['blood', 'urine', 'other'].includes(l?.group) ? l.group : inferLabGroup(l);
  const labDate = (l, v) => l?.date && validDate(l.date) ? l.date : (v?.date || '');

  function cleanLabName(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/^\d{1,3}[.)]?\s+(?=[A-Za-zÀ-ỹ])/, '');
    s = s.replace(/^(?:định\s+lượng|dinh\s+luong|đo\s+hoạt\s+độ|do\s+hoat\s+do|hoạt\s+độ|hoat\s+do|nồng\s+độ|nong\s+do|xét\s+nghiệm|xet\s+nghiem|định\s+tính|dinh\s+tinh|bán\s+định\s+lượng|ban\s+dinh\s+luong)\s+/i, '');
    s = s.replace(/\s*[\[(]\s*(?:m[aá]u|iso(?:\s*\d+)?|huy[eế]t\s*thanh|huy[eế]t\s*t[uươ]ng|serum|plasma|blood|sinh\s*h[oó]a|định\s*lượng|dinh\s*luong)\s*[\])]/gi, '');
    s = s.replace(/(?<=\S)\s*\(([^()]{11,})\)/g, (m, inner) => /\s/.test(inner.trim()) ? '' : m);
    s = s.replace(/[\[\]|]+/g, ' ');
    s = s.replace(/\s+(?:m[aá]u|huy[eế]t\s+thanh|huy[eế]t\s+t[uươ]ng)$/i, '');
    if (/^CI[-−]?$/i.test(s.trim()) && s.trim() !== 'Cl') s = 'Cl';
    s = s.replace(/\b(LDL|HDL|VLDL|Non\s*-?\s*HDL)\s*[-–—]\s*(C|Cholesterol)\b/gi, (_, a, b) => a.replace(/\s+/g, '').toUpperCase() + '-' + (b.length === 1 ? b.toUpperCase() : 'C'));
    s = s.replace(/\s{2,}/g, ' ').replace(/^[-:.,;\s]+|[-:.,;\s]+$/g, '').trim();
    if (/^(?:(?:uoc tinh\s+)?(?:do|muc)\s+loc\s+cau\s+than|mlct|e?gfr)(?:\b|[-–—_/(\s]|$)/.test(fold(s))) return 'Mức lọc cầu thận';
    return s || String(raw || '').trim();
  }

  function canonicalLabName(raw) {
    let f = fold(cleanLabName(raw));
    f = f.replace(/\s*\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    return f.replace(/\btriglycerid\b/g, 'triglyceride')
      .replace(/\bcreatinin\b/g, 'creatinine')
      .replace(/\bcholesteron\b/g, 'cholesterol')
      .replace(/\baxit uric\b/g, 'acid uric')
      .replace(/\b(?:ure|urea|bun)\b/g, 'urea')
      .replace(/\bldl\s*-?\s*c\b/g, 'ldl-c')
      .replace(/\bhdl\s*-?\s*c\b/g, 'hdl-c')
      .replace(/\b(?:sgot|got)\b/g, 'ast')
      .replace(/\b(?:sgpt|gpt)\b/g, 'alt')
      .replace(/^(?:ci|cl|clo|chloride)\s*[-+]?$/, 'cl')
      .replace(/^(?:na|natri|sodium)\s*[-+]?$/, 'na')
      .replace(/^(?:k|kali|potassium)\s*[-+]?$/, 'k')
      .replace(/^(?:ca|calci|canxi|calcium)\s*(?:2?\+)?$/, 'ca')
      .replace(/^(?:(?:uoc tinh\s+)?(?:do|muc)\s+loc\s+cau\s+than|mlct|e?gfr).*$/, 'egfr');
  }

  const labPanelDefs = [
    { id: 'glucose', title: 'Đường huyết', re: /\b(?:glucose|glu|hba1c|a1c|insulin|c[- ]?peptide|fructosamine)\b|duong huyet/i },
    { id: 'lipid', title: 'Mỡ máu', re: /\b(?:cholesterol|triglycerid(?:e)?|ldl|hdl|vldl|non[- ]?hdl|apoa|apob|lp\s*\(a\))\b|mo mau|lipid/i },
    { id: 'liver', title: 'Chức năng gan – mật', re: /\b(?:ast|alt|got|gpt|sgot|sgpt|ggt|gamma[- ]?gt|alp|phosphatase|bilirubin|bil[- ]?(?:t|d|i)|albumin|protein toan phan|total protein|globulin|ldh)\b|men gan|chuc nang gan/i },
    { id: 'kidney', title: 'Chức năng thận & Điện giải', re: /\b(?:creatinin(?:e)?|egfr|gfr|ure|urea|bun|acid uric|uric|cystatin|natri|kali|clo|calci|magie|phospho|dien giai|mlct)\b|\b(?:na|k|cl|ca|mg)\s*[+-]?(?:\b|$)|chuc nang than|(?:do|muc) loc cau than/i },
    { id: 'cbc', title: 'Công thức máu', re: /\b(?:wbc|rbc|hgb|hb|hct|mcv|mch|mchc|rdw|plt|mpv|pdw|pct|neu|neut|lym|lymph|mono|eos|eosin|baso|retic)\b|bach cau|hong cau|tieu cau|huyet sac to/i },
    { id: 'thyroid', title: 'Tuyến giáp & Nội tiết', re: /\b(?:tsh|ft3|ft4|t3|t4|anti[- ]?tpo|anti[- ]?tg|cortisol|prolactin|testosterone|estradiol|fsh|lh|pth)\b|tuyen giap/i },
    { id: 'other_blood', title: 'Viêm / Vi chất & Khác', re: null }
  ];

  function labPanelInfo(item) {
    const grp = item?.group || labGroup(item);
    if (grp === 'urine') return { id: 'urine', title: 'Xét nghiệm nước tiểu', order: 20 };
    if (grp === 'other') return { id: 'vital', title: 'Huyết áp / Khác', order: 21 };
    const nm = canonicalLabName(item?.name || '');
    for (let i = 0; i < labPanelDefs.length; i++) {
      const d = labPanelDefs[i];
      if (d.re && d.re.test(nm)) return { id: d.id, title: d.title, order: i };
    }
    return { id: 'other_blood', title: 'Viêm / Vi chất & Khác', order: labPanelDefs.length - 1 };
  }

  const refNumber = String.raw`([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))`;
  const intervalRe = new RegExp(String.raw`^${refNumber}\s*[-–—~]\s*${refNumber}$`);
  const limitRe = new RegExp(String.raw`^(<=|>=|<|>|≤|≥)\s*${refNumber}$`);

  function referenceBounds(text) {
    const ref = String(text || '').trim().replace(/−/g, '-');
    const pair = intervalRe.exec(ref);
    if (pair) {
      const min = numeric(pair[1]), max = numeric(pair[2]);
      if (min !== null && max !== null && min <= max) return { min, max };
    }
    const single = limitRe.exec(ref);
    if (!single) return null;
    const n = numeric(single[2]);
    if (n === null) return null;
    return /^[<≤]/.test(single[1]) ? { max: n, strict: single[1] === '<' } : { min: n, strict: single[1] === '>' };
  }
  function parseBpPair(text) {
    const m = String(text || '').trim().match(/^(\d{2,3})\s*\/\s*(\d{2,3})$/);
    if (!m) return null;
    const sys = Number(m[1]), dia = Number(m[2]);
    return (sys >= 40 && sys <= 300 && dia >= 20 && dia <= 200 && sys > dia) ? { sys, dia } : null;
  }
  function bpRefBounds(text) {
    const ref = String(text || '').trim().replace(/−/g, '-');
    const lim = ref.match(/^(<=|>=|<|>|≤|≥)?\s*(\d{2,3})\s*\/\s*(\d{2,3})$/);
    if (!lim) return null;
    const op = lim[1] || '<', sys = Number(lim[2]), dia = Number(lim[3]);
    return /^[<≤]/.test(op) ? { maxSys: sys, maxDia: dia, strict: op === '<' } : { minSys: sys, minDia: dia, strict: op === '>' };
  }
  function labStatus(l) {
    const bp = parseBpPair(l.value || '');
    if (bp) {
      const br = bpRefBounds(l.reference || '');
      const maxSys = br?.maxSys ?? 140, maxDia = br?.maxDia ?? 90, strict = br ? br.strict : true;
      if (bp.sys < 90 || bp.dia < 60) return 'Thấp';
      if (bp.sys > maxSys || bp.dia > maxDia || (strict && (bp.sys === maxSys || bp.dia === maxDia))) return 'Cao';
      return 'Trong khoảng';
    }
    const n = numeric(l.value || ''), r = referenceBounds(l.reference || '');
    if (n === null || !r) return '';
    if (n < r.min || (r.strict && n === r.min)) return 'Thấp';
    if (n > r.max || (r.strict && n === r.max)) return 'Cao';
    return 'Trong khoảng';
  }
  const plotNumeric = v => numeric(v) ?? numeric(String(v || '').replace(/[HL↑↓*]+$/i, '').trim());

  function series(p) {
    const map = new Map(), knownUnits = new Map();
    for (const v of (p.visits || [])) for (const l of (v.labs || [])) {
      const bk = JSON.stringify([canonicalLabName(l.name), labGroup(l)]), uk = unitKey(l.unit);
      if (uk) {
        if (!knownUnits.has(bk)) knownUnits.set(bk, new Set());
        knownUnits.get(bk).add(uk);
      }
    }
    for (const v of (p.visits || [])) for (const l of (v.labs || [])) {
      const grp = labGroup(l), bk = JSON.stringify([canonicalLabName(l.name), grp]), dt = labDate(l, v);
      let uk = unitKey(l.unit), displayUnit = l.unit || '';
      if (!uk && knownUnits.get(bk)?.size === 1) uk = [...knownUnits.get(bk)][0];
      const k = JSON.stringify([canonicalLabName(l.name), uk, grp]);
      const nice = cleanLabName(l.name);
      if (!map.has(k)) map.set(k, { key: k, name: nice, unit: displayUnit, group: grp, rows: [] });
      const item = map.get(k);
      if (!item.unit && displayUnit) item.unit = displayUnit;
      if (nice.length < item.name.length) item.name = nice;
      item.rows.push({ date: dt, visitDate: v.date, id: v.id, val: plotNumeric(l.value), bp: parseBpPair(l.value), value: l.value, reference: l.reference || '', approved: l.approved === true });
    }
    for (const s of map.values()) s.rows.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    return [...map.values()];
  }

  function seriesStatus(s) {
    const last = s.rows.at(-1);
    if (!last) return '';
    const refRow = [...s.rows].reverse().find(r => referenceBounds(r.reference || '') || bpRefBounds(r.reference || ''));
    return labStatus({ value: last.value, reference: last.reference || refRow?.reference || '' });
  }

  function sortSeriesByPanels(list) {
    const groups = new Map();
    const isOut = s => { const st = seriesStatus(s); return st === 'Cao' || st === 'Thấp'; };
    for (const s of list) {
      const p = labPanelInfo(s);
      if (!groups.has(p.id)) groups.set(p.id, { ...p, items: [] });
      groups.get(p.id).items.push({ ...s, panel: p });
    }
    const panels = [...groups.values()];
    for (const g of panels) {
      g.items.sort((a, b) => (isOut(a) ? 0 : 1) - (isOut(b) ? 0 : 1));
      g.hasAbnormal = g.items.some(isOut);
    }
    panels.sort((a, b) => (a.hasAbnormal !== b.hasAbnormal ? (a.hasAbnormal ? -1 : 1) : a.order - b.order));
    return panels.flatMap(g => g.items);
  }

  function examText(v) {
    if (v.freeText) return v.raw || '';
    const parts = [v.raw || ''];
    for (const { name, value } of (v.symptoms || [])) {
      const line = value && value.includes(name) ? value : [name, value].filter(Boolean).join(' — ');
      if (line && !parts.includes(line)) parts.push(line);
    }
    if (v.note) parts.push(v.note);
    return parts.filter(Boolean).join('\n');
  }
  const tonguePics = v => v.tongues || [];
  const notePics = v => v.notePhotos || [];
  const otherImages = v => (v.photos || []).filter(id => !tonguePics(v).some(t => t.id === id) && !notePics(v).includes(id));
  const visitTitle = v => v.reason || v.diagnosisModern || v.diagnosis || (v.labs?.length && !examText(v) ? 'Xét nghiệm' : 'Khám bệnh');
  const hasRx = v => v.formula || v.rxUse || v.herbs?.length;
  const hasCare = v => hasRx(v) || v.diagnosisModern || v.diagnosis || v.method || v.acupuncture || v.exercise || v.diet || v.plan;
  function splitDiagnosisAndMethod(v) {
    let modern = (v?.diagnosisModern || '').trim();
    let yhct = (v?.diagnosis || '').trim();
    let method = (v?.method || '').trim();
    if ((!modern || !method) && yhct) {
      const lines = yhct.split('\n');
      const mLines = [], yLines = [], pLines = [];
      let hasTag = false;
      for (const ln of lines) {
        if (/^\s*YHHĐ\s*[:.-]/i.test(ln)) { mLines.push(ln.replace(/^\s*YHHĐ\s*[:.-]\s*/i, '').trim()); hasTag = true; }
        else if (/^\s*Pháp\s*(?:điều\s*)?trị\s*[:.-]/i.test(ln)) { pLines.push(ln.replace(/^\s*Pháp\s*(?:điều\s*)?trị\s*[:.-]\s*/i, '').trim()); hasTag = true; }
        else if (/^\s*YHCT\s*[:.-]/i.test(ln)) { yLines.push(ln.replace(/^\s*YHCT\s*[:.-]\s*/i, '').trim()); hasTag = true; }
        else yLines.push(ln);
      }
      if (hasTag) {
        if (!modern && mLines.length) modern = mLines.join('\n');
        if (!method && pLines.length) method = pLines.join('\n');
        yhct = yLines.map(s => s.trim()).filter(Boolean).join('\n');
      }
    }
    return { modern, yhct, method };
  }
  function renderHerbGrid2(v) {
    const herbs = (v?.herbs || []).filter(h => h.name?.trim() || h.dose?.trim());
    if (!herbs.length) return '';
    return `<div class="herbGrid2">${herbs.map(h => `<div class="herbItem"><span>${esc(h.name)}</span><b>${esc(h.dose)}</b></div>`).join('')}</div>`;
  }
  function renderCareCards(v) {
    const { modern, yhct, method } = splitDiagnosisAndMethod(v);
    const advice = [v.diet ? 'Ăn uống: ' + v.diet.trim() : '', v.exercise ? 'Vận động: ' + v.exercise.trim() : '', (v.plan || '').trim()].filter(Boolean).join('\n');
    const diagCard = `<div class="card">
      <h2>Chẩn đoán &amp; Pháp trị</h2>
      ${modern ? `<div class="def"><div class="treatDiagLabel"><span class="diagTag modern">YHHĐ</span>Chẩn đoán Y học hiện đại</div><div class="diagVal">${esc(modern)}</div></div>` : ''}
      ${yhct ? `<div class="def"><div class="treatDiagLabel"><span class="diagTag yhct">YHCT</span>Chẩn đoán Y học cổ truyền</div><div class="diagVal">${esc(yhct)}</div></div>` : ''}
      ${!modern && !yhct ? '<p class="muted">Chưa ghi chẩn đoán.</p>' : ''}
      ${method ? `<div class="methodHighlight"><small>PHÁP TRỊ</small><div>${esc(method)}</div></div>` : ''}
      ${advice ? `<div class="treatAdvice"><small>Dặn dò &amp; theo dõi</small><div class="val" style="white-space:pre-wrap;font-size:13.5px">${esc(advice)}</div></div>` : ''}
    </div>`;
    const rxCard = hasRx(v) ? `<div class="card">
      <h2>Bài thuốc</h2>
      ${v.formula ? `<div class="rxFormulaName">${esc(v.formula)}</div>` : ''}
      ${v.herbs?.length ? renderHerbGrid2(v) : ''}
      ${v.rxUse ? `<div class="def" style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--line);margin-bottom:0"><small>Cách dùng &amp; số thang</small><div class="val">${esc(v.rxUse)}</div></div>` : ''}
    </div>` : '';
    const acuCard = v.acupuncture?.trim() ? `<div class="card"><h2>Châm cứu &amp; Thủ thuật</h2><div class="val" style="white-space:pre-wrap">${esc(v.acupuncture)}</div></div>` : '';
    if (!rxCard && !acuCard) return diagCard;
    return `<div class="treatGrid2">${diagCard}<div class="treatRightStack">${rxCard}${acuCard}</div></div>`;
  }
  const dayNum = d => Math.round(Date.parse(d + 'T12:00:00Z') / 86400000);
  const shiftIsoDays = (d, days) => new Date(Date.parse(d + 'T12:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  const rxMarkersForPatient = p => clinicalVisits(p).filter(v => hasRx(v) && validDate(v.date)).slice().sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  function selectedOverviewVisit(p) {
    const vs = clinicalVisits(p);
    if (!vs.length) return null;
    return vs.find(v => v.id === overviewVisitId) || vs[0];
  }
  function mobDeltaText(a, b) {
    if (a?.bp && b?.bp) {
      const ds = a.bp.sys - b.bp.sys, dd = a.bp.dia - b.bp.dia;
      if (ds === 0 && dd === 0) return 'Không đổi';
      const fmt = d => d === 0 ? '0' : (d > 0 ? '↑' : '↓') + Math.abs(d);
      return `${fmt(ds)} / ${fmt(dd)}`;
    }
    if (a?.val == null || b?.val == null) return '';
    const d = Number((a.val - b.val).toPrecision(10));
    return d === 0 ? 'Không đổi' : (d > 0 ? '↑ ' : '↓ ') + formatNum(Math.abs(d));
  }
  function mobDeltaTone(base, after, refText) {
    const stB = labStatus({ value: base.value, reference: refText });
    const stA = labStatus({ value: after.value, reference: refText });
    if (stA === 'Trong khoảng' && (stB === 'Cao' || stB === 'Thấp')) return 'good';
    if ((stA === 'Cao' || stA === 'Thấp') && stB === 'Trong khoảng') return 'warn';
    if (base.bp && after.bp && stB === 'Cao') {
      if (after.bp.sys < base.bp.sys || after.bp.dia < base.bp.dia) return 'good';
      if (after.bp.sys > base.bp.sys || after.bp.dia > base.bp.dia) return 'warn';
    }
    if (base.val != null && after.val != null) {
      if (stB === 'Cao') return after.val < base.val ? 'good' : after.val > base.val ? 'warn' : 'flat';
      if (stB === 'Thấp') return after.val > base.val ? 'good' : after.val < base.val ? 'warn' : 'flat';
    }
    return 'flat';
  }
  function visitLinkedLabs(p, now) {
    const ascVisits = clinicalVisits(p).slice().sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    const pos = ascVisits.findIndex(v => v.id === now.id);
    const prevDate = pos > 0 ? ascVisits[pos - 1].date : '';
    const nextDate = pos >= 0 && pos < ascVisits.length - 1 ? ascVisits[pos + 1].date : '';
    const curDate = now.date, isLatest = pos === ascVisits.length - 1;
    const entries = [];
    for (const s of series(p)) {
      const sameRows = s.rows.filter(r => r.id === now.id);
      const winBase = s.rows.filter(r => r.date <= curDate && (!prevDate || r.date > prevDate));
      const priorRows = s.rows.filter(r => r.date <= curDate);
      const afterRows = s.rows.filter(r => r.id !== now.id && r.date > curDate && (!nextDate || r.date <= nextDate));
      const after = afterRows.at(-1) || null;
      const base = sameRows.at(-1) || winBase.at(-1) || ((after || isLatest) ? priorRows.at(-1) || null : null);
      if (!base && !after) continue;
      const fbRef = ([...s.rows].reverse().find(r => referenceBounds(r.reference || '') || bpRefBounds(r.reference || '')))?.reference || '';
      entries.push({ key: s.key, name: s.name, unit: s.unit, group: s.group, base, after, ref: after?.reference || base?.reference || fbRef, approved: !!(base?.approved || after?.approved) });
    }
    let chosen = entries.filter(x => x.approved);
    if (!chosen.length && !now.labs?.length && entries.length) {
      const abn = entries.filter(x => {
        const s1 = x.base ? labStatus({ value: x.base.value, reference: x.ref }) : '';
        const s2 = x.after ? labStatus({ value: x.after.value, reference: x.ref }) : '';
        return s1 === 'Cao' || s1 === 'Thấp' || s2 === 'Cao' || s2 === 'Thấp';
      });
      chosen = abn.length ? abn : entries.slice(0, 6);
    }
    const afterDates = chosen.map(x => x.after?.date).filter(Boolean).sort();
    return { items: chosen, latestAfterDate: afterDates.at(-1) || '' };
  }
  function renderRxSvgMarkers(rxMarkers, xDate, left, right, topY, botY) {
    if (!rxMarkers.length) return '';
    let out = '', lastPx = -999;
    for (const m of rxMarkers) {
      const mx = xDate(m.date);
      if (!Number.isFinite(mx)) continue;
      const showPill = mx - lastPx >= 50;
      const px = Math.max(left + 23, Math.min(right - 18, mx));
      out += `<g class="rxMarker" data-a="openV:${m.id}"><line x1="${mx}" y1="${showPill ? 17 : topY}" x2="${mx}" y2="${botY}" stroke="#0b8577" stroke-width="1.2" stroke-dasharray="3 3" opacity=".52"/>${showPill ? `<rect x="${px - 22}" y="2" width="44" height="15" rx="7.5" fill="#e5f5f1" stroke="#9ad0c3"/><text class="rxTagTxt" x="${px}" y="12.5" text-anchor="middle">Rx ${shortD(m.date)}</text>` : ''}</g>`;
      if (showPill) lastPx = px;
    }
    return out;
  }
  function isLabOnly(v) {
    if (!v) return false;
    if (v.recordType === 'lab') return true;
    const hasLabData = (v.labs?.length || 0) > 0 || otherImages(v).length > 0;
    if (!hasLabData) return false;
    return !v.reason?.trim() && !v.summary?.trim() && !examText(v).trim() && !v.pulse?.trim() && !tonguePics(v).length && !notePics(v).length && !hasCare(v) && !(v.findings?.length);
  }
  const clinicalVisits = p => (p?.visits || []).filter(v => !isLabOnly(v));
  const labRecordDate = v => {
    const ds = (v?.labs || []).map(l => labDate(l, v)).filter(validDate).sort();
    return ds.at(-1) || v?.date || '';
  };
  const labRecords = p => (p?.visits || []).filter(isLabOnly).sort((a, b) => labRecordDate(b).localeCompare(labRecordDate(a)) || b.id - a.id);
  function labRecordTitle(v) {
    const gs = [...new Set((v.labs || []).map(labGroup))];
    if (gs.length === 1) return labGroupNames[gs[0]] || 'Xét nghiệm';
    if (gs.length > 1) return 'Xét nghiệm tổng hợp';
    return otherImages(v).length ? 'Phiếu xét nghiệm' : 'Xét nghiệm';
  }
  function labRecordCaption(v) {
    const abn = (v.labs || []).filter(l => { const s = labStatus(l); return s === 'Cao' || s === 'Thấp'; });
    if (abn.length) return abn.slice(0, 4).map(l => `${cleanLabName(l.name)} ${l.value}`).join(' · ') + (abn.length > 4 ? ` (+${abn.length - 4})` : '');
    if (v.labs?.length) return v.labs.slice(0, 4).map(l => cleanLabName(l.name)).join(' · ') + (v.labs.length > 4 ? ` (+${v.labs.length - 4})` : '');
    return otherImages(v).length ? `${otherImages(v).length} ảnh phiếu` : '';
  }
  const initials = p => esc((p.name || '?').trim().split(/\s+/).slice(-2).map(w => w[0]).join('').toUpperCase());

  // --- App State ---
  let vaultData = null; // { brand, exportedAt, db, photos, _driveEmail }
  let driveLoading = false;
  let driveError = '';
  let cachedMeta = null;
  let pendingFile = null; // { name, buffer, size }
  let screen = 'unlock'; // unlock | list | patient | visit
  let query = '';
  let sortAlpha = false;
  let selectedId = null;
  let overviewVisitId = null;
  let selectedVisitId = null;
  let tab = 0; // 0: Tổng quan, 1: Theo dõi, 2: Lịch sử
  let labFilter = 'blood';
  let metricIdx = 0;
  let chartPeriod = 0;
  let cmpScope = 'all';
  let cmpGroup = 'all';
  let cmpLabsCollapsed = false;
  let cmpCollapsedPanels = new Set();

  const person = () => vaultData?.db?.patients?.find(p => p.id === selectedId) || null;
  const photoSrc = id => vaultData?.photos?.[id] ? 'data:image/jpeg;base64,' + vaultData.photos[id] : '';

  async function signOutAll() {
    vaultData = null;
    selectedId = null;
    selectedVisitId = null;
    driveError = '';
    clearStoredToken();
    await deleteCachedData('drive_snapshot');
    screen = 'unlock';
    render();
    toast('Đã đăng xuất & xóa bản đệm khỏi máy');
  }

  async function syncFromDriveNow(interactive = true) {
    const tok = getStoredToken();
    if (!tok?.accessToken || Date.now() >= (tok.expiresAt || 0)) {
      if (interactive) {
        startGoogleLogin(tok?.email || vaultData?._driveEmail || '');
      }
      return;
    }
    driveLoading = true;
    driveError = '';
    render();
    try {
      const data = await fetchFromGoogleDrive(tok.accessToken);
      vaultData = data;
      if (screen === 'unlock') screen = 'list';
      toast('✓ Đã cập nhật dữ liệu mới nhất từ Google Drive');
    } catch (e) {
      if (e.authExpired && interactive) {
        startGoogleLogin(tok?.email || '');
        return;
      }
      driveError = e.message || String(e);
      toast(driveError);
    } finally {
      driveLoading = false;
      render();
    }
  }

  function openLightbox(id, caption = '') {
    const src = photoSrc(id);
    if (!src) { toast('Không tìm thấy ảnh này.'); return; }
    const lb = $('#viewer');
    lb.hidden = false;
    lb.innerHTML = `<div class="lbBar"><b>Ảnh đính kèm</b><button type="button" class="small" data-a="closeLb">Đóng ✕</button></div>
      <div class="lbBody"><img src="${src}" alt="Ảnh"></div>
      ${caption ? `<div class="lbCap">${esc(caption)}</div>` : ''}`;
  }

  function renderUnlock() {
    const active = pendingFile || cachedMeta;
    const savedInfo = active
      ? `<div class="fileBadge"><div><b>${esc(active.name)}</b><div class="muted">${(active.size / 1048576).toFixed(2).replace('.', ',')} MB${active.savedAt ? ' · Đã lưu sẵn trên máy' : ''}</div></div><button type="button" class="small" data-a="pickFile">Đổi tệp</button></div>`
      : `<button type="button" class="wide small" data-a="pickFile">📂 Chọn tệp .drview thủ công</button>`;

    $('#app').innerHTML = `<div class="unlockWrap">
      <div class="brandHero">
        <img src="icon.svg" alt="Bệnh án thông minh">
        <h1>Bệnh án thông minh</h1>
        <p>Xem hồ sơ bệnh án trực tiếp từ Google Drive của bạn</p>
        <span class="pillNote">☁ Đồng bộ tự động · Không cần mã PIN · 100% riêng tư</span>
      </div>
      <div class="card">
        <button type="button" class="googleBtn wide" data-a="googleLogin" ${driveLoading ? 'disabled' : ''}>${driveLoading ? '⏳ Đang tải bệnh án từ Google Drive…' : '☁ Đăng nhập Google Drive để xem ngay'}</button>
        ${driveError ? `<div class="errorBox" style="margin-top:10px">${esc(driveError)}</div>` : ''}
        <details class="manualDetails" ${active ? 'open' : ''}>
          <summary>Hoặc mở tệp .drview thủ công (có mã PIN) ▾</summary>
          <div style="margin-top:10px">
            <input type="file" id="fileInput" accept=".drview,application/octet-stream,*/*" hidden>
            ${savedInfo}
            ${active ? `<form id="unlockForm" autocomplete="off">
              <label class="field">Mã PIN / Mật khẩu giải mã
                <input type="password" id="pinInput" placeholder="Nhập mã PIN anh đã đặt khi xuất tệp" autocomplete="current-password" required>
              </label>
              <div id="unlockErr" class="errorBox"></div>
              <button type="submit" id="btnUnlock" class="primary wide">Mở khóa tệp .drview</button>
            </form>` : '<div id="unlockErr" class="errorBox"></div>'}
            ${cachedMeta && !pendingFile ? `<div style="margin-top:8px;text-align:center"><button type="button" class="ghost small" data-a="clearCache">Xóa tệp .drview đã lưu</button></div>` : ''}
          </div>
        </details>
      </div>
      <div class="card guideCard">
        <b style="color:var(--teal)">Cách sử dụng cực đơn giản:</b>
        <ol>
          <li>Trên máy tính (Mac/Windows), bấm nút <b>Đồng bộ Drive</b> ở góc trên app để đăng nhập Gmail của bạn.</li>
          <li>Trên điện thoại, bấm <b>Đăng nhập Google Drive</b> bằng đúng Gmail đó → tự mở thẳng danh sách bệnh nhân!</li>
          <li>Bấm <b>Chia sẻ → Thêm vào Màn hình chính</b> để mở nhanh như app thật, xem được cả khi mất mạng.</li>
        </ol>
      </div>
    </div>`;

    const fi = $('#fileInput');
    if (fi) {
      fi.onchange = async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        const buf = await f.arrayBuffer();
        pendingFile = { name: f.name, buffer: buf, size: f.size };
        render();
        setTimeout(() => $('#pinInput')?.focus(), 80);
      };
    }
    const form = $('#unlockForm');
    if (form) {
      form.onsubmit = async e => {
        e.preventDefault();
        const pin = ($('#pinInput')?.value || '').trim();
        const btn = $('#btnUnlock'), err = $('#unlockErr');
        err.textContent = '';
        btn.disabled = true; btn.textContent = 'Đang giải mã AES-256…';
        try {
          const src = pendingFile || cachedMeta;
          const decoded = await decryptDrview(src.buffer, pin);
          if (pendingFile) {
            await saveCachedVault({ name: pendingFile.name, buffer: pendingFile.buffer, size: pendingFile.size, savedAt: new Date().toISOString() }).catch(() => {});
            cachedMeta = { ...pendingFile, savedAt: new Date().toISOString() };
            pendingFile = null;
          }
          decoded.db.patients.forEach(p => (p.visits || []).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id));
          vaultData = decoded;
          screen = 'list';
          render();
        } catch (ex) {
          err.textContent = ex.message || String(ex);
        } finally {
          if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Mở khóa xem hồ sơ'; }
        }
      };
    }
  }

  function renderList() {
    const pts = (vaultData.db.patients || []).slice().sort((a, b) =>
      sortAlpha
        ? (a.name || '').localeCompare(b.name || '', 'vi')
        : (b.visits?.[0]?.date || '').localeCompare(a.visits?.[0]?.date || '') || a.id - b.id
    );
    const q = fold(query), qDigits = query.replace(/\D/g, '');
    const filtered = pts.filter(p =>
      !q || fold([p.name, p.phone, p.dob, code(p)].join(' ')).includes(q)
      || (qDigits.length >= 3 && (p.phone || '').replace(/\D/g, '').includes(qDigits))
    );
    const expStr = vaultData.exportedAt ? vn(vaultData.exportedAt.slice(0, 10)) + ' ' + vaultData.exportedAt.slice(11, 16) : '';
    $('#app').innerHTML = `<header class="topbar">
      <div class="title"><h1>${esc(vaultData.brand || 'Bệnh án thông minh')}</h1><small>${pts.length} bệnh nhân${expStr ? ' · Lưu lúc ' + expStr : ''} · Chỉ xem</small></div>
      <button type="button" data-a="refreshDrive" ${driveLoading ? 'disabled' : ''}>${driveLoading ? '…' : '↻ Làm mới'}</button>
      <button type="button" data-a="logout">Thoát</button>
    </header>
    <div class="page">
      <div class="searchRow">
        <input type="search" id="searchBox" placeholder="Tìm tên, SĐT hoặc mã BA…" value="${esc(query)}">
        <button type="button" class="small" data-a="toggleSort">${sortAlpha ? 'A–Z' : 'Mới nhất'}</button>
      </div>
      ${filtered.map(p => {
        const cv = clinicalVisits(p), lr = labRecords(p);
        const countTxt = cv.length ? `${cv.length} lần` : lr.length ? `${lr.length} XN` : '0 lần';
        const lastD = cv[0]?.date || (lr[0] ? labRecordDate(lr[0]) : '');
        return `<button type="button" class="patientRow" data-a="openP:${p.id}">
        <div class="avatar a${p.id % 6}">${initials(p)}</div>
        <div class="pInfo"><b>${esc(p.name)}</b><small>${[p.sex, p.dob ? p.dob.slice(0, 4) + ' (' + age(p.dob) + 't)' : '', code(p)].filter(Boolean).map(esc).join(' · ')}</small></div>
        <div class="pMeta">${countTxt}<br><small>${lastD ? shortD(lastD) : ''}</small></div>
      </button>`;
      }).join('') || `<div class="card center muted">${query ? 'Không tìm thấy bệnh nhân phù hợp.' : 'Chưa có bệnh nhân.'}</div>`}
    </div>`;
    $('#searchBox').oninput = e => { query = e.target.value; renderList(); const s = $('#searchBox'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
  }

  function renderPatient() {
    const p = person();
    if (!p) { screen = 'list'; render(); return; }
    const visits = p.visits || [];
    const header = `<header class="topbar">
      <button type="button" data-a="backList">← Danh sách</button>
      <div class="title"><h1>${esc(p.name)}</h1><small>${[p.sex, p.dob ? vn(p.dob) + ' (' + age(p.dob) + ' tuổi)' : '', code(p)].filter(Boolean).map(esc).join(' · ')}</small></div>
      <button type="button" data-a="refreshDrive" ${driveLoading ? 'disabled' : ''}>${driveLoading ? '…' : '↻'}</button>
    </header>`;

    const allergy = p.allergy ? `<div class="allergyBar"><b>⚠️ Dị ứng:</b> ${esc(p.allergy)}</div>` : '';
    const phoneBtn = p.phone ? `<a class="callBtn" href="tel:${esc(p.phone.replace(/\s+/g, ''))}">📞 ${esc(p.phone)}</a>` : '';
    const topCard = `<div class="card profileCard">
      <div class="avatar a${p.id % 6}">${initials(p)}</div>
      <div class="pInfo"><h2>${esc(p.name)}</h2><small>${[p.address, p.occupation].filter(Boolean).map(esc).join(' · ') || code(p)}</small></div>
      ${phoneBtn}
    </div>`;

    const tabBar = `<div class="tabs">${['Tổng quan', 'Theo dõi', 'Lịch sử'].map((t, i) =>
      `<button type="button" class="${tab === i ? 'on' : ''}" data-a="tab:${i}">${t}</button>`
    ).join('')}</div>`;

    let body = '';
    if (tab === 0) body = renderOverviewTab(p);
    else if (tab === 1) body = renderFollowupTab(p);
    else body = renderHistoryTab(p);

    $('#app').innerHTML = header + `<div class="page">${allergy}${topCard}${tabBar}${body}</div>`;
    if (tab === 1) drawMobileChart(p);
  }

  function def(label, val) {
    return val ? `<div class="def"><small>${esc(label)}</small><div class="val">${esc(val)}</div></div>` : '';
  }

  function renderOverviewTab(p) {
    const cVisits = clinicalVisits(p);
    if (!cVisits.length) {
      const latestApproved = [];
      for (const s of series(p)) {
        const r = [...s.rows].reverse().find(x => x.approved);
        if (r) latestApproved.push({ name: s.name, value: r.value, unit: s.unit, reference: r.reference || '', group: s.group });
      }
      if (!latestApproved.length && !series(p).length) return `<div class="card center muted">Chưa có lần khám nào.</div>`;
      return `<div class="card">
        <h2>Cận lâm sàng</h2>
        ${latestApproved.length ? latestApproved.map(l => {
          const st = labStatus(l), out = st === 'Cao' || st === 'Thấp';
          return `<div style="margin:5px 0"><b>${esc(l.name)}:</b> <span class="${out ? 'outside' : ''}">${esc(l.value)} ${esc(l.unit)}${out ? ' (' + st + ')' : ''}</span>${l.reference ? ` <span class="muted">[${esc(l.reference)}]</span>` : ''}</div>`;
        }).join('') : '<p class="muted">Chưa có chỉ số đã duyệt.</p>'}
        <button type="button" class="small" style="margin-top:8px" data-a="tab:1">Theo dõi →</button>
      </div>`;
    }
    const v = selectedOverviewVisit(p), idx = cVisits.indexOf(v);
    const { items: linked, latestAfterDate } = visitLinkedLabs(p, v);
    const summaryText = (v.summary || '').trim() || (v.findings || []).map(r => r.text).join('\n');
    const pickerHtml = cVisits.length > 1
      ? `<div class="mobOvPicker"><button type="button" class="plain mobOvStep" data-a="ovVisit:${cVisits[idx + 1]?.id || ''}" ${idx >= cVisits.length - 1 ? 'disabled' : ''}>‹</button><select id="mobOvSelect" class="mobOvSelect" aria-label="Chọn lần khám">${cVisits.map((it, i) => `<option value="${it.id}" ${it.id === v.id ? 'selected' : ''}>Khám ${vn(it.date)}${i === 0 ? ' · Mới nhất' : ''}</option>`).join('')}</select><button type="button" class="plain mobOvStep" data-a="ovVisit:${cVisits[idx - 1]?.id || ''}" ${idx <= 0 ? 'disabled' : ''}>›</button></div>`
      : `<h2>Khám ngày ${vn(v.date)}</h2>`;
    const grouped = ['blood', 'urine', 'other'].map(g => {
      const items = linked.filter(it => it.group === g).slice().sort((a, b) => {
        const sa = labStatus({ value: (a.after || a.base).value, reference: a.ref });
        const sb = labStatus({ value: (b.after || b.base).value, reference: b.ref });
        const oa = sa === 'Cao' || sa === 'Thấp' ? 0 : 1;
        const ob = sb === 'Cao' || sb === 'Thấp' ? 0 : 1;
        return oa - ob;
      });
      return { group: g, title: labGroupNames[g], items };
    }).filter(x => x.items.length);
    const labItemsHtml = grouped.map(({ group: g, title, items }) => `${grouped.length > 1 ? `<div class="findingGroup g-${g}">${title}</div>` : ''}${items.map(it => {
      const nameBtn = `<button type="button" class="ovMetricBtn" data-a="jumpMetric:${encodeURIComponent(it.key)}">${esc(cleanLabName(it.name))}</button>`;
      if (it.base && it.after) {
        const dTxt = mobDeltaText(it.after, it.base), tone = mobDeltaTone(it.base, it.after, it.ref);
        const stB = labStatus({ value: it.base.value, reference: it.ref });
        const stA = labStatus({ value: it.after.value, reference: it.ref });
        const outB = stB === 'Cao' || stB === 'Thấp', outA = stA === 'Cao' || stA === 'Thấp';
        return `<div class="mobLabCmp"><div class="mobLabTop">${nameBtn}${dTxt ? `<span class="deltaBadge delta-${tone}">${esc(dTxt)}</span>` : ''}</div><div class="labCompareRow"><span class="labPrev">${esc(it.base.value)}</span><span class="labArrow">→</span><b class="${outA ? 'outside' : ''}">${esc(it.after.value)} ${esc(it.unit)}</b>${outA ? ` <small class="outside">${stA}</small>` : (stA === 'Trong khoảng' && outB ? '<span class="okFlag">Đạt</span>' : '')}</div><small class="muted">${vn(it.base.date)} → ${vn(it.after.date)}${it.ref ? ' · TC ' + esc(it.ref) : ''}</small></div>`;
      }
      const r = it.base || it.after;
      const st = labStatus({ value: r.value, reference: r.reference || it.ref }), out = st === 'Cao' || st === 'Thấp';
      const dtNote = r.date && r.date !== v.date ? ` · XN ${vn(r.date)}` : '';
      return `<div class="mobLabCmp"><div class="mobLabTop">${nameBtn}${out ? `<span class="deltaBadge delta-warn">${st}</span>` : ''}</div><div class="labCompareRow"><b class="${out ? 'outside' : ''}">${esc(r.value)} ${esc(it.unit)}</b></div>${it.ref || dtNote ? `<small class="muted">${it.ref ? 'TC ' + esc(it.ref) : ''}${dtNote}</small>` : ''}</div>`;
    }).join('')}`).join('');
    return `<div class="card">
      ${pickerHtml}
      ${def('Lý do khám', v.reason)}
      ${def('Tóm tắt bệnh án', summaryText)}
      ${linked.length ? `<div class="def"><small>Cận lâm sàng${latestAfterDate ? `<span class="afterRxTag">Sau đơn → ${shortD(latestAfterDate)}</span>` : ''}</small>${labItemsHtml}</div>` : ''}
      <button type="button" class="small" data-a="openV:${v.id}">Xem đầy đủ lần khám →</button>
    </div>${hasCare(v) ? renderCareCards(v) : ''}`;
  }

  function renderCompareRx(v, prev) {
    if (!hasRx(v)) return '<span class="muted">—</span>';
    const prevHerbs = prev?.herbs?.length ? new Map(prev.herbs.filter(h => h.name?.trim()).map(h => [fold(h.name), h])) : null;
    const curHerbs = (v.herbs || []).filter(h => h.name?.trim() || h.dose?.trim());
    const curKeys = new Set(curHerbs.map(h => fold(h.name)));
    const fHtml = v.formula ? `<div class="cmpRxName">${esc(v.formula)}</div>` : '';
    const hHtml = curHerbs.length ? `<div class="cmpHerbList">${curHerbs.map(h => {
      const key = fold(h.name), old = prevHerbs?.get(key);
      if (prevHerbs && !old) return `<span class="cmpHerb herbAdd">+ ${esc(h.name)}${h.dose ? ' <b>' + esc(h.dose) + '</b>' : ''}</span>`;
      if (old && fold(old.dose || '') !== fold(h.dose || '')) return `<span class="cmpHerb herbMod">${esc(h.name)} <b>${esc(h.dose || '—')}</b> <small>(${esc(old.dose || '—')}→)</small></span>`;
      return `<span class="cmpHerb">${esc(h.name)}${h.dose ? ' <b>' + esc(h.dose) + '</b>' : ''}</span>`;
    }).join('')}</div>` : '';
    const removed = prevHerbs && curHerbs.length ? [...prevHerbs.values()].filter(h => !curKeys.has(fold(h.name))) : [];
    const rHtml = removed.length ? `<div class="cmpRxRemoved">Bỏ: ${removed.map(h => `<s>${esc(h.name)}</s>`).join(', ')}</div>` : '';
    const uHtml = v.rxUse ? `<div class="cmpRxUse">${esc(v.rxUse)}</div>` : '';
    return `<div class="cmpRx">${fHtml}${hHtml}${rHtml}${uHtml}</div>`;
  }

  function renderFollowupTab(p) {
    const cVisits = clinicalVisits(p);
    const recent = cVisits.slice(0, 3).slice().reverse();
    const visitCard = recent.length ? `<div class="card"><h2>Đối chiếu lần khám</h2>
      <div class="tableScroll"><table class="stickyCol"><thead><tr><th>Mục</th>${recent.map(v => `<th>${vn(v.date)}</th>`).join('')}</tr></thead><tbody>
        <tr><td><b>Tóm tắt / Triệu chứng</b></td>${recent.map(v => `<td style="min-width:155px;white-space:pre-wrap">${esc(v.summary || examText(v)) || '<span class="muted">—</span>'}</td>`).join('')}</tr>
        <tr><td><b>Mạch tượng</b></td>${recent.map(v => `<td>${esc(v.pulse) || '<span class="muted">—</span>'}</td>`).join('')}</tr>
        ${recent.some(v => tonguePics(v).length > 0) ? `<tr><td><b>Lưỡi</b></td>${recent.map(v => {
          const tps = tonguePics(v);
          if (!tps.length) return '<td class="muted">—</td>';
          return `<td style="min-width:130px"><div class="cmpTongueList">${tps.map((t, ti) => {
            const src = photoSrc(t.id), cap = t.comment || `Ảnh lưỡi ${ti + 1}`;
            return src ? `<button type="button" class="cmpTongueBtn" data-a="photo:${esc(t.id)}|${encodeURIComponent(cap)}"><img src="${src}" alt="Ảnh lưỡi"><span>${esc(t.comment || 'Xem ảnh')}</span></button>` : `<span class="muted">${esc(cap)}</span>`;
          }).join('')}</div></td>`;
        }).join('')}</tr>` : ''}
        <tr><td><b>Chẩn đoán &amp; Pháp trị</b></td>${recent.map(v => {
          const { modern, yhct, method } = splitDiagnosisAndMethod(v);
          const bits = [];
          if (modern) bits.push(`<div><span class="diagTag modern">YHHĐ</span>${esc(modern)}</div>`);
          if (yhct) bits.push(`<div><span class="diagTag yhct">YHCT</span>${esc(yhct)}</div>`);
          if (method) bits.push(`<div style="color:var(--teal);margin-top:4px"><b>Pháp trị:</b> ${esc(method)}</div>`);
          return `<td style="min-width:165px">${bits.join('') || '<span class="muted">—</span>'}</td>`;
        }).join('')}</tr>
        <tr><td><b>Bài thuốc</b></td>${recent.map((v, i) => `<td style="min-width:170px">${renderCompareRx(v, i > 0 ? recent[i - 1] : null)}</td>`).join('')}</tr>
        ${recent.some(v => v.acupuncture?.trim()) ? `<tr><td><b>Châm cứu</b></td>${recent.map(v => `<td style="white-space:pre-wrap">${esc(v.acupuncture) || '<span class="muted">—</span>'}</td>`).join('')}</tr>` : ''}
      </tbody></table></div></div>` : '';

    const { all, list, counts } = activeSeries(p);
    if (!all.length) return visitCard + `<div class="card center muted">Chưa có kết quả xét nghiệm nào.</div>`;
    if (!list[metricIdx]) metricIdx = 0;
    const lab = list[metricIdx];
    const filters = [['blood', 'Máu', counts.blood], ['urine', 'Nước tiểu', counts.urine], ...(counts.other ? [['other', 'Khác', counts.other]] : []), ['all', 'Tất cả', all.length]];
    const metricOptions = (() => {
      const groups = [];
      const gMap = new Map();
      list.forEach((s, idx) => {
        const pid = s.panel?.id || 'other', ptitle = s.panel?.title || 'Khác';
        if (!gMap.has(pid)) { const o = { title: ptitle, items: [] }; gMap.set(pid, o); groups.push(o); }
        gMap.get(pid).items.push({ s, idx });
      });
      if (groups.length <= 1) return list.map((s, idx) => `<option value="${idx}" ${idx === metricIdx ? 'selected' : ''}>${esc(s.name)} (${esc(s.rows.at(-1)?.value || '')})</option>`).join('');
      return groups.map(g => `<optgroup label="${esc(g.title)}">${g.items.map(({ s, idx }) => `<option value="${idx}" ${idx === metricIdx ? 'selected' : ''}>${esc(s.name)} (${esc(s.rows.at(-1)?.value || '')})</option>`).join('')}</optgroup>`).join('');
    })();
    const chartCard = lab ? `<div class="card">
      <div class="chartHeadRow">
        <select id="mobMetricSelect" class="metricSelect" aria-label="Chọn chỉ số xét nghiệm">${metricOptions}</select>
        <div class="periodRow">${[[6, '6T'], [12, '1N'], [0, 'Tất cả']].map(([val, lbl]) => `<button type="button" class="periodBtn ${chartPeriod === val ? 'on' : ''}" data-a="chartP:${val}">${lbl}</button>`).join('')}</div>
      </div>
      <div class="chipRow" style="margin-top:4px">${filters.map(([k, t, n]) => `<button type="button" class="chipBtn ${labFilter === k ? 'on' : ''}" data-a="labF:${k}">${t} (${n})</button>`).join('')}</div>
      <div id="mobPlot" class="chartBox"></div>
    </div>` : '';

    const allS = series(p).map(s => ({ ...s, rows: cmpScope === 'approved' ? s.rows.filter(r => r.approved) : s.rows }))
      .filter(s => s.rows.length && (cmpGroup === 'all' || s.group === cmpGroup));
    const ordered = sortSeriesByPanels(allS);
    const dates = [...new Set(ordered.flatMap(s => s.rows.map(r => r.date)))].sort((a, b) => a.localeCompare(b));
    const panels = [];
    const pMap = new Map();
    for (const s of ordered) {
      const pid = s.panel?.id || 'other', ptitle = s.panel?.title || 'Khác';
      if (!pMap.has(pid)) { const o = { id: pid, title: ptitle, items: [] }; pMap.set(pid, o); panels.push(o); }
      pMap.get(pid).items.push(s);
    }
    const labRows = panels.map(g => {
      const closed = cmpCollapsedPanels.has(g.id);
      const pHead = `<tr class="grpRow panelToggleRow" data-a="toggleCmpPanel:${esc(g.id)}"><td colspan="${dates.length + 1}">${esc(g.title)} <span class="panelCaret">${closed ? '▸' : '▾'}</span></td></tr>`;
      if (closed) return pHead;
      return pHead + g.items.map(s => {
        const fbRef = ([...s.rows].reverse().find(r => referenceBounds(r.reference || '') || bpRefBounds(r.reference || '')))?.reference || '';
        const isCharted = lab && s.key === lab.key;
        return `<tr><td><button type="button" class="metricLink${isCharted ? ' isCharted' : ''}" data-a="pickChartKey:${encodeURIComponent(s.key)}">${esc(s.name)}</button></td>${dates.map(dt => {
          const hits = s.rows.filter(r => r.date === dt);
          if (!hits.length) return '<td class="muted">—</td>';
          return '<td>' + hits.map(r => {
            const st = labStatus({ value: r.value, reference: r.reference || fbRef });
            const out = st === 'Cao' || st === 'Thấp';
            return `<div class="${out ? 'outside' : ''}"><b>${esc(r.value)}</b> <small>${esc(s.unit)}</small>${out ? ' · ' + st : ''}</div>`;
          }).join('') + '</td>';
        }).join('')}</tr>`;
      }).join('');
    }).join('');

    const labCard = `<div class="card">
      <div class="cmpHeadBar">
        <button type="button" class="plain cmpTitleBtn" data-a="toggleCmpLabs"><h2>Bảng chỉ số chi tiết</h2><span class="panelCaret">${cmpLabsCollapsed ? '▸' : '▾'}</span></button>
      </div>
      ${cmpLabsCollapsed ? '' : `<div class="chipRow" style="margin-top:8px">
        ${[['all', 'Tất cả'], ['blood', 'Máu'], ['urine', 'Nước tiểu'], ['other', 'Khác']].map(([k, t]) => `<button type="button" class="chipBtn ${cmpGroup === k ? 'on' : ''}" data-a="cmpG:${k}">${t}</button>`).join('')}
        ${[['all', 'Tất cả'], ['approved', 'Đã duyệt']].map(([k, t]) => `<button type="button" class="chipBtn ${cmpScope === k ? 'on' : ''}" data-a="cmpS:${k}">${t}</button>`).join('')}
      </div>
      ${ordered.length ? `<div class="tableScroll"><table class="stickyCol"><thead><tr><th>Chỉ số</th>${dates.map(d => `<th>${vn(d)}</th>`).join('')}</tr>${(() => {
        const rxs = rxMarkersForPatient(p);
        if (!rxs.length) return '';
        return `<tr class="rxLinkRow"><th>Đơn thuốc</th>${dates.map(dt => {
          const prior = rxs.filter(v => v.date < dt).at(-1);
          if (prior) return `<th><button type="button" class="rxColBtn" data-a="openV:${prior.id}"><b>Sau đơn ${shortD(prior.date)}</b>${prior.formula ? `<span>${esc(prior.formula)}</span>` : ''}</button></th>`;
          const same = rxs.find(v => v.date === dt);
          if (same) return `<th><button type="button" class="rxColBtn isBase" data-a="openV:${same.id}"><b>Nền ${shortD(same.date)}</b></button></th>`;
          return '<th class="muted">—</th>';
        }).join('')}</tr>`;
      })()}</thead><tbody>${labRows}</tbody></table></div>`
        : '<p class="muted center">Không có chỉ số trong nhóm lọc này.</p>'}`}
    </div>`;
    return visitCard + chartCard + labCard;
  }

  function activeSeries(p) {
    const all = series(p);
    const counts = { blood: 0, urine: 0, other: 0 };
    for (const s of all) counts[s.group] = (counts[s.group] || 0) + 1;
    if (labFilter !== 'all' && !counts[labFilter]) labFilter = counts.blood ? 'blood' : counts.urine ? 'urine' : counts.other ? 'other' : 'all';
    const filtered = labFilter === 'all' ? all : all.filter(s => s.group === labFilter);
    return { all, list: sortSeriesByPanels(filtered), counts };
  }

  function drawMobileChart(p) {
    const el = $('#mobPlot');
    if (!el) return;
    const { list } = activeSeries(p), s = list[metricIdx];
    if (!s) return;
    const cutoff = new Date();
    const day = cutoff.getDate();
    cutoff.setDate(1);
    cutoff.setMonth(cutoff.getMonth() - chartPeriod);
    cutoff.setDate(Math.min(day, new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate()));
    const cutoffIso = chartPeriod > 0 ? iso(cutoff) : '';
    const rows = s.rows.filter(r => !cutoffIso || r.date >= cutoffIso);
    if (!rows.length) {
      el.innerHTML = '<p class="muted center" style="padding:36px 0">Không có kết quả trong khoảng thời gian này.</p>';
      return;
    }
    const last = rows.at(-1);
    const deltaText = mobDeltaText(last, rows.at(-2));
    const refRow = [...rows].reverse().find(r => referenceBounds(r.reference || '') || bpRefBounds(r.reference || '')) || [...s.rows].reverse().find(r => referenceBounds(r.reference || '') || bpRefBounds(r.reference || ''));
    const bpRows = rows.filter(r => r.bp), numRows = rows.filter(r => r.val != null);
    el.innerHTML = `<div class="chartVal"><strong>${esc(last.value)}</strong> <span>${esc(s.unit)}</span>${deltaText ? `<span class="deltaPill">${esc(deltaText)}</span>` : ''}${refRow ? `<span class="refChip">TC: ${esc(refRow.reference)}</span>` : ''}</div><div id="mobSvg" class="svgHost"></div>`;
    const holder = $('#mobSvg');
    const w = holder.clientWidth || 320, h = holder.clientHeight || 220;

    const rxMarkers = rows.length ? rxMarkersForPatient(p).filter(m => (!cutoffIso || m.date >= cutoffIso) && m.date >= shiftIsoDays(rows[0].date, -60)) : [];
    const allDates = [...rows.map(r => r.date), ...rxMarkers.map(m => m.date)].filter(validDate);
    const minT = allDates.length ? Math.min(...allDates.map(dayNum)) : 0;
    const maxT = allDates.length ? Math.max(...allDates.map(dayNum)) : 0;

    if (bpRows.length && !numRows.length) {
      const br = bpRefBounds(refRow?.reference || '');
      const maxSys = br?.maxSys ?? 140, maxDia = br?.maxDia ?? 90;
      const allV = [...bpRows.flatMap(r => [r.bp.sys, r.bp.dia]), maxDia, maxSys];
      const step = 20, lo = Math.max(30, Math.floor((Math.min(...allV) - 10) / step) * step), hi = Math.ceil((Math.max(...allV) + 12) / step) * step;
      const left = 36, right = w - 18, topY = 26, botY = h - 30;
      const y = v => botY - (botY - topY) * (v - lo) / (hi - lo);
      const xDate = d => !validDate(d) || minT === maxT ? (left + right) / 2 : left + 12 + (dayNum(d) - minT) * (right - left - 24) / (maxT - minT);
      const refYs = [y(maxSys), y(maxDia)];
      let svg = '';
      for (let v = lo; v <= hi; v += step) {
        const pos = y(v);
        svg += `<line x1="${left}" y1="${pos}" x2="${right + 6}" y2="${pos}" stroke="#e2eaea" stroke-dasharray="4 4"/>${refYs.some(ry => Math.abs(pos - ry) < 14) ? '' : `<text x="${left - 6}" y="${pos + 4}" text-anchor="end">${v}</text>`}`;
      }
      svg += `<line x1="${left}" y1="${y(maxSys)}" x2="${right + 6}" y2="${y(maxSys)}" stroke="#d6453a" stroke-width="1.4" stroke-dasharray="5 4"/><text class="bpValSys" x="${left - 6}" y="${y(maxSys) + 4}" text-anchor="end">${maxSys}</text>`;
      svg += `<line x1="${left}" y1="${y(maxDia)}" x2="${right + 6}" y2="${y(maxDia)}" stroke="#c96f1b" stroke-width="1.4" stroke-dasharray="5 4"/><text class="refLabel" x="${left - 6}" y="${y(maxDia) + 4}" text-anchor="end">${maxDia}</text>`;
      const rxSvg = renderRxSvgMarkers(rxMarkers, xDate, left, right, topY, botY);
      let sysP = '', diaP = '', pts = '', lastLx = -999;
      const lastX = xDate(last.date);
      rows.forEach((r, i) => {
        const xx = xDate(r.date);
        if (i === rows.length - 1 || (i === 0 && lastX - xx >= 44) || (i > 0 && xx - lastLx >= 46 && lastX - xx >= 42)) { pts += `<text x="${xx}" y="${h - 8}" text-anchor="middle">${shortD(r.date)}</text>`; lastLx = xx; }
        if (!r.bp) return;
        const ys = y(r.bp.sys), yd = y(r.bp.dia);
        sysP += (sysP ? 'L' : 'M') + xx + ' ' + ys;
        diaP += (diaP ? 'L' : 'M') + xx + ' ' + yd;
        pts += `<line x1="${xx}" y1="${ys}" x2="${xx}" y2="${yd}" stroke="#9db5b2" stroke-width="1.6"/><circle cx="${xx}" cy="${ys}" r="4" stroke="#d94e3f" fill="${r === last ? '#d94e3f' : '#fff'}" stroke-width="2"/><circle cx="${xx}" cy="${yd}" r="4" stroke="#087f72" fill="${r === last ? '#087f72' : '#fff'}" stroke-width="2"/>`;
        if (rows.length <= 6) pts += `<text class="bpValSys" x="${xx}" y="${ys - 8}" text-anchor="middle">${r.bp.sys}</text><text class="bpValDia" x="${xx}" y="${yd + 14}" text-anchor="middle">${r.bp.dia}</text>`;
      });
      holder.innerHTML = `<svg width="100%" height="100%">${svg}${rxSvg}${bpRows.length > 1 ? `<path d="${sysP}" fill="none" stroke="#d94e3f" stroke-width="2.2"/><path d="${diaP}" fill="none" stroke="#087f72" stroke-width="2.2"/>` : ''}${pts}</svg>`;
      return;
    }

    if (!numRows.length) { holder.innerHTML = '<p class="muted center" style="padding-top:60px">Chỉ kết quả dạng số mới vẽ biểu đồ.</p>'; return; }
    const bounds = refRow ? referenceBounds(refRow.reference) : null;
    const vals = [...numRows.map(r => r.val), ...(bounds?.min != null ? [bounds.min] : []), ...(bounds?.max != null ? [bounds.max] : [])];
    const max = Math.max(...vals), min = Math.min(...vals);
    const rough = (max - min || Math.abs(max) * 0.2 || 1) / 4, power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * power >= rough) * power;
    let lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    if (min === max) { lo -= step * 2; hi += step * 2; }
    const lbl = v => formatNum(Number(v.toPrecision(6)));
    const left = 16 + Math.max(lbl(lo).length, lbl(hi).length, bounds?.max != null ? lbl(bounds.max).length : 0, bounds?.min != null ? lbl(bounds.min).length : 0) * 7;
    const right = w - 20, topY = 26, botY = h - 30;
    const y = v => botY - (botY - topY) * (v - lo) / (hi - lo);
    const xDate = d => !validDate(d) || minT === maxT ? (left + right) / 2 : left + 12 + (dayNum(d) - minT) * (right - left - 24) / (maxT - minT);
    const yMax = bounds?.max != null ? y(bounds.max) : null, yMin = bounds?.min != null ? y(bounds.min) : null;
    const refYs = [yMax, yMin].filter(v => v != null);
    let svg = '';
    for (let i = 0; i <= Math.round((hi - lo) / step); i++) {
      const v = lo + i * step, pos = y(v);
      svg += `<line x1="${left}" y1="${pos}" x2="${right + 6}" y2="${pos}" stroke="#e2eaea" stroke-dasharray="4 4"/>${refYs.some(ry => Math.abs(pos - ry) < 14) ? '' : `<text x="${left - 8}" y="${pos + 4}" text-anchor="end">${lbl(v)}</text>`}`;
    }
    if (bounds) {
      const bt = yMax != null ? Math.max(topY, Math.min(botY, yMax)) : topY;
      const bb = yMin != null ? Math.max(topY, Math.min(botY, yMin)) : botY;
      if (bb > bt) svg += `<rect x="${left}" y="${bt}" width="${right + 6 - left}" height="${bb - bt}" fill="#0d948814"/>`;
      const refTick = (pos, txt) => `<text class="refLabel" x="${left - 8}" y="${Math.max(12, Math.min(botY + 4, pos + 4))}" text-anchor="end">${txt}</text>`;
      if (yMax != null) svg += `<line x1="${left}" y1="${yMax}" x2="${right + 6}" y2="${yMax}" stroke="#c96f1b" stroke-width="1.5" stroke-dasharray="5 4"/>${refTick(yMax, lbl(bounds.max))}`;
      if (yMin != null) svg += `<line x1="${left}" y1="${yMin}" x2="${right + 6}" y2="${yMin}" stroke="#c96f1b" stroke-width="1.5" stroke-dasharray="5 4"/>${refTick(yMin, lbl(bounds.min))}`;
    }
    const rxSvg = renderRxSvgMarkers(rxMarkers, xDate, left, right, topY, botY);
    let path = '', pts = '', lastLx = -999;
    const lastX = xDate(last.date);
    rows.forEach((r, i) => {
      const xx = xDate(r.date);
      if (i === rows.length - 1 || (i === 0 && lastX - xx >= 44) || (i > 0 && xx - lastLx >= 46 && lastX - xx >= 42)) { pts += `<text x="${xx}" y="${h - 8}" text-anchor="middle">${shortD(r.date)}</text>`; lastLx = xx; }
      if (r.val == null) return;
      const yy = y(r.val);
      path += (path ? 'L' : 'M') + xx + ' ' + yy;
      const st = labStatus({ value: r.value, reference: r.reference || refRow?.reference || '' });
      const out = st === 'Cao' || st === 'Thấp';
      const col = out ? '#c2540a' : '#087f72';
      pts += `<circle cx="${xx}" cy="${yy}" r="4.2" stroke="${col}" fill="${r === last ? col : '#fff'}" stroke-width="2.2"/>`;
      if (rows.length <= 6) pts += `<text class="val ${out ? 'outVal' : ''}" x="${xx}" y="${yy - 10}" text-anchor="middle">${esc(r.value)}</text>`;
    });
    holder.innerHTML = `<svg width="100%" height="100%">${svg}${rxSvg}${numRows.length > 1 ? `<path d="${path}" fill="none" stroke="#087f72" stroke-width="2.4" stroke-linecap="round"/>` : ''}${pts}</svg>`;
  }

  function renderHistoryTab(p) {
    const cVisits = clinicalVisits(p), lRecs = labRecords(p);
    const infoCard = `<div class="card"><h2>Thông tin hồ sơ</h2>
      ${def('Họ và tên', p.name)}${def('Ngày sinh', p.dob ? vn(p.dob) + ' (' + age(p.dob) + ' tuổi)' : '')}
      ${def('Giới tính', p.sex)}${def('Điện thoại', p.phone)}${def('Địa chỉ / Quê quán', p.address)}
      ${def('Nghề nghiệp', p.occupation)}${def('Dân tộc', p.ethnicity)}
      ${def('Dị ứng', p.allergy)}${def('Tiền sử & ghi chú', p.history)}
    </div>`;
    const histCard = `<div class="card"><h2>Lịch sử khám${cVisits.length ? ' (' + cVisits.length + ')' : ''}</h2>
      ${cVisits.map(v => `<button type="button" class="visitCard" data-a="openV:${v.id}">
        <div><b>${vn(v.date)} · ${esc(visitTitle(v))}</b><small>${esc(v.summary || v.diagnosisModern || v.diagnosis || examText(v).slice(0, 80) || 'Xem chi tiết')}</small></div>
        <span class="muted">${v.labs?.length ? v.labs.length + ' XN · ' : ''}${v.photos?.length ? v.photos.length + ' ảnh' : '›'}</span>
      </button>`).join('') || '<p class="muted center">Chưa có lần khám.</p>'}
    </div>`;
    const labHistCard = lRecs.length ? `<div class="card"><h2>Phiếu xét nghiệm</h2>
      ${lRecs.map(v => {
        const dt = labRecordDate(v);
        return `<button type="button" class="visitCard" data-a="openV:${v.id}">
          <div><b>${vn(dt)} · ${esc(labRecordTitle(v))}</b><small>${esc(labRecordCaption(v))}</small></div>
          <span class="muted">${v.labs?.length ? v.labs.length + ' chỉ số' : otherImages(v).length + ' ảnh'}</span>
        </button>`;
      }).join('')}
    </div>` : '';
    return histCard + labHistCard + infoCard;
  }

  function renderVisitDetail() {
    const p = person(), v = p?.visits?.find(x => x.id === selectedVisitId);
    if (!p || !v) { screen = 'patient'; render(); return; }
    const labOnly = isLabOnly(v);
    const tongues = tonguePics(v), notes = notePics(v), scans = otherImages(v);
    const thumbHtml = (list, labelFn) => `<div class="photoGrid">${list.map((it, i) => {
      const id = typeof it === 'string' ? it : it.id;
      const cap = typeof it === 'string' ? labelFn(i) : (it.comment || labelFn(i));
      const src = photoSrc(id);
      return src ? `<button type="button" class="photoThumb" data-a="photo:${esc(id)}|${encodeURIComponent(cap)}"><img src="${src}" alt="${esc(cap)}"><span>${esc(cap)}</span></button>` : '';
    }).join('')}</div>`;
    const labCard = (v.labs?.length || scans.length) ? `<div class="card"><h2>Xét nghiệm (${v.labs?.length || 0})</h2>
        ${scans.length ? thumbHtml(scans, i => 'Phiếu XN ' + (i + 1)) : ''}
        ${v.labs?.length ? `<div class="tableScroll" style="margin-top:8px"><table><thead><tr><th>Chỉ số</th><th>Kết quả</th><th>Tham chiếu</th><th>Ngày XN</th></tr></thead><tbody>
          ${v.labs.map(l => {
            const st = labStatus(l), out = st === 'Cao' || st === 'Thấp';
            return `<tr class="${out ? 'abnRow' : ''}"><td><b>${esc(cleanLabName(l.name))}</b></td><td class="${out ? 'outside' : ''}"><b>${esc(l.value)}</b> ${esc(l.unit)}${out ? ' (' + st + ')' : ''}</td><td>${esc(l.reference) || '—'}</td><td>${vn(labDate(l, v))}</td></tr>`;
          }).join('')}
        </tbody></table></div>` : ''}
      </div>` : '';

    $('#app').innerHTML = `<header class="topbar">
      <button type="button" data-a="backPatient">← Hồ sơ</button>
      <div class="title"><h1>${labOnly ? 'Xét nghiệm ' + vn(labRecordDate(v)) : 'Khám ' + vn(v.date)}</h1><small>${esc(p.name)}</small></div>
      <button type="button" data-a="logout">Thoát</button>
    </header>
    <div class="page">
      ${labOnly ? (labCard || '<div class="card center muted">Chưa có chỉ số xét nghiệm.</div>') : `<div class="card"><h2>Nội dung khám</h2>
        ${def('Lý do khám', v.reason)}
        ${def('Tóm tắt bệnh án', v.summary)}
        ${def('Bệnh án chi tiết', examText(v))}
        ${notes.length ? `<div class="def"><small>Ảnh bệnh án giấy</small>${thumbHtml(notes, i => 'Ảnh giấy ' + (i + 1))}</div>` : ''}
        ${def('Mạch tượng', v.pulse)}
        ${tongues.length ? `<div class="def"><small>Ảnh lưỡi</small>${thumbHtml(tongues, i => 'Ảnh lưỡi ' + (i + 1))}</div>` : ''}
      </div>
      ${labCard}
      ${hasCare(v) ? renderCareCards(v) : ''}`}
    </div>`;
  }

  function render() {
    if (!vaultData || screen === 'unlock') renderUnlock();
    else if (screen === 'list') renderList();
    else if (screen === 'visit') renderVisitDetail();
    else renderPatient();
  }

  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-a]');
    if (!el) return;
    const raw = el.dataset.a;
    const idx = raw.indexOf(':');
    const op = idx < 0 ? raw : raw.slice(0, idx), arg = idx < 0 ? '' : raw.slice(idx + 1);
    switch (op) {
      case 'googleLogin': startGoogleLogin(getStoredToken()?.email || ''); break;
      case 'refreshDrive': await syncFromDriveNow(true); break;
      case 'logout': await signOutAll(); break;
      case 'pickFile': $('#fileInput')?.click(); break;
      case 'clearCache':
        await clearCachedVault(); cachedMeta = null; pendingFile = null; render(); toast('Đã xóa tệp khỏi thiết bị này'); break;
      case 'toggleSort': sortAlpha = !sortAlpha; render(); break;
      case 'openP': selectedId = Number(arg); overviewVisitId = null; tab = 0; metricIdx = 0; chartPeriod = 0; labFilter = 'blood'; cmpLabsCollapsed = false; cmpCollapsedPanels = new Set(); screen = 'patient'; window.scrollTo(0, 0); render(); break;
      case 'ovVisit': if (arg) { overviewVisitId = Number(arg); render(); } break;
      case 'chartP': chartPeriod = Number(arg); render(); break;
      case 'jumpMetric': {
        const p = person();
        const key = decodeURIComponent(arg || '');
        if (p && key) {
          tab = 1;
          const all = series(p);
          let idx = activeSeries(p).list.findIndex(s => s.key === key);
          if (idx < 0) {
            const found = all.find(s => s.key === key);
            if (found) {
              labFilter = found.group || 'all';
              idx = activeSeries(p).list.findIndex(s => s.key === key);
              if (idx < 0) { labFilter = 'all'; idx = activeSeries(p).list.findIndex(s => s.key === key); }
            }
          }
          if (idx >= 0) metricIdx = idx;
          render();
          setTimeout(() => $('#mobPlot')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 40);
        }
        break;
      }
      case 'backList': screen = 'list'; window.scrollTo(0, 0); render(); break;
      case 'backPatient': screen = 'patient'; window.scrollTo(0, 0); render(); break;
      case 'tab': tab = Number(arg); window.scrollTo(0, 0); render(); break;
      case 'openV': selectedVisitId = Number(arg); screen = 'visit'; window.scrollTo(0, 0); render(); break;
      case 'labF': labFilter = arg; metricIdx = 0; render(); break;
      case 'pickM': metricIdx = Number(arg); render(); window.scrollTo(0, 0); break;
      case 'cmpG': cmpGroup = arg; render(); break;
      case 'cmpS': cmpScope = arg; render(); break;
      case 'toggleCmpLabs': cmpLabsCollapsed = !cmpLabsCollapsed; render(); break;
      case 'toggleCmpPanel': if (cmpCollapsedPanels.has(arg)) cmpCollapsedPanels.delete(arg); else cmpCollapsedPanels.add(arg); render(); break;
      case 'pickChartKey': {
        const p = person();
        const key = decodeURIComponent(arg || '');
        if (p && key) {
          const all = series(p);
          let idx = activeSeries(p).list.findIndex(s => s.key === key);
          if (idx < 0) {
            const found = all.find(s => s.key === key);
            if (found) {
              labFilter = found.group || 'all';
              idx = activeSeries(p).list.findIndex(s => s.key === key);
              if (idx < 0) { labFilter = 'all'; idx = activeSeries(p).list.findIndex(s => s.key === key); }
            }
          }
          if (idx >= 0) {
            metricIdx = idx;
            render();
            $('#mobPlot')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }
        break;
      }
      case 'photo': {
        const [id, cap] = arg.split('|');
        openLightbox(id, decodeURIComponent(cap || ''));
        break;
      }
      case 'closeLb': $('#viewer').hidden = true; $('#viewer').innerHTML = ''; break;
    }
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'mobOvSelect') {
      overviewVisitId = Number(e.target.value);
      render();
    } else if (e.target.id === 'mobMetricSelect') {
      metricIdx = Number(e.target.value);
      render();
    }
  });

  window.addEventListener('resize', () => { if (screen === 'patient' && tab === 1 && person()) drawMobileChart(person()); });

  (async () => {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    cachedMeta = await loadCachedVault();
    const freshToken = consumeOAuthHash();
    const cachedSnap = await loadCachedData('drive_snapshot');
    if (cachedSnap?.db?.patients) {
      vaultData = cachedSnap;
      screen = 'list';
    }
    render();
    if (freshToken) {
      await syncFromDriveNow(false);
    } else if (vaultData && navigator.onLine) {
      const tok = getStoredToken();
      if (tok?.accessToken && Date.now() < (tok.expiresAt || 0)) {
        syncFromDriveNow(false).catch(() => {});
      }
    }
  })();
})();
