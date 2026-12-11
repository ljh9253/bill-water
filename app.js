// =========================================================
// 물방울 정산기 - 애플리케이션 로직
// =========================================================

// ---------------------------------------------------------
// 1. PWA 설치 / 서비스 워커
// ---------------------------------------------------------
let deferredPrompt = null;

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
});

window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  const btn = document.getElementById('pwa-install-btn');
  if (btn) btn.classList.add('hidden');
  showToast('앱이 설치되었습니다!');
});

async function triggerPwaInstall() {
  // 1순위: 브라우저 네이티브 설치 팝업 (Chrome/Edge/Samsung Internet)
  if (deferredPrompt) {
    try {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') showToast('앱 설치가 시작되었습니다!');
      deferredPrompt = null;
      return;
    } catch (err) {
      console.error('설치 프롬프트 오류:', err);
    }
  }
  // 2순위: iOS Safari 등 → 수동 설치 안내
  openHelpModal();
  showToast('브라우저 메뉴의 [홈 화면에 추가]로 설치해 주세요.', 'info');
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW 등록 실패:', e));
  }
}

// ---------------------------------------------------------
// 2. 상태 관리
// ---------------------------------------------------------
const STORAGE_KEY = 'water_bill_manager_v1';

const defaultState = {
  account: { bank: '카카오뱅크', holder: '홍길동', number: '3333-01-1234567' },
  rooms: [
    { id: 'r1', name: '101호', defaultPeople: 1, memo: '' },
    { id: 'r2', name: '102호', defaultPeople: 2, memo: '' },
    { id: 'r3', name: '201호', defaultPeople: 1, memo: '' },
    { id: 'r4', name: '202호', defaultPeople: 2, memo: '' },
    { id: 'r5', name: '301호', defaultPeople: 1, memo: '' }
  ],
  currentBillMonth: '',
  currentTotalAmount: '',
  currentMonthlyPeople: {},
  collapsedSections: { step1: false, step2: false, step3: false },
  history: []
};

let appState = loadState();
let activeShareData = null;
let currentReceiptData = null; // 세입자 화면에 표시 중인 데이터
let lastCalc = null;

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      return {
        ...JSON.parse(JSON.stringify(defaultState)),
        ...parsed,
        account: { ...defaultState.account, ...(parsed.account || {}) },
        currentMonthlyPeople: parsed.currentMonthlyPeople || {},
        collapsedSections: parsed.collapsedSections || { step1: false, step2: false, step3: false },
        history: parsed.history || []
      };
    }
  } catch (e) {
    console.error('데이터 로드 오류:', e);
  }
  return JSON.parse(JSON.stringify(defaultState));
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  } catch (e) {
    showToast('저장 공간이 부족하여 데이터를 저장하지 못했습니다.', 'error');
  }
}

// ---------------------------------------------------------
// 3. 유틸
// ---------------------------------------------------------
function won(n) {
  return Number(n || 0).toLocaleString('ko-KR') + '원';
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function monthLabel(ym) {
  if (!ym) return '';
  const [y, m] = ym.split('-');
  return `${y}년 ${parseInt(m, 10)}월`;
}

function icons() {
  if (window.lucide) lucide.createIcons();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) {
      return false;
    }
  }
}

// ---------------------------------------------------------
// 4. 토스트 / 탭 / 섹션 접기
// ---------------------------------------------------------
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const colors = {
    success: 'bg-slate-900 text-white',
    error: 'bg-red-600 text-white',
    info: 'bg-blue-600 text-white'
  };
  const el = document.createElement('div');
  el.className = `${colors[type] || colors.success} text-xs font-semibold px-4 py-3 rounded-2xl shadow-lg text-center transition-all duration-300 opacity-0 -translate-y-2`;
  el.textContent = message;
  container.appendChild(el);
  requestAnimationFrame(() => {
    el.classList.remove('opacity-0', '-translate-y-2');
  });
  setTimeout(() => {
    el.classList.add('opacity-0', '-translate-y-2');
    setTimeout(() => el.remove(), 300);
  }, 2600);
}

