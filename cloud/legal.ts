import type express from 'express';
import { deleteAccount } from './accountDeletion.js';
import { authenticateEmailForDeletion } from './members.js';
import type { CloudStore } from './store.js';

export type LegalPageKind = 'privacy' | 'terms' | 'account-deletion' | 'support';
export type LegalLang = 'ko' | 'en';
export interface LegalRoutesDeps {
  readonly store?: CloudStore | undefined;
  readonly now?: (() => number) | undefined;
  readonly supportEmail?: string | undefined;
}

const LEGAL_CSS = `
  :root { color-scheme: light; --bg:#f7f7f5; --surface:#ffffff; --border:#e6e6e2; --text:#18181b; --muted:#52525b; --accent:#18181b; --danger:#dc2626; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Pretendard","Segoe UI",sans-serif; background:var(--bg); color:var(--text); line-height:1.65; }
  .wrap { max-width:760px; margin:0 auto; padding:28px 20px 64px; }
  nav { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:20px; font-size:13px; }
  nav a { color:var(--muted); text-decoration:none; padding:6px 10px; border-radius:8px; border:1px solid var(--border); background:var(--surface); }
  nav a.active { color:#fff; background:var(--accent); border-color:var(--accent); font-weight:600; }
  .card { background:var(--surface); border:1px solid var(--border); border-radius:14px; padding:24px; }
  h1 { font-size:22px; margin:0 0 8px; letter-spacing:-0.3px; }
  h2 { font-size:16px; margin:22px 0 8px; }
  p, li { font-size:14px; color:var(--text); margin:6px 0; }
  ul { padding-left:20px; margin:6px 0; }
  .meta { font-size:12px; color:var(--muted); margin-bottom:18px; }
  .form { margin-top:16px; padding-top:16px; border-top:1px solid var(--border); display:grid; gap:10px; }
  input, button { font:inherit; padding:10px 12px; border-radius:8px; border:1px solid var(--border); font-size:14px; }
  button.danger { background:var(--danger); color:#fff; border-color:var(--danger); font-weight:600; cursor:pointer; }
  .msg { font-size:13px; color:var(--muted); margin:4px 0 0; }
`;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function contactSection(lang: LegalLang, supportEmail?: string): string {
  const trimmed = supportEmail?.trim();
  if (!trimmed) return '';
  const safe = escapeHtml(trimmed);
  if (lang === 'en') {
    return `<h2>Contact</h2><p>Questions or requests: <a href="mailto:${safe}">${safe}</a></p>`;
  }
  return `<h2>문의처</h2><p>서비스·개인정보 문의: <a href="mailto:${safe}">${safe}</a></p>`;
}

function legalNav(kind: LegalPageKind, lang: LegalLang): string {
  const labels = lang === 'en'
    ? { privacy: 'Privacy Policy', terms: 'Terms of Service', 'account-deletion': 'Account Deletion', support: 'Support', langHref: `?lang=ko`, langLabel: '한국어' }
    : { privacy: '개인정보처리방침', terms: '이용약관', 'account-deletion': '계정 삭제 안내', support: '고객지원', langHref: `?lang=en`, langLabel: 'English' };
  const link = (k: LegalPageKind) =>
    `<a href="/legal/${k}?lang=${lang}" class="${k === kind ? 'active' : ''}">${labels[k]}</a>`;
  return `<nav>${link('privacy')}${link('terms')}${link('account-deletion')}${link('support')}<a href="/legal/${kind}${labels.langHref}" style="margin-left:auto">${labels.langLabel}</a></nav>`;
}

