'use strict';
/* global cal */
// 캘린더 위젯 화면 로직 (오늘 / 주 / 월 탭, 빠른 추가, 일정 수정·삭제)

const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const COLORS = {
  1: '#7986cb', 2: '#33b679', 3: '#8e24aa', 4: '#e67c73', 5: '#f6bf26', 6: '#f4511e',
  7: '#039be5', 8: '#616161', 9: '#3f51b5', 10: '#0b8043', 11: '#d50000',
};
const DEFAULT_COLOR = '#4f7fe0';

function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
function todayYmd() { return ymd(new Date()); }
function md(s) { const d = parseYmd(s); return `${d.getMonth() + 1}/${d.getDate()}`; }
function dowOf(s) { return parseYmd(s).getDay(); }
function koDate(s) { const d = parseYmd(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`; }
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const state = {
  view: 'month', // 기본은 월 달력
  sel: todayYmd(),
  monthAnchor: null, // 앞뒤 달 칸을 선택해도 보고 있던 달은 그대로
  events: [],
  holidays: {}, // 'YYYY-MM-DD' -> [{ name, isPublic }]
  holidayWarned: false,
  range: null,
  status: null,
  prefs: null,
  loading: 0,
  lastLoad: 0,
  today: todayYmd(),
  syncError: null, // null | 'offline' | 'error'
  calendars: null, // 내 구글 캘린더 목록 [{ id, name, color, canEdit, primary }]
  zoomWeek: null, // 월 달력에서 크게 볼 주의 첫날 (일요일)
  rangeZoom: null, // 끌어서 고른 기간 크게 보기 { from, to }
  search: { open: false, text: '', results: null, seq: 0, busy: false },
  renderKey: '',
};

// ---------- 공통 ----------
let toastTimer;
// action: { label, fn } 을 주면 알림 옆에 버튼(예: 되돌리기)을 붙이고 조금 더 오래 보여 줌
function toast(msg, isError, action) {
  const t = $('#toast');
  t.replaceChildren(el('span', null, msg));
  if (action) {
    const b = el('button', 'toast-btn', action.label);
    b.type = 'button';
    b.onclick = () => {
      t.classList.add('hidden');
      action.fn();
    };
    t.append(b);
  }
  t.className = 'toast' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), action ? 7000 : isError ? 5000 : 2200);
}

// 토리(app/tori/tori.js)에게 달력에서 일어난 일을 알림. 토리가 꺼져 있으면 아무 일도 안 함
function calHook(type, detail = {}) {
  window.dispatchEvent(new CustomEvent('calwidget', { detail: { type, ...detail } }));
}

async function call(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) {
    const err = new Error(r.error);
    err.code = r.code;
    throw err;
  }
  return r.data;
}

// 일정 색: 일정에 지정한 색 → 그 일정이 있는 캘린더 색 → 내 구글 캘린더 색 → 기본 파랑
function calInfo(id) { return (state.calendars || []).find((c) => c.id === (id || 'primary')) || null; }
function eventTitle(ev) { return ev.completed ? '✓ ' + ev.title : ev.title; }

function colorOf(ev) {
  if (ev.completed) return '#69d6a1';
  const other = ev.calendarId && ev.calendarId !== 'primary' ? calInfo(ev.calendarId)?.color : null;
  return COLORS[ev.colorId] || other || state.calColor || DEFAULT_COLOR;
}
// 보기 전용 캘린더(가족 공유 등)의 일정인지
// 기본 캘린더가 아닌데 권한을 아직 모르면(목록을 못 받았을 때) 안전하게 보기 전용으로 봄
function canEditEv(ev) {
  if (!ev || !ev.calendarId || ev.calendarId === 'primary') return true;
  return calInfo(ev.calendarId)?.canEdit === true;
}

// 배경색 위에서 흰 글자와 어두운 글자 중 대비(WCAG 명암비)가 높은 쪽을 고름
function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#fff';
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const n = parseInt(m[1], 16);
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  const dark = 0.0137; // #1b1f29 의 밝기
  return (1.05) / (L + 0.05) >= (L + 0.05) / (dark + 0.05) ? '#ffffff' : '#1b1f29';
}

function rangeFor(view, sel) {
  if (view === 'day') return { start: sel, days: 1 };
  if (view === 'week') return { start: addDays(sel, -dowOf(sel)), days: 7 };
  const first = (state.monthAnchor || sel).slice(0, 8) + '01';
  let start = addDays(first, -dowOf(first));
  let end = addDays(start, 42);
  // 기간 크게 보기 중에는 그 기간도 꼭 포함해서 불러옴 (다른 달 날짜를 눌러도 일정이 사라지지 않게)
  const z = state.rangeZoom;
  if (z) {
    if (z.from < start) start = z.from;
    if (addDays(z.to, 1) > end) end = addDays(z.to, 1);
  }
  return { start, days: dayDiff(start, end) };
}

// 그 날짜에 걸쳐 있는 일정인지
function covers(ev, day) {
  const a = parseYmd(day).getTime();
  const b = parseYmd(addDays(day, 1)).getTime();
  return ev.startMs < b && ev.endMs > a;
}
function eventsOn(day) {
  return state.events
    .filter((e) => covers(e, day))
    .sort((x, y) => (y.allDay - x.allDay) || (x.startMs - y.startMs) || x.title.localeCompare(y.title));
}
// 월 달력에서 가로 막대로 그릴 일정: 이틀 이상 종일 일정, 24시간 이상 시간 일정
function isBar(ev) {
  return ev.allDay ? ev.startDate !== ev.endDate : ev.endMs - ev.startMs >= 24 * 3600 * 1000;
}
const dayDiff = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);

function timeText(ev, day) {
  if (ev.allDay) return ev.startDate === ev.endDate ? '종일' : `종일 ~${md(ev.endDate)}`;
  const startsHere = ev.startDate === day;
  const endsHere = ev.endDate === day;
  if (startsHere && endsHere) return `${ev.startTime}–${ev.endTime}`;
  if (startsHere) return `${ev.startTime}~`;
  if (endsHere) return `~${ev.endTime}`;
  return '하루 종일';
}

// ---------- 공휴일 ----------
function holidayMap(list) {
  const map = {};
  for (const h of list) {
    for (let d = h.startDate; d < h.endDate; d = addDays(d, 1)) {
      (map[d] = map[d] || []).push({ name: h.name, isPublic: h.isPublic });
    }
  }
  return map;
}
const holidaysOn = (day) => state.holidays[day] || [];
const isRedDay = (day) => holidaysOn(day).some((h) => h.isPublic);

// ---------- 불러오기 ----------
async function load() {
  const my = ++state.loading;
  try {
    state.status = await call(cal.status);
    if (!state.status.connected) {
      state.events = [];
      render();
      return;
    }
    const r = rangeFor(state.view, state.sel);
    const timeMin = parseYmd(r.start).toISOString();
    const timeMax = parseYmd(addDays(r.start, r.days)).toISOString();
    const holidayReq = state.prefs?.showHolidays
      ? call(cal.holidays, timeMin, timeMax).catch((e) => {
          // 공휴일을 못 받아도 내 일정은 그대로 보여 줌. 안내는 한 번만.
          if (!state.holidayWarned) {
            state.holidayWarned = true;
            setTimeout(() => toast(e.message, true), 2500);
          }
          return [];
        })
      : Promise.resolve([]);
    // 내 캘린더 색은 처음 한 번만 받아 옴 (실패하면 기본 파랑)
    if (state.calColor === undefined) state.calColor = await call(cal.calendarColor).catch(() => null);
    // 캘린더 목록(다른 캘린더 색·보기 전용 여부)도 처음 한 번만. 실패하면 다음에 다시
    if (!state.calendars) state.calendars = await call(cal.calendars).catch(() => null);
    const [res, hols] = await Promise.all([call(cal.list, timeMin, timeMax), holidayReq]);
    if (my !== state.loading) return; // 더 최근 요청이 있으면 버림
    // { items, failed: [못 읽은 캘린더 id] } (예전 형식인 배열도 받음)
    state.events = Array.isArray(res) ? res : res.items;
    state.failedCals = Array.isArray(res) ? [] : res.failed || [];
    state.holidays = holidayMap(hols);
    state.range = r;
    state.lastLoad = Date.now();
    state.offlineWarned = false;
    state.syncError = null;
    render();
    calHook('loaded');
  } catch (e) {
    if (my !== state.loading) return;
    if (e.code === 'NEEDS_LOGIN') {
      state.status = await call(cal.status).catch(() => state.status);
      render();
    }
    if (e.code === 'OFFLINE') {
      // 컴퓨터를 막 켜서 인터넷이 아직 안 붙었을 때: 안내는 한 번만, 30초 뒤 다시 시도
      if (!state.offlineWarned) toast(e.message, true);
      state.offlineWarned = true;
      state.syncError = 'offline';
      updateSync();
      clearTimeout(state.retryT);
      state.retryT = setTimeout(load, 30 * 1000);
      return;
    }
    if (e.code !== 'NEEDS_LOGIN') state.syncError = 'error';
    updateSync();
    toast(e.message, true);
  }
}

// 제목줄의 "마지막 갱신 시각" / 오프라인 표시
function updateSync() {
  const s = $('#syncInfo');
  if (!s) return;
  if (!state.status?.connected || !state.lastLoad) {
    s.textContent = '';
    s.className = 'sync';
    return;
  }
  const t = new Date(state.lastLoad);
  const hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  // 지금 보이는 기간을 아직 못 불러왔는지 (다른 달로 넘겼는데 실패한 경우)
  const stale = JSON.stringify(state.range) !== JSON.stringify(rangeFor(state.view, state.sel));
  if (state.syncError) {
    s.textContent = (state.syncError === 'offline' ? '⚠ 오프라인' : '⚠ 갱신 실패') + (stale ? ' · 이 기간 못 불러옴' : ` · ${hm} 기준`);
    s.className = 'sync bad';
    s.title = '화면의 일정이 최신이 아닐 수 있습니다. 인터넷이 연결되면 자동으로 다시 불러옵니다. (F5: 새로고침)';
  } else if (state.failedCals?.length) {
    const names = state.failedCals.map((id) => calInfo(id)?.name || id).join(', ');
    s.textContent = `⚠ 일부 캘린더 못 불러옴 · ${hm}`;
    s.className = 'sync bad';
    s.title = `불러오지 못한 캘린더: ${names}\n권한이 없어졌거나 잠시 오류일 수 있습니다. ⚙ 설정에서 끌 수 있습니다.`;
  } else {
    s.textContent = `${hm} 갱신`;
    s.className = 'sync';
    s.title = `마지막으로 구글 캘린더에서 불러온 시각: ${hm} (5분마다 자동 새로고침)`;
  }
}

function setSel(day) {
  const before = JSON.stringify(rangeFor(state.view, state.sel));
  // 기간 크게 보기 밖의 날짜로 가면 크게 보기를 닫음
  if (state.rangeZoom && (day < state.rangeZoom.from || day > state.rangeZoom.to)) state.rangeZoom = null;
  state.sel = day;
  state.monthAnchor = null;
  const after = JSON.stringify(rangeFor(state.view, state.sel));
  updateQuickDate();
  if (before !== after) load();
  else render();
  calHook('select', { day });
}

// ---------- 그리기 ----------
function render() {
  // 일정을 끄는 중에는 다시 그리지 않음 (끌던 요소가 사라지면 끌기가 꼬임). 끝나면 그림
  if (typeof dragEv !== 'undefined' && dragEv) { renderPending = true; return; }
  renderView();
  // 날짜에 붙인 스티커는 달력을 다시 그릴 때마다 위치를 다시 계산 (decor-ui.js)
  if (typeof renderStickers === 'function') renderStickers();
  updateSync();
}

function renderView() {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const view = $('#view');
  const panel = $('#agendaPanel');
  const layout = $('#calendarLayout');
  const showAgenda = state.view === 'month' && !state.rangeZoom && !(state.search.open && state.search.results) && state.status?.connected;
  panel.classList.toggle('hidden', !showAgenda);
  agendaToggle.classList.toggle('hidden', !showAgenda);
  if (!showAgenda) closeAgendaControls();
  // 같은 화면을 다시 그릴 때(자동 새로고침 등)는 읽던 스크롤 위치를 그대로 둠
  const key = [state.view, state.sel, state.zoomWeek, JSON.stringify(state.rangeZoom), state.search.open && state.search.results ? 's:' + state.search.text : ''].join('|');
  const keep = key === state.renderKey;
  const scrolls = keep ? [...layout.querySelectorAll('.list, .daypanel, .rz-grid, .rz-cell, .card-list')].map((n) => n.scrollTop) : [];
  state.renderKey = key;
  // 선택 테두리가 움직이는 중이면 지금 보이는 자리에서 이어서 움직이게 (방향키를 빠르게 눌러도 튀지 않게)
  const oldFrame = view.querySelector('.sel-frame');
  if (oldFrame && selFx) selFx.rect = curBox(oldFrame);
  const restoreCellFocus = view.contains(document.activeElement) && document.activeElement.matches('.cell');
  view.replaceChildren();
  if (showAgenda) renderAgenda();
  else panel.replaceChildren();
  $('#rangeLabel').textContent = labelFor();
  updateQuickDate();

  if (state.status && !state.status.connected) {
    view.append(connectBanner());
    return;
  }
  if (state.view !== 'month' || state.rangeZoom || (state.search.open && state.search.results)) selFx = null;
  if (state.search.open && state.search.results) renderSearch(view);
  else if (state.view === 'month') renderMonth(view);
  else if (state.view === 'week') {
    const { start } = rangeFor('week', state.sel);
    renderRangeZoom(view, { from: start, to: addDays(start, 6) });
  } else renderRangeZoom(view, { from: state.sel, to: state.sel });
  if (restoreCellFocus) view.querySelector('.cell.sel')?.focus({ preventScroll: true });
  if (keep) [...layout.querySelectorAll('.list, .daypanel, .rz-grid, .rz-cell, .card-list')].forEach((n, i) => { if (scrolls[i] != null) n.scrollTop = scrolls[i]; });
}

function labelFor() {
  const d = parseYmd(state.monthAnchor || state.sel);
  if (state.view === 'month' && state.rangeZoom) return `${md(state.rangeZoom.from)} – ${md(state.rangeZoom.to)}`;
  if (state.view === 'month') return `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
  if (state.view === 'week') {
    const r = rangeFor('week', state.sel);
    return `${md(r.start)} – ${md(addDays(r.start, 6))}`;
  }
  return koDate(state.sel);
}

function connectBanner() {
  const s = state.status;
  const b = el('div', 'banner');
  b.append(el('h4', null, '구글 캘린더 연결이 필요합니다'));
  if (!s.canEncrypt) {
    b.append(el('p', null, '이 PC에서 암호화 저장을 쓸 수 없어 로그인 정보를 저장할 수 없습니다.'));
    return b;
  }
  const rb = el('div', 'row-buttons');
  if (s.hasEmbedded || s.hasClient) {
    // 등록증이 준비돼 있으면 로그인 버튼 하나만
    b.append(el('div', null, '구글 계정으로 로그인하면 일정이 표시됩니다. 한 번 로그인하면 컴퓨터를 껐다 켜도 로그인 상태가 유지됩니다.'));
    const login = el('button', 'primary-btn', '구글 로그인');
    login.onclick = doLogin;
    rb.append(login);
  } else {
    b.append(el('div', null, '① 구글 클라우드 콘솔에서 받은 OAuth 클라이언트(데스크톱 앱) JSON 파일을 불러오고, ② 구글 로그인을 하면 됩니다. 자세한 순서는 README의 "구글 설정" 부분을 보세요.'));
    const imp = el('button', null, '① JSON 파일 불러오기');
    imp.onclick = importClient;
    const login = el('button', null, '② 구글 로그인');
    login.disabled = true;
    rb.append(imp, login);
  }
  b.append(rb);
  b.append(el('p', 'note', '로그인 화면에 "Google에서 확인하지 않은 앱"이 나오면 [고급] → [(앱 이름)(으)로 이동]을 누르고, 권한 두 개를 모두 체크하세요.'));
  return b;
}

// 월 달력의 일정 칩 (하루짜리). 그 날짜에 맞는 시간을 앞에 붙임
function chip(ev, day) {
  let lead = '';
  if (!ev.allDay) {
    if (ev.startDate === day) lead = ev.startTime + ' ';
    else if (ev.endDate === day) lead = '~' + ev.endTime + ' ';
    else lead = '… ';
  }
  const c = el('div', 'chip' + (ev.allDay ? '' : ' timed'), lead + eventTitle(ev));
  wireEv(c, ev);
  c.style.setProperty('--c', colorOf(ev));
  if (ev.allDay) {
    c.style.background = colorOf(ev);
    c.style.setProperty('--chip-fg', textOn(colorOf(ev)));
  }
  c.title = `${ev.title}\n${rangeText(ev)}`;
  return c;
}

// 일정 전체 기간 글 (툴팁용)
function rangeText(ev) {
  if (ev.allDay) return ev.startDate === ev.endDate ? `${koDate(ev.startDate)} 종일` : `${koDate(ev.startDate)} ~ ${koDate(ev.endDate)} 종일`;
  if (ev.startDate === ev.endDate) return `${koDate(ev.startDate)} ${ev.startTime}–${ev.endTime}`;
  return `${koDate(ev.startDate)} ${ev.startTime} ~ ${koDate(ev.endDate)} ${ev.endTime}`;
}

// 끌어서 기간 고르기 (월 달력)
let drag = null;
let suppressClick = false;
function markDrag(grid) {
  const [a, b] = drag.from <= drag.to ? [drag.from, drag.to] : [drag.to, drag.from];
  grid.querySelectorAll('.cell').forEach((c) => c.classList.toggle('drag', c.dataset.day >= a && c.dataset.day <= b));
}
// 창 밖에서 버튼을 놓았거나 창이 포커스를 잃으면 끌기 취소
function cancelDrag() {
  if (!drag) return;
  drag = null;
  document.querySelectorAll('.cell.drag').forEach((c) => c.classList.remove('drag'));
}
window.addEventListener('pointercancel', cancelDrag);
window.addEventListener('blur', cancelDrag);
window.addEventListener('pointerup', () => {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (!d.moved) return;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 0);
  const [from, to] = d.from <= d.to ? [d.from, d.to] : [d.to, d.from];
  state.rangeZoom = { from, to };
  render();
});

