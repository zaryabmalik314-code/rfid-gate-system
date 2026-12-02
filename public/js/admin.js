let currentStudentPage = 1;
let currentLogPage = 1;
let searchTimeout = null;

function getToken() { return sessionStorage.getItem('admin_token'); }

function authHeaders() {
  return { 'Authorization': `Bearer ${getToken()}`, 'Content-Type': 'application/json' };
}

async function authFetch(url, opts = {}) {
  if (!opts.headers) opts.headers = {};
  if (opts.headers instanceof Headers) {
    opts.headers.set('Authorization', `Bearer ${getToken()}`);
  } else {
    opts.headers['Authorization'] = `Bearer ${getToken()}`;
  }
  if (opts.body instanceof FormData) delete opts.headers['Content-Type'];
  const res = await fetch(url, opts);
  if (res.status === 401) {
    sessionStorage.removeItem('admin_token');
    showLogin();
    throw new Error('Session expired');
  }
  return res;
}

function showLogin() {
  document.getElementById('login-overlay').classList.remove('hidden');
  document.getElementById('admin-layout').classList.add('hidden');
  document.getElementById('login-password').focus();
}

function showAdmin() {
  document.getElementById('login-overlay').classList.add('hidden');
  document.getElementById('admin-layout').classList.remove('hidden');
  loadStats();
  loadStudents();
  loadDepartments();
  initLiveWS();
}

async function handleLogin(e) {
  e.preventDefault();
  const pw = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw })
    });
    const data = await res.json();
    if (data.token) {
      sessionStorage.setItem('admin_token', data.token);
      showAdmin();
    } else {
      errEl.textContent = data.error || 'Wrong password';
      errEl.classList.remove('hidden');
    }
  } catch (err) {
    errEl.textContent = 'Connection error';
    errEl.classList.remove('hidden');
  }
}

async function handleLogout() {
  try { await fetch('/api/admin/logout', { method: 'POST', headers: authHeaders() }); } catch(e) {}
  sessionStorage.removeItem('admin_token');
  showLogin();
}

document.addEventListener('DOMContentLoaded', () => {
  if (getToken()) {
    showAdmin();
  } else {
    showLogin();
  }
  setInterval(() => { if (getToken()) loadStats(); }, 30000);
});

// --- TABS ---
function switchTab(tab) {
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
  document.querySelector(`[onclick="switchTab('${tab}')"]`).classList.add('active');
  document.getElementById(`tab-${tab}`).classList.add('active');
  if (tab === 'live') initLiveWS();
  if (tab === 'alerts') { initLiveWS(); resetAlertBadge(); loadAlertsFromDB(); }
  if (tab === 'logs') loadLogs();
  if (tab === 'timetable') { loadTimetable(); loadTTDepts(); }
  if (tab === 'team') { loadTeamMembers(); loadRegExcelStats(); loadMappingProgress(); }
  if (tab === 'analytics') loadAnalytics();
  if (tab === 'ait') loadAitUsers();
}

// --- STATS ---
async function loadStats() {
  const res = await authFetch('/api/stats');
  const s = await res.json();
  document.getElementById('stats-grid').innerHTML = `
    <div class="stat-card"><div class="stat-value" style="color:var(--accent)">${s.total}</div><div class="stat-label">Total Students</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--green)">${s.enrolled}</div><div class="stat-label">Enrolled</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--red)">${s.graduated}</div><div class="stat-label">Graduated</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--orange)">${s.frozen}</div><div class="stat-label">Frozen</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--red)">${s.suspended + s.dropped}</div><div class="stat-label">Suspended/Dropped</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--green)">${s.insideCampus || 0}</div><div class="stat-label">Inside Campus</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--accent)">${s.entriesToday}</div><div class="stat-label">Scans Today</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--green)">${s.allowedToday}</div><div class="stat-label">Allowed</div></div>
    <div class="stat-card"><div class="stat-value" style="color:var(--red)">${s.deniedToday}</div><div class="stat-label">Denied</div></div>
  `;
}

// --- STUDENTS ---
async function loadStudents(page = currentStudentPage) {
  currentStudentPage = page;
  const search = document.getElementById('search-input').value;
  const status = document.getElementById('filter-status').value;
  const dept = document.getElementById('filter-dept').value;

  const params = new URLSearchParams({ page, limit: 50 });
  if (search) params.set('search', search);
  if (status) params.set('status', status);
  if (dept) params.set('department', dept);

  const res = await authFetch(`/api/students?${params}`);
  const data = await res.json();

  const tbody = document.getElementById('students-tbody');
  if (data.students.length === 0) {
    tbody.innerHTML = '<tr><td colspan="12" style="text-align:center;color:var(--muted);padding:40px">No students found</td></tr>';
  } else {
    const currentYear = new Date().getFullYear();
    data.students.forEach(s => { studentCache[s.id] = s; });
    tbody.innerHTML = data.students.map(s => {
      const isExpired = s.expiry_year && currentYear > s.expiry_year;
      const validStr = s.enrollment_year && s.expiry_year ? `${s.enrollment_year}-${s.expiry_year}` : '—';
      const validStyle = isExpired ? 'color:var(--red)' : 'color:var(--green)';
      let suspInfo = '';
      if (s.status === 'suspended' && s.suspended_until) {
        const until = new Date(s.suspended_until);
        const daysLeft = Math.ceil((until - new Date()) / (1000 * 60 * 60 * 24));
        suspInfo = daysLeft > 0 ? ` <span style="font-size:10px;color:var(--orange)">(${daysLeft}d left)</span>` : ' <span style="font-size:10px;color:var(--green)">(expired)</span>';
      }
      const genderIcon = s.gender === 'Male' ? '♂' : s.gender === 'Female' ? '♀' : '—';
      const genderColor = s.gender === 'Male' ? 'var(--accent)' : s.gender === 'Female' ? '#e879f9' : 'var(--muted)';
      return `
      <tr>
        <td><img src="${s.photo_url}" class="photo-small name-link" alt="${s.name}" onclick="openProfile(${s.id})"></td>
        <td><strong class="name-link" onclick="openProfile(${s.id})">${s.name}</strong><br><span style="font-size:10px;color:var(--muted)">${s.father_name || ''}</span></td>
        <td>${s.roll_number}</td>
        <td style="font-size:11px;color:var(--muted)">${s.card_uid}</td>
        <td>${s.department}</td>
        <td style="text-align:center">${s.semester}</td>
        <td style="text-align:center">${s.section}</td>
        <td style="text-align:center;color:${genderColor};font-size:16px" title="${s.gender || ''}">${genderIcon}</td>
        <td style="font-size:11px;color:var(--muted)">${s.phone || '—'}</td>
        <td style="font-size:12px;font-weight:700;${validStyle}">${validStr}${isExpired ? ' ⛔' : ''}</td>
        <td>
          <select class="status-select" onchange="updateStatus(${s.id}, this.value)">
            ${[['active','Enrolled'],['graduated','Graduated'],['frozen','Frozen'],['suspended','Suspended'],['dropped','Dropped']].map(([val,lbl]) =>
              `<option value="${val}" ${s.status === val ? 'selected' : ''}>${lbl}</option>`
            ).join('')}
          </select>${suspInfo}
        </td>
        <td class="actions-cell">
          <button class="btn-small btn-edit" onclick='editStudent(${JSON.stringify(s)})'>Edit</button>
          <button class="btn-small btn-delete" onclick="deleteStudent(${s.id}, '${s.name}')">Del</button>
        </td>
      </tr>
    `}).join('');
  }

  renderPagination('students-pagination', data.pages, page, (p) => loadStudents(p));
}