function toggleSection(stepKey) {
  appState.collapsedSections[stepKey] = !appState.collapsedSections[stepKey];
  saveState();
  applyCollapsedStates();
}

function applyCollapsedStates() {
  ['step1', 'step2', 'step3'].forEach((key) => {
    const bodyEl = document.getElementById(`body-${key}`);
    const chevronEl = document.getElementById(`chevron-${key}`);
    const isCollapsed = !!appState.collapsedSections[key];
    if (bodyEl) bodyEl.classList.toggle('hidden', isCollapsed);
    if (chevronEl) chevronEl.style.transform = isCollapsed ? 'rotate(180deg)' : 'rotate(0deg)';
  });
}

function switchTab(tab) {
  ['calc', 'settings', 'history'].forEach((t) => {
    document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tab);
    const btn = document.getElementById(`nav-btn-${t}`);
    if (t === tab) {
      btn.className = 'flex flex-col items-center justify-center gap-1 text-blue-600 font-bold transition';
    } else {
      btn.className = 'flex flex-col items-center justify-center gap-1 text-slate-400 font-medium hover:text-slate-600 transition';
    }
  });
  if (tab === 'settings') {
    populateSettingsForm();
    renderSettingsRooms();
  }
  if (tab === 'history') renderHistoryList();
  if (tab === 'calc') {
    renderMonthlyRoomsList();
    recalculate();
  }
  window.scrollTo({ top: 0 });
}

function openHelpModal() {
  document.getElementById('help-modal').classList.remove('hidden');
}
function closeHelpModal() {
  document.getElementById('help-modal').classList.add('hidden');
}

// ---------------------------------------------------------
// 5. 초기화 (QR 접속 시 세입자 화면 분기)
// ---------------------------------------------------------
window.addEventListener('DOMContentLoaded', () => {
  registerServiceWorker();
  icons();

  if (isStandalone()) {
    const btn = document.getElementById('pwa-install-btn');
    if (btn) btn.classList.add('hidden');
  }

  const urlParams = new URLSearchParams(window.location.search);
  const receiptParam = urlParams.get('receipt');
  if (receiptParam) {
    try {
      const decoded = JSON.parse(decodeURIComponent(escape(atob(receiptParam.replace(/ /g, '+')))));
      renderTenantReceiptView(decoded, false);
      return;
    } catch (e) {
      console.error('청구서 데이터 파싱 실패:', e);
      showToast('잘못된 청구서 링크입니다. 관리자 화면으로 이동합니다.', 'error');
    }
  }

  const now = new Date();
  const defaultMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  document.getElementById('input-bill-month').value = appState.currentBillMonth || defaultMonthStr;
  document.getElementById('input-total-amount').value = appState.currentTotalAmount || '';

  appState.rooms.forEach((r) => {
    if (appState.currentMonthlyPeople[r.id] === undefined) {
      appState.currentMonthlyPeople[r.id] = r.defaultPeople;
    }
  });

  applyCollapsedStates();
  populateSettingsForm();
  renderMonthlyRoomsList();
  renderSettingsRooms();
  recalculate();
  renderHistoryList();
});

// ---------------------------------------------------------
// 6. 호실 / 계좌 설정
// ---------------------------------------------------------
function populateSettingsForm() {
  document.getElementById('setting-bank').value = appState.account.bank || '';
  document.getElementById('setting-holder').value = appState.account.holder || '';
  document.getElementById('setting-account').value = appState.account.number || '';
}

function saveAccountSettings() {
  const bank = document.getElementById('setting-bank').value.trim();
  const holder = document.getElementById('setting-holder').value.trim();
  const number = document.getElementById('setting-account').value.trim();
  if (!bank || !number) {
    showToast('은행명과 계좌번호를 입력해 주세요.', 'error');
    return;
  }
  appState.account = { bank, holder, number };
  saveState();
  showToast('계좌 정보가 저장되었습니다.');
}