function renderMonth(view) {
  if (state.rangeZoom) return renderRangeZoom(view);
  const wrap = el('div', 'month');
  const dow = el('div', 'dow');
  dow.append(el('div', 'wk-gut'));
  DOW.forEach((d) => dow.append(el('div', null, d)));
  const grid = el('div', 'grid');
  const r = rangeFor('month', state.sel);
  const month = (state.monthAnchor || state.sel).slice(0, 7);
  grid.dataset.month = month;
  const weekStarts = [0, 1, 2, 3, 4, 5].map((k) => addDays(r.start, 7 * k));
  if (state.zoomWeek && !weekStarts.includes(state.zoomWeek)) state.zoomWeek = null;
  // 크게 보는 주는 4배 높이, 나머지 주는 얇게
  grid.style.gridTemplateRows = state.zoomWeek
    ? weekStarts.map((w) => (w === state.zoomWeek ? 'minmax(0, 4fr)' : 'minmax(0, 1fr)')).join(' ')
    : '';
  grid.classList.toggle('zoomed', !!state.zoomWeek);
  const weeks = [];
  for (const ws of weekStarts) {
    const on = ws === state.zoomWeek;
    const gut = el('button', 'wk-gut' + (on ? ' on' : ''), on ? '▾' : '▸');
    gut.type = 'button';
    gut.title = on ? '원래 크기로 (Esc)' : `${md(ws)} 주를 크게 보기`;
    gut.setAttribute('aria-label', gut.title);
    gut.onclick = (e) => {
      e.stopPropagation();
      state.zoomWeek = on ? null : ws;
      render();
    };
    grid.append(gut);
    const wk = { start: ws, cells: [] };
    for (let i = 0; i < 7; i++) {
      const day = addDays(ws, i);
      const w = dowOf(day);
      const cell = el('div', 'cell');
      cell.dataset.day = day;
      cell.classList.toggle('other', day.slice(0, 7) !== month);
      cell.classList.toggle('today', day === state.today);
      cell.classList.toggle('sel', day === state.sel);
      cell.classList.toggle('sun', w === 0);
      cell.classList.toggle('sat', w === 6);
      cell.classList.toggle('zoom-row', on);
      const head = el('div', 'cell-head');
      head.append(el('div', 'num', String(parseYmd(day).getDate())));
      if (day === state.today) head.append(el('span', 'today-tag', '오늘'));
      const hols = holidaysOn(day);
      if (hols.length) {
        const hn = el('div', 'hol-name' + (isRedDay(day) ? '' : ' observance'), hols.map((h) => h.name).join(', '));
        hn.title = hn.textContent;
        head.append(hn);
        cell.classList.toggle('hol', isRedDay(day));
      }
      cell.append(head);
      cell.onclick = () => { if (!suppressClick) selectMonthCell(cell); };
      cell.ondblclick = (e) => {
        if (!suppressClick && !e.target.closest('button')) openDayDetails(day);
      };
      cell.title = '클릭: 날짜 선택 · 두 번 클릭 또는 Enter: 일 상세 · 오른쪽 클릭: 새 일정';
      cell.tabIndex = day === state.sel ? 0 : -1;
      cell.onkeydown = (e) => {
        if (e.target !== cell) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          if (e.shiftKey) openEvent(null, day);
          else openDayDetails(day);
        }
        if (e.key === ' ') { e.preventDefault(); selectMonthCell(cell); }
      };
      grid.append(cell);
      wk.cells.push([cell, day]);
    }
    weeks.push(wk);
  }
  // 여러 날을 끌어서 고르면 그 기간을 크게 보기
  grid.addEventListener('pointerdown', (e) => {
    const c = e.target.closest('.cell');
    if (!c || e.button !== 0 || e.target.closest('.chip, .bar')) return;
    drag = { from: c.dataset.day, to: c.dataset.day, moved: false };
  });
  grid.addEventListener('pointerover', (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) return cancelDrag(); // 버튼을 이미 놓은 상태(창 밖에서 놓음)
    const c = e.target.closest('.cell');
    if (!c || c.dataset.day === drag.to) return;
    drag.to = c.dataset.day;
    drag.moved = drag.to !== drag.from;
    markDrag(grid);
  });
  const bars = el('div', 'bars');
  // 여러 날짜에 걸친 막대는 달력 칸 위에 있으므로, 클릭 위치의 날짜를 찾습니다.
  const cellUnderBar = (e) => document.elementsFromPoint(e.clientX, e.clientY)
    .find((node) => node.matches('.cell') && grid.contains(node));
  bars.onclick = (e) => {
    const cell = cellUnderBar(e);
    if (cell && !suppressClick) selectMonthCell(cell);
  };
  bars.ondblclick = (e) => {
    const cell = cellUnderBar(e);
    if (cell && !suppressClick) openDayDetails(cell.dataset.day);
  };
  grid.append(bars);
  wrap.append(dow, grid);
  view.append(wrap);

  const gridRect = grid.getBoundingClientRect();
  for (const wk of weeks) {
    const days = wk.cells.map(([, d]) => d);
    // 이 주에 걸친 여러 날 일정 → 줄(lane) 배정
    const multi = state.events
      .filter(isBar)
      .map((ev) => {
        const hit = days.map((d) => covers(ev, d));
        return { ev, s: hit.indexOf(true), e: hit.lastIndexOf(true) };
      })
      .filter((m) => m.s >= 0)
      .sort((x, y) => x.s - y.s || (y.e - y.s) - (x.e - x.s) || x.ev.startMs - y.ev.startMs);
    const laneEnd = [];
    for (const m of multi) {
      let k = laneEnd.findIndex((end) => end < m.s);
      if (k < 0) { k = laneEnd.length; laneEnd.push(-1); }
      laneEnd[k] = m.e;
      m.lane = k;
    }
    // 칸 높이에 맞춰 보이는 일정 수 결정 (주마다 높이가 다를 수 있음)
    // 크게 보는 주는 개수 제한 없이 모두 보여 주고, 칸 안에서 스크롤
    const zoomRow = wk.start === state.zoomWeek;
    const h = wk.cells[0][0].clientHeight;
    const max = zoomRow ? 999 : Math.max(0, Math.floor((h - 24) / 17)); // 한 줄도 안 들어가면 0 (+숫자로만 표시)
    const lanesShown = Math.min(laneEnd.length, max);
    for (let i = 0; i < 7; i++) {
      const [cell, day] = wk.cells[i];
      const list = eventsOn(day);
      const singles = list.filter((ev) => !isBar(ev));
      const here = multi.filter((m) => i >= m.s && i <= m.e);
      const shownHere = here.filter((m) => m.lane < lanesShown);
      const gaps = shownHere.length ? Math.max(...shownHere.map((m) => m.lane)) + 1 : 0;
      for (let k = 0; k < gaps; k++) cell.append(el('div', 'lane-gap'));
      let show = Math.max(0, Math.min(singles.length, max - gaps));
      singles.slice(0, show).forEach((ev) => cell.append(chip(ev, day)));
      if (zoomRow) {
        // 크게 보는 주: 칸 아래로 넘친 일정은 빼고 개수로 표시 (스크롤하면 막대와 어긋나므로 스크롤 없음)
        const bottom = cell.getBoundingClientRect().bottom - 2;
        const chips = [...cell.querySelectorAll('.chip')];
        while (chips.length && chips[chips.length - 1].getBoundingClientRect().bottom > bottom) {
          chips.pop().remove();
          show--;
        }
      }
      cell.classList.toggle('no-ev', !list.length && !holidaysOn(day).length);
      // 못 보여 준 개수는 날짜 숫자 옆에 표시
      const hidden = here.length - shownHere.length + singles.length - show;
      if (hidden > 0) cell.firstChild.append(el('div', 'more', `+${hidden}`));
    }
    // 막대 그리기
    for (const m of multi) {
      if (m.lane >= lanesShown) continue;
      const sc = wk.cells[m.s][0];
      const ec = wk.cells[m.e][0];
      const gap = sc.querySelectorAll('.lane-gap')[m.lane];
      if (!gap) continue;
      const sr = sc.getBoundingClientRect();
      const er = ec.getBoundingClientRect();
      const gr = gap.getBoundingClientRect();
      const ev = m.ev;
      const contL = ev.startMs < parseYmd(days[m.s]).getTime();
      const contR = ev.endMs > parseYmd(addDays(days[m.e], 1)).getTime();
      const b = el('div', 'bar' + (contL ? ' cl' : '') + (contR ? ' cr' : ''),
        (!ev.allDay && !contL ? ev.startTime + ' ' : '') + eventTitle(ev));
      b.style.left = sr.left - gridRect.left + 3 + 'px';
      b.style.width = er.right - sr.left - 6 + 'px';
      b.style.top = gr.top - gridRect.top + 'px';
      b.style.background = colorOf(ev);
      b.style.color = textOn(colorOf(ev));
      b.title = `${ev.title}\n${rangeText(ev)}`;
      wireEv(b, ev);
      b.dataset.grab = days[m.s]; // 막대를 잡으면 이 주의 첫 칸 날짜를 잡은 것으로 봄
      bars.append(b);
    }
  }
  updateSel(grid);
}