function privacyBody(lang: LegalLang, supportEmail?: string): string {
  if (lang === 'en') {
    return `<h1>HeiTuz Privacy Policy</h1><p class="meta">Effective Date: 2026-12-03</p>
      <h2>1. Data We Collect</h2><ul><li>Account identifiers (Google/Apple OIDC subject or email address, display name, and sign-in metadata).</li><li>Photos you select or capture solely to perform on-device retouching, face/body sheet creation, and AI style generation.</li><li>Device attestation tokens/hashes to prevent daily free credit abuse, and store purchase/subscription transaction records.</li></ul>
      <h2>2. How We Use & Share Data</h2><ul><li>Photos submitted for cloud generation are transmitted securely to our AI inference providers solely to produce your requested output and are not used to train third-party models.</li><li>Face landmarks and alignment checks run on-device.</li></ul>
      <h2>3. Retention & Deletion</h2><p>You can delete your face sheets or entire account anytime in the app (Settings → Account &amp; Face Profile) or via <a href="/legal/account-deletion?lang=en">Account Deletion</a>. Payment/refund ledgers required by law or anti-abuse records are retained separately in anonymized or restricted form.</p>${contactSection(lang, supportEmail)}`;
  }
  return `<h1>HeiTuz 개인정보처리방침</h1><p class="meta">시행일: 2026-12-03</p>
    <h2>1. 수집하는 정보</h2><ul><li>계정 식별 정보(Google·Apple 로그인 식별자 또는 이메일 주소, 표시 이름, 접속 플랫폼·시각).</li><li>이용자가 직접 선택하거나 촬영한 사진(온디바이스 보정, 인물·체형 시트 생성, AI 스타일 변환 목적에만 사용).</li><li>무료 크레딧 어뷰징 방지를 위한 기기 증명 해시 및 스토어 결제·구독 영수증 검증 기록.</li></ul>
    <h2>2. 처리 및 제3자 제공</h2><ul><li>클라우드 AI 생성 요청 시 선택한 이미지는 결과물 생성을 위해 암호화 전송되며, 외부 모델 학습에 사용하지 않습니다.</li><li>얼굴 검출 및 윤곽 분석은 기기 내부에서 처리됩니다.</li></ul>
    <h2>3. 보관 및 파기</h2><p>앱 내 <strong>설정 → 계정·내 얼굴 관리</strong> 또는 <a href="/legal/account-deletion?lang=ko">계정 삭제 안내 페이지</a>에서 언제든 즉시 삭제할 수 있습니다. 관계 법령 및 환불·어뷰징 방지를 위한 최소 결제 기록만 분리 보관됩니다.</p>${contactSection(lang, supportEmail)}`;
}

function termsBody(lang: LegalLang, supportEmail?: string): string {
  if (lang === 'en') {
    return `<h1>HeiTuz Terms of Service</h1><p class="meta">Effective Date: 2026-12-03</p>
      <h2>1. Service Scope</h2><p>HeiTuz provides on-device portrait retouching, character sheet enrollment, and cloud AI image/video generation.</p>
      <h2>2. Credits, Subscriptions & Daily Free</h2><ul><li>Credits and subscriptions are tied to your account and cannot be transferred or sold.</li><li>Store purchases and refunds follow Apple App Store and Google Play policies. Repeated refunds (2 or more) may restrict daily free credit eligibility.</li></ul>
      <h2>3. Prohibited Conduct</h2><p>You must not upload photos of others without consent, generate unlawful or infringing content, or bypass per-device free limits using multiple accounts or emulators.</p>${contactSection(lang, supportEmail)}`;
  }
  return `<h1>HeiTuz 이용약관</h1><p class="meta">시행일: 2026-12-03</p>
    <h2>1. 서비스 내용</h2><p>HeiTuz는 온디바이스 인물 보정, 내 얼굴·체형 시트 등록 및 클라우드 AI 스타일 생성 기능을 제공합니다.</p>
    <h2>2. 크레딧·구독 및 오늘의 1장</h2><ul><li>크레딧과 구독권은 본인 계정에 귀속되며 타인에게 양도하거나 판매할 수 없습니다.</li><li>인앱 결제·구독의 청약철회 및 환불은 Apple App Store와 Google Play 정책을 따르며, 반복 환불(2회 이상) 시 무료 크레딧 지급이 제한될 수 있습니다.</li></ul>
    <h2>3. 금지 행위</h2><p>타인의 동의 없는 사진 업로드, 불법·권리 침해 콘텐츠 생성, 다중 계정·비정상 기기를 이용한 무료 한도 우회를 금지하며 위반 시 계정이 정지될 수 있습니다.</p>${contactSection(lang, supportEmail)}`;
}