function debounceSearch() {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => loadStudents(1), 300);
}

async function loadDepartments() {
  const res = await authFetch('/api/departments');
  const depts = await res.json();
  const select = document.getElementById('filter-dept');
  depts.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d;
    opt.textContent = d;
    select.appendChild(opt);
  });
}

let pendingSuspendId = null;

function showSuspendModal(id, name) {
  pendingSuspendId = id;
  document.getElementById('suspend-title').textContent = `Suspend ${name}`;
  document.getElementById('suspend-desc').textContent = `Choose how long to suspend ${name} from campus (max 3 days).`;
  document.getElementById('suspend-overlay').classList.remove('hidden');
}

function closeSuspendModal() {
  document.getElementById('suspend-overlay').classList.add('hidden');
  pendingSuspendId = null;
  loadStudents();
}

function selectSuspendDays(days) {
  confirmSuspend(days);
}

async function confirmSuspend(days) {
  if (!pendingSuspendId) return;
  await authFetch(`/api/students/${pendingSuspendId}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'suspended', suspended_days: days || null })
  });
  closeSuspendModal();
  loadStudents();
  loadStats();
}

function confirmSuspendCustom() {
  confirmSuspend(1);
}

async function updateStatus(id, status) {
  if (status === 'suspended') {
    const nameEl = document.querySelector(`[onchange="updateStatus(${id}, this.value)"]`)?.closest('tr')?.querySelector('strong');
    showSuspendModal(id, nameEl ? nameEl.textContent : 'Student');
    return;
  }
  await authFetch(`/api/students/${id}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  loadStudents();
  loadStats();
}

async function deleteStudent(id, name) {
  if (!confirm(`Delete student "${name}"? This cannot be undone.`)) return;
  await authFetch(`/api/students/${id}`, { method: 'DELETE' });
  loadStudents();
  loadStats();
}

// --- MODAL ---
function showAddModal() {
  document.getElementById('modal-title').textContent = 'Add Student';
  document.getElementById('edit-id').value = '';
  document.getElementById('student-form').reset();
  document.getElementById('f-gender').value = '';
  document.getElementById('modal-overlay').classList.remove('hidden');
}

function editStudent(s) {
  document.getElementById('modal-title').textContent = 'Edit Student';
  document.getElementById('edit-id').value = s.id;
  document.getElementById('f-card-uid').value = s.card_uid;
  document.getElementById('f-name').value = s.name;
  document.getElementById('f-roll').value = s.roll_number;
  document.getElementById('f-dept').value = s.department;
  document.getElementById('f-sem').value = s.semester;
  document.getElementById('f-sec').value = s.section;
  document.getElementById('f-enroll').value = s.enrollment_year || '';
  document.getElementById('f-expiry').value = s.expiry_year || '';
  document.getElementById('f-status').value = s.status;
  document.getElementById('f-father').value = s.father_name || '';
  document.getElementById('f-cnic').value = s.cnic || '';
  document.getElementById('f-phone').value = s.phone || '';
  document.getElementById('f-gender').value = s.gender || '';
  document.getElementById('modal-overlay').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-overlay').classList.add('hidden');
}

async function handleStudentSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('edit-id').value;
  const body = {
    card_uid: document.getElementById('f-card-uid').value,
    name: document.getElementById('f-name').value,
    roll_number: document.getElementById('f-roll').value,
    department: document.getElementById('f-dept').value,
    semester: document.getElementById('f-sem').value,
    section: document.getElementById('f-sec').value,
    enrollment_year: document.getElementById('f-enroll').value,
    expiry_year: document.getElementById('f-expiry').value,
    status: document.getElementById('f-status').value,
    father_name: document.getElementById('f-father').value,
    cnic: document.getElementById('f-cnic').value,
    phone: document.getElementById('f-phone').value,
    gender: document.getElementById('f-gender').value,
  };

  const url = id ? `/api/students/${id}` : '/api/students';
  const method = id ? 'PUT' : 'POST';

  const res = await authFetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await res.json();
  if (data.success) {
    closeModal();
    loadStudents();
    loadStats();
  } else {
    alert('Error: ' + data.error);
  }
}

// --- LOGS ---
async function loadLogs(page = currentLogPage) {
  currentLogPage = page;
  const date = document.getElementById('log-date').value;
  const result = document.getElementById('log-result').value;
  const gate = document.getElementById('log-gate').value;

  const params = new URLSearchParams({ page, limit: 50 });
  if (date) params.set('date', date);
  if (result) params.set('result', result);
  if (gate) params.set('gate', gate);

  const res = await authFetch(`/api/logs?${params}`);
  const data = await res.json();

  const tbody = document.getElementById('logs-tbody');
  if (data.logs.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:40px">No logs found</td></tr>';
  } else {
    tbody.innerHTML = data.logs.map(l => {
      const dt = new Date(l.timestamp);
      const time = isNaN(dt) ? l.timestamp : dt.toLocaleString();
      const mode = l.scan_mode || 'entry';
      const gate = l.gate_id || 'main';
      const gateLabels = { gate7: 'Gate 7', gate4: 'Gate 4', main: 'Main', parking: 'Parking' };
      const gateLabel = gateLabels[gate] || gate.charAt(0).toUpperCase() + gate.slice(1);
      return `
        <tr>
          <td style="white-space:nowrap;font-size:12px">${time}</td>
          <td style="font-size:11px;color:var(--muted)">${l.card_uid}</td>
          <td>${l.student_name || '—'}</td>
          <td>${l.roll_number || '—'}</td>
          <td><span class="badge badge-gate">${gateLabel}</span></td>
          <td><span class="badge badge-${mode}">${mode}</span></td>
          <td>${l.status_at_entry ? `<span class="badge badge-${l.status_at_entry}">${l.status_at_entry}</span>` : '—'}</td>
          <td><span class="badge badge-${l.result}">${l.result}</span></td>
        </tr>
      `;
    }).join('');
  }

  renderPagination('logs-pagination', data.pages, page, (p) => loadLogs(p));
}

// --- IMPORT ---
async function handleImport(e) {
  e.preventDefault();
  const file = document.getElementById('import-file').files[0];
  if (!file) return;

  const formData = new FormData();
  formData.append('file', file);

  const resultDiv = document.getElementById('import-result');
  resultDiv.classList.remove('hidden', 'success', 'error');
  resultDiv.textContent = 'Importing...';

  const res = await authFetch('/api/students/import', { method: 'POST', body: formData });
  const data = await res.json();

  if (data.success) {
    resultDiv.className = 'import-result success';
    resultDiv.innerHTML = `Imported ${data.imported} of ${data.total} students.${data.errors.length ? '<br>Errors: ' + data.errors.join(', ') : ''}`;
    loadStudents();
    loadStats();
    loadDepartments();
  } else {
    resultDiv.className = 'import-result error';
    resultDiv.textContent = 'Error: ' + data.error;
  }
}