// ---------- 선택 테두리 (흐르듯 이동) · 선택한 날짜 카드 (설정에서 켜면) ----------
// 테두리와 카드는 달력 칸 위에 떠 있는 한 장씩이라, 선택이 바뀌면 이전 자리에서 새 자리로 미끄러져 감.
// 카드는 다른 칸의 크기·위치를 바꾸지 않고 위에 겹쳐 그리며, 가려진 칸은 흐리게 함.
let selFx = null; // 직전 테두리 자리 { key: 같은 달 화면인지, rect }
const motionOff = matchMedia('(prefers-reduced-motion: reduce)');
// Esc 로 카드를 접은 날. 다른 날을 고르면 자동으로 다시 펼치고, 접힌 칸을 다시 클릭해도 펼침.
// (자동 새로고침으로 다시 그려도 접힌 채로 유지)
let cardFoldedDay = null;
const cardOn = () => !!state.prefs?.selFocus && cardFoldedDay !== state.sel;

function selTargetRect(grid, cell, big = cardOn()) {
  const g = grid.getBoundingClientRect();
  const c = cell.getBoundingClientRect();
  // 달력 위쪽 테두리선(1px) 안쪽이 기준이라 그만큼 빼 줌
  const r = { left: c.left - g.left - grid.clientLeft, top: c.top - g.top - grid.clientTop, width: c.width, height: c.height };
  if (!big) return r;
  // 카드: 칸의 1.5배 (너무 작은 칸이면 최소 크기), 달력 밖으로 나가지 않게 안쪽으로
  const gut = grid.querySelector('.wk-gut')?.offsetWidth || 0;
  const maxW = grid.clientWidth - gut;
  const maxH = grid.clientHeight;
  const w = Math.min(maxW, Math.max(c.width * 1.5, 170));
  const h = Math.min(maxH, Math.max(c.height * 1.5, 130));
  const left = Math.max(gut, Math.min(r.left + r.width / 2 - w / 2, grid.clientWidth - w));
  const top = Math.max(0, Math.min(r.top + r.height / 2 - h / 2, grid.clientHeight - h));
  return { left, top, width: w, height: h };
}

function fillSelCard(card, day) {
  card.replaceChildren();
  card.dataset.day = day; // 오른쪽 클릭(새 일정·붙여넣기), 끌어다 놓기 대상
  card.classList.toggle('today', day === state.today);
  const w = dowOf(day);
  const head = el('div', 'cell-head card-head');
  const num = el('div', 'num', `${parseYmd(day).getDate()}`);
  if (w === 0 || isRedDay(day)) num.style.color = 'var(--sun)';
  else if (w === 6) num.style.color = 'var(--sat)';
  head.append(num, el('span', 'card-dow', DOW[w]));
  if (day === state.today) head.append(el('span', 'today-tag', '오늘'));
  const hols = holidaysOn(day);
  if (hols.length) head.append(el('div', 'hol-name' + (isRedDay(day) ? '' : ' observance'), hols.map((h) => h.name).join(', ')));
  card.append(head);
  const list = el('div', 'card-list');
  const evs = eventsOn(day);
  if (!evs.length) list.append(el('div', 'card-empty', '일정 없음'));
  evs.forEach((ev) => list.append(chip(ev, day)));
  card.append(list);
  card.title = '두 번 클릭: 일 상세 · 오른쪽 클릭: 새 일정 · Esc: 접기';
}

// 지금 화면에 보이는 자리 (transition 중이면 중간 값)
function curBox(node) {
  const s = getComputedStyle(node);
  return { left: parseFloat(s.left), top: parseFloat(s.top), width: parseFloat(s.width), height: parseFloat(s.height) };
}

function setBox(node, r) {
  node.style.left = r.left + 'px';
  node.style.top = r.top + 'px';
  node.style.width = r.width + 'px';
  node.style.height = r.height + 'px';
}