function renderSettingsRooms() {
  const container = document.getElementById('settings-rooms-list');
  if (!appState.rooms.length) {
    container.innerHTML = '<div class="py-6 text-center text-xs text-slate-400">등록된 호실이 없습니다. [호실 추가]를 눌러 주세요.</div>';
    return;
  }
  container.innerHTML = appState.rooms.map((r) => `
    <div class="flex items-center justify-between bg-slate-50 border border-slate-200/70 rounded-2xl px-3.5 py-3">
      <div>
        <div class="flex items-center gap-1.5">
          <span class="font-bold text-slate-800 text-sm">${esc(r.name)}</span>
          <span class="text-[11px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">기본 ${r.defaultPeople}명</span>
        </div>
        ${r.memo ? `<p class="text-[11px] text-slate-400 mt-0.5">${esc(r.memo)}</p>` : ''}
      </div>
      <div class="flex gap-1.5">
        <button onclick="openEditRoomModal('${r.id}')" class="text-xs font-semibold text-slate-600 bg-white border border-slate-200 px-2.5 py-1.5 rounded-xl active:scale-95">수정</button>
        <button onclick="deleteRoom('${r.id}')" class="text-xs font-semibold text-red-600 bg-white border border-red-200 px-2.5 py-1.5 rounded-xl active:scale-95">삭제</button>
      </div>
    </div>
  `).join('');
}

function openAddRoomModal() {
  document.getElementById('room-modal-title').textContent = '새 호실 추가';
  document.getElementById('edit-room-id').value = '';
  document.getElementById('edit-room-name').value = '';
  document.getElementById('edit-room-people').value = 1;
  document.getElementById('edit-room-memo').value = '';
  document.getElementById('room-edit-modal').classList.remove('hidden');
}

function openEditRoomModal(id) {
  const r = appState.rooms.find((x) => x.id === id);
  if (!r) return;
  document.getElementById('room-modal-title').textContent = '호실 수정';
  document.getElementById('edit-room-id').value = r.id;
  document.getElementById('edit-room-name').value = r.name;
  document.getElementById('edit-room-people').value = r.defaultPeople;
  document.getElementById('edit-room-memo').value = r.memo || '';
  document.getElementById('room-edit-modal').classList.remove('hidden');
}

function closeRoomModal() {
  document.getElementById('room-edit-modal').classList.add('hidden');
}

function saveRoomForm() {
  const id = document.getElementById('edit-room-id').value;
  const name = document.getElementById('edit-room-name').value.trim();
  let people = parseInt(document.getElementById('edit-room-people').value, 10);
  const memo = document.getElementById('edit-room-memo').value.trim();
  if (!name) {
    showToast('호실명을 입력해 주세요.', 'error');
    return;
  }
  if (isNaN(people)) people = 1;
  people = Math.max(0, Math.min(20, people));

  if (id) {
    const r = appState.rooms.find((x) => x.id === id);
    if (r) {
      r.name = name;
      r.defaultPeople = people;
      r.memo = memo;
      appState.currentMonthlyPeople[id] = people;
    }
  } else {
    const newId = 'r' + Date.now().toString(36);
    appState.rooms.push({ id: newId, name, defaultPeople: people, memo });
    appState.currentMonthlyPeople[newId] = people;
  }
  saveState();
  closeRoomModal();
  renderSettingsRooms();
  renderMonthlyRoomsList();
  recalculate();
  showToast('호실 정보가 저장되었습니다.');
}

function deleteRoom(id) {
  const r = appState.rooms.find((x) => x.id === id);
  if (!r) return;
  if (!confirm(`${r.name}을(를) 삭제할까요?`)) return;
  appState.rooms = appState.rooms.filter((x) => x.id !== id);
  delete appState.currentMonthlyPeople[id];
  saveState();
  renderSettingsRooms();
  renderMonthlyRoomsList();
  recalculate();
  showToast('호실이 삭제되었습니다.');
}

