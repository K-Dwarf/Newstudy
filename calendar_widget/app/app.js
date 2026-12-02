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
function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 5000 : 2200);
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
function colorOf(ev) {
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
  const first = sel.slice(0, 8) + '01';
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
  const after = JSON.stringify(rangeFor(state.view, state.sel));
  updateQuickDate();
  if (before !== after) load();
  else render();
}

// ---------- 그리기 ----------
function render() {
  renderView();
  // 날짜에 붙인 스티커는 달력을 다시 그릴 때마다 위치를 다시 계산 (decor-ui.js)
  if (typeof renderStickers === 'function') renderStickers();
  updateSync();
}

function renderView() {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const view = $('#view');
  // 같은 화면을 다시 그릴 때(자동 새로고침 등)는 읽던 스크롤 위치를 그대로 둠
  const key = [state.view, state.sel, state.zoomWeek, JSON.stringify(state.rangeZoom), state.search.open && state.search.results ? 's:' + state.search.text : ''].join('|');
  const keep = key === state.renderKey;
  const scrolls = keep ? [...view.querySelectorAll('.list, .daypanel, .rz-grid, .rz-cell')].map((n) => n.scrollTop) : [];
  state.renderKey = key;
  state.keepScroll = keep;
  view.replaceChildren();
  $('#rangeLabel').textContent = labelFor();
  updateQuickDate();

  if (state.status && !state.status.connected) {
    view.append(connectBanner());
    return;
  }
  if (state.search.open && state.search.results) renderSearch(view);
  else if (state.view === 'month') renderMonth(view);
  else if (state.view === 'week') renderWeek(view);
  else renderDay(view);
  if (keep) [...view.querySelectorAll('.list, .daypanel, .rz-grid, .rz-cell')].forEach((n, i) => { if (scrolls[i] != null) n.scrollTop = scrolls[i]; });
}

function labelFor() {
  const d = parseYmd(state.sel);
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
  const c = el('div', 'chip' + (ev.allDay ? '' : ' timed'), lead + ev.title);
  c.style.setProperty('--c', colorOf(ev));
  if (ev.allDay) {
    c.style.background = colorOf(ev);
    c.style.setProperty('--chip-fg', textOn(colorOf(ev)));
  }
  c.title = `${ev.title}\n${rangeText(ev)}`;
  c.onclick = (e) => { e.stopPropagation(); openEvent(ev); };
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
  const month = state.sel.slice(0, 7);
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
      cell.onclick = () => { if (!suppressClick) setSel(day); };
      cell.ondblclick = () => openEvent(null, day);
      cell.title = '두 번 클릭: 일정 추가 · 여러 날을 끌면: 그 기간 크게 보기 (키보드: Enter 선택, Shift+Enter 추가)';
      cell.tabIndex = 0;
      cell.onkeydown = (e) => {
        if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); openEvent(null, day); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(day); }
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
  grid.append(bars);
  const panel = el('div', 'daypanel');
  wrap.append(dow, grid, panel);
  view.append(wrap);
  // 아래 목록을 먼저 채워야 달력 높이가 정해짐 (막대 위치를 그 뒤에 계산)
  dayList(panel, state.sel);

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
        (!ev.allDay && !contL ? ev.startTime + ' ' : '') + ev.title);
      b.style.left = sr.left - gridRect.left + 3 + 'px';
      b.style.width = er.right - sr.left - 6 + 'px';
      b.style.top = gr.top - gridRect.top + 'px';
      b.style.background = colorOf(ev);
      b.style.color = textOn(colorOf(ev));
      b.title = `${ev.title}\n${rangeText(ev)}`;
      b.onclick = (e) => { e.stopPropagation(); openEvent(ev); };
      bars.append(b);
    }
  }
}