function updateSel(grid) {
  const cell = grid.querySelector('.cell.sel');
  if (cardFoldedDay && cardFoldedDay !== state.sel) cardFoldedDay = null; // 다른 날로 가면 접힘 기억은 잊음
  const key = grid.dataset.month + '|' + (state.zoomWeek || '') + '|' + (state.prefs?.selFocus ? 1 : 0);
  let frame = grid.querySelector('.sel-frame');
  let card = grid.querySelector('.sel-card');
  grid.querySelectorAll('.cell.under-card').forEach((c) => c.classList.remove('under-card'));
  if (!cell) {
    frame?.remove();
    card?.remove();
    selFx = null;
    return;
  }
  if (!frame) {
    frame = el('div', 'sel-frame');
    grid.append(frame);
  }
  const showCard = cardOn();
  if (showCard) {
    if (!card) {
      card = el('div', 'sel-card');
      card.onclick = (e) => e.stopPropagation();
      card.ondblclick = (e) => {
        if (!suppressClick && !e.target.closest('button')) openDayDetails(card.dataset.day);
      };
      grid.append(card);
    }
    card.classList.remove('closing'); // 접히던 중이면 취소
    clearTimeout(card._closeT);
    fillSelCard(card, state.sel);
  } else if (card && !state.prefs?.selFocus) {
    card.remove();
    card = null;
  }
  frame.classList.toggle('with-card', showCard);

  const target = selTargetRect(grid, cell, showCard);
  // 이미 떠 있는 테두리가 있으면 그 현재 자리(움직이는 중이면 중간 자리)에서 출발
  if (selFx && frame.style.left) selFx.rect = curBox(frame);
  const from = selFx && selFx.key === key && !motionOff.matches ? selFx.rect : null;
  // 접는 중(Esc)이면 카드도 칸 크기로 줄어든 뒤 사라짐
  const closing = !showCard && card;
  const boxes = card ? [frame, card] : [frame];
  for (const b of boxes) {
    b.classList.remove('anim');
    setBox(b, from || target);
  }
  if (from) {
    void frame.offsetWidth; // 시작 자리를 먼저 그린 뒤 움직임 시작
    for (const b of boxes) {
      b.classList.add('anim');
      setBox(b, target);
    }
  }
  selFx = { key, rect: target };
  if (closing) {
    if (from) {
      card.classList.add('closing');
      clearTimeout(card._closeT);
      card._closeT = setTimeout(() => { if (card.classList.contains('closing')) card.remove(); }, 280);
    } else card.remove();
  }

  // 카드에 가려진 칸은 흐리게
  if (showCard) {
    const g = grid.getBoundingClientRect();
    const gx = g.left + grid.clientLeft; // 카드 자리와 같은 기준(테두리선 안쪽)으로 맞춤
    const gy = g.top + grid.clientTop;
    grid.querySelectorAll('.cell').forEach((c) => {
      if (c === cell) return;
      const r = c.getBoundingClientRect();
      const ox = Math.min(r.right - gx, target.left + target.width) - Math.max(r.left - gx, target.left);
      const oy = Math.min(r.bottom - gy, target.top + target.height) - Math.max(r.top - gy, target.top);
      if (ox > 2 && oy > 2) c.classList.add('under-card');
    });
  }
}

// 끌어서 고른 기간을 큰 칸으로 보기: 그날 일정을 모두 보여 줌
function renderRangeZoom(view, { from, to } = state.rangeZoom) {
  const n = dayDiff(from, to) + 1;
  const wrap = el('div', n === 1 ? 'rzoom single-day' : 'rzoom');
  const head = el('div', 'rz-top');
  head.append(el('b', null, `${n === 1 ? koDate(from) : koDate(from) + ' ~ ' + koDate(to)}`));
  const close = el('button', 'small', '✕ 달력으로');
  close.type = 'button';
  close.title = '월 달력으로 돌아가기 (Esc)';
  close.onclick = returnToMonth;
  head.append(close);
  const grid = el('div', 'rz-grid');
  grid.style.setProperty('--days', Math.min(7, n));
  for (let i = 0; i < n; i++) {
    const day = addDays(from, i);
    const w = dowOf(day);
    const cell = el('div', 'rz-cell' + (day === state.today ? ' today' : '') + (day === state.sel ? ' sel' : ''));
    cell.dataset.day = day;
    const red = w === 0 || isRedDay(day);
    const dh = el('div', 'day-head rz-dh' + (day === state.today ? ' today' : red ? ' sun' : w === 6 ? ' sat' : ''));
    dh.dataset.day = day;
    dh.append(el('span', null, `${md(day)} (${DOW[w]})`));
    if (day === state.today) dh.append(el('span', 'today-tag', '오늘'));
    for (const h of holidaysOn(day)) dh.append(el('span', 'hol' + (h.isPublic ? '' : ' observance'), h.name));
    const add = el('button', 'add', '＋');
    add.title = '이 날짜에 일정 추가';
    add.onclick = (e) => { e.stopPropagation(); openEvent(null, day); };
    dh.append(add);
    cell.append(dh);
    const list = eventsOn(day);
    if (!list.length) cell.append(el('div', 'empty', '일정 없음'));
    for (const ev of list) {
      const row = el('div', 'rz-ev' + (ev.endMs < Date.now() ? ' past' : ''));
      row.dataset.day = day;
      wireEv(row, ev);
      row.style.setProperty('--c', colorOf(ev));
      row.append(el('div', 'time', timeText(ev, day)));
      row.append(el('div', 'title', eventTitle(ev)));
      if (ev.description) row.append(el('div', 'desc', ev.description));
      row.title = `${ev.title}\n${rangeText(ev)}`;
      row.tabIndex = 0;
      row.onclick = (e) => { e.stopPropagation(); openEvent(ev); };
      row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEvent(ev); } };
      cell.append(row);
    }
    cell.onclick = () => {
      state.sel = day;
      updateQuickDate();
      grid.querySelectorAll('.rz-cell.sel').forEach((c) => c.classList.remove('sel'));
      cell.classList.add('sel');
    };
    if (n > 1) {
      cell.ondblclick = (e) => {
        if (!e.target.closest('.rz-ev, button')) openDayDetails(day);
      };
    }
    grid.append(cell);
  }
  wrap.append(head, grid);
  view.append(wrap);
}

// 검색 결과 목록
function renderSearch(view) {
  const list = el('div', 'list search-list');
  const res = state.search.results || [];
  list.append(el('div', 'note search-sum', res.length
    ? `"${state.search.text}" 검색 결과 ${res.length}개 · 누르면 그 날짜로 이동, 두 번 누르면 수정 (앞뒤 1년)`
    : `"${state.search.text}" 검색 결과가 없습니다 (오늘 기준 앞뒤 1년)`));
  let lastDay = '';
  for (const ev of res) {
    if (ev.startDate !== lastDay) {
      lastDay = ev.startDate;
      const y = parseYmd(lastDay).getFullYear();
      const dh = el('div', 'day-head' + (lastDay === state.today ? ' today' : ''));
      dh.append(el('span', null, (y !== parseYmd(state.today).getFullYear() ? `${y}년 ` : '') + koDate(lastDay)));
      list.append(dh);
    }
    const row = el('div', 'ev' + (ev.endMs < Date.now() ? ' past' : ''));
    row.style.setProperty('--c', colorOf(ev));
    wireEv(row, ev, false);
    row.append(el('div', 'time', timeText(ev, ev.startDate)));
    const body = el('div', 'title');
    body.append(el('div', null, eventTitle(ev)));
    if (ev.description) body.append(el('div', 'desc', ev.description));
    row.append(body);
    row.title = `${ev.title}\n${rangeText(ev)}`;
    row.tabIndex = 0;
    let clickT;
    const go = () => { closeSearch(); setSel(ev.startDate); };
    // 한 번 누르면 이동, 두 번 누르면 수정 창
    row.onclick = () => { clearTimeout(clickT); clickT = setTimeout(go, 250); };
    row.ondblclick = () => { clearTimeout(clickT); openEvent(ev); };
    row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    list.append(row);
  }
  view.append(list);
}

function dayList(container, day) {
  const w = dowOf(day);
  const red = w === 0 || isRedDay(day);
  const head = el('div', 'day-head' + (day === state.today ? ' today' : red ? ' sun' : w === 6 ? ' sat' : ''));
  head.dataset.day = day;
  head.append(el('span', null, koDate(day)));
  if (day === state.today) head.append(el('span', 'today-tag', '오늘'));
  for (const h of holidaysOn(day)) head.append(el('span', 'hol' + (h.isPublic ? '' : ' observance'), h.name));
  const add = el('button', 'add', '＋');
  add.title = '이 날짜에 일정 추가';
  add.onclick = () => openEvent(null, day);
  head.append(add);
  container.append(head);
  const list = eventsOn(day);
  if (!list.length) {
    const empty = el('div', 'empty', '일정 없음');
    empty.dataset.day = day; // 일정을 끌어다 놓을 수 있게
    container.append(empty);
  }
  const now = Date.now();
  for (const ev of list) {
    const row = el('div', 'ev' + (ev.endMs < now ? ' past' : ''));
    row.dataset.day = day;
    wireEv(row, ev);
    row.style.setProperty('--c', colorOf(ev));
    row.append(el('div', 'time', timeText(ev, day)));
    const body = el('div', 'title');
    body.append(el('div', null, eventTitle(ev)));
    if (ev.description) body.append(el('div', 'desc', ev.description));
    row.append(body);
    row.onclick = () => openEvent(ev);
    row.title = `${ev.title}\n${timeText(ev, day)}`;
    row.tabIndex = 0;
    row.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEvent(ev); }
    };
    container.append(row);
  }
}

function renderAgenda() {
  const panel = $('#agendaPanel');
  panel.replaceChildren();
  dayList(panel, state.sel);
}

function selectMonthCell(cell) {
  const grid = cell.closest('.grid');
  const day = cell.dataset.day;
  const previous = grid.querySelector('.cell.sel');
  if (previous !== cell) {
    previous?.classList.remove('sel');
    if (previous) previous.tabIndex = -1;
    cell.classList.add('sel');
    cell.tabIndex = 0;
  }
  if (state.sel !== day) {
    state.monthAnchor = day.startsWith(grid.dataset.month) ? null : grid.dataset.month + '-01';
    state.sel = day;
    updateQuickDate();
    renderAgenda();
    $('#agendaPanel').scrollTop = 0;
    updateSel(grid); // 테두리(와 카드)가 새 칸으로 미끄러져 감
    if (typeof renderStickers === 'function') renderStickers();
  } else if (state.prefs?.selFocus && cardFoldedDay === day) {
    cardFoldedDay = null; // Esc 로 접은 칸을 다시 누르면 카드를 다시 펼침
    updateSel(grid);
  }
  cell.focus({ preventScroll: true });
}

function openDayDetails(day) {
  state.view = 'day';
  state.rangeZoom = null;
  state.zoomWeek = null;
  state.sel = day;
  render();
  load();
}