// ---------------------------------------------------------
// 7. 요금 입력 및 자동 배분 계산 (10원 단위 절사)
// ---------------------------------------------------------
function onBillInputChanged() {
  appState.currentBillMonth = document.getElementById('input-bill-month').value;
  appState.currentTotalAmount = document.getElementById('input-total-amount').value;
  saveState();
  recalculate();
}

function formatAndRecalculate(inputEl) {
  const raw = inputEl.value.replace(/[^0-9]/g, '');
  inputEl.value = raw ? Number(raw).toLocaleString() : '';
  onBillInputChanged();
}

function getRawTotalAmount() {
  const val = document.getElementById('input-total-amount').value.replace(/[^0-9]/g, '');
  return val ? parseInt(val, 10) : 0;
}

function renderMonthlyRoomsList() {
  const container = document.getElementById('monthly-rooms-list');
  if (appState.rooms.length === 0) {
    container.innerHTML = `
      <div class="py-6 text-center text-xs text-slate-400">
        등록된 호실이 없습니다. 하단 <strong>[호실·계좌 설정]</strong>에서 호실을 추가해 주세요.
      </div>`;
    return;
  }
  container.innerHTML = appState.rooms.map((room) => {
    const count = appState.currentMonthlyPeople[room.id] ?? room.defaultPeople;
    const isModified = count !== room.defaultPeople;
    return `
      <div class="py-2.5 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="font-bold text-slate-800 text-sm">${esc(room.name)}</span>
          ${room.memo ? `<span class="text-[11px] text-slate-400">(${esc(room.memo)})</span>` : ''}
          ${count === 0 ? `<span class="text-[10px] font-bold bg-slate-200 text-slate-600 px-1.5 py-0.5 rounded">공실</span>` : ''}
          ${isModified && count > 0 ? `<span class="text-[10px] font-bold bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">변경됨</span>` : ''}
        </div>
        <div class="flex items-center gap-2">
          <button type="button" onclick="adjustMonthlyPeople('${room.id}', -1)" class="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold flex items-center justify-center active:scale-90 transition" aria-label="인원 감소">-</button>
          <span class="w-8 text-center font-bold text-sm ${count === 0 ? 'text-slate-400' : 'text-blue-600'}">${count}명</span>
          <button type="button" onclick="adjustMonthlyPeople('${room.id}', 1)" class="w-8 h-8 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-600 font-bold flex items-center justify-center active:scale-90 transition" aria-label="인원 증가">+</button>
        </div>
      </div>`;
  }).join('');
}

function adjustMonthlyPeople(roomId, delta) {
  const current = appState.currentMonthlyPeople[roomId] ?? 0;
  appState.currentMonthlyPeople[roomId] = Math.max(0, Math.min(20, current + delta));
  saveState();
  renderMonthlyRoomsList();
  recalculate();
}

function saveCurrentPeopleAsDefault() {
  appState.rooms.forEach((r) => {
    const v = appState.currentMonthlyPeople[r.id];
    if (v !== undefined) r.defaultPeople = v;
  });
  saveState();
  renderMonthlyRoomsList();
  showToast('현재 인원수가 기본값으로 저장되었습니다.');
}

function computeSettlement() {
  const total = getRawTotalAmount();
  const rooms = appState.rooms.map((r) => ({
    id: r.id,
    name: r.name,
    memo: r.memo,
    people: appState.currentMonthlyPeople[r.id] ?? r.defaultPeople
  }));
  const totalPeople = rooms.reduce((s, r) => s + r.people, 0);
  const perPerson = totalPeople > 0 ? Math.floor(total / totalPeople / 10) * 10 : 0;
  rooms.forEach((r) => { r.amount = perPerson * r.people; });
  const distributed = rooms.reduce((s, r) => s + r.amount, 0);
  const remainder = totalPeople > 0 ? total - distributed : 0;
  return { total, totalPeople, perPerson, rooms, remainder, month: appState.currentBillMonth || document.getElementById('input-bill-month').value };
}