async function handleBulkStatus(e) {
  e.preventDefault();
  const file = document.getElementById('bulk-status-file').files[0];
  const status = document.getElementById('bulk-status-select').value;
  if (!file) return;

  const formData = new FormData();
  formData.append('file', file);
  formData.append('status', status);

  const resultDiv = document.getElementById('bulk-result');
  resultDiv.classList.remove('hidden', 'success', 'error');
  resultDiv.textContent = 'Updating...';

  const res = await authFetch('/api/students/bulk-status', { method: 'POST', body: formData });
  const data = await res.json();

  if (data.success) {
    resultDiv.className = 'import-result success';
    resultDiv.innerHTML = `Updated ${data.updated} of ${data.total} students.${data.notFound.length ? '<br>Not found: ' + data.notFound.slice(0, 10).join(', ') + (data.notFound.length > 10 ? '...' : '') : ''}`;
    loadStudents();
    loadStats();
  } else {
    resultDiv.className = 'import-result error';
    resultDiv.textContent = 'Error: ' + data.error;
  }
}

function downloadTemplate() {
  const headers = ['card_uid', 'name', 'roll_number', 'department', 'semester', 'section', 'status', 'enrollment_year', 'expiry_year'];
  const sample = ['LGU-2024-001', 'Ahmed Raza Khan', '001', 'BS-CMAI', '2', 'A', 'active', '2025', '2029'];
  const csv = headers.join(',') + '\n' + sample.join(',') + '\n';
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'student_import_template.csv';
  a.click();
}

// A plain link can't send the login header, so fetch the file and save it
async function exportStudents() {
  try {
    const res = await authFetch('/api/students/export');
    if (!res.ok) throw new Error('server returned ' + res.status);
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `students_export_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) {
    if (e.message !== 'Session expired') alert('Export failed: ' + e.message);
  }
}

async function uploadPhotos() {
  const files = document.getElementById('photo-files').files;
  if (!files.length) return alert('Select photos first');
  const resultDiv = document.getElementById('photo-upload-result');
  resultDiv.classList.remove('hidden');
  let totalMatched = 0, totalNotFound = 0, totalErrors = [];
  const batchSize = 30;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = Array.from(files).slice(i, i + batchSize);
    const fd = new FormData();
    batch.forEach(f => fd.append('photos', f));
    resultDiv.textContent = `Uploading batch ${Math.floor(i/batchSize)+1}/${Math.ceil(files.length/batchSize)} (${i}/${files.length})...`;
    try {
      const res = await fetch('/api/students/upload-photos', { method: 'POST', headers: { 'Authorization': 'Bearer ' + getToken() }, body: fd });
      const data = await res.json();
      if (data.success) { totalMatched += data.matched; totalNotFound += data.notFound; totalErrors.push(...(data.errors||[])); }
      else { resultDiv.textContent = 'Error: ' + data.error; return; }
    } catch(e) { resultDiv.textContent = 'Upload failed: ' + e.message; return; }
  }
  resultDiv.textContent = `Done! Matched: ${totalMatched}, Not found: ${totalNotFound}` + (totalErrors.length ? `\nMissing: ${totalErrors.slice(0,10).join(', ')}` : '');
}

// --- RESET ---
async function resetCampus() {
  if (!confirm('Reset all students to "outside campus"? This clears the inside_campus flag for everyone.')) return;
  const res = await authFetch('/api/reset-campus', { method: 'POST' });
  const data = await res.json();
  alert(`Reset ${data.reset} students to outside.`);
  loadStats();
}

// --- PAGINATION ---
function renderPagination(containerId, totalPages, currentPage, onPageClick) {
  const container = document.getElementById(containerId);
  if (totalPages <= 1) { container.innerHTML = ''; return; }

  let html = `<button ${currentPage <= 1 ? 'disabled' : ''}>← Prev</button>`;
  const start = Math.max(1, currentPage - 2);
  const end = Math.min(totalPages, currentPage + 2);

  for (let i = start; i <= end; i++) {
    html += `<button class="${i === currentPage ? 'active' : ''}">${i}</button>`;
  }

  html += `<button ${currentPage >= totalPages ? 'disabled' : ''}>Next →</button>`;
  container.innerHTML = html;

  container.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      const text = btn.textContent.trim();
      if (text === '← Prev') onPageClick(currentPage - 1);
      else if (text === 'Next →') onPageClick(currentPage + 1);
      else onPageClick(parseInt(text));
    });
  });
}

// --- TIMETABLE ---
let ttDeptsLoaded = false;

async function loadTTDepts() {
  if (ttDeptsLoaded) return;
  const res = await authFetch('/api/timetable/departments');
  const depts = await res.json();
  const select = document.getElementById('tt-dept');
  select.innerHTML = '<option value="">All Departments</option>';
  depts.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d;
    opt.textContent = d;
    select.appendChild(opt);
  });
  ttDeptsLoaded = true;
}

async function loadTimetable() {
  const dept = document.getElementById('tt-dept').value;
  const sem = document.getElementById('tt-sem').value;
  const day = document.getElementById('tt-day').value;

  const params = new URLSearchParams();
  if (dept) params.set('department', dept);
  if (sem) params.set('semester', sem);
  if (day) params.set('day', day);

  const res = await authFetch(`/api/timetable?${params}`);
  const rows = await res.json();

  const tbody = document.getElementById('tt-tbody');
  document.getElementById('tt-count').textContent = `${rows.length} entries`;

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:40px">No timetable entries found</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${r.department}</td>
      <td style="text-align:center">${r.semester}</td>
      <td style="text-align:center">${r.section}</td>
      <td style="text-transform:capitalize">${r.day_of_week}</td>
      <td>${r.time_start}</td>
      <td>${r.time_end}</td>
      <td><strong>${r.subject}</strong></td>
      <td>${r.room || '—'}</td>
      <td>${r.teacher || '—'}</td>
      <td><button class="btn-small btn-delete" onclick="deleteTTEntry(${r.id})">×</button></td>
    </tr>
  `).join('');
}

async function deleteTTEntry(id) {
  await authFetch(`/api/timetable/${id}`, { method: 'DELETE' });
  loadTimetable();
}