function returnToMonth() {
  state.view = 'month';
  state.rangeZoom = null;
  state.zoomWeek = null;
  render();
  $('#view .cell.sel')?.focus({ preventScroll: true });
  if (JSON.stringify(state.range) !== JSON.stringify(rangeFor('month', state.sel))) load();
}

const agendaToggle = $('#agendaToggle');
const agendaControls = $('#agendaControls');
const agendaPosition = $('#agendaPosition');
const agendaSize = $('#agendaSize');
agendaPosition.value = localStorage.getItem('agendaPosition') === 'side' ? 'side' : 'bottom';
agendaSize.value = localStorage.getItem('agendaSize') || '27';

function applyAgendaLayout() {
  const layout = $('#calendarLayout');
  layout.dataset.agendaPosition = agendaPosition.value;
  layout.style.setProperty('--agenda-size', `${agendaSize.value}%`);
  $('#agendaPercent').value = `${agendaSize.value}%`;
}

function closeAgendaControls() {
  agendaControls.classList.add('hidden');
  agendaToggle.setAttribute('aria-expanded', 'false');
}

agendaToggle.onclick = () => {
  if (!agendaControls.classList.contains('hidden')) return closeAgendaControls();
  agendaControls.classList.remove('hidden');
  agendaToggle.setAttribute('aria-expanded', 'true');
  agendaPosition.focus();
};
document.addEventListener('pointerdown', (e) => {
  if (!agendaControls.contains(e.target) && !agendaToggle.contains(e.target)) closeAgendaControls();
});
function saveAgendaLayout() {
  localStorage.setItem('agendaPosition', agendaPosition.value);
  localStorage.setItem('agendaSize', agendaSize.value);
  applyAgendaLayout();
  render();
}
agendaPosition.onchange = saveAgendaLayout;
agendaSize.oninput = saveAgendaLayout;
applyAgendaLayout();

function updateQuickDate() {
  $('#quickDate').textContent = state.sel === state.today ? '오늘' : md(state.sel) + `(${DOW[dowOf(state.sel)]})`;
}

// ---------- 빠른 추가 ----------
// 예: "14:00 회의", "오후 2시 30분 방문", "내일 9시 교육", "모레 보고서 마감"(종일)
function parseQuick(text, baseDay) {
  let t = text.trim();
  let day = baseDay;
  const rel = t.match(/^(오늘|내일|모레)\s+/);
  if (rel) {
    day = addDays(state.today, { 오늘: 0, 내일: 1, 모레: 2 }[rel[1]]);
    t = t.slice(rel[0].length);
  }
  const m = t.match(/^(오전|오후)?\s*(\d{1,2})(?::(\d{2})|시\s*(?:(\d{1,2})분|(반))?)\s*(.*)$/);
  if (m && m[6]) {
    let hh = Number(m[2]);
    const mm = Number(m[3] || m[4] || (m[5] ? 30 : 0));
    if (m[1] === '오후' && hh < 12) hh += 12;
    if (m[1] === '오전' && hh === 12) hh = 0;
    // 오전/오후를 안 쓰고 1~7시라고 하면 업무 시간 기준으로 오후로 봄 (새벽은 "오전"을 붙여 입력)
    // ("03:30"처럼 0을 붙여 쓰면 그대로 새벽)
    if (!m[1] && !m[2].startsWith('0') && hh >= 1 && hh <= 7) hh += 12;
    if (hh <= 23 && mm <= 59) {
      const start = `${pad(hh)}:${pad(mm)}`;
      const endH = hh + 1;
      const endDay = endH >= 24 ? addDays(day, 1) : day;
      return {
        title: m[6].trim(), allDay: false, description: '', reminder: 'default',
        startDate: day, startTime: start, endDate: endDay, endTime: `${pad(endH % 24)}:${pad(mm)}`,
      };
    }
  }
  return { title: t, allDay: true, description: '', reminder: 'default', startDate: day, endDate: day, startTime: '', endTime: '' };
}

let quickBusy = false; // 저장 중에 Enter 를 또 눌러 같은 일정이 두 번 생기지 않게
$('#quickForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (quickBusy) return;
  const input = $('#quickText');
  if (!input.value.trim()) return;
  if (!state.status?.connected) return toast('먼저 구글 캘린더를 연결해 주세요.', true);
  const data = parseQuick(input.value, state.sel);
  if (!data.title) return toast('제목을 입력해 주세요.', true);
  const btn = $('#quickForm button[type=submit]');
  quickBusy = true;
  btn.disabled = true;
  input.readOnly = true;
  try {
    await call(cal.create, data);
    input.value = '';
    toast(`추가됨: ${koDate(data.startDate)} ${data.allDay ? '종일' : data.startTime} ${data.title}`);
    calHook('added', { day: data.startDate });
    load();
  } catch (err) {
    toast(err.message, true);
  } finally {
    quickBusy = false;
    btn.disabled = false;
    input.readOnly = false;
  }
});
$('#btnDetailAdd').onclick = () => openEvent(null, state.sel, $('#quickText').value);

// ---------- 일정 수정 창 ----------
const dlg = $('#eventDlg');
const form = $('#eventForm');
let editing = null;

function setTimeEnabled() {
  const allDay = form.allDay.checked;
  form.startTime.disabled = allDay;
  form.endTime.disabled = allDay;
  // 종일 일정은 알림 없음 (0시 기준이라 전날 밤에 울리는 것을 막음)
  form.reminder.disabled = allDay;
  $('#allDayNoAlarm').classList.toggle('hidden', !allDay);
}

// 목록에 없는 알림(구글에서 정한 값)은 임시 항목으로 추가. 다른 일정을 열 때 지움
function ensureReminderOption(v, text) {
  const sel = form.reminder;
  sel.querySelectorAll('option[data-extra]').forEach((o) => o.remove());
  if (v === 'keep') {
    const o = new Option(`구글에서 정한 알림 그대로 (${text})`, 'keep');
    o.dataset.extra = '1';
    sel.append(o);
  } else if (![...sel.options].some((o) => o.value === String(v))) {
    const o = new Option(`${v}분 전`, String(v));
    o.dataset.extra = '1';
    sel.append(o);
  }
  sel.value = String(v);
}

// 보기 전용 캘린더의 일정은 칸을 잠그고 저장·삭제 버튼을 끔
function setReadOnly(on) {
  for (const n of form.elements) {
    if (n.id === 'btnCancel' || n.id === 'btnOpenGoogle') continue;
    n.disabled = on;
  }
  if (!on) setTimeEnabled();
}

function openEvent(ev, day, presetTitle) {
  if (!state.status?.connected) return toast('먼저 구글 캘린더를 연결해 주세요.', true);
  editing = ev || null;
  $('#eventDlgTitle').textContent = ev ? '일정 수정' : '새 일정';
  $('#btnDelete').classList.toggle('hidden', !ev);
  $('#btnOpenGoogle').classList.toggle('hidden', !ev?.htmlLink);
  $('#recurNote').classList.toggle('hidden', !ev?.recurring);
  if (ev) {
    form.title.value = ev.title === '(제목 없음)' ? '' : ev.title;
    form.allDay.checked = ev.allDay;
    form.startDate.value = ev.startDate;
    form.endDate.value = ev.endDate;
    form.startTime.value = ev.startTime || '09:00';
    form.endTime.value = ev.endTime || '10:00';
    form.description.value = ev.description || '';
    ensureReminderOption(ev.reminder, ev.reminderText);
  } else {
    ensureReminderOption('default');
    const parsed = presetTitle ? parseQuick(presetTitle, day) : null;
    form.title.value = parsed?.title || '';
    form.allDay.checked = parsed ? parsed.allDay : false;
    form.startDate.value = parsed?.startDate || day;
    form.endDate.value = parsed?.endDate || day;
    form.startTime.value = parsed?.startTime || '09:00';
    form.endTime.value = parsed?.endTime || '10:00';
    form.description.value = '';
  }
  // 다른 캘린더(가족 공유 등)의 일정이면 어느 캘린더인지, 보기 전용인지 표시
  const other = ev && ev.calendarId && ev.calendarId !== 'primary';
  const ro = !!ev && !canEditEv(ev);
  const note = $('#calNote');
  note.classList.toggle('hidden', !other && !ro);
  note.textContent = (other ? `캘린더: ${calInfo(ev.calendarId)?.name || ev.calendarId}` : '') +
    (ro ? (other ? ' · ' : '') + '보기 전용이라 여기서 바꾸거나 지울 수 없습니다' : '');
  updateDuration();
  setReadOnly(ro);
  $('#btnSave').classList.toggle('hidden', ro);
  if (ro) $('#btnDelete').classList.add('hidden');
  dlg.showModal();
  (ro ? $('#btnCancel') : form.title).focus();
}

form.allDay.onchange = setTimeEnabled;
function updateDuration() {
  const { startDate, endDate, durationDays } = form;
  durationDays.value = startDate.value && endDate.value && endDate.value >= startDate.value
    ? dayDiff(startDate.value, endDate.value) + 1 : '';
}

form.startDate.onchange = () => {
  if (form.endDate.value < form.startDate.value) form.endDate.value = form.startDate.value;
  updateDuration();
};
form.endDate.onchange = updateDuration;
form.durationDays.onchange = () => {
  const n = form.durationDays.valueAsNumber;
  if (form.startDate.value && Number.isInteger(n) && n >= 1 && n <= dayDiff(form.startDate.value, '9999-12-31') + 1) {
    form.endDate.value = addDays(form.startDate.value, n - 1);
  }
  updateDuration();
};
let lastStart = null;
form.startTime.onfocus = () => { lastStart = form.startTime.value; };
form.startTime.onchange = () => {
  // 시작 시간을 옮기면 종료 시간도 같은 길이만큼 옮김
  if (!lastStart || !form.startTime.value || form.startDate.value !== form.endDate.value) return;
  const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const dur = Math.max(30, toMin(form.endTime.value) - toMin(lastStart));
  const end = toMin(form.startTime.value) + dur;
  if (end < 24 * 60) form.endTime.value = `${pad(Math.floor(end / 60))}:${pad(end % 60)}`;
  lastStart = form.startTime.value;
};

