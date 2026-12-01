let RESET_DELAY = 3000;
let resetTimer = null;
let todayEntries = 0;
let isOffline = false;
let localStudents = null;
let ownScanLock = 0;

const urlParams = new URLSearchParams(window.location.search);
const GATE_MODE = urlParams.get('mode') === 'exit' ? 'exit' : 'entry';
const GATE_ID = urlParams.get('gate') || 'main';
const GATE_TOKEN = urlParams.get('token') || '';
// Optional: &dir=in or &dir=out makes this screen show only that machine's scans
const GATE_DIR = { in: 'entry', out: 'exit' }[urlParams.get('dir')] || '';

// --- SERVICE WORKER ---
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// --- OFFLINE SYNC ---
const gateHeaders = GATE_TOKEN ? { 'x-gate-token': GATE_TOKEN } : {};

async function syncStudents() {
  try {
    const res = await fetch('/api/sync', { headers: gateHeaders });
    const data = await res.json();
    // Don't let an error response wipe the good offline cache
    if (!res.ok || !Array.isArray(data.students)) throw new Error('sync failed: ' + res.status);
    try {
      localStorage.setItem('lgu_students', JSON.stringify(data.students));
      localStorage.setItem('lgu_sync_time', data.synced_at);
    } catch (storageErr) {}
    localStudents = data.students;
    setOnlineStatus(true);
    flushOfflineQueue();
  } catch (e) {
    const cached = localStorage.getItem('lgu_students');
    if (cached) localStudents = JSON.parse(cached);
    setOnlineStatus(false);
  }
}

function setOnlineStatus(online) {
  isOffline = !online;
  const dot = document.getElementById('status-dot');
  const label = document.getElementById('status-label');
  if (!dot || !label) return;
  if (online) {
    dot.className = 'k-dot';
    label.textContent = 'System Online';
    label.style.color = 'var(--green)';
  } else {
    dot.className = 'status-dot offline';
    label.textContent = 'OFFLINE MODE';
    label.style.color = 'var(--orange)';
  }
}

function offlineScan(uid) {
  if (!localStudents || !localStudents.length) {
    return { found: false, result: 'unknown', message: 'OFFLINE — NO CACHED DATA' };
  }
  const cleanUid = (uid || '').trim().toUpperCase();
  const student = localStudents.find(s =>
    (s.card_uid && s.card_uid.toUpperCase() === cleanUid) ||
    (s.roll_number && s.roll_number.toUpperCase() === cleanUid)
  );
  if (!student) {
    return { found: false, result: 'unknown', message: 'UNREGISTERED CARD' };
  }
  const currentYear = new Date().getFullYear();
  const isExpired = student.expiry_year && currentYear > student.expiry_year;
  if (isExpired) {
    return { found: true, result: 'denied', message: `CARD EXPIRED — ENTRY DENIED`, student };
  }
  if (student.status === 'suspended' && student.suspended_until) {
    const suspEnd = new Date(student.suspended_until);
    if (suspEnd > new Date()) {
      const daysLeft = Math.ceil((suspEnd - new Date()) / (1000 * 60 * 60 * 24));
      return { found: true, result: 'denied', message: `SUSPENDED — ${daysLeft} DAY${daysLeft !== 1 ? 'S' : ''} LEFT`, student };
    }
  }
  if (student.status !== 'active') {
    const labels = { graduated: 'GRADUATED', frozen: 'SEMESTER FROZEN', suspended: 'SUSPENDED', dropped: 'DROPPED OUT' };
    return { found: true, result: 'denied', message: `${labels[student.status] || 'DENIED'} — OFFLINE`, student };
  }
  return { found: true, result: 'allowed', message: 'ENROLLED STUDENT — ALLOWED (OFFLINE)', student, mode: 'entry' };
}

// --- OFFLINE TAP QUEUE (uploaded to /api/scan/offline-batch on reconnect) ---
const QUEUE_KEY = 'lgu_offline_queue';
let flushing = false;

function readQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (e) { return []; }
}

function queueOfflineTap(uid, ts) {
  const q = readQueue();
  q.push({ card_uid: uid, gate_id: GATE_ID, ts: ts || new Date().toISOString() });
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-5000))); } catch (e) {}
}