async function clearTimetable() {
  const dept = document.getElementById('tt-dept').value;
  const sem = document.getElementById('tt-sem').value;
  const filterDesc = [dept, sem ? `Sem ${sem}` : ''].filter(Boolean).join(', ') || 'ALL';
  if (!confirm(`Clear timetable entries for: ${filterDesc}? This cannot be undone.`)) return;

  const body = {};
  if (dept) body.department = dept;
  if (sem) body.semester = sem;

  const res = await authFetch('/api/timetable/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  alert(`Deleted ${data.deleted} timetable entries.`);
  loadTimetable();
}

async function handleTimetableImport(e) {
  e.preventDefault();
  const file = document.getElementById('tt-import-file').files[0];
  if (!file) return;

  const formData = new FormData();
  formData.append('file', file);

  const resultDiv = document.getElementById('tt-import-result');
  resultDiv.classList.remove('hidden', 'success', 'error');
  resultDiv.textContent = 'Importing timetable...';

  const res = await authFetch('/api/timetable/import', { method: 'POST', body: formData });
  const data = await res.json();

  if (data.success) {
    resultDiv.className = 'import-result success';
    resultDiv.innerHTML = `Imported ${data.imported} of ${data.total} entries.${data.errors.length ? '<br>Errors: ' + data.errors.join(', ') : ''}`;
    loadTimetable();
  } else {
    resultDiv.className = 'import-result error';
    resultDiv.textContent = 'Error: ' + data.error;
  }
}

async function syncPortalTimetable() {
  const btn = document.getElementById('portal-sync-btn');
  const resultEl = document.getElementById('portal-sync-result');
  if (!confirm('This will replace ALL existing timetable data with fresh data from LGU portal. Continue?')) return;

  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Syncing... (this may take a few minutes)';
  resultEl.classList.add('hidden');

  try {
    const res = await authFetch('/api/timetable/sync-portal', { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    resultEl.classList.remove('hidden');
    if (data.success) {
      resultEl.innerHTML = `<div style="color:var(--green)">Synced ${data.imported} classes in ${data.elapsed_seconds}s</div>` +
        (data.synced.length ? `<div style="font-size:12px;color:var(--muted);max-height:200px;overflow:auto;margin-top:8px">${data.synced.join('<br>')}</div>` : '') +
        (data.errors.length ? `<div style="color:var(--orange);margin-top:8px">Errors: ${data.errors.join(', ')}</div>` : '');
      loadTimetable();
      ttDeptsLoaded = false;
      loadTTDepts();
    } else {
      resultEl.innerHTML = `<div style="color:var(--red)">Error: ${data.error}</div>`;
    }
  } catch (e) {
    resultEl.classList.remove('hidden');
    resultEl.innerHTML = `<div style="color:var(--red)">Failed: ${e.message}</div>`;
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg> Sync from Portal';
  }
}

function downloadTimetableTemplate() {
  const headers = ['department', 'semester', 'section', 'day', 'time_start', 'time_end', 'subject', 'room', 'teacher'];
  const sample = ['BS-CMAI', '2', 'A', 'monday', '09:00', '10:30', 'Calculus', 'R-201', 'Dr. Ahmed'];
  const csv = headers.join(',') + '\n' + sample.join(',') + '\n';
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'timetable_template.csv';
  a.click();
}

// --- ANALYTICS ---
const CHART_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#10b981', '#e11d48', '#0ea5e9', '#84cc16', '#d946ef', '#64748b'];

function renderDonut(containerId, legendId, items, total) {
  const el = document.getElementById(containerId);
  const legend = document.getElementById(legendId);
  if (!items.length) { el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:40px">No data</div>'; return; }

  let gradient = '';
  let angle = 0;
  items.forEach((item, i) => {
    const slice = (item.count / total) * 360;
    const color = CHART_COLORS[i % CHART_COLORS.length];
    gradient += `${color} ${angle}deg ${angle + slice}deg, `;
    angle += slice;
  });
  el.style.background = `conic-gradient(${gradient.slice(0, -2)})`;
  el.innerHTML = `<div class="donut-center"><div class="donut-center-value">${total.toLocaleString()}</div><div class="donut-center-label">Total</div></div>`;

  legend.innerHTML = items.map((item, i) => {
    const pct = ((item.count / total) * 100).toFixed(1);
    return `<div class="legend-item"><span class="legend-dot" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></span>${item.label} <span class="legend-count">${item.count} (${pct}%)</span></div>`;
  }).join('');
}

function renderBars(containerId, items, color) {
  const el = document.getElementById(containerId);
  if (!items.length) { el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:20px">No data</div>'; return; }
  const max = Math.max(...items.map(i => i.count));
  el.innerHTML = items.map((item, idx) => {
    const pct = max > 0 ? (item.count / max) * 100 : 0;
    const c = color || CHART_COLORS[idx % CHART_COLORS.length];
    return `<div class="bar-row"><div class="bar-label" title="${item.label}">${item.label}</div><div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${c}"></div></div><div class="bar-value">${item.count.toLocaleString()}</div></div>`;
  }).join('');
}

function renderVBars(containerId, items, colorFn) {
  const el = document.getElementById(containerId);
  if (!items.length) { el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:20px">No data</div>'; return; }
  const max = Math.max(...items.map(i => i.value));
  el.innerHTML = `<div class="vbar-chart">${items.map((item, i) => {
    const pct = max > 0 ? (item.value / max) * 100 : 0;
    const c = colorFn ? colorFn(item, i) : 'var(--accent)';
    return `<div class="vbar-col"><div class="vbar-value">${item.value}</div><div class="vbar-fill" style="height:${pct}%;background:${c}"></div><div class="vbar-label">${item.label}</div></div>`;
  }).join('')}</div>`;
}

function renderStackedVBars(containerId, items) {
  const el = document.getElementById(containerId);
  if (!items.length) { el.innerHTML = '<div style="text-align:center;color:var(--muted);padding:20px">No data</div>'; return; }
  const max = Math.max(...items.map(i => i.allowed + i.denied));
  el.innerHTML = `<div class="vbar-chart">${items.map(item => {
    const total = item.allowed + item.denied;
    const h = max > 0 ? (total / max) * 100 : 0;
    const allowedH = total > 0 ? (item.allowed / total) * h : 0;
    const deniedH = total > 0 ? (item.denied / total) * h : 0;
    return `<div class="vbar-col"><div class="vbar-value">${total}</div><div class="vbar-fill-stack" style="height:${h}%"><div class="vbar-seg" style="height:${deniedH > 0 ? (item.denied/total*100) : 0}%;background:var(--red)"></div><div class="vbar-seg" style="flex:1;background:var(--green)"></div></div><div class="vbar-label">${item.label}</div></div>`;
  }).join('')}</div>`;
}

async function loadAnalytics() {
  const res = await authFetch('/api/stats/detailed');
  const d = await res.json();

  // --- Summary cards ---
  const weekTotal = d.dailyScans.reduce((s, r) => s + r.total, 0);
  const weekAllowed = d.dailyScans.reduce((s, r) => s + r.allowed, 0);
  const weekDenied = d.dailyScans.reduce((s, r) => s + r.denied, 0);
  const allowRate = weekTotal > 0 ? ((weekAllowed / weekTotal) * 100).toFixed(1) : '0';
  const peakHour = d.peakHours.length ? d.peakHours.reduce((a, b) => a.count > b.count ? a : b) : null;
  const peakLabel = peakHour ? (peakHour.hour > 12 ? (peakHour.hour - 12) + ':00 PM' : (peakHour.hour === 12 ? '12:00 PM' : peakHour.hour + ':00 AM')) : '—';
  const topDept = d.departments.length ? d.departments[0] : null;

  document.getElementById('an-summary').innerHTML = `
    <div class="an-stat">
      <div class="an-stat-label">Scans This Week</div>
      <div class="an-stat-value">${weekTotal.toLocaleString()}</div>
      <div class="an-stat-sub"><span class="up">${weekAllowed.toLocaleString()} allowed</span> · <span class="down">${weekDenied.toLocaleString()} denied</span></div>
    </div>
    <div class="an-stat">
      <div class="an-stat-label">Allow Rate</div>
      <div class="an-stat-value">${allowRate}%</div>
      <div class="an-stat-sub"><span class="neutral">${weekDenied} denied of ${weekTotal}</span></div>
    </div>
    <div class="an-stat">
      <div class="an-stat-label">Busiest Hour</div>
      <div class="an-stat-value">${peakLabel}</div>
      <div class="an-stat-sub"><span class="neutral">${peakHour ? peakHour.count + ' scans (7-day)' : 'No data'}</span></div>
    </div>
    <div class="an-stat">
      <div class="an-stat-label">Top Department</div>
      <div class="an-stat-value" style="font-size:18px">${topDept ? topDept.label : '—'}</div>
      <div class="an-stat-sub"><span class="neutral">${topDept ? topDept.count + ' students' : 'No data'}</span></div>
    </div>`;

  // --- Daily scan stacked bars (allowed vs denied) ---
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dailyItems = d.dailyScans.map(r => {
    const dt = new Date(r.day);
    return { label: dayNames[dt.getUTCDay()] + ' ' + (dt.getUTCMonth() + 1) + '/' + dt.getUTCDate(), allowed: r.allowed, denied: r.denied };
  });
  document.getElementById('daily-total-label').textContent = weekTotal + ' total scans';
  renderStackedVBars('daily-chart', dailyItems);

  // --- Peak hours ---
  const hourItems = [];
  for (let h = 7; h <= 21; h++) {
    const found = d.peakHours.find(r => r.hour === h);
    hourItems.push({ label: h > 12 ? (h - 12) + 'p' : (h === 12 ? '12p' : h + 'a'), value: found ? found.count : 0 });
  }
  renderVBars('hourly-chart', hourItems, (item) => {
    if (item.value === 0) return 'var(--border)';
    const max = Math.max(...hourItems.map(i => i.value));
    const ratio = item.value / max;
    return ratio > 0.7 ? 'var(--red)' : ratio > 0.4 ? 'var(--orange)' : 'var(--green)';
  });

  // --- Gate traffic donut ---
  const gateTotal = d.gatewise.reduce((s, r) => s + r.count, 0);
  renderDonut('gate-chart', 'gate-legend', d.gatewise.map(r => ({ label: r.label.charAt(0).toUpperCase() + r.label.slice(1), count: r.count })), gateTotal);

  // --- Gender donut ---
  const genderTotal = d.gender.reduce((s, r) => s + r.count, 0);
  renderDonut('gender-chart', 'gender-legend', d.gender.map(r => ({ label: r.label, count: r.count })), genderTotal);

  // --- Status donut ---
  const statusMap = { active: 'Enrolled', graduated: 'Graduated', frozen: 'Frozen', suspended: 'Suspended', dropped: 'Dropped' };
  const statusTotal = d.status.reduce((s, r) => s + r.count, 0);
  renderDonut('status-chart', 'status-legend', d.status.map(r => ({ label: statusMap[r.label] || r.label, count: r.count })), statusTotal);

  // --- Department bars (top 10) ---
  document.getElementById('dept-count-label').textContent = d.departments.length + ' departments';
  renderBars('dept-chart', d.departments.slice(0, 10).map(r => ({ label: r.label, count: r.count })));

  // --- Enrollment year bars ---
  renderBars('year-chart', d.enrollmentYears.map(r => ({ label: String(r.label), count: r.count })), 'var(--accent)');
}

// --- LIVE FEED (WebSocket) ---
let liveWS = null;
let liveConnected = false;
const MAX_LIVE_ENTRIES = 100;

const liveAudioCtx = new (window.AudioContext || window.webkitAudioContext)();

function playLiveBeep(result) {
  if (!document.getElementById('live-sound')?.checked) return;
  const osc = liveAudioCtx.createOscillator();
  const gain = liveAudioCtx.createGain();
  osc.connect(gain);
  gain.connect(liveAudioCtx.destination);
  gain.gain.value = 0.15;
  if (result === 'allowed') {
    osc.frequency.value = 880;
    osc.type = 'sine';
  } else if (result === 'denied') {
    osc.frequency.value = 300;
    osc.type = 'square';
  } else {
    osc.frequency.value = 500;
    osc.type = 'triangle';
  }
  osc.start();
  osc.stop(liveAudioCtx.currentTime + 0.1);
}

function setLiveStatus(state) {
  const el = document.getElementById('live-status');
  if (!el) return;
  el.className = 'live-status ' + state;
  const labels = { connected: 'Live', disconnected: 'Disconnected', '': 'Connecting...' };
  el.innerHTML = `<span class="live-dot"></span> ${labels[state] || 'Connecting...'}`;
}

function initLiveWS() {
  if (liveWS && liveWS.readyState <= 1) return;

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  liveWS = new WebSocket(`${protocol}//${location.host}/?token=${encodeURIComponent(getToken() || '')}`);

  liveWS.onopen = () => {
    liveConnected = true;
    setLiveStatus('connected');
  };

  liveWS.onclose = () => {
    liveConnected = false;
    setLiveStatus('disconnected');
    setTimeout(initLiveWS, 3000);
  };

  liveWS.onerror = () => {
    liveWS.close();
  };

  liveWS.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.type === 'scan') addLiveEntry(data);
      if (data.type === 'alert') addAlertEntry(data);
    } catch (err) {}
  };
}

function addLiveEntry(data) {
  const feed = document.getElementById('live-feed');
  if (!feed) return;

  const empty = feed.querySelector('.live-empty');
  if (empty) empty.remove();

  const gateLabels = { gate7: 'Gate 7 — Admission', gate4: 'Gate 4 — Parking', main: 'Main Gate', parking: 'Parking Gate' };
  const gateLabel = gateLabels[data.gate_id] || data.gate_id;
  const modeLabel = data.mode === 'exit' ? 'EXIT' : 'ENTRY';
  const time = new Date(data.timestamp);
  const timeStr = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const entry = document.createElement('div');
  entry.className = `live-entry entry-${data.result}`;

  if (data.student_name) {
    entry.innerHTML = `
      <img src="${data.photo_url || ''}" class="live-entry-photo" alt="" onerror="this.style.display='none'">
      <div class="live-entry-info">
        <div class="live-entry-name">${data.student_name}</div>
        <div class="live-entry-detail">${data.roll_number || ''} ${data.department ? '• ' + data.department : ''}</div>
      </div>
      <div class="live-entry-right">
        <div class="live-entry-time">${timeStr}</div>
        <span class="live-entry-result ${data.result}">${modeLabel} — ${data.result}</span>
        <div class="live-entry-gate">${gateLabel}</div>
      </div>
    `;
  } else {
    entry.innerHTML = `
      <div class="live-entry-photo unknown">?</div>
      <div class="live-entry-info">
        <div class="live-entry-name">Unknown Card</div>
        <div class="live-entry-detail">${data.card_uid}</div>
      </div>
      <div class="live-entry-right">
        <div class="live-entry-time">${timeStr}</div>
        <span class="live-entry-result unknown">UNKNOWN</span>
        <div class="live-entry-gate">${gateLabel}</div>
      </div>
    `;
  }

  feed.insertBefore(entry, feed.firstChild);

  while (feed.children.length > MAX_LIVE_ENTRIES) {
    feed.removeChild(feed.lastChild);
  }

  playLiveBeep(data.result);
  loadStats();
}

function clearLiveFeed() {
  const feed = document.getElementById('live-feed');
  if (feed) feed.innerHTML = '<div class="live-empty">Waiting for scans...</div>';
}

// --- ALERTS ---
let alertCount = 0;
const MAX_ALERTS = 200;
let allAlerts = [];

function addAlertEntry(data) {
  allAlerts.unshift(data);
  if (allAlerts.length > MAX_ALERTS) allAlerts.pop();

  const activeTab = document.querySelector('.tab-content.active')?.id;
  if (activeTab !== 'tab-alerts') {
    alertCount++;
    updateAlertBadge();
  }

  renderAlertToFeed(data);
}

function renderAlertToFeed(data) {
  const feed = document.getElementById('alert-feed');
  if (!feed) return;

  const filter = document.getElementById('alert-filter')?.value || '';
  if (filter && data.alert_type !== filter) return;

  const empty = feed.querySelector('.live-empty');
  if (empty) empty.remove();

  const gateLabels = { gate7: 'Gate 7', gate4: 'Gate 4', main: 'Main', parking: 'Parking' };
  const gateLabel = gateLabels[data.gate_id] || data.gate_id;
  const time = new Date(data.timestamp);
  const timeStr = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const typeLabels = { no_lecture: 'No Lecture', suspended_entry: 'Suspended', unknown_card: 'Unknown', expired_card: 'Expired' };
  const icons = { no_lecture: '📚', suspended_entry: '🚫', unknown_card: '⚠️', expired_card: '⛔' };

  const el = document.createElement('div');
  el.className = `alert-entry severity-${data.severity}`;
  el.dataset.type = data.alert_type;
  const photoHtml = data.photo_url
    ? `<img src="${data.photo_url}" class="alert-photo" alt="" onerror="this.outerHTML='<div class=\\'alert-icon ${data.severity}\\'>${icons[data.alert_type] || '⚠️'}</div>'">`
    : `<div class="alert-icon ${data.severity}">${icons[data.alert_type] || '⚠️'}</div>`;
  el.innerHTML = `
    ${photoHtml}
    <div class="alert-info">
      <div class="alert-title">${data.title}</div>
      <div class="alert-detail">${data.detail} — ${gateLabel}</div>
    </div>
    <div class="alert-meta">
      <div class="alert-time">${timeStr}</div>
      <span class="alert-type-badge ${data.alert_type}">${typeLabels[data.alert_type] || data.alert_type}</span>
    </div>
  `;

  if (data.roll_number) {
    el.onclick = () => openStudentDetail(data);
  }

  feed.insertBefore(el, feed.firstChild);
  while (feed.children.length > MAX_ALERTS) feed.removeChild(feed.lastChild);
}

function updateAlertBadge() {
  const badge = document.getElementById('alert-badge-count');
  if (!badge) return;
  if (alertCount > 0) {
    badge.style.display = '';
    badge.textContent = alertCount > 99 ? '99+' : alertCount;
  } else {
    badge.style.display = 'none';
  }
}

function resetAlertBadge() {
  alertCount = 0;
  updateAlertBadge();
}

async function filterAlerts() {
  const feed = document.getElementById('alert-feed');
  if (!feed) return;
  const filter = document.getElementById('alert-filter')?.value || '';
  feed.innerHTML = '<div class="sd-loading">Loading...</div>';
  try {
    const url = filter ? `/api/alerts?type=${filter}&limit=200` : '/api/alerts?limit=200';
    const res = await authFetch(url);
    const json = await res.json();
    allAlerts = json.alerts || [];
    feed.innerHTML = '';
    if (allAlerts.length === 0) {
      feed.innerHTML = '<div class="live-empty">No alerts match this filter</div>';
      return;
    }
    allAlerts.forEach(data => renderAlertToFeed(data));
  } catch (e) {
    feed.innerHTML = '<div class="live-empty">Failed to load alerts</div>';
  }
}

function clearAlerts() {
  allAlerts = [];
  alertCount = 0;
  updateAlertBadge();
  const feed = document.getElementById('alert-feed');
  if (feed) feed.innerHTML = '<div class="live-empty">No alerts yet — monitoring for suspicious activity...</div>';
  authFetch('/api/alerts', { method: 'DELETE' }).catch(() => {});
}

let alertsLoaded = false;
async function loadAlertsFromDB() {
  if (alertsLoaded) return;
  try {
    const filter = document.getElementById('alert-filter')?.value || '';
    const url = filter ? `/api/alerts?type=${filter}&limit=200` : '/api/alerts?limit=200';
    const res = await authFetch(url);
    const json = await res.json();
    if (!json.alerts?.length) return;
    const feed = document.getElementById('alert-feed');
    const existingRolls = new Set(allAlerts.map(a => a.timestamp));
    const newAlerts = json.alerts.filter(a => !existingRolls.has(a.timestamp));
    if (newAlerts.length === 0) return;
    allAlerts = [...allAlerts, ...newAlerts].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, MAX_ALERTS);
    if (feed) {
      feed.innerHTML = '';
      allAlerts.forEach(data => renderAlertToFeed(data));
    }
    alertsLoaded = true;
  } catch (e) {}
}

// --- STUDENT PROFILE (click a name or photo in the Students table) ---
const studentCache = {};
const escHtml = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pktTime = t => new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });

async function openProfile(id) {
  const s = studentCache[id];
  if (!s) return;
  const overlay = document.getElementById('profile-overlay');
  const body = document.getElementById('profile-body');
  const hasCard = s.card_uid && !/^LGU-/i.test(s.card_uid);
  const expired = s.expiry_year && new Date().getFullYear() > s.expiry_year;
  const field = (label, value, cls = '') => `<div class="pf-field"><div class="pf-label">${label}</div><div class="pf-value ${cls}">${value || '—'}</div></div>`;
  const photo = s.photo_url && !s.photo_url.includes('ui-avatars.com')
    ? `<img src="${escHtml(s.photo_url)}" class="pf-photo" alt="">`
    : `<div class="pf-photo pf-photo-empty">${escHtml((s.name || '?')[0].toUpperCase())}<span>No photo</span></div>`;
  const statusLabel = { active: 'Enrolled', graduated: 'Graduated', frozen: 'Frozen', suspended: 'Suspended', dropped: 'Dropped' }[s.status] || s.status;
  body.innerHTML = `
    <div class="pf-top">
      ${photo}
      <div class="pf-title">
        <div class="pf-name">${escHtml(s.name)}</div>
        <div class="pf-roll">${escHtml(s.roll_number)}</div>
        <div class="pf-badges">
          <span class="pf-pill pf-${escHtml(s.status)}">${escHtml(statusLabel)}</span>
          <span class="pf-pill ${s.inside_campus ? 'pf-inside' : 'pf-outside'}">${s.inside_campus ? 'Inside campus' : 'Outside campus'}</span>
        </div>
      </div>
    </div>
    <div class="pf-section">Card and access</div>
    <div class="pf-grid">
      ${field('Card number', hasCard ? escHtml(s.card_uid) : 'No card yet', hasCard ? 'pf-mono' : 'pf-warn')}
      ${field('Card assigned by', s.mapped_by ? escHtml(s.mapped_by) + (s.mapped_at ? '<br><small>' + pktTime(s.mapped_at) + '</small>' : '') : '')}
      ${field('Face machine ID', s.ait_pin ? escHtml(s.ait_pin) : 'Not linked')}
      ${field('Valid', s.enrollment_year ? `${s.enrollment_year} to ${s.expiry_year || 'no end date'}${expired ? ' (expired)' : ''}` : '', expired ? 'pf-bad' : '')}
      ${s.status === 'suspended' && s.suspended_until ? field('Suspended until', pktTime(s.suspended_until), 'pf-bad') : ''}
    </div>
    <div class="pf-section">Student</div>
    <div class="pf-grid">
      ${field('Father name', escHtml(s.father_name))}
      ${field('Gender', escHtml(s.gender))}
      ${field('CNIC', escHtml(s.cnic), 'pf-mono')}
      ${field('Phone', escHtml(s.phone), 'pf-mono')}
    </div>
    <div class="pf-section">Academic</div>
    <div class="pf-grid">
      ${field('Department', escHtml(s.department))}
      ${field('Semester', escHtml(s.semester))}
      ${field('Section', escHtml(s.section))}
      ${field('Added to E-GATE', s.created_at ? pktTime(s.created_at) : '')}
    </div>
    <div class="pf-section">Recent gate scans <span id="pf-total"></span></div>
    <div id="pf-history" class="pf-history">Loading...</div>
    <div class="pf-actions">
      <button class="btn-small btn-edit pf-btn" onclick="closeProfile(); editStudent(studentCache[${s.id}])">Edit student</button>
      <button class="btn-small pf-btn" onclick="closeProfile()">Close</button>
    </div>`;
  overlay.classList.remove('hidden');
  try {
    const res = await authFetch(`/api/students/${s.id}/history`);
    const h = await res.json();
    document.getElementById('pf-total').textContent = h.total ? `(${h.total} in total)` : '';
    document.getElementById('pf-history').innerHTML = h.logs.length
      ? h.logs.map(l => `<div class="pf-scan"><span>${pktTime(l.timestamp)}</span><span>${escHtml((l.gate_id || '').replace('gate', 'Gate '))}</span><span>${l.scan_mode === 'exit' ? 'Exit' : 'Entry'}</span><span class="pf-r-${escHtml(l.result)}">${escHtml(l.result)}</span></div>`).join('')
      : 'No scans yet';
  } catch (e) {
    const box = document.getElementById('pf-history');
    if (box) box.textContent = 'Could not load scans';
  }
}