$('#btnCancel').onclick = () => dlg.close();
$('#btnOpenGoogle').onclick = () => editing?.htmlLink && cal.openLink(editing.htmlLink);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = {
    title: form.title.value,
    allDay: form.allDay.checked,
    startDate: form.startDate.value,
    endDate: form.endDate.value,
    startTime: form.startTime.value,
    endTime: form.endTime.value,
    description: form.description.value,
    reminder: form.allDay.checked ? 'none' : form.reminder.value,
  };
  const btn = $('#btnSave');
  btn.disabled = true;
  try {
    if (editing) await call(cal.update, editing.id, data, editing.calendarId || 'primary');
    else await call(cal.create, data);
    dlg.close();
    toast(editing ? '수정했습니다.' : '추가했습니다.');
    calHook(editing ? 'edited' : 'added', { day: data.startDate });
    if (data.startDate !== state.sel && !editing) {
      state.sel = data.startDate;
      state.monthAnchor = null;
    }
    load();
    if (state.search.open && state.search.results) runSearch(); // 검색 결과도 새로
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#btnDelete').onclick = async () => {
  if (!editing) return;
  if (!confirm(`"${editing.title}" 일정을 삭제할까요?\n구글 캘린더(휴대폰 포함)에서도 지워집니다.`)) return;
  try {
    await call(cal.remove, editing.id, editing.calendarId || 'primary');
    dlg.close();
    toast('삭제했습니다.');
    calHook('deleted');
    load();
    if (state.search.open && state.search.results) runSearch();
  } catch (err) {
    toast(err.message, true);
  }
};

// ---------- 연결 / 설정 ----------
async function importClient() {
  try {
    state.status = await call(cal.importClient);
    refreshSettings();
    render();
    if (state.status.hasClient) toast('OAuth 클라이언트를 등록했습니다. 이제 구글 로그인을 해 주세요.');
  } catch (e) {
    toast(e.message, true);
  }
}

async function doLogin() {
  toast('브라우저에서 구글 로그인을 진행해 주세요…');
  try {
    state.status = await call(cal.login);
    state.holidayWarned = false;
    state.calendars = null; // 다른 계정일 수 있으므로 캘린더 목록·색을 새로 받음
    state.calColor = undefined;
    if (state.search.open) closeSearch(); // 이전 계정의 검색 결과를 지움
    toast('구글 캘린더에 연결했습니다.');
    refreshSettings();
    load();
  } catch (e) {
    toast(e.message, true);
  }
}

function refreshSettings() {
  const s = state.status || {};
  const p = $('#connState');
  if (s.mode === 'demo') {
    p.textContent = '테스트 모드 (구글에 연결하지 않음)';
    p.className = 'state bad';
  } else if (s.connected) {
    p.textContent = s.holidayScope
      ? '✅ 연결됨 (기본 캘린더 + 공휴일)'
      : '✅ 연결됨 (기본 캘린더) · 공휴일을 보려면 로그아웃 후 다시 로그인';
    p.className = 'state ok';
  } else {
    p.textContent = s.hasClient ? '로그인 필요' : 'OAuth 클라이언트 JSON 파일을 먼저 불러와 주세요';
    p.className = 'state bad';
  }
  // 어떤 등록증(OAuth 클라이언트)을 쓰는지
  const src = $('#clientSource');
  if (s.mode === 'demo') src.textContent = '';
  else if (s.clientSource === 'user') src.textContent = '등록증: 직접 불러온 JSON 사용 중';
  else if (s.clientSource === 'embedded') src.textContent = '등록증: 프로그램에 내장된 등록증 사용 중';
  else src.textContent = '등록증: 없음';
  $('#btnImport').textContent = s.hasEmbedded ? '다른 등록증(JSON) 불러오기' : 'OAuth 클라이언트 JSON 불러오기';
  $('#btnClearClient').classList.toggle('hidden', !(s.hasEmbedded && s.clientSource === 'user'));
  $('#btnLogin').disabled = !s.hasClient;
  $('#appVersion').textContent = state.prefs?.version ? `버전 ${state.prefs.version}` : '';
  $('#btnLogout').disabled = !s.connected;
  if (state.prefs) {
    $('#optAutostart').checked = state.prefs.autostart;
    $('#optAutostart').disabled = !state.prefs.packaged;
    $('#optAutostart').parentElement.title = state.prefs.packaged ? '' : '설치(패키징)된 프로그램에서만 설정할 수 있습니다.';
    $('#optOnTop').checked = state.prefs.alwaysOnTop;
    $('#optPinDesktop').checked = state.prefs.pinDesktop;
    $('#optPinDesktop').disabled = !state.prefs.pinSupported;
    $('#optPinDesktop').parentElement.title = state.prefs.pinSupported ? '' : '윈도우에서만 쓸 수 있습니다.';
    $('#optHolidays').checked = state.prefs.showHolidays;
    $('#optSelFocus').checked = !!state.prefs.selFocus;
    $('#optToriOn').checked = state.prefs.toriOn !== false;
    $('#optToriReact').checked = state.prefs.toriReact !== false;
    $('#optToriShare').checked = !!state.prefs.toriShare;
    $('#optToriRoom').checked = state.prefs.toriRoom !== false;
    $('#optToriReact').disabled = $('#optToriShare').disabled = $('#optToriRoom').disabled = state.prefs.toriOn === false;
    calHook('prefs');
    const us = String(state.prefs.uiScale ?? 'auto');
    $('#optUiScale').value = [...$('#optUiScale').options].some((o) => o.value === us) ? us : '';
    applyLookPrefs();
  }
  $('#btnPin').classList.toggle('on', !!state.prefs?.alwaysOnTop);
  // 바탕화면 고정 중에는 최소화하면 다시 불러올 곳이 트레이뿐이라 최소화 버튼을 숨김
  $('#btnMin').classList.toggle('hidden', !!state.prefs?.pinDesktop);
}

$('#btnImport').onclick = importClient;
$('#btnClearClient').onclick = async () => {
  if (!confirm('직접 불러온 등록증을 지우고 내장 등록증으로 되돌릴까요? (다시 로그인해야 합니다)')) return;
  state.status = await call(cal.clearClient).catch((e) => toast(e.message, true));
  refreshSettings();
  load();
};
$('#btnLogin').onclick = doLogin;
$('#btnLogout').onclick = async () => {
  if (!confirm('구글 캘린더 연결을 해제할까요? (구글 계정의 위젯 권한도 해제됩니다)')) return;
  state.status = await call(cal.logout).catch((e) => toast(e.message, true));
  state.calendars = null;
  state.calColor = undefined;
  if (state.search.open) closeSearch();
  refreshSettings();
  load();
};
$('#optAutostart').onchange = async (e) => {
  state.prefs.autostart = await call(cal.setAutostart, e.target.checked).catch((err) => toast(err.message, true));
  refreshSettings();
};
async function setOnTop(on) {
  try {
    state.prefs = await call(cal.setAlwaysOnTop, on);
  } catch (e) {
    toast(e.message, true);
  }
  refreshSettings();
}
async function setPinDesktop(on) {
  try {
    state.prefs = await call(cal.setPinDesktop, on);
    toast(on ? '바탕화면에 고정했습니다. 다시 앞으로 부를 때는 트레이 아이콘을 누르세요.' : '바탕화면 고정을 해제했습니다.');
  } catch (e) {
    toast(e.message, true);
  }
  refreshSettings();
}
$('#optPinDesktop').onchange = (e) => setPinDesktop(e.target.checked);
$('#optHolidays').onchange = async (e) => {
  state.prefs.showHolidays = await call(cal.setShowHolidays, e.target.checked).catch(() => e.target.checked);
  state.holidayWarned = false;
  if (!state.prefs.showHolidays) state.holidays = {};
  load();
};
$('#optSelFocus').onchange = async (e) => {
  state.prefs.selFocus = await call(cal.setSelFocus, e.target.checked).catch(() => e.target.checked);
  cardFoldedDay = null;
  render();
};
$('#optOnTop').onchange = (e) => setOnTop(e.target.checked);
$('#btnSettings').onclick = async () => {
  state.status = await call(cal.status).catch(() => state.status);
  refreshSettings();
  $('#settingsDlg').showModal();
  renderCalList();
};

// ---------- 함께 볼 캘린더 고르기 (설정) ----------
async function renderCalList() {
  const box = $('#calList');
  if (!state.status?.connected) {
    box.replaceChildren(el('p', 'note', '구글 캘린더에 연결하면 고를 수 있습니다.'));
    return;
  }
  box.replaceChildren(el('p', 'note', '캘린더 목록을 불러오는 중…'));
  let list;
  try {
    list = await call(cal.calendars);
  } catch (e) {
    box.replaceChildren(el('p', 'note', '목록을 불러오지 못했습니다: ' + e.message));
    return;
  }
  state.calendars = list;
  const shown = new Set(state.prefs?.calendars || ['primary']);
  box.replaceChildren();
  for (const c of list) {
    const lab = el('label', 'check cal-item');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.dataset.id = c.id;
    cb.checked = c.primary || shown.has(c.id);
    cb.disabled = c.primary; // 기본 캘린더는 항상 표시 (새 일정이 여기에 저장됨)
    cb.onchange = async () => {
      const ids = [...box.querySelectorAll('input[type=checkbox]:checked')].map((i) => i.dataset.id);
      try {
        const saved = await call(cal.setCalendars, ids);
        state.prefs.calendars = saved;
      } catch (e) {
        toast(e.message, true);
      }
      load();
    };
    const dot = el('span', 'cal-dot');
    dot.style.background = c.color || state.calColor || DEFAULT_COLOR;
    lab.append(cb, dot, el('span', null, c.name + (c.primary ? ' (기본 · 새 일정 저장)' : c.canEdit ? '' : ' (보기 전용)')));
    box.append(lab);
  }
  if (list.length === 1 && !state.status.holidayScope) {
    box.append(el('p', 'note', '다른 캘린더를 보려면 로그아웃 후 다시 로그인해서 "캘린더 보기" 권한을 허용해 주세요.'));
  }
}

// ---------- 일정 옮기기 · 복사 (끌어다 놓기, 오른쪽 클릭) ----------
const evOf = new WeakMap(); // 화면의 일정 요소 → 일정
let dragEv = null; // 끌고 있는 일정
let clip = null; // 잘라내기/복사해 둔 일정 { ev, mode: 'cut' | 'copy' }

// 일정 요소에 끌기·오른쪽 클릭을 붙임
function wireEv(node, ev, draggable = true) {
  evOf.set(node, ev);
  node.classList.add('evnode');
  node.classList.toggle('completed', ev.completed);
  node.draggable = draggable;
}

// ev 를 targetDay 로 옮겼을 때의 날짜 (기간·시간은 그대로)
function datesOn(ev, targetDay) {
  const diff = dayDiff(ev.startDate, targetDay);
  return {
    allDay: ev.allDay,
    startDate: targetDay,
    endDate: addDays(ev.endDate, diff),
    startTime: ev.startTime || '',
    endTime: ev.endTime || '',
  };
}
const datesOf = (ev) => ({ allDay: ev.allDay, startDate: ev.startDate, endDate: ev.endDate, startTime: ev.startTime || '', endTime: ev.endTime || '' });

