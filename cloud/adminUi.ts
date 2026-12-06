const ADMIN_CSS = `
  :root { color-scheme: light; --bg:#f7f7f5; --surface:#ffffff; --border:#e6e6e2; --text:#18181b; --muted:#71717a; --accent:#18181b; --danger:#dc2626; --ok:#15803d; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Segoe UI", sans-serif; background:var(--bg); color:var(--text); }
  .wrap { max-width: 1180px; margin: 0 auto; padding: 24px 20px 60px; }
  .top { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:20px; }
  h1 { font-size:20px; margin:0; letter-spacing:-0.3px; }
  .card { background:var(--surface); border:1px solid var(--border); border-radius:12px; padding:16px; margin-bottom:16px; }
  .grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap:12px; margin-bottom:16px; }
  .kpi-label { font-size:12px; color:var(--muted); margin-bottom:6px; }
  .kpi-val { font-size:22px; font-weight:700; font-variant-numeric: tabular-nums; }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  input, select, textarea, button { font:inherit; border-radius:8px; border:1px solid var(--border); padding:8px 10px; background:#fff; color:var(--text); }
  button { cursor:pointer; font-weight:600; }
  button.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
  button.danger { background:var(--danger); color:#fff; border-color:var(--danger); }
  button.ghost { background:#fff; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:10px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
  th { color:var(--muted); font-weight:600; font-size:12px; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; border:1px solid var(--border); }
  .badge.active { color:var(--ok); border-color:#bbf7d0; background:#f0fdf4; }
  .badge.suspended { color:var(--danger); border-color:#fecaca; background:#fef2f2; }
  .split { display:grid; grid-template-columns: 1.5fr 1fr; gap:16px; align-items:start; }
  @media (max-width: 900px) { .split { grid-template-columns: 1fr; } }
  .tabs { display:flex; gap:8px; margin-bottom:16px; }
  .tabs button.active { background:var(--accent); color:#fff; border-color:var(--accent); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12px; }
  .muted { color:var(--muted); font-size:12px; }
  .hidden { display:none !important; }
`;

const ADMIN_MARKUP = `
<div class="wrap">
  <div class="top">
    <h1>HeiTuz 회원 · 운영 관리자 콘솔</h1>
    <div class="row">
      <span id="authState" class="muted"></span>
      <button id="logoutBtn" class="ghost hidden">로그아웃</button>
    </div>
  </div>
  <div id="loginBox" class="card">
    <div class="row" style="margin-bottom:10px">
      <input id="loginEmail" type="email" placeholder="관리자 이메일" style="min-width:220px" />
      <input id="loginPw" type="password" placeholder="비밀번호" style="min-width:160px" />
      <button id="loginBtn" class="primary">이메일 로그인</button>
    </div>
    <div class="row">
      <input id="adminToken" type="password" placeholder="또는 관리자 토큰 (X-Admin-Token)" style="min-width:300px" />
      <button id="tokenBtn" class="ghost">토큰으로 접속</button>
    </div>
    <p id="loginErr" class="muted" style="color:var(--danger);margin:8px 0 0"></p>
  </div>
  <div id="appBox" class="hidden">
    <div id="kpiGrid" class="grid"></div>
    <div class="tabs">
      <button data-tab="members" class="active">회원 관리</button>
      <button data-tab="reports">신고 검토</button>
      <button data-tab="audit">감사 로그</button>
      <button id="refreshBtn" class="ghost" style="margin-left:auto">새로고침</button>
    </div>
    <div id="tab-members" class="split">
      <div class="card">
        <div class="row" style="margin-bottom:12px">
          <input id="qInput" placeholder="이메일 · 이름 · 계정ID 검색" style="flex:1;min-width:180px" />
          <select id="roleFilter"><option value="">전체 역할</option><option value="member">member</option><option value="beta">beta</option><option value="admin">admin</option></select>
          <select id="statusFilter"><option value="">전체 상태</option><option value="active">active</option><option value="suspended">suspended</option></select>
          <button id="searchBtn" class="primary">조회</button>
        </div>
        <table><thead><tr><th>회원</th><th>역할/상태</th><th>잔액</th><th>최근 로그인</th></tr></thead><tbody id="membersBody"></tbody></table>
      </div>
      <div id="detailBox" class="card"><span class="muted">왼쪽 목록에서 회원을 선택하세요.</span></div>
    </div>
    <div id="tab-reports" class="card hidden">
      <div class="row" style="margin-bottom:12px">
        <select id="reportStatusFilter"><option value="">전체 상태</option><option value="open">open</option><option value="reviewing">reviewing</option><option value="resolved">resolved</option><option value="dismissed">dismissed</option></select>
        <button id="loadReportsBtn" class="primary">신고 조회</button>
      </div>
      <table><thead><tr><th>신고</th><th>대상 계정</th><th>상태/조치</th><th>검토</th></tr></thead><tbody id="reportsBody"></tbody></table>
    </div>
    <div id="tab-audit" class="card hidden">
      <table><thead><tr><th>시각</th><th>운영자</th><th>작업</th><th>대상</th><th>내용</th></tr></thead><tbody id="auditBody"></tbody></table>
    </div>
  </div>
</div>`;