function closeProfile() {
  document.getElementById('profile-overlay').classList.add('hidden');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeProfile(); });

// --- STUDENT DETAIL MODAL ---
async function openStudentDetail(alertData) {
  const overlay = document.getElementById('student-detail-overlay');
  const body = document.getElementById('sd-body');
  overlay.classList.remove('hidden');
  body.innerHTML = '<div class="sd-loading">Loading student info...</div>';

  try {
    const res = await authFetch(`/api/students?search=${encodeURIComponent(alertData.roll_number)}&limit=1`);
    const json = await res.json();
    const s = json.students?.[0];

    if (!s) {
      body.innerHTML = `
        <div class="sd-profile">
          <div class="sd-photo-placeholder">?</div>
          <div class="sd-header-info">
            <div class="sd-name">${alertData.student_name || 'Unknown'}</div>
            <div class="sd-roll">${alertData.roll_number || 'N/A'}</div>
          </div>
        </div>
        <div class="sd-alert-context ${alertData.severity}">
          <div class="sd-alert-context-title">${alertData.title}</div>
          <div class="sd-alert-context-detail">${alertData.detail}</div>
        </div>`;
      return;
    }

    const statusClass = (s.status || 'enrolled').toLowerCase();
    const photoHtml = s.photo_url
      ? `<img src="${s.photo_url}" class="sd-photo" alt="Photo">`
      : `<div class="sd-photo-placeholder">${(s.name || '?')[0].toUpperCase()}</div>`;

    const suspendField = s.status === 'suspended' && s.suspended_until
      ? `<div class="sd-field"><div class="sd-field-label">Suspended Until</div><div class="sd-field-value" style="color:var(--red)">${new Date(s.suspended_until).toLocaleDateString()}</div></div>`
      : '';

    body.innerHTML = `
      <div class="sd-profile">
        ${photoHtml}
        <div class="sd-header-info">
          <div class="sd-name">${s.name}</div>
          <div class="sd-roll">${s.roll_number} &bull; ${s.department || ''}</div>
          <span class="sd-status-pill ${statusClass}">${s.status || 'enrolled'}</span>
        </div>
      </div>
      <div class="sd-grid">
        <div class="sd-field"><div class="sd-field-label">Card UID</div><div class="sd-field-value">${s.card_uid || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">Semester</div><div class="sd-field-value">${s.semester || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">Section</div><div class="sd-field-value">${s.section || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">Father</div><div class="sd-field-value">${s.father_name || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">CNIC</div><div class="sd-field-value">${s.cnic || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">Phone</div><div class="sd-field-value">${s.phone || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">Gender</div><div class="sd-field-value">${s.gender || '—'}</div></div>
        <div class="sd-field"><div class="sd-field-label">Valid Until</div><div class="sd-field-value">${s.expiry_year || '—'}</div></div>
        ${suspendField}
      </div>
      <div class="sd-alert-context ${alertData.severity}">
        <div class="sd-alert-context-title">${alertData.title}</div>
        <div class="sd-alert-context-detail">${alertData.detail}</div>
      </div>`;
  } catch (e) {
    body.innerHTML = `<div class="sd-loading" style="color:var(--red)">Failed to load student details</div>`;
  }
}