function recalculate() {
  const calc = computeSettlement();
  lastCalc = calc;

  document.getElementById('summary-total-people').textContent = `${calc.totalPeople}명`;
  document.getElementById('summary-per-person').textContent = won(calc.perPerson);

  const remBox = document.getElementById('remainder-info-box');
  if (calc.total > 0 && calc.totalPeople > 0 && calc.remainder > 0) {
    remBox.classList.remove('hidden');
    document.getElementById('summary-remainder').textContent = won(calc.remainder);
  } else {
    remBox.classList.add('hidden');
  }

  const list = document.getElementById('calculation-results-list');
  if (calc.total <= 0) {
    list.innerHTML = '<div class="bg-white rounded-3xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-400">총 상하수도 요금을 입력하면 호실별 금액이 자동 계산됩니다.</div>';
    return;
  }
  if (calc.totalPeople === 0) {
    list.innerHTML = '<div class="bg-white rounded-3xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-400">적용 인원이 0명입니다. 호실 인원을 확인해 주세요.</div>';
    return;
  }
  list.innerHTML = calc.rooms.map((r) => `
    <div class="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 ${r.people === 0 ? 'opacity-60' : ''}">
      <div class="flex items-center justify-between">
        <div>
          <div class="flex items-center gap-1.5">
            <span class="font-extrabold text-slate-900 text-base">${esc(r.name)}</span>
            <span class="text-[11px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-lg">${r.people}명</span>
          </div>
          <p class="text-[11px] text-slate-400 mt-0.5">${r.people === 0 ? '공실 - 청구 없음' : `${won(calc.perPerson)} × ${r.people}명`}</p>
        </div>
        <div class="text-right">
          <p class="text-xl font-extrabold ${r.people === 0 ? 'text-slate-400' : 'text-blue-600'}">${won(r.amount)}</p>
        </div>
      </div>
      ${r.people > 0 ? `
      <button onclick="openQrModal('${r.id}')" class="mt-3 w-full flex items-center justify-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold py-2.5 rounded-xl active:scale-95 transition">
        <i data-lucide="qr-code" class="w-4 h-4"></i> QR·카톡 전송
      </button>` : ''}
    </div>
  `).join('');
  icons();
}

// ---------------------------------------------------------
// 8. 청구서 데이터 / QR / 공유
// ---------------------------------------------------------
function buildReceiptData(room, calc) {
  return {
    m: calc.month,
    r: room.name,
    a: room.amount,
    t: calc.total,
    tp: calc.totalPeople,
    pp: calc.perPerson,
    rp: room.people,
    b: appState.account.bank,
    h: appState.account.holder,
    n: appState.account.number
  };
}

function buildReceiptUrl(data) {
  const json = JSON.stringify(data);
  const b64 = btoa(unescape(encodeURIComponent(json)));
  const base = window.location.origin + window.location.pathname;
  return `${base}?receipt=${encodeURIComponent(b64)}`;
}

function buildShareMessage(data, url) {
  return [
    `[${monthLabel(data.m)} 상하수도 요금 안내]`,
    `${data.r} 납부 금액: ${won(data.a)}`,
    `(전체 ${won(data.t)} ÷ ${data.tp}명 = 1인당 ${won(data.pp)}, ${data.r} ${data.rp}명 적용)`,
    '',
    `입금 계좌: ${data.b} ${data.n} (${data.h})`,
    '',
    `상세 내역·간편송금: ${url}`
  ].join('\n');
}