async function flushOfflineQueue() {
  if (flushing) return;
  const q = readQueue();
  if (!q.length) return;
  flushing = true;
  try {
    const batch = q.slice(0, 200);
    const res = await fetch('/api/scan/offline-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...gateHeaders },
      body: JSON.stringify({ scans: batch })
    });
    if (!res.ok) return;
    // Re-read in case taps were queued while uploading
    const rest = readQueue().slice(batch.length);
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(rest)); } catch (e) {}
    if (rest.length) setTimeout(flushOfflineQueue, 1000);
  } catch (e) {
  } finally {
    flushing = false;
  }
}

syncStudents();
setInterval(syncStudents, 60000);

// --- AUDIO ---
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

function playBeep(type) {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);

  if (type === 'allowed') {
    osc.frequency.value = 1200;
    osc.type = 'sine';
    gain.gain.value = 0.3;
    osc.start();
    osc.stop(audioCtx.currentTime + 0.15);
  } else if (type === 'denied') {
    osc.frequency.value = 400;
    osc.type = 'square';
    gain.gain.value = 0.25;
    osc.start();
    setTimeout(() => {
      const osc2 = audioCtx.createOscillator();
      const gain2 = audioCtx.createGain();
      osc2.connect(gain2);
      gain2.connect(audioCtx.destination);
      osc2.frequency.value = 300;
      osc2.type = 'square';
      gain2.gain.value = 0.25;
      osc2.start();
      osc2.stop(audioCtx.currentTime + 0.3);
    }, 200);
    osc.stop(audioCtx.currentTime + 0.15);
  } else {
    osc.frequency.value = 500;
    osc.type = 'triangle';
    gain.gain.value = 0.2;
    osc.start();
    osc.stop(audioCtx.currentTime + 0.4);
  }
}

// --- CLOCK & DATE ---
function updateClock() {
  const now = new Date();
  const h = now.getHours();
  const m = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  document.getElementById('clock').textContent = `${h12}:${m}:${s} ${ampm}`;

  const dateEl = document.getElementById('date-display');
  if (dateEl) {
    const days = ['SUN','MON','TUE','WED','THU','FRI','SAT'];
    const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    dateEl.textContent = `${days[now.getDay()]} ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}`;
  }
}
setInterval(updateClock, 1000);
updateClock();

// --- ENTRY COUNT ---
async function updateEntryCount() {
  try {
    const res = await fetch('/api/stats', { headers: gateHeaders });
    const data = await res.json();
    todayEntries = data.entriesToday;
    document.getElementById('entry-count').textContent = todayEntries;
    const insideEl = document.getElementById('inside-count');
    if (insideEl) insideEl.textContent = data.insideCampus || 0;
  } catch (e) {}
}
updateEntryCount();

// --- SCAN ---
function showProcessing(show) {
  const overlay = document.getElementById('processing-overlay');
  const center = document.querySelector('.k-center');
  if (show) {
    overlay.classList.add('active');
    if (center) center.classList.add('scanning');
  } else {
    overlay.classList.remove('active');
    if (center) center.classList.remove('scanning');
  }
}

let lastScanData = null;

function updateLastScan(data) {
  const el = document.getElementById('last-scan');
  if (!el || !data) return;
  const dot = document.getElementById('last-scan-dot');
  const nameEl = document.getElementById('last-scan-name');
  const detailEl = document.getElementById('last-scan-detail');
  const timeEl = document.getElementById('last-scan-time');

  dot.className = 'k-last-scan-dot dot-' + (data.result || 'unknown');
  nameEl.textContent = data.student ? data.student.name : 'Unknown Card';
  detailEl.textContent = data.student ? `— ${data.student.roll_number}` : '';
  const now = new Date();
  const h = now.getHours() % 12 || 12;
  const ampm = now.getHours() >= 12 ? 'PM' : 'AM';
  timeEl.textContent = `${h}:${String(now.getMinutes()).padStart(2,'0')} ${ampm}`;
  el.classList.add('visible');
}

async function handleScan() {
  const input = document.getElementById('card-input');
  const uid = input.value.trim();
  if (!uid) return;
  input.value = '';

  document.getElementById('student-photo').src = '';
  ownScanLock = Date.now();
  const tapTime = new Date().toISOString();

  try {
    // Slow internet shouldn't leave a student standing at the gate — fall back to offline after 8s
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...gateHeaders },
      body: JSON.stringify({ card_uid: uid, mode: GATE_MODE, gate_id: GATE_ID }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error('scan failed: ' + res.status);
    const data = await res.json();
    setOnlineStatus(true);
    lastScanData = data;
    showResult(data);
    flushOfflineQueue();
  } catch (err) {
    setOnlineStatus(false);
    queueOfflineTap(uid, tapTime);
    const data = offlineScan(uid);
    lastScanData = data;
    showResult(data);
  }
}