function refreshAfterEdit() {
  load();
  if (state.search.open && state.search.results) runSearch();
}

const completionPending = new Set();

async function toggleCompleted(ev) {
  const calId = ev.calendarId || 'primary';
  const key = JSON.stringify([calId, ev.id]);
  if (!canEditEv(ev) || completionPending.has(key)) return;
  completionPending.add(key);
  try {
    const saved = await call(cal.setCompleted, ev.id, calId, !ev.completed);
    for (const item of [...state.events, ...(state.search.results || [])]) {
      if ((item.calendarId || 'primary') === calId && item.id === ev.id) item.completed = saved.completed;
    }
    render();
    refreshAfterEdit();
    toast(saved.completed ? '완료로 표시했습니다.' : '완료 표시를 해제했습니다.');
    calHook('completed', { ev, completed: saved.completed });
  } catch (e) {
    toast(e.message, true);
  } finally {
    completionPending.delete(key);
  }
}

async function moveTo(ev, day) {
  if (!state.status?.connected) return toast('먼저 구글 캘린더를 연결해 주세요.', true);
  if (day === ev.startDate) return;
  if (!canEditEv(ev)) return toast('보기 전용 캘린더의 일정이라 옮길 수 없습니다. 복사는 됩니다 (오른쪽 클릭 → 복사).', true);
  const before = datesOf(ev);
  const calId = ev.calendarId || 'primary';
  try {
    await call(cal.move, ev.id, calId, datesOn(ev, day));
    calHook('moved', { ev, day });
    refreshAfterEdit();
    toast(`"${ev.title}" → ${koDate(day)}${ev.recurring ? ' (반복 일정은 이 날짜 것만)' : ''}`, false, {
      label: '되돌리기',
      fn: async () => {
        try {
          await call(cal.move, ev.id, calId, before);
          toast('되돌렸습니다.');
          refreshAfterEdit();
        } catch (e) {
          toast(e.message, true);
        }
      },
    });
  } catch (e) {
    toast(e.message, true);
  }
}

async function copyTo(ev, day) {
  if (!state.status?.connected) return toast('먼저 구글 캘린더를 연결해 주세요.', true);
  try {
    const made = await call(cal.copy, ev.id, ev.calendarId || 'primary', datesOn(ev, day));
    calHook('copied', { ev, day });
    refreshAfterEdit();
    toast(`"${ev.title}" 복사 → ${koDate(day)}`, false, {
      label: '되돌리기',
      fn: async () => {
        try {
          await call(cal.remove, made.id, 'primary');
          toast('복사본을 지웠습니다.');
          refreshAfterEdit();
        } catch (e) {
          toast(e.message, true);
        }
      },
    });
  } catch (e) {
    toast(e.message, true);
  }
}

// 끌어다 놓기: 일정을 다른 날짜 칸(월·기간 크게 보기)이나 날짜 제목(주·일 목록)에 놓음. Ctrl 을 누른 채 놓으면 복사
const dropDayOf = (t) => t?.closest?.('.cell[data-day], .sel-card[data-day],.rz-cell[data-day], .day-head[data-day], .ev[data-day], .empty[data-day]');
const DRAG_TYPE = 'application/x-calendar-widget-event'; // 이 위젯에서 시작한 끌기인지 확인용
let grabOffset = 0; // 여러 날 일정의 가운데를 잡았을 때, 잡은 날짜가 시작일에서 며칠 뒤인지
let renderPending = false; // 끄는 중에 다시 그리기가 오면 끝난 뒤로 미룸
function endEvDrag() {
  if (dragEv) calHook('dragend');
  dragEv = null;
  document.body.classList.remove('ev-dragging');
  document.querySelectorAll('.drop-on').forEach((n) => n.classList.remove('drop-on'));
  if (renderPending) { renderPending = false; render(); }
}
document.addEventListener('dragstart', (e) => {
  const n = e.target.closest?.('.evnode');
  const ev = n && evOf.get(n);
  if (!ev) return;
  dragEv = ev;
  drag = null; // 기간 고르기 끌기와 겹치지 않게
  const grabDay = n.dataset.grab || n.dataset.day || n.closest('[data-day]')?.dataset.day || ev.startDate;
  grabOffset = Math.max(0, dayDiff(ev.startDate, grabDay));
  e.dataTransfer.effectAllowed = 'copyMove';
  e.dataTransfer.setData('text/plain', ev.title);
  e.dataTransfer.setData(DRAG_TYPE, '1');
  // 끌기가 시작된 뒤에 표시 (dragstart 안에서 바로 바꾸면 끌기가 취소될 수 있음)
  setTimeout(() => { if (dragEv) document.body.classList.add('ev-dragging'); }, 0);
  calHook('dragstart', { ev });
});
// 원본 요소가 이미 지워졌어도 끝을 잡도록 캡처 단계에서 받음
window.addEventListener('dragend', endEvDrag, true);
document.addEventListener('dragover', (e) => {
  if (!dragEv) return;
  if (!e.dataTransfer.types.includes(DRAG_TYPE)) return endEvDrag(); // 다른 곳에서 끌어온 것
  const t = dropDayOf(e.target);
  document.querySelectorAll('.drop-on').forEach((n) => n !== t && n.classList.remove('drop-on'));
  if (!t) return;
  e.preventDefault();
  const copy = e.ctrlKey || !canEditEv(dragEv);
  e.dataTransfer.dropEffect = copy ? 'copy' : 'move';
  t.classList.add('drop-on');
  t.classList.toggle('drop-copy', copy);
});
document.addEventListener('drop', (e) => {
  if (!dragEv) return;
  const t = dropDayOf(e.target);
  if (!t || !e.dataTransfer.types.includes(DRAG_TYPE)) return endEvDrag();
  e.preventDefault();
  const ev = dragEv;
  // 잡은 날짜가 놓은 날짜에 오도록 시작일을 맞춤
  const day = addDays(t.dataset.day, -grabOffset);
  endEvDrag();
  if (e.ctrlKey || !canEditEv(ev)) copyTo(ev, day);
  else moveTo(ev, day);
});

// 오른쪽 클릭 메뉴
const menu = $('#ctxMenu');
function closeMenu() { menu.classList.add('hidden'); }
function showMenu(x, y, items) {
  menu.replaceChildren();
  for (const it of items) {
    if (it === '-') { menu.append(el('div', 'ctx-sep')); continue; }
    const b = el('button', 'ctx-item' + (it.danger ? ' danger' : ''), it.label);
    b.type = 'button';
    b.disabled = !!it.disabled;
    if (it.hint) b.title = it.hint;
    b.onclick = () => { closeMenu(); it.fn(); };
    menu.append(b);
  }
  menu.classList.remove('hidden');
  // 창 밖으로 나가지 않게
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
  menu.querySelector('button:not(:disabled)')?.focus();
}
document.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) closeMenu(); });
window.addEventListener('blur', closeMenu);
menu.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); }
  const list = [...menu.querySelectorAll('button:not(:disabled)')];
  const i = list.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
});

// 날짜 고르기 팝업 (메뉴의 "다른 날짜로…")
let pickFor = null;
function pickDate(ev, mode) {
  pickFor = { ev, mode };
  const inp = $('#pickDate');
  inp.value = ev.startDate;
  try { inp.showPicker(); } catch { inp.focus(); }
}
$('#pickDate').onchange = (e) => {
  const v = e.target.value;
  const p = pickFor;
  pickFor = null;
  if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
  if (p.mode === 'copy') copyTo(p.ev, v);
  else moveTo(p.ev, v);
};

function short(t) { return t.length > 14 ? t.slice(0, 13) + '…' : t; }

document.addEventListener('contextmenu', (e) => {
  if (dlg.open || $('#settingsDlg').open || document.body.classList.contains('editing')) return;
  const n = e.target.closest?.('.evnode');
  const ev = n && evOf.get(n);
  if (ev) {
    e.preventDefault();
    const ro = !canEditEv(ev);
    const roHint = '보기 전용 캘린더의 일정입니다';
    showMenu(e.clientX, e.clientY, [
      { label: ro ? '자세히 보기' : '수정…', fn: () => openEvent(ev) },
      { label: ev.completed ? '완료 해제' : '완료로 표시', disabled: ro, hint: ro ? roHint : '', fn: () => toggleCompleted(ev) },
      '-',
      { label: '다른 날짜로 옮기기…', disabled: ro, hint: ro ? roHint : '', fn: () => pickDate(ev, 'move') },
      { label: '다른 날짜로 복사…', fn: () => pickDate(ev, 'copy') },
      { label: '하루 뒤로 (+1일)', disabled: ro, fn: () => moveTo(ev, addDays(ev.startDate, 1)) },
      { label: '하루 앞으로 (-1일)', disabled: ro, fn: () => moveTo(ev, addDays(ev.startDate, -1)) },
      { label: '일주일 뒤로 (+7일)', disabled: ro, fn: () => moveTo(ev, addDays(ev.startDate, 7)) },
      '-',
      { label: '잘라내기 (날짜에서 붙여넣기)', disabled: ro, fn: () => { clip = { ev, mode: 'cut' }; toast(`"${short(ev.title)}" 잘라냄 · 옮길 날짜를 오른쪽 클릭 → 붙여넣기`); } },
      { label: '복사하기 (날짜에서 붙여넣기)', fn: () => { clip = { ev, mode: 'copy' }; toast(`"${short(ev.title)}" 복사함 · 넣을 날짜를 오른쪽 클릭 → 붙여넣기`); } },
      '-',
      { label: '삭제', danger: true, disabled: ro, fn: () => { openEvent(ev); $('#btnDelete').click(); } },
    ]);
    return;
  }
  const d = dropDayOf(e.target);
  if (d) {
    e.preventDefault();
    const day = d.dataset.day;
    const items = [{ label: `${koDate(day)}에 새 일정…`, fn: () => openEvent(null, day) }];
    if (clip) {
      items.push('-', {
        label: `${clip.mode === 'cut' ? '여기로 옮기기' : '여기에 붙여넣기'}: ${short(clip.ev.title)}`,
        fn: () => {
          const c = clip;
          if (c.mode === 'cut') { clip = null; moveTo(c.ev, day); } else copyTo(c.ev, day);
        },
      }, { label: '붙여넣기 취소', fn: () => { clip = null; } });
    }
    showMenu(e.clientX, e.clientY, items);
  }
});