function closeStudentDetail() {
  document.getElementById('student-detail-overlay').classList.add('hidden');
}

// --- TEAM MANAGEMENT ---
async function loadMappingProgress() {
  try {
    const res = await authFetch('/api/team/stats');
    const d = await res.json();
    const pct = d.total > 0 ? ((d.mapped / d.total) * 100).toFixed(1) : 0;
    document.getElementById('mapping-cards').innerHTML = `
      <div style="flex:1;min-width:120px;background:var(--bg);border-radius:10px;padding:14px 18px">
        <div style="font-size:28px;font-weight:700;color:var(--green)">${d.mapped}</div>
        <div style="font-size:12px;color:var(--muted)">Mapped</div>
      </div>
      <div style="flex:1;min-width:120px;background:var(--bg);border-radius:10px;padding:14px 18px">
        <div style="font-size:28px;font-weight:700;color:var(--orange)">${d.remaining}</div>
        <div style="font-size:12px;color:var(--muted)">Remaining</div>
      </div>
      <div style="flex:1;min-width:120px;background:var(--bg);border-radius:10px;padding:14px 18px">
        <div style="font-size:28px;font-weight:700;color:var(--accent)">${pct}%</div>
        <div style="font-size:12px;color:var(--muted)">Complete</div>
      </div>
    `;
    document.getElementById('mapping-bar').style.width = pct + '%';
    if (d.byMember.length) {
      document.getElementById('mapping-table').innerHTML = `
        <table><thead><tr><th>Team Member</th><th>Cards Mapped</th><th>Share</th></tr></thead>
        <tbody>${d.byMember.map(m => {
          const share = d.mapped > 0 ? ((m.count / d.mapped) * 100).toFixed(1) : 0;
          return `<tr><td><strong>${m.mapped_by}</strong></td><td>${m.count}</td><td>${share}%</td></tr>`;
        }).join('')}</tbody></table>
      `;
    } else {
      document.getElementById('mapping-table').innerHTML = '<p style="color:var(--muted);font-size:13px">No cards mapped yet.</p>';
    }
  } catch (e) { console.error('loadMappingProgress', e); }
}

async function loadTeamMembers() {
  const res = await authFetch('/api/team/list');
  const members = await res.json();
  const tbody = document.getElementById('team-tbody');
  if (!members.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--muted);padding:40px">No team members yet</td></tr>';
    return;
  }
  tbody.innerHTML = members.map(m => {
    const created = new Date(m.created_at).toLocaleDateString();
    return `<tr>
      <td><strong>${m.name}</strong></td>
      <td><span class="badge badge-${m.status === 'approved' ? 'allowed' : 'denied'}">${m.status}</span></td>
      <td style="font-size:12px;color:var(--muted)">${created}</td>
      <td><button class="btn-small btn-delete" onclick="deleteTeamMember(${m.id}, '${m.name}')">Remove</button></td>
    </tr>`;
  }).join('');
}

async function createTeamMember() {
  const name = document.getElementById('team-name').value.trim();
  const pin = document.getElementById('team-pin').value.trim();
  const result = document.getElementById('team-create-result');
  if (!name || !pin) { result.className = 'import-result error'; result.textContent = 'Name and PIN required'; return; }
  try {
    const res = await authFetch('/api/team/create', {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ name, pin })
    });
    const data = await res.json();
    if (data.success) {
      result.className = 'import-result success';
      result.textContent = `Added ${data.member.name} (PIN: ${data.member.pin})`;
      document.getElementById('team-name').value = '';
      document.getElementById('team-pin').value = '';
      loadTeamMembers();
    } else {
      result.className = 'import-result error';
      result.textContent = data.error || 'Failed';
    }
  } catch (e) {
    result.className = 'import-result error';
    result.textContent = 'Connection error';
  }
}