function showResult(data) {
  if (resetTimer) clearTimeout(resetTimer);

  const app = document.getElementById('app');
  const idleView = document.getElementById('idle-view');
  const resultView = document.getElementById('result-view');
  const banner = document.getElementById('result-banner');
  const studentCard = document.getElementById('student-card');
  const unknownCard = document.getElementById('unknown-card');
  const countdownFill = document.getElementById('countdown-fill');
  const modeEl = document.getElementById('result-mode');

  idleView.classList.add('hidden');
  resultView.classList.remove('hidden');
  resultView.classList.remove('animate-in');
  void resultView.offsetWidth;
  resultView.classList.add('animate-in');

  const isExit = data.mode === 'exit' && data.result === 'allowed';
  banner.className = 'result-banner ' + (isExit ? 'exit' : data.result);
  document.getElementById('result-icon').textContent = isExit ? '👋' : data.result === 'allowed' ? '✅' : data.result === 'denied' ? '🚫' : '⚠️';
  document.getElementById('result-text').textContent = data.message;
  modeEl.textContent = isExit ? 'EXIT SCAN' : data.result === 'allowed' ? 'ENTRY SCAN' : '';

  if (data.found && data.student) {
    studentCard.classList.remove('hidden');
    studentCard.classList.remove('animate-in');
    void studentCard.offsetWidth;
    studentCard.classList.add('animate-in');
    unknownCard.classList.add('hidden');

    document.getElementById('student-photo').src = data.student.photo_url;
    document.getElementById('student-name').textContent = data.student.name;
    document.getElementById('student-roll').textContent = data.student.roll_number;
    document.getElementById('student-dept').textContent = data.student.department;
    const displaySem = data.student.current_semester || data.student.semester;
    document.getElementById('student-sem').textContent = displaySem;
    document.getElementById('student-sec').textContent = data.student.section;

    // Roll line under name
    document.getElementById('student-roll-line').textContent = `${data.student.roll_number} • ${data.student.department} • Sem ${displaySem}`;

    // Status badge under photo
    const statusBadge = document.getElementById('student-status-badge');
    const displayStatus = data.student.status === 'active' ? 'ENROLLED' : data.student.status.toUpperCase();
    statusBadge.textContent = displayStatus;
    statusBadge.className = 'student-status-badge badge-' + (data.student.status === 'active' ? 'enrolled' : data.student.status);

    // Father name
    const fatherItem = document.getElementById('father-info-item');
    const fatherEl = document.getElementById('student-father');
    if (fatherItem && data.student.father_name) {
      fatherEl.textContent = data.student.father_name;
      fatherItem.style.display = '';
    } else if (fatherItem) {
      fatherItem.style.display = 'none';
    }

    // Suspension info
    const suspItem = document.getElementById('suspend-info-item');
    const suspEl = document.getElementById('student-suspend-until');
    if (data.student.status === 'suspended' && data.student.suspended_until) {
      const suspEnd = new Date(data.student.suspended_until);
      const daysLeft = Math.ceil((suspEnd - new Date()) / (1000 * 60 * 60 * 24));
      suspEl.textContent = daysLeft > 0 ? `${daysLeft} day${daysLeft !== 1 ? 's' : ''} left` : 'Expired';
      suspItem.style.display = '';
    } else {
      suspItem.style.display = 'none';
    }

    // Timetable info
    const ttBanner = document.getElementById('timetable-banner');
    const ttIcon = document.getElementById('tt-icon');
    const ttText = document.getElementById('tt-text');
    if (data.timetable) {
      ttBanner.style.display = 'flex';
      if (data.timetable.has_classes && data.timetable.next_class) {
        const nc = data.timetable.next_class;
        ttBanner.className = 'timetable-banner tt-has-class';
        ttIcon.textContent = '📚';
        ttText.innerHTML = `<span class="tt-subject">Next: ${nc.subject}</span><br><span class="tt-detail">${nc.time_start} – ${nc.time_end}${nc.room ? ' • ' + nc.room : ''}</span>`;
      } else if (data.timetable.has_classes) {
        ttBanner.className = 'timetable-banner tt-has-class';
        ttIcon.textContent = '✅';
        ttText.innerHTML = `<span class="tt-subject">${data.timetable.classes.length} class${data.timetable.classes.length > 1 ? 'es' : ''} today</span><br><span class="tt-detail">All classes done for today</span>`;
      } else {
        ttBanner.className = 'timetable-banner tt-no-class';
        ttIcon.textContent = '⚠️';
        ttText.innerHTML = `<span class="tt-subject">NO CLASSES SCHEDULED TODAY</span>`;
      }
    } else {
      ttBanner.style.display = 'none';
    }

    const validityEl = document.getElementById('student-validity');
    if (data.student.enrollment_year && data.student.expiry_year) {
      validityEl.textContent = `${data.student.enrollment_year} - ${data.student.expiry_year}`;
      const currentYear = new Date().getFullYear();
      validityEl.className = currentYear > data.student.expiry_year ? 'info-value status-expired' : 'info-value status-active';
    } else {
      validityEl.textContent = '—';
      validityEl.className = 'info-value';
    }
  } else {
    studentCard.classList.add('hidden');
    unknownCard.classList.remove('hidden');
  }

  app.classList.remove('flash-green', 'flash-red');
  void app.offsetWidth;
  app.classList.add(data.result === 'allowed' ? 'flash-green' : 'flash-red');

  playBeep(data.result);

  todayEntries++;
  const entryEl = document.getElementById('entry-count');
  entryEl.textContent = todayEntries;
  entryEl.classList.remove('pulse');
  void entryEl.offsetWidth;
  entryEl.classList.add('pulse');
  updateEntryCount();

  countdownFill.style.transition = 'none';
  countdownFill.style.width = '100%';
  void countdownFill.offsetWidth;
  countdownFill.style.transition = `width ${RESET_DELAY}ms linear`;
  countdownFill.style.width = '0%';

  // Focus ghost input so RFID reader keystrokes are captured during result screen
  const ghost = document.getElementById('ghost-input');
  ghost.value = '';
  ghost.focus();

  resetTimer = setTimeout(resetToIdle, RESET_DELAY);
}