const ADMIN_SCRIPT = `
const state = { bearer: sessionStorage.getItem('ht_admin_bearer') || '', token: sessionStorage.getItem('ht_admin_token') || '', selectedId: '' };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTime = (ms) => ms ? new Date(ms).toLocaleString('ko-KR') : '-';

async function api(path, opt = {}) {
  const headers = { ...(opt.body ? { 'content-type': 'application/json' } : {}) };
  if (state.token) headers['x-admin-token'] = state.token;
  else if (state.bearer) headers['authorization'] = 'Bearer ' + state.bearer;
  const res = await fetch(path, { ...opt, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.code || ('HTTP_' + res.status));
  return data;
}

function setAuth(bearer, token) {
  state.bearer = bearer; state.token = token;
  sessionStorage.setItem('ht_admin_bearer', bearer);
  sessionStorage.setItem('ht_admin_token', token);
}

async function boot() {
  if (!state.bearer && !state.token) return;
  try {
    await refreshAll();
    $('loginBox').classList.add('hidden');
    $('appBox').classList.remove('hidden');
    $('logoutBtn').classList.remove('hidden');
    $('authState').textContent = state.token ? '토큰 인증됨' : '관리자 세션 인증됨';
  } catch (e) {
    $('loginErr').textContent = '접속 실패: ' + e.message;
  }
}

async function refreshAll() {
  const ov = await api('/v1/admin/overview');
  const cards = [
    ['전체 회원', ov.totalMembers], ['활성 회원', ov.activeMembers], ['정지 회원', ov.suspendedMembers],
    ['관리자 / 베타', ov.adminCount + ' / ' + ov.betaCount], ['미처리 신고', ov.openReports],
    ['활성 구독', ov.activeSubscriptions], ['총 가용 크레딧', ov.totalAvailableCredits], ['누적 환불 건', ov.totalRefunds],
  ];
  $('kpiGrid').innerHTML = cards.map(([k, v]) => '<div class="card" style="margin:0"><div class="kpi-label">' + esc(k) + '</div><div class="kpi-val">' + esc(v) + '</div></div>').join('');
  await loadMembers();
}

async function loadMembers() {
  const qs = new URLSearchParams({ q: $('qInput').value.trim(), role: $('roleFilter').value, status: $('statusFilter').value });
  const data = await api('/v1/admin/members?' + qs.toString());
  $('membersBody').innerHTML = data.items.map(m =>
    '<tr data-id="' + esc(m.accountId) + '" style="cursor:pointer"><td><div><strong>' + esc(m.displayName) + '</strong></div><div class="muted">' + esc(m.email || m.accountId) + '</div></td>'
    + '<td><span class="badge">' + esc(m.role) + '</span> <span class="badge ' + esc(m.status) + '">' + esc(m.status) + '</span></td>'
    + '<td class="mono">' + esc(m.available) + '</td><td class="muted">' + esc(fmtTime(m.lastLoginAt)) + '</td></tr>'
  ).join('') || '<tr><td colspan="4" class="muted">검색 결과가 없습니다.</td></tr>';
  document.querySelectorAll('#membersBody tr[data-id]').forEach(tr => tr.onclick = () => loadDetail(tr.dataset.id));
  if (state.selectedId) await loadDetail(state.selectedId).catch(() => {});
}

async function loadDetail(id) {
  state.selectedId = id;
  const d = await api('/v1/admin/members/' + encodeURIComponent(id));
  const m = d.member;
  $('detailBox').innerHTML = '<h3 style="margin:0 0 6px">' + esc(m.displayName) + '</h3>'
    + '<div class="mono muted" style="margin-bottom:10px">' + esc(m.accountId) + '</div>'
    + '<div class="muted" style="margin-bottom:10px">이메일: ' + esc(m.email || '-') + ' · 가입경로: ' + esc(m.providers.join(', ')) + ' · 환불: ' + esc(d.refundCount) + '회 · 작업: ' + esc(d.jobCount) + '건</div>'
    + '<div style="margin-bottom:12px"><strong>가용 크레딧:</strong> <span class="mono">' + esc(d.balance.available) + '</span></div>'
    + '<div class="row" style="margin-bottom:8px"><select id="editRole"><option value="member">member</option><option value="beta">beta</option><option value="admin">admin</option></select>'
    + '<input id="editName" value="' + esc(m.displayName) + '" style="flex:1" /></div>'
    + '<textarea id="editNote" rows="2" placeholder="관리자 메모" style="width:100%;margin-bottom:8px">' + esc(m.adminNote) + '</textarea>'
    + '<button id="saveMemberBtn" class="primary" style="width:100%;margin-bottom:14px">회원 정보 저장</button>'
    + '<div class="row" style="margin-bottom:8px"><input id="grantAmt" type="number" placeholder="지급 크레딧" style="width:120px" /><input id="grantReason" placeholder="지급 사유" style="flex:1" /><button id="grantBtn" class="ghost">지급</button></div>'
    + '<div class="row"><input id="suspReason" placeholder="정지/해제 사유" style="flex:1" />'
    + (m.status === 'suspended' ? '<button id="unsuspendBtn" class="primary">정지 해제</button>' : '<button id="suspendBtn" class="danger">계정 정지</button>')
    + '</div><p id="detailMsg" class="muted" style="margin-top:8px"></p>';
  $('editRole').value = m.role;
  $('saveMemberBtn').onclick = async () => {
    await api('/v1/admin/members/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ role: $('editRole').value, displayName: $('editName').value, adminNote: $('editNote').value }) });
    await refreshAll();
  };
  $('grantBtn').onclick = async () => {
    await api('/v1/admin/members/' + encodeURIComponent(id) + '/credits/grant', { method: 'POST', body: JSON.stringify({ amount: Number($('grantAmt').value), reason: $('grantReason').value || '관리자 지급' }) });
    await refreshAll();
  };
  if ($('suspendBtn')) $('suspendBtn').onclick = async () => {
    await api('/v1/admin/members/' + encodeURIComponent(id) + '/suspend', { method: 'POST', body: JSON.stringify({ reason: $('suspReason').value || '관리자 정지' }) });
    await refreshAll();
  };
  if ($('unsuspendBtn')) $('unsuspendBtn').onclick = async () => {
    await api('/v1/admin/members/' + encodeURIComponent(id) + '/unsuspend', { method: 'POST', body: JSON.stringify({ reason: $('suspReason').value || '관리자 해제' }) });
    await refreshAll();
  };
}

async function loadReports() {
  const st = $('reportStatusFilter').value;
  const rows = await api('/v1/admin/reports' + (st ? '?status=' + encodeURIComponent(st) : ''));
  $('reportsBody').innerHTML = rows.items.map(r =>
    '<tr><td><strong>' + esc(r.reason) + '</strong><div class="muted">' + esc(r.detail || '') + '</div></td>'
    + '<td class="mono">' + esc(r.accountId) + '</td><td>' + esc(r.status) + ' / ' + esc(r.action || '-') + '</td>'
    + '<td><button class="ghost" onclick="reviewRep(\\'' + esc(r.reportId) + '\\', \\'none\\')">기각</button> '
    + '<button class="danger" onclick="reviewRep(\\'' + esc(r.reportId) + '\\', \\'suspend\\')">정지</button></td></tr>'
  ).join('') || '<tr><td colspan="4" class="muted">신고 내역이 없습니다.</td></tr>';
}

window.reviewRep = async (id, action) => {
  await api('/v1/admin/reports/' + encodeURIComponent(id) + '/review', { method: 'POST', body: JSON.stringify({ status: action === 'none' ? 'dismissed' : 'resolved', action }) });
  await loadReports();
  await refreshAll();
};

async function loadAudit() {
  const data = await api('/v1/admin/audit?limit=50');
  $('auditBody').innerHTML = data.items.map(a =>
    '<tr><td class="muted">' + esc(fmtTime(a.at)) + '</td><td class="mono">' + esc(a.operatorId) + '</td><td>' + esc(a.action) + '</td><td class="mono">' + esc(a.targetAccountId || '-') + '</td><td>' + esc(a.detail) + '</td></tr>'
  ).join('');
}

$('loginBtn').onclick = async () => {
  try {
    const res = await fetch('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: $('loginEmail').value, password: $('loginPw').value, platform: 'desktop' }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.code || 'LOGIN_FAILED');
    setAuth(data.token, '');
    await boot();
  } catch (e) { $('loginErr').textContent = '로그인 실패: ' + e.message; }
};
$('tokenBtn').onclick = () => { setAuth('', $('adminToken').value.trim()); void boot(); };
$('logoutBtn').onclick = () => { setAuth('', ''); location.reload(); };
$('searchBtn').onclick = () => void loadMembers();
$('refreshBtn').onclick = () => void refreshAll();
$('loadReportsBtn').onclick = () => void loadReports();
document.querySelectorAll('.tabs button[data-tab]').forEach(btn => btn.onclick = () => {
  document.querySelectorAll('.tabs button[data-tab]').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  ['members', 'reports', 'audit'].forEach(t => $('tab-' + t).classList.toggle('hidden', t !== btn.dataset.tab));
  if (btn.dataset.tab === 'reports') void loadReports();
  if (btn.dataset.tab === 'audit') void loadAudit();
});
void boot();
`;

export function renderAdminHtml(): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HeiTuz 관리자 콘솔</title><style>${ADMIN_CSS}</style></head><body>${ADMIN_MARKUP}<script>${ADMIN_SCRIPT}</script></body></html>`;
}