function deletionScript(): string {
  return `<script>
    const f = document.getElementById('delForm');
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      const msg = document.getElementById('delMsg');
      msg.textContent = '...';
      try {
        const del = await fetch('/legal/account-deletion', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: f.email.value.trim(), password: f.password.value }),
        });
        const data = await del.json().catch(() => ({}));
        msg.textContent = del.ok ? 'Account deleted.' : (data.code || ('DELETE_FAILED: ' + del.status));
      } catch { msg.textContent = 'NETWORK_ERROR'; }
    };
  </script>`;
}

function deletionBody(lang: LegalLang, supportEmail?: string): string {
  if (lang === 'en') {
    return `<h1>HeiTuz Account Deletion</h1><p class="meta">Updated: 2026-12-03</p>
      <h2>1. Delete Inside the App</h2><p>Open <strong>Settings → Account &amp; Face Profile → Delete Account</strong>. Your profile, credentials, sessions, remaining credits, and face sheets are deleted immediately.</p>
      <h2>2. Web Deletion (Email Accounts)</h2><p>If you signed up with email and password, you can permanently delete your account below. For Google/Apple sign-in accounts, please delete inside the app.</p>
      <form id="delForm" class="form"><input name="email" type="email" required placeholder="Email address" /><input name="password" type="password" required placeholder="Password" /><button class="danger" type="submit">Permanently Delete Account</button><p id="delMsg" class="msg"></p></form>${deletionScript()}${contactSection(lang, supportEmail)}`;
  }
  return `<h1>HeiTuz 계정 삭제 안내</h1><p class="meta">최종 수정일: 2026-12-03</p>
    <h2>1. 앱에서 즉시 삭제</h2><p>앱의 <strong>설정 → 계정·내 얼굴 관리 → 계정 삭제</strong>를 누르면 회원 정보, 로그인 자격 증명, 세션, 보유 크레딧, 인물 시트가 즉시 삭제됩니다.</p>
    <h2>2. 웹에서 직접 삭제 (이메일 가입 계정)</h2><p>앱을 지웠거나 웹에서 바로 삭제하려면 이메일·비밀번호를 입력해 즉시 탈퇴할 수 있습니다. Google·Apple 소셜 계정은 앱 내 삭제 메뉴를 이용해 주세요.</p>
    <form id="delForm" class="form"><input name="email" type="email" required placeholder="가입한 이메일 주소" /><input name="password" type="password" required placeholder="비밀번호" /><button class="danger" type="submit">계정 영구 삭제</button><p id="delMsg" class="msg"></p></form>${deletionScript()}${contactSection(lang, supportEmail)}`;
}