function openQrModal(roomId) {
  const calc = computeSettlement();
  const room = calc.rooms.find((r) => r.id === roomId);
  if (!room) return;
  const data = buildReceiptData(room, calc);
  const url = buildReceiptUrl(data);
  activeShareData = { data, url };

  document.getElementById('modal-qr-month').textContent = monthLabel(data.m);
  document.getElementById('modal-qr-title').textContent = `${data.r} 정산 QR & 전송`;
  document.getElementById('modal-qr-amount').textContent = `납부액: ${won(data.a)}`;
  document.getElementById('modal-share-text').value = buildShareMessage(data, url);

  const container = document.getElementById('qrcode-canvas-container');
  container.innerHTML = '';
  try {
    new QRCode(container, { text: url, width: 200, height: 200, correctLevel: QRCode.CorrectLevel.L });
  } catch (e) {
    container.innerHTML = '<p class="text-xs text-red-500 p-4">QR 생성에 실패했습니다.<br/>링크가 너무 깁니다.</p>';
  }
  document.getElementById('qr-share-modal').classList.remove('hidden');
  icons();
}

function closeQrModal() {
  document.getElementById('qr-share-modal').classList.add('hidden');
}

function getQrCanvas() {
  return document.querySelector('#qrcode-canvas-container canvas');
}

function downloadQrImage() {
  const canvas = getQrCanvas();
  if (!canvas || !activeShareData) return;
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `물방울정산_${activeShareData.data.r}_${activeShareData.data.m}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function copyQrImageToClipboard() {
  const canvas = getQrCanvas();
  if (!canvas) return;
  try {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('QR 이미지가 복사되었습니다.');
  } catch (e) {
    showToast('이미지 복사를 지원하지 않는 환경입니다. [QR 이미지 저장]을 이용해 주세요.', 'error');
  }
}

async function copyShareMessage() {
  const ok = await copyText(document.getElementById('modal-share-text').value);
  showToast(ok ? '안내 문구가 복사되었습니다.' : '복사에 실패했습니다.', ok ? 'success' : 'error');
}

async function shareViaKakaoOrSystem() {
  const text = document.getElementById('modal-share-text').value;
  if (navigator.share) {
    try {
      await navigator.share({ title: '상하수도 요금 안내', text });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  const ok = await copyText(text);
  showToast(ok ? '문구가 복사되었습니다. 카카오톡에 붙여넣어 보내 주세요.' : '공유에 실패했습니다.', ok ? 'info' : 'error');
  if (ok) window.location.href = 'kakaotalk://launch';
}

function previewTenantPage() {
  if (!activeShareData) return;
  closeQrModal();
  renderTenantReceiptView(activeShareData.data, true);
}

// ---------------------------------------------------------
// 9. 세입자용 청구서 화면
// ---------------------------------------------------------
function setAdminViewHidden(hidden) {
  ['tab-calc', 'tab-settings', 'tab-history', 'bottom-nav'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (hidden) el.classList.add('hidden');
  });
  const btn = document.getElementById('pwa-install-btn');
  if (btn && hidden) btn.classList.add('hidden');
}

function renderTenantReceiptView(data, isPreview) {
  currentReceiptData = data;
  setAdminViewHidden(true);
  document.getElementById('tenant-receipt-view').classList.remove('hidden');
  document.getElementById('exit-preview-btn').classList.toggle('hidden', !isPreview);

  document.getElementById('tr-month').textContent = `${monthLabel(data.m)}분`;
  document.getElementById('tr-room-name').textContent = `${data.r} 납부 안내`;
  document.getElementById('tr-amount').textContent = won(data.a);
  document.getElementById('tr-total-bill').textContent = won(data.t);
  document.getElementById('tr-total-people').textContent = `${data.tp}명`;
  document.getElementById('tr-per-person').textContent = won(data.pp);
  document.getElementById('tr-room-people').textContent = `${data.rp}명`;
  document.getElementById('tr-bank').textContent = data.b;
  document.getElementById('tr-holder').textContent = data.h;
  document.getElementById('tr-account').textContent = data.n;
  window.scrollTo({ top: 0 });
  icons();
}

function exitTenantPreview() {
  document.getElementById('tenant-receipt-view').classList.add('hidden');
  document.getElementById('bottom-nav').classList.remove('hidden');
  if (!isStandalone()) document.getElementById('pwa-install-btn').classList.remove('hidden');
  switchTab('calc');
}

async function copyTenantAccount() {
  if (!currentReceiptData) return;
  const ok = await copyText(`${currentReceiptData.b} ${currentReceiptData.n}`);
  showToast(ok ? '계좌번호가 복사되었습니다.' : '복사에 실패했습니다.', ok ? 'success' : 'error');
}

async function launchRemitApp(app) {
  const d = currentReceiptData;
  if (!d) return;
  await copyText(`${d.b} ${d.n}`);
  const accountNo = d.n.replace(/[^0-9]/g, '');
  if (app === 'toss') {
    window.location.href = `supertoss://send?bank=${encodeURIComponent(d.b)}&accountNo=${accountNo}&origin=qr&amount=${d.a}`;
  } else {
    window.location.href = 'kakaotalk://kakaopay/money/to/bank';
  }
  showToast('계좌번호를 복사했습니다. 송금 앱에서 붙여넣어 주세요.', 'info');
}