async function addNewStudent() {
  const roll = document.getElementById('new-std-roll').value.trim();
  const name = document.getElementById('new-std-name').value.trim();
  const dept = document.getElementById('new-std-dept').value.trim();
  const sec = document.getElementById('new-std-sec').value.trim();
  const sem = document.getElementById('new-std-sem').value;
  const father = document.getElementById('new-std-father').value.trim();
  const result = document.getElementById('new-std-result');
  if (!roll || !name || !dept) { result.className = 'import-result error'; result.textContent = 'Roll Number, Name, and Department are required'; return; }
  try {
    const res = await authFetch('/api/students/add-single', {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ roll_number: roll, name, department: dept, section: sec || 'A', semester: sem || 1, father_name: father })
    });
    const data = await res.json();
    if (data.success) {
      result.className = 'import-result success';
      result.textContent = `Added ${data.student.name} (${data.student.roll_number}) — Card: ${data.student.card_uid}`;
      document.getElementById('new-std-roll').value = '';
      document.getElementById('new-std-name').value = '';
      document.getElementById('new-std-dept').value = '';
      document.getElementById('new-std-sec').value = '';
      document.getElementById('new-std-sem').value = '1';
      document.getElementById('new-std-father').value = '';
      if (typeof loadMappingProgress === 'function') loadMappingProgress();
    } else {
      result.className = 'import-result error';
      result.textContent = data.error || 'Failed';
    }
  } catch (e) { result.className = 'import-result error'; result.textContent = 'Connection error'; }
}

async function remapCard() {
  const roll = document.getElementById('remap-roll').value.trim();
  const uid = document.getElementById('remap-uid').value.trim();
  const result = document.getElementById('remap-result');
  if (!roll || !uid) { result.className = 'import-result error'; result.textContent = 'Roll Number and Card UID required'; return; }
  try {
    const res = await authFetch('/api/students/remap-card', {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ roll_number: roll, card_uid: uid })
    });
    const data = await res.json();
    if (data.success) {
      result.className = 'import-result success';
      result.textContent = `Remapped ${data.student}: ${data.old_uid} → ${data.new_uid}`;
      document.getElementById('remap-roll').value = '';
      document.getElementById('remap-uid').value = '';
    } else {
      result.className = 'import-result error';
      result.textContent = data.error || 'Failed';
    }
  } catch (e) { result.className = 'import-result error'; result.textContent = 'Connection error'; }
}

async function deleteTeamMember(id, name) {
  if (!confirm(`Remove team member "${name}"?`)) return;
  await authFetch(`/api/team/${id}`, { method: 'DELETE' });
  loadTeamMembers();
}

async function uploadRegExcel() {
  const file = document.getElementById('reg-excel-file').files[0];
  const result = document.getElementById('reg-upload-result');
  if (!file) { result.className = 'import-result error'; result.textContent = 'Select an Excel file first'; return; }
  result.className = 'import-result'; result.textContent = 'Uploading...';
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await authFetch('/api/register/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (data.success) {
      result.className = 'import-result success';
      result.textContent = `Loaded ${data.stats.total} students (${data.stats.mapped} already mapped)`;
      loadRegExcelStats();
    } else {
      result.className = 'import-result error';
      result.textContent = data.error || 'Upload failed';
    }
  } catch (e) {
    result.className = 'import-result error';
    result.textContent = 'Connection error';
  }
}

function downloadRegExcel() {
  window.open('/api/register/download?token=' + getToken(), '_blank');
}

async function loadRegExcelStats() {
  try {
    const res = await fetch('/api/register/stats');
    const el = document.getElementById('reg-excel-stats');
    if (res.status === 404) { el.textContent = 'No Excel file uploaded yet'; return; }
    const s = await res.json();
    el.innerHTML = `Current file: <strong>${s.total}</strong> students, <strong style="color:var(--green)">${s.mapped}</strong> mapped, <strong style="color:var(--orange)">${s.remaining}</strong> remaining`;
  } catch (e) {}
}

// --- AIT DEVICE ---
let aitStudentCache = null;

async function loadAitUsers() {
  const container = document.getElementById('ait-users-list');
  try {
    const res = await authFetch('/api/ait/users');
    const users = await res.json();
    if (!users.length) {
      container.innerHTML = '<p style="color:var(--muted)">No device users synced yet. Connect the AIT device and it will push enrolled users automatically.</p>';
      return;
    }
    let html = '<table class="data-table"><thead><tr><th>PIN</th><th>Device Name</th><th>Linked Student</th><th>Action</th></tr></thead><tbody>';
    for (const u of users) {
      const linked = u.student_id ? `<span style="color:var(--green)">${u.student_name} (${u.roll_number})</span>` : '<span style="color:var(--orange)">Not linked</span>';
      const action = u.student_id
        ? `<button class="btn-danger-sm" onclick="unlinkAit('${u.enrollid}')">Unlink</button>`
        : `<button class="btn-primary-sm" onclick="showAitLink('${u.enrollid}', '${u.name}')">Link Student</button>`;
      html += `<tr><td>${u.enrollid}</td><td>${u.name || '—'}</td><td>${linked}</td><td>${action}</td></tr>`;
    }
    html += '</tbody></table>';
    container.innerHTML = html;
  } catch (e) {
    container.innerHTML = '<p style="color:var(--red)">Failed to load AIT users</p>';
  }
}

async function showAitLink(enrollid, deviceName) {
  if (!aitStudentCache) {
    const res = await authFetch('/api/students?limit=10000');
    const data = await res.json();
    aitStudentCache = data.students || [];
  }
  if (!aitStudentCache.length) {
    alert('No students in database. Import students first.');
    return;
  }
  const search = prompt(`Link AIT PIN ${enrollid} (${deviceName}) to which student?\nType roll number or name to search:`);
  if (!search) return;
  const q = search.toUpperCase();
  const matches = aitStudentCache.filter(s => s.name.toUpperCase().includes(q) || s.roll_number.toUpperCase().includes(q));
  if (!matches.length) { alert('No matching student found.'); return; }
  let pickMsg = 'Select student:\n';
  matches.slice(0, 10).forEach((s, i) => { pickMsg += `${i + 1}. ${s.name} — ${s.roll_number} (${s.department})\n`; });
  if (matches.length > 10) pickMsg += `...and ${matches.length - 10} more\n`;
  const pick = prompt(pickMsg);
  if (!pick) return;
  const idx = parseInt(pick) - 1;
  if (isNaN(idx) || idx < 0 || idx >= matches.length) { alert('Invalid selection'); return; }
  const student = matches[idx];
  const res = await authFetch('/api/ait/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enrollid, student_id: student.id })
  });
  if (res.ok) {
    aitStudentCache = null;
    loadAitUsers();
  } else {
    alert('Failed to link');
  }
}

async function unlinkAit(enrollid) {
  if (!confirm(`Unlink AIT PIN ${enrollid}?`)) return;
  const res = await authFetch('/api/ait/unlink', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enrollid })
  });
  if (res.ok) {
    aitStudentCache = null;
    loadAitUsers();
  }
}