// ---------- 상단 버튼 / 탭 ----------
$('#btnPin').onclick = () => setOnTop(!state.prefs.alwaysOnTop);
$('#btnMin').onclick = () => cal.minimize();
$('#btnClose').onclick = () => cal.close();
$('#btnRefresh').onclick = () => { load(); toast('새로고침'); };
document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => {
    state.view = b.dataset.view;
    state.rangeZoom = null;
    state.zoomWeek = null;
    render();
    if (state.search.open) closeSearch();
    load();
  };
});
function step(dir) {
  state.rangeZoom = null;
  if (state.view === 'day') return setSel(addDays(state.sel, dir));
  if (state.view === 'week') return setSel(addDays(state.sel, 7 * dir));
  state.zoomWeek = null;
  const d = parseYmd((state.monthAnchor || state.sel).slice(0, 8) + '01');
  d.setMonth(d.getMonth() + dir);
  const key = ymd(d).slice(0, 7);
  setSel(state.today.slice(0, 7) === key ? state.today : ymd(d));
}
$('#btnPrev').onclick = () => step(-1);
$('#btnNext').onclick = () => step(1);
$('#btnToday').onclick = () => {
  state.rangeZoom = null;
  if (state.search.open) closeSearch();
  setSel(state.today);
};

// ---------- 날짜로 바로 이동 (가운데 "2026년 12월" 글자를 누름) ----------
$('#rangeLabel').onclick = () => {
  const month = state.view === 'month';
  const inp = month ? $('#jumpMonth') : $('#jumpDate');
  inp.value = month ? (state.monthAnchor || state.sel).slice(0, 7) : state.sel;
  try {
    inp.showPicker();
  } catch {
    inp.focus();
  }
};
$('#jumpMonth').onchange = (e) => {
  const v = e.target.value; // YYYY-MM
  if (!/^\d{4}-\d{2}$/.test(v)) return;
  state.rangeZoom = null;
  state.zoomWeek = null;
  setSel(state.today.slice(0, 7) === v ? state.today : v + '-01');
};
$('#jumpDate').onchange = (e) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setSel(e.target.value);
};

// ---------- 일정 검색 ----------
let searchT;
function openSearch() {
  state.search.open = true;
  $('#searchBar').classList.remove('hidden');
  $('#btnSearch').classList.add('on');
  $('#searchText').focus();
  $('#searchText').select();
  calHook('search', { open: true });
}
function closeSearch() {
  clearTimeout(searchT);
  state.search = { open: false, text: '', results: null, seq: state.search.seq + 1, busy: false };
  $('#searchText').value = '';
  $('#searchBar').classList.add('hidden');
  $('#btnSearch').classList.remove('on');
  $('#searchState').textContent = '';
  render();
  calHook('search', { open: false });
}
async function runSearch() {
  const text = $('#searchText').value.trim();
  const my = ++state.search.seq; // 늦게 온 예전 검색 결과가 최신 결과를 덮지 않게
  if (!text) {
    state.search.results = null;
    state.search.text = '';
    $('#searchState').textContent = '';
    render();
    return;
  }
  if (!state.status?.connected) return toast('먼저 구글 캘린더를 연결해 주세요.', true);
  $('#searchState').textContent = '찾는 중…';
  try {
    const res = await call(cal.search, text);
    if (my !== state.search.seq) return;
    state.search.text = text;
    state.search.results = res;
    $('#searchState').textContent = `${res.length}개`;
    render();
    calHook('searched', { count: res.length });
  } catch (e) {
    if (my !== state.search.seq) return;
    // 실패하면 예전 검색어의 결과를 남기지 않음
    state.search.results = null;
    state.search.text = '';
    $('#searchState').textContent = '검색 실패';
    render();
    toast(e.message, true);
  }
}
$('#btnSearch').onclick = () => (state.search.open ? closeSearch() : openSearch());
$('#btnSearchClose').onclick = () => closeSearch();
$('#searchText').addEventListener('input', () => {
  clearTimeout(searchT);
  searchT = setTimeout(runSearch, 400);
});
$('#searchText').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchT); runSearch(); }
});

document.addEventListener('keydown', (e) => {
  if (typeof stickerKeydown === 'function' && stickerKeydown(e)) return;
  if (e.key === 'Escape' && !$('#decorPanel').classList.contains('hidden')) return $('#decorPanel').classList.add('hidden');
  if (dlg.open || $('#settingsDlg').open) return;
  if (e.key === 'f' && e.ctrlKey) { e.preventDefault(); return openSearch(); }
  if (e.defaultPrevented) return;
  if (e.key === 'Escape') {
    // 크게 보기 → 원래 달력으로
    if (state.search.open) return closeSearch();
    if (!agendaControls.classList.contains('hidden')) {
      closeAgendaControls();
      return agendaToggle.focus();
    }
    if (state.view !== 'month' || state.rangeZoom) return returnToMonth();
    // 선택한 날짜 카드 → 원래 칸 크기로 접기 (글 쓰는 중의 Esc 는 제외)
    const mgrid = $('#view .month .grid');
    if (mgrid && cardOn() && mgrid.querySelector('.sel-card:not(.closing)') && !e.target.matches('input, textarea, select, [contenteditable]')) {
      cardFoldedDay = state.sel;
      return updateSel(mgrid);
    }
    if (state.zoomWeek) { state.zoomWeek = null; return render(); }
  }
  if (e.target.matches('input, textarea, select, [contenteditable]')) return;
  if (state.view === 'month' && !state.rangeZoom && !state.search.open && !e.altKey && !e.ctrlKey && !e.metaKey) {
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const grid = $('#view .month .grid');
    if (grid && offset) {
      e.preventDefault();
      const month = grid.dataset.month;
      const inMonth = grid.querySelectorAll('.cell:not(.other)');
      const date = state.sel.startsWith(month) ? addDays(state.sel, offset)
        : (state.sel < month ? inMonth[0] : inMonth[inMonth.length - 1]).dataset.day;
      if (date.startsWith(month)) {
        const cell = grid.querySelector(`.cell[data-day="${date}"]`);
        if (cell) selectMonthCell(cell);
      }
      return;
    }
  }
  if (e.target.closest?.('.cell, .ev, .rz-ev')) return;
  if (state.view !== 'month' && e.key === 'ArrowLeft') step(-1);
  else if (state.view !== 'month' && e.key === 'ArrowRight') step(1);
  else if (e.key === 'F5') load();
});

// ---------- 글자·화면 크기 (창이 크면 함께 키움) ----------
// 기준: 460×600 창에서 100%. "자동"은 창 크기를 보고 100%~180% 사이로 맞춤
function wantedScale() {
  const v = state.prefs?.uiScale ?? 'auto';
  const n = Number(v);
  if (v !== 'auto' && Number.isFinite(n)) return n;
  // 확대 배율과 상관없는 실제 창 크기 (innerWidth 는 배율에 따라 바뀌어 두 배율 사이를 오갈 수 있음)
  const w = window.outerWidth;
  const h = window.outerHeight;
  const f = Math.min(w / 760, h / 700); // 1581×954 창 → 약 135%
  return Math.max(1, Math.min(1.8, Math.round(f * 20) / 20));
}
function applyScale() {
  const f = wantedScale();
  if (Math.abs(f - cal.getZoom()) < 0.001) return false;
  cal.setZoom(f);
  return true;
}
$('#optUiScale').onchange = async (e) => {
  const v = e.target.value;
  try {
    state.prefs.uiScale = await call(cal.setUiScale, v);
  } catch (err) {
    toast(err.message, true);
  }
  applyScale();
};
// Ctrl + 마우스 휠로 크기 조절 (설정에 저장)
let wheelSaveT;
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  const cur = cal.getZoom();
  const next = Math.max(0.8, Math.min(2.5, Math.round((cur + (e.deltaY < 0 ? 0.05 : -0.05)) * 20) / 20));
  if (next === cur) return;
  state.prefs.uiScale = next;
  cal.setZoom(next);
  $('#optUiScale').value = [...$('#optUiScale').options].some((o) => Number(o.value) === next) ? String(next) : '';
  clearTimeout(wheelSaveT);
  wheelSaveT = setTimeout(() => call(cal.setUiScale, next).catch(() => {}), 400);
  toast(`화면 크기 ${Math.round(next * 100)}%`);
}, { passive: false });

let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (applyScale()) return; // 크기가 바뀌면 resize 가 한 번 더 와서 그때 다시 그림
    selFx = null; // 창 크기가 바뀌면 선택 테두리는 움직이지 않고 바로 새 자리에
    if (state.view === 'month') render();
    renderDecor();
  }, 120);
});

// 자동 새로고침: 5분마다, 그리고 창을 다시 눌렀을 때(1분 이상 지났으면)
setInterval(load, 5 * 60 * 1000);
window.addEventListener('online', () => load()); // 인터넷이 연결되는 순간 다시 불러옴
// 날짜가 바뀌면 "오늘" 표시 갱신 (1분마다 + 창을 눌렀을 때 + 절전에서 깨어났을 때)
function checkDayChange() {
  const t = todayYmd();
  if (t === state.today) return false;
  if (state.sel === state.today) state.sel = t;
  state.today = t;
  load();
  return true;
}
cal.onFocus(() => { if (!checkDayChange() && Date.now() - state.lastLoad > 60 * 1000) load(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDayChange(); });
setInterval(() => { checkDayChange(); updateSync(); }, 60 * 1000);

// 시작: 모든 스크립트(decor-ui.js 포함)를 읽은 뒤에 실행
window.addEventListener('DOMContentLoaded', async function init() {
  state.prefs = await call(cal.prefs).catch(() => ({ alwaysOnTop: false, opacity: 1, bgOpacity: 0.92, autostart: false, showHolidays: true }));
  if (state.prefs.demo) $('#modeTag').classList.remove('hidden');
  cal.onPrefs((p) => { state.prefs = p; refreshSettings(); });
  applyScale();
  state.decor = await call(cal.decorGet).catch(() => ({ background: null, stickers: [] }));
  renderDecor();
  refreshSettings();
  await load();
  refreshSettings();
});

// ---------- 크기 조절 손잡이 ----------
(function grip() {
  const g = $('#grip');
  g.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    g.setPointerCapture(e.pointerId);
    const start = { x: e.screenX, y: e.screenY, w: window.outerWidth, h: window.outerHeight };
    let pending = null;
    let busy = false;
    const flush = async () => {
      if (busy || !pending) return;
      busy = true;
      const p = pending;
      pending = null;
      await cal.resizeTo(p.w, p.h);
      busy = false;
      flush();
    };
    const move = (ev) => {
      pending = { w: start.w + ev.screenX - start.x, h: start.h + ev.screenY - start.y };
      flush();
    };
    const up = () => {
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', up);
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
  });
})();

// 꾸미기(투명도·배경 이미지·스티커)는 decor-ui.js