// ---------------------------------------------------------
// 10. 정산 이력
// ---------------------------------------------------------
function saveCurrentSettlement() {
  const calc = computeSettlement();
  if (calc.total <= 0 || calc.totalPeople <= 0) {
    showToast('총 요금과 인원을 먼저 입력해 주세요.', 'error');
    return;
  }
  const entry = {
    id: 'h' + Date.now().toString(36),
    month: calc.month,
    total: calc.total,
    totalPeople: calc.totalPeople,
    perPerson: calc.perPerson,
    remainder: calc.remainder,
    rooms: calc.rooms.map((r) => ({ id: r.id, name: r.name, people: r.people, amount: r.amount })),
    savedAt: new Date().toISOString()
  };
  const idx = appState.history.findIndex((h) => h.month === entry.month);
  if (idx >= 0) {
    if (!confirm(`${monthLabel(entry.month)} 이력이 이미 있습니다. 덮어쓸까요?`)) return;
    appState.history[idx] = entry;
  } else {
    appState.history.push(entry);
  }
  appState.history.sort((a, b) => (b.month || '').localeCompare(a.month || ''));
  saveState();
  renderHistoryList();
  showToast('정산 이력이 저장되었습니다.');
}

function renderHistoryList() {
  const container = document.getElementById('history-list');
  if (!appState.history.length) {
    container.innerHTML = '<div class="bg-white rounded-3xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-400">저장된 정산 이력이 없습니다.<br/>정산 화면에서 [이력 저장]을 눌러 보관하세요.</div>';
    return;
  }
  container.innerHTML = appState.history.map((h) => `
    <div class="bg-white rounded-3xl p-4 shadow-sm border border-slate-100">
      <div class="flex items-center justify-between">
        <div>
          <p class="font-extrabold text-slate-900">${monthLabel(h.month)}</p>
          <p class="text-[11px] text-slate-400">총 ${won(h.total)} · ${h.totalPeople}명 · 1인 ${won(h.perPerson)}</p>
        </div>
        <div class="flex gap-1.5">
          <button onclick="loadHistory('${h.id}')" class="text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1.5 rounded-xl active:scale-95">불러오기</button>
          <button onclick="deleteHistory('${h.id}')" class="text-xs font-semibold text-red-600 bg-white border border-red-200 px-2.5 py-1.5 rounded-xl active:scale-95">삭제</button>
        </div>
      </div>
      <div class="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        ${h.rooms.map((r) => `<div class="flex justify-between"><span class="text-slate-500">${esc(r.name)} (${r.people}명)</span><span class="font-semibold text-slate-800">${won(r.amount)}</span></div>`).join('')}
      </div>
    </div>
  `).join('');
}