// 끌어서 고른 기간을 큰 칸으로 보기: 그날 일정을 모두 보여 줌
function renderRangeZoom(view) {
  const { from, to } = state.rangeZoom;
  const n = dayDiff(from, to) + 1;
  const wrap = el('div', 'rzoom');
  const head = el('div', 'rz-top');
  head.append(el('b', null, `${koDate(from)} ~ ${koDate(to)} (${n}일)`));
  const close = el('button', 'small', '✕ 달력으로');
  close.type = 'button';
  close.title = '월 달력으로 돌아가기 (Esc)';
  close.onclick = () => { state.rangeZoom = null; render(); };
  head.append(close);
  const grid = el('div', 'rz-grid');
  grid.style.gridTemplateColumns = `repeat(${Math.min(7, n)}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${Math.ceil(n / 7)}, minmax(140px, 1fr))`;
  for (let i = 0; i < n; i++) {
    const day = addDays(from, i);
    const w = dowOf(day);
    const cell = el('div', 'rz-cell' + (day === state.today ? ' today' : '') + (day === state.sel ? ' sel' : ''));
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
      row.style.setProperty('--c', colorOf(ev));
      row.append(el('div', 'time', timeText(ev, day)));
      row.append(el('div', 'title', ev.title));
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
    cell.ondblclick = () => openEvent(null, day);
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
    row.append(el('div', 'time', timeText(ev, ev.startDate)));
    const body = el('div', 'title');
    body.append(el('div', null, ev.title));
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
  if (!list.length) container.append(el('div', 'empty', '일정 없음'));
  const now = Date.now();
  for (const ev of list) {
    const row = el('div', 'ev' + (ev.endMs < now ? ' past' : ''));
    row.style.setProperty('--c', colorOf(ev));
    row.append(el('div', 'time', timeText(ev, day)));
    const body = el('div', 'title');
    body.append(el('div', null, ev.title));
    if (ev.description && state.view !== 'month') body.append(el('div', 'desc', ev.description));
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

function renderWeek(view) {
  const list = el('div', 'list');
  const r = rangeFor('week', state.sel);
  for (let i = 0; i < 7; i++) dayList(list, addDays(r.start, i));
  view.append(list);
  // 이번 주를 처음 열 때만 오늘로 스크롤 (자동 새로고침 때는 읽던 위치 유지)
  const t = list.querySelector('.day-head.today');
  if (t && !state.keepScroll) list.scrollTop = t.offsetTop - list.offsetTop - 6;
}

function renderDay(view) {
  const list = el('div', 'list');
  dayList(list, state.sel);
  view.append(list);
}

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
  setTimeEnabled();
  setReadOnly(ro);
  $('#btnSave').classList.toggle('hidden', ro);
  if (ro) $('#btnDelete').classList.add('hidden');
  dlg.showModal();
  (ro ? $('#btnCancel') : form.title).focus();
}

form.allDay.onchange = setTimeEnabled;
form.startDate.onchange = () => {
  if (form.endDate.value < form.startDate.value) form.endDate.value = form.startDate.value;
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
    reminder: form.reminder.value,
  };
  const btn = $('#btnSave');
  btn.disabled = true;
  try {
    if (editing) await call(cal.update, editing.id, data, editing.calendarId || 'primary');
    else await call(cal.create, data);
    dlg.close();
    toast(editing ? '수정했습니다.' : '추가했습니다.');
    if (data.startDate !== state.sel && !editing) state.sel = data.startDate;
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

// ---------- 상단 버튼 / 탭 ----------
$('#btnPin').onclick = () => setOnTop(!state.prefs.alwaysOnTop);
$('#btnMin').onclick = () => cal.minimize();
$('#btnClose').onclick = () => cal.close();
$('#btnRefresh').onclick = () => { load(); toast('새로고침'); };
document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => {
    state.view = b.dataset.view;
    state.rangeZoom = null;
    if (state.search.open) closeSearch();
    load();
  };
});
function step(dir) {
  state.rangeZoom = null;
  if (state.view === 'day') return setSel(addDays(state.sel, dir));
  if (state.view === 'week') return setSel(addDays(state.sel, 7 * dir));
  state.zoomWeek = null;
  const d = parseYmd(state.sel.slice(0, 8) + '01');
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
  inp.value = month ? state.sel.slice(0, 7) : state.sel;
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
}
function closeSearch() {
  clearTimeout(searchT);
  state.search = { open: false, text: '', results: null, seq: state.search.seq + 1, busy: false };
  $('#searchText').value = '';
  $('#searchBar').classList.add('hidden');
  $('#btnSearch').classList.remove('on');
  $('#searchState').textContent = '';
  render();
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
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'Escape') {
    // 크게 보기 → 원래 달력으로
    if (state.search.open) return closeSearch();
    if (state.rangeZoom) { state.rangeZoom = null; return render(); }
    if (state.zoomWeek) { state.zoomWeek = null; return render(); }
  }
  if (e.target.closest?.('.cell, .ev, .rz-ev')) return; // 날짜 칸·일정에 포커스가 있을 땐 방향키로 달이 넘어가지 않게
  if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 'F5') load();
});

let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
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