function resetToIdle() {
  document.getElementById('idle-view').classList.remove('hidden');
  document.getElementById('result-view').classList.add('hidden');
  document.getElementById('app').classList.remove('flash-green', 'flash-red');
  document.getElementById('card-input').focus();
  updateLastScan(lastScanData);
}

// --- EVENTS ---
document.addEventListener('DOMContentLoaded', () => {
  const badge = document.getElementById('gate-badge');
  const gateNames = { gate7: 'GATE 7 — ADMISSION', gate4: 'GATE 4 — PARKING', main: 'MAIN GATE', parking: 'PARKING GATE' };
  badge.textContent = (gateNames[GATE_ID] || GATE_ID.toUpperCase()) + (GATE_DIR ? (GATE_DIR === 'entry' ? ' — IN' : ' — OUT') : '');
  if (GATE_ID === 'gate4' || GATE_ID === 'parking') badge.className = 'k-gate gate-exit';

  document.getElementById('scan-btn').addEventListener('click', handleScan);
  document.getElementById('card-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleScan();
  });
  document.getElementById('idle-view').addEventListener('click', (e) => {
    if (e.target.id !== 'scan-btn') document.getElementById('card-input').focus();
  });
  // Ghost input — captures RFID taps during result screen
  document.getElementById('ghost-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const ghost = document.getElementById('ghost-input');
      const uid = ghost.value.trim();
      if (!uid) return;
      ghost.value = '';
      document.getElementById('card-input').value = uid;
      handleScan();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') resetToIdle();
  });
  document.getElementById('card-input').focus();

  // WebSocket for live counter updates from other gates
  function connectWS() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${location.host}/?token=${encodeURIComponent(GATE_TOKEN)}`);
    let watchdog = null;
    const alive = () => { clearTimeout(watchdog); watchdog = setTimeout(() => ws.close(), 45000); };
    ws.onopen = alive;
    ws.onmessage = (e) => {
      alive();
      try {
        const data = JSON.parse(e.data);
        if (data.type === 'scan') {
          updateEntryCount();
          if (data.gate_id === GATE_ID && (!GATE_DIR || data.mode === GATE_DIR) && Date.now() - ownScanLock > 5000) {
            showResult(data);
          }
        }
      } catch (err) {}
    };
    ws.onclose = () => { clearTimeout(watchdog); setTimeout(connectWS, 2000); };
    ws.onerror = () => ws.close();
  }
  connectWS();
});