function loadHistory(id) {
  const h = appState.history.find((x) => x.id === id);
  if (!h) return;
  appState.currentBillMonth = h.month;
  appState.currentTotalAmount = Number(h.total).toLocaleString();
  h.rooms.forEach((r) => {
    if (appState.rooms.some((x) => x.id === r.id)) appState.currentMonthlyPeople[r.id] = r.people;
  });
  saveState();
  document.getElementById('input-bill-month').value = appState.currentBillMonth;
  document.getElementById('input-total-amount').value = appState.currentTotalAmount;
  switchTab('calc');
  showToast(`${monthLabel(h.month)} 정산을 불러왔습니다.`);
}

function deleteHistory(id) {
  if (!confirm('이 정산 이력을 삭제할까요?')) return;
  appState.history = appState.history.filter((h) => h.id !== id);
  saveState();
  renderHistoryList();
}

// ---------------------------------------------------------
// 11. 백업 / 복원
// ---------------------------------------------------------
function exportDataBackup() {
  const blob = new Blob([JSON.stringify(appState, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const d = new Date();
  a.download = `물방울정산_백업_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast('백업 파일을 내보냈습니다.');
}

function importDataBackup(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || !Array.isArray(parsed.rooms)) throw new Error('형식 오류');
      if (!confirm('현재 데이터를 백업 파일 내용으로 덮어쓸까요?')) return;
      appState = { ...JSON.parse(JSON.stringify(defaultState)), ...parsed };
      saveState();
      location.reload();
    } catch (e) {
      showToast('올바른 백업 파일이 아닙니다.', 'error');
    }
  };
  reader.readAsText(file);
  event.target.value = '';
}

// ---------------------------------------------------------
// 12. 고지서 사진 인식 (Tesseract.js, 브라우저 내 OCR)
// ---------------------------------------------------------
function loadTesseract() {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve(window.Tesseract);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.onload = () => resolve(window.Tesseract);
    s.onerror = () => reject(new Error('OCR 라이브러리 로드 실패'));
    document.head.appendChild(s);
  });
}

function parseBillText(text) {
  const result = { month: null, amount: null };
  const flat = text.replace(/\s+/g, ' ');

  const mm = flat.match(/(20\d{2})\s*[년.\-\/]\s*(\d{1,2})\s*월?/);
  if (mm) result.month = `${mm[1]}-${String(parseInt(mm[2], 10)).padStart(2, '0')}`;

  const num = '([0-9]{1,3}(?:[,.][0-9]{3})+|[0-9]{4,7})';
  const near = flat.match(new RegExp('납기\\s*내[^0-9]{0,15}' + num));
  if (near) {
    result.amount = parseInt(near[1].replace(/[^0-9]/g, ''), 10);
  } else {
    const all = [...flat.matchAll(new RegExp(num, 'g'))]
      .map((m) => parseInt(m[1].replace(/[^0-9]/g, ''), 10))
      .filter((n) => n >= 1000 && n < 10000000);
    if (all.length) result.amount = Math.max(...all);
  }
  return result;
}

async function handleBillImageUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const loading = document.getElementById('ocr-loading');
  loading.classList.remove('hidden');
  try {
    const T = await loadTesseract();
    const { data } = await T.recognize(file, 'kor+eng');
    const parsed = parseBillText(data.text || '');
    let msg = [];
    if (parsed.month) {
      document.getElementById('input-bill-month').value = parsed.month;
      msg.push(monthLabel(parsed.month));
    }
    if (parsed.amount) {
      const inp = document.getElementById('input-total-amount');
      inp.value = parsed.amount.toLocaleString();
      msg.push(won(parsed.amount));
    }
    onBillInputChanged();
    if (msg.length) showToast(`인식 결과: ${msg.join(' / ')} (맞는지 확인해 주세요)`, 'info');
    else showToast('금액을 인식하지 못했습니다. 직접 입력해 주세요.', 'error');
  } catch (e) {
    console.error(e);
    showToast('고지서 인식에 실패했습니다. 인터넷 연결을 확인하거나 직접 입력해 주세요.', 'error');
  } finally {
    loading.classList.add('hidden');
    event.target.value = '';
  }
}