function supportBody(lang: LegalLang, supportEmail?: string): string {
  const contact = supportEmail?.trim()
    ? contactSection(lang, supportEmail)
    : lang === 'en'
      ? `<h2>Contact</h2><p>Open <strong>Settings → Report &amp; Help</strong> in the HeiTuz app to send an inquiry or report an issue.</p>`
      : `<h2>문의처</h2><p>앱 내 <strong>설정 → 신고·도움말</strong> 메뉴에서 문의나 오류 신고를 접수할 수 있습니다.</p>`;
  if (lang === 'en') {
    return `<h1>HeiTuz Support</h1><p class="meta">Updated: 2026-12-04</p>
      <h2>1. App &amp; AI Generation Help</h2><ul><li>On-device photo retouching works offline without consuming credits.</li><li>If a cloud generation fails or times out, reserved credits are automatically refunded to your account balance.</li></ul>
      <h2>2. Subscriptions, Credits &amp; Refunds</h2><ul><li>Restore previous purchases anytime in <strong>Settings → Credits &amp; Subscription → Restore Purchases</strong>.</li><li>Refund requests for in-app purchases and subscriptions are handled through Apple App Store (reportaproblem.apple.com) or Google Play order history.</li></ul>
      <h2>3. Account &amp; Data Deletion</h2><p>Manage your face sheets or delete your account inside the app or on our <a href="/legal/account-deletion?lang=en">Account Deletion</a> page.</p>${contact}`;
  }
  return `<h1>HeiTuz 고객지원</h1><p class="meta">최종 수정일: 2026-12-04</p>
    <h2>1. 앱 사용 및 AI 생성 안내</h2><ul><li>온디바이스 인물·색감 보정은 크레딧을 소모하지 않으며 오프라인에서도 동작합니다.</li><li>클라우드 스타일 생성이 실패하거나 시간 초과된 경우 차감 예정이던 크레딧은 자동으로 복구됩니다.</li></ul>
    <h2>2. 결제·구독 복원 및 환불</h2><ul><li>기기 변경이나 재설치 후에는 앱의 <strong>설정 → 크레딧·구독 → 구매 복원</strong>에서 이용권을 다시 불러올 수 있습니다.</li><li>인앱 결제와 구독의 취소·환불은 Apple App Store(reportaproblem.apple.com) 또는 Google Play 주문 내역에서 처리됩니다.</li></ul>
    <h2>3. 계정 및 데이터 삭제</h2><p>앱 내 계정 관리 또는 <a href="/legal/account-deletion?lang=ko">계정 삭제 안내 페이지</a>에서 언제든 즉시 삭제할 수 있습니다.</p>${contact}`;
}

export function resolveLegalLang(req: express.Request): LegalLang {
  const q = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : '';
  if (q === 'en') return 'en';
  if (q === 'ko') return 'ko';
  const accept = req.header('accept-language')?.toLowerCase() ?? '';
  return accept.startsWith('en') ? 'en' : 'ko';
}

export function renderLegalHtml(kind: LegalPageKind, lang: LegalLang, supportEmail?: string): string {
  const titles: Record<LegalPageKind, string> = lang === 'en'
    ? { privacy: 'Privacy Policy', terms: 'Terms of Service', 'account-deletion': 'Account Deletion', support: 'Support' }
    : { privacy: '개인정보처리방침', terms: '이용약관', 'account-deletion': '계정 삭제 안내', support: '고객지원' };
  const body = kind === 'privacy'
    ? privacyBody(lang, supportEmail)
    : kind === 'terms'
      ? termsBody(lang, supportEmail)
      : kind === 'support'
        ? supportBody(lang, supportEmail)
        : deletionBody(lang, supportEmail);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HeiTuz · ${titles[kind]}</title><style>${LEGAL_CSS}</style></head><body><div class="wrap">${legalNav(kind, lang)}<div class="card">${body}</div></div></body></html>`;
}

export function mountLegalRoutes(app: express.Express, deps?: LegalRoutesDeps): void {
  const send = (kind: LegalPageKind): express.RequestHandler => (req, res) => {
    const lang = resolveLegalLang(req);
    const csp = kind === 'account-deletion'
      ? "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
      : "default-src 'self'; style-src 'unsafe-inline'";
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': csp,
    }).send(renderLegalHtml(kind, lang, deps?.supportEmail));
  };
  app.get('/legal/privacy', send('privacy'));
  app.get('/legal/terms', send('terms'));
  app.get('/legal/account-deletion', send('account-deletion'));
  app.get('/legal/support', send('support'));
  if (deps?.store) {
    const store = deps.store;
    app.post('/legal/account-deletion', async (req, res) => {
      const accountId = authenticateEmailForDeletion(store, req.body);
      await deleteAccount(store, accountId, { ...(deps.now ? { now: deps.now } : {}) });
      res.json({ deleted: true, accountId });
    });
  }
}
