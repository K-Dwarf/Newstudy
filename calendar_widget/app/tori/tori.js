// 토리 - 캘린더 위젯 안에 사는 도토리 요정
// app.js 다음에 읽힘. app.js 의 state·call·toast·showMenu·render 등을 그대로 씀.
// 캘린더에서 일어난 일은 app.js 의 calHook() 가 'calwidget' 이벤트로 알려 줌.
(function () {
  'use strict';
  const C = window.cal;
  const FRAMES = 'walk_a walk_b walk_c walk_d walk_e walk_f walk_g walk_h idle blink sit crouch'.split(' ')
    .concat(...['dance:abcdefgh', 'shy:abcd', 'kiss:abcd', 'yawn:abcd', 'wave:abcd', 'dangle:abc', 'leap:abc', 'kick:ab',
      'look:abcd', 'joy:abcd', 'special:abcd', 'stand:ab', 'sleep:ab']
      .map((g) => { const [n, cs] = g.split(':'); return [...cs].map((c) => n + '_' + c); }));
  // 여러 장짜리 동작: [그림, 초] 순서. loop 가 아니면 마지막 그림에서 멈춤
  const seq = (name, str, loop) => {
    const list = str.split(' ').map((v) => { const [c, d] = v.split(':'); return [c.length > 1 ? c : name + '_' + c, +d]; });
    return { list, loop, total: list.reduce((a, b) => a + b[1], 0) };
  };
  const ANIM = {
    dance: seq('dance', 'a:.3 b:.26 c:.4 d:.22 e:.5 f:.26 g:.4 h:.22', true),
    shy: seq('shy', 'a:.18 b:.32 c:.16 d:.32 a:.16 b:.32 c:.16 d:.32 a:.2'),
    kiss: seq('kiss', 'a:.36 b:.12 c:.8 b:.12 d:.3'),
    stretch: seq('yawn', 'a:.35 b:.25 c:.85 b:.2 d:.35'),
    look: seq('look', 'a:1.1 b:1.2 a:.5 c:1.2', true),
    happy: seq('joy', 'a:.16 b:.22 a:.12 c:.3 a:.12 b:.22 d:.3'),
    special: seq('special', 'a:.7 b:.6 c:.9 d:1.2'),
    stand: seq('stand', 'a:.9 idle:.3 b:.9'),
    talk: seq('wave', 'a:.16 b:.16 c:.16 b:.16 c:.16 b:.16 c:.16 d:.2 idle:.2'),
    dangle: seq('dangle', 'a:.14 b:.1 c:.14 b:.1', true),
    kick: seq('kick', 'a:.24 sit:.16 b:.24 sit:.16 a:.24 sit:.16 b:.24 sit:.16'),
  };
  function frameAt(a, sec) {
    if (a.loop) sec %= a.total;
    for (const [n, d] of a.list) { if (sec < d) return n; sec -= d; }
    return a.list[a.list.length - 1][0];
  }
  const leapFrame = (k) => k < 0.25 ? 'leap_a' : k < 0.72 ? 'leap_b' : 'leap_c';
  const SIZES = { s: [84, 63, 34], m: [104, 78, 40], l: [132, 99, 48] }; // 그림 너비, 높이, 길 높이
  const MW = 100, MH = 75; // 투명 부분 판정용 마스크 해상도
  const GRAV = 1500;
  const SEASON_KO = { spring: '봄', summer: '여름', autumn: '가을', winter: '겨울' };

  const layer = document.getElementById('toriLayer');
  const body = document.getElementById('toriBody');
  const img = document.getElementById('toriImg');
  const badge = document.getElementById('toriBadge');
  const bubble = document.getElementById('toriBubble');
  const bubbleText = document.getElementById('toriBubbleText');
  const timerEl = document.getElementById('toriTimer');
  const lane = document.getElementById('toriLane');
  const acornEl = document.getElementById('toriAcorns');

  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  // ---------- 상태 ----------
  let enabled = false, reactOn = true, shareOn = false;
  let info = { pats: 0, acorns: 0, size: 'm', level: { level: 1 }, appearance: { season: 'winter', outfit: 'winter', choice: 'auto' } };
  let TW = 104, TH = 78, LANE = 40;
  let x = 40, y = 0, vx = 0, vy = 0;
  let st = 'idle', stT = 0, stDur = 3, dir = 1, flip = false, frame = 'idle';
  let walkT = 0, fxT = 0, lift = 0, scaleY = 1, tilt = 0, nextBlink = 3, nextKick = 4, nextStand = 5, turnSeconds = 2, hopAt = Infinity, movingJump = false;
  let previousAction = null, landMsg = null, lastAct = Date.now(), lastMumble = 0;
  let focus = null; // { phase: 'focus'|'break', end, breakMin }
  let chatOpen = false, thinking = false;
  let watching = false; // 일정을 끄는 중 / 검색 중
  let lastHour = new Date().getHours();
  let raf = 0, prev = 0, nextFlake = 5;
  let sz = 1; // 그림 배율 (막대 위에서는 작게)
  let ride = null; // 막대 타기 중: { ev, key, phase, t, dur, from, to, sit, said }
  const RIDE_SZ = 0.52;
  // 토리의 방 (room.js): 바닥 앞뒤 깊이, 가구 위 자리, 목표까지 걷기
  const R = window.ToriRoom;
  const ROOM_K = 0.8, PERCH_K = 0.74; // 방 안에서의 그림 배율 (가구에 맞춤)
  let roomWant = true, roomH = 0;      // 방 높이 (0 = 방 없음, 얇은 길)
  let depth = 0.6, tDepth = 0.6;       // 0 뒤(벽 쪽) ~ 1 앞
  let ks = 1;                          // 깊이·가구에 따른 배율 (sz 와 곱함)
  let perch = null;                    // 'chair' | 'cushion'
  let hop = null, go = null;
  let skyAt = 0, flying = 0, fellFrom = 0;
  const K = () => sz * ks;
  const dscale = () => R.on ? ROOM_K * (0.88 + 0.16 * clamp(depth, 0, 1)) : 1;
  const shadowEl = document.getElementById('toriShadow');
  const roomBtn = document.getElementById('toriRoomBtn');

  // ---------- 그림 ----------
  let alpha = {}, topOf = {}, pics = [], outfitPath = '', requested = '';
  function loadFrames(outfit) {
    if (requested === outfit) return Promise.resolve();
    requested = outfit;
    const prefix = 'tori/sprites/' + outfit + '/';
    const masks = {}, tops = {}, loaded = [];
    return Promise.all(FRAMES.map((n) => new Promise((res, rej) => {
      const im = new Image(); loaded.push(im);
      im.onload = () => {
        const c = document.createElement('canvas'); c.width = MW; c.height = MH;
        const g = c.getContext('2d'); g.drawImage(im, 0, 0, MW, MH);
        const d = g.getImageData(0, 0, MW, MH).data, a = new Uint8Array(MW * MH);
        let top = MH;
        for (let i = 0; i < MW * MH; i++) { a[i] = d[i * 4 + 3]; if (a[i] > 30 && ((i / MW) | 0) < top) top = (i / MW) | 0; }
        masks[n] = a; tops[n] = top / MH; res();
      };
      im.onerror = rej;
      im.src = prefix + n + '.png';
    }))).then(() => {
      if (requested !== outfit) return;
      alpha = masks; topOf = tops; pics = loaded; outfitPath = prefix; // pics: 그림을 바꿀 때 다시 읽느라 깜빡이지 않게 붙잡아 둠
      img.src = prefix + frame + '.png';
    }).catch(() => { if (requested === outfit && outfit !== 'winter') { requested = ''; return loadFrames('winter'); } });
  }
  function setFrame(n) { if (n !== frame) { frame = n; if (outfitPath) img.src = outfitPath + n + '.png'; } }
  function setState(s, dur) {
    if (s !== 'ride' && ride) { ride = null; sz = 1; }
    if (s !== 'hop' && hop) { if (hop.name == null) perch = null; hop = null; }
    if (s !== 'go' && go) go = null;
    if (s === 'sit') nextKick = rand(2.5, 6);
    if (s === 'idle' && nextStand <= 0) nextStand = rand(2, 6);
    st = s; stT = 0; stDur = dur || 3;
  }

  function applySize() {
    [TW, TH, LANE] = SIZES[info.size] || SIZES.m;
    document.documentElement.style.setProperty('--tori-w', TW + 'px');
    document.documentElement.style.setProperty('--tori-h', TH + 'px');
    applyLane();
  }
  // 방을 펼칠지(설정·창 크기) 정하고 높이를 맞춤. 높이가 바뀌면 true (달력을 다시 그려야 함)
  function applyLane() {
    const h = enabled && roomWant ? R.heightFor(W(), H()) : 0;
    const changed = h !== roomH;
    roomH = h;
    document.documentElement.style.setProperty('--tori-lane', (roomH || LANE) + 'px');
    lane.classList.toggle('room', !!roomH);
    R.el.classList.toggle('hidden', !roomH);
    R.layout(W(), H(), roomH);
    roomBtn.textContent = roomH ? '⌄' : '🏠';
    roomBtn.title = roomH ? '토리의 방 접기' : '토리의 방 펼치기';
    roomBtn.classList.toggle('hidden', roomWant && !roomH); // 창이 작아서 접힌 때는 버튼 없음
    if (!roomH) { perch = null; hop = null; go = null; R.setLaptop(false); }
    if (changed && enabled && focus && focus.phase === 'focus' && !ride && !['held', 'fall'].includes(st)) {
      if (roomH) setTimeout(() => { if (focus && R.on && perch !== 'chair') goDesk(); }, 0); else setState('focus', 9999);
    }
    placeAcornTag();
    return changed;
  }
  function placeAcornTag() {
    if (!roomH) { acornEl.style.left = acornEl.style.top = ''; return; }
    acornEl.style.left = '6px'; acornEl.style.top = (roomH - 21) + 'px'; // 방 왼쪽 아래 바닥 구석
  }
  const laneH = () => roomH || LANE;
  function applyAppearance() {
    document.body.dataset.toriSeason = info.appearance.outfit;
    R.setSeason(info.appearance.season || info.appearance.outfit);
    return loadFrames(info.appearance.outfit);
  }
  function updateAcorns() {
    const lv = info.level?.level || 1;
    acornEl.textContent = roomH ? `🌰 ${info.acorns} · Lv.${lv}` : `🌰 ${info.acorns} · 친밀도 Lv.${lv}`;
    acornEl.title = '일정을 완료할 때마다 도토리를 하나씩 모아요. 쓰다듬기·대화·함께한 날로 친밀도가 올라요.';
    document.getElementById('toriJar').title = `도토리 ${info.acorns}개 · 친밀도 Lv.${lv}\n일정을 완료하면 병에 도토리가 하나씩 모여요.`;
    if (!flying) R.setAcorns(info.acorns);
    placeAcornTag();
  }
  async function refreshInfo() {
    const before = info.level?.level || 1;
    info = await call(C.toriInfo).catch(() => info);
    updateAcorns();
    return (info.level?.level || 1) > before;
  }
  async function saveInfo(patch) {
    const before = info.level?.level || 1;
    info = await call(C.toriUpdate, patch).catch(() => info);
    updateAcorns();
    if ((info.level?.level || 1) > before) setTimeout(() => say(`친밀도가 올랐어요! 이제 Lv.${info.level.level}이에요.`, 5000, { noTalk: true }), 900);
  }

  // ---------- 위치 ----------
  const W = () => window.innerWidth, H = () => window.innerHeight;
  const floorY = () => R.on ? R.footY(depth) - TH : H() - TH - 3;
  const frontY = () => R.on ? R.footY(1) - TH : floorY();
  const perchY = () => R.spot(perch).y - TH;
  const minX = () => -TW * 0.12;
  const maxX = () => W() - TW * 0.88 - 16; // 오른쪽 아래 크기 조절 손잡이는 비워 둠

  // ---------- 말풍선 ----------
  let bubbleTimer = null, pinnedReply = false;
  function say(text, ms, opt = {}) {
    if (!enabled || chatOpen || (pinnedReply && !opt.force)) return;
    bubbleText.textContent = text;
    bubble.classList.remove('show'); void bubble.offsetWidth; bubble.classList.add('show');
    bubbleText.scrollTop = 0;
    pinnedReply = !!opt.reply;
    clearTimeout(bubbleTimer);
    ms = ms || Math.min(20000, Math.max(3000, text.length * 110));
    if (!pinnedReply) bubbleTimer = setTimeout(hideBubble, ms);
    if (!opt.noTalk && ['idle', 'walk', 'sit', 'talk'].includes(st)) setState('talk', Math.min(ms / 1000, 3.5));
    placeBubble();
  }
  function hideBubble() { clearTimeout(bubbleTimer); pinnedReply = false; bubble.classList.remove('show'); }
  // 머리 꼭대기 y (그림 배율·점프 높이 반영)
  const headTop = () => y + TH - lift - TH * (1 - (topOf[frame] ?? 0.2)) * K();
  function placeBubble() {
    const headY = headTop();
    const cx = x + TW / 2;
    if (bubble.classList.contains('show')) {
      const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
      const left = clamp(cx - bw / 2, 6, W() - bw - 6);
      bubble.style.left = left + 'px';
      bubble.style.top = Math.max(4, headY - bh - 10) + 'px';
      bubble.style.setProperty('--tail', clamp(cx - left, 14, bw - 14) + 'px');
    }
    if (!timerEl.classList.contains('hidden')) {
      timerEl.style.left = clamp(cx - timerEl.offsetWidth / 2, 4, W() - timerEl.offsetWidth - 4) + 'px';
      timerEl.style.top = Math.max(4, headY - timerEl.offsetHeight - 4) + 'px';
    }
  }
  function fx(ch, cls) {
    const e = document.createElement('div');
    e.className = 'tori-fx' + (cls ? ' ' + cls : '');
    e.textContent = ch;
    e.style.left = (x + TW / 2 + rand(-TW * 0.22, TW * 0.12)) + 'px';
    e.style.top = (headTop() - 8 + rand(-5, 8)) + 'px';
    layer.appendChild(e);
    setTimeout(() => e.remove(), 2600);
  }

  // ---------- 오늘(부터 1주일) 일정 따로 들고 있기 ----------
  // 달력이 다른 달을 보고 있어도 오늘 일정을 알 수 있게 (app.js 의 state.events 는 보이는 기간만)
  const week = { items: [], at: 0, ok: false, loading: false, day: '' };
  async function loadWeek(force) {
    if (!enabled || week.loading || !state.status?.connected) return;
    if (!force && Date.now() - week.at < 60 * 1000 && week.day === todayYmd()) return;
    week.loading = true;
    try {
      const t = todayYmd();
      const res = await call(C.list, parseYmd(t).toISOString(), parseYmd(addDays(t, 7)).toISOString());
      week.items = (Array.isArray(res) ? res : res.items || []).slice().sort((a, b) => a.startMs - b.startMs);
      week.ok = true; week.day = t; week.at = Date.now();
    } catch { week.ok = false; } finally { week.loading = false; }
  }
  function todayEvents() {
    const t = todayYmd();
    if (!week.ok || week.day !== t) return null;
    const a = parseYmd(t).getTime(), b = parseYmd(addDays(t, 1)).getTime();
    return week.items.filter((e) => e.startMs < b && e.endMs > a);
  }
  const editable = (e) => typeof canEditEv !== 'function' || canEditEv(e);
  function nextTimed() { // 아직 시작 안 한 오늘 시간 일정 중 가장 가까운 것
    const now = Date.now();
    return (todayEvents() || []).filter((e) => !e.allDay && !e.completed && e.startMs > now).sort((a, b) => a.startMs - b.startMs)[0] || null;
  }
  function ongoing() {
    const now = Date.now();
    return (todayEvents() || []).find((e) => !e.allDay && !e.completed && e.startMs <= now && e.endMs > now) || null;
  }
  function overdue() {
    const now = Date.now();
    return (todayEvents() || []).filter((e) => !e.allDay && !e.completed && e.endMs <= now && editable(e));
  }
  const FIXED_DAYS = { '01-01': '새해 첫날', '05-05': '어린이날', '12-25': '크리스마스' };
  function todayHoliday() {
    const t = todayYmd();
    const h = (state.holidays?.[t] || []).find((v) => v.isPublic) || (state.holidays?.[t] || [])[0];
    return h?.name || FIXED_DAYS[t.slice(5)] || '';
  }
  function briefing() {
    const list = todayEvents();
    if (!state.status?.connected) return '구글 캘린더를 연결하면 오늘 일정을 알려 드릴게요.';
    if (!list) return '오늘 일정을 아직 못 불러왔어요. 잠시 뒤에 다시 물어봐 주세요.';
    const hol = todayHoliday();
    const head = hol ? `오늘은 ${hol}이에요! ` : '';
    if (!list.length) return head + '오늘은 일정이 없어요. 여유로운 하루 보내요.';
    const left = list.filter((e) => !e.completed);
    if (!left.length) return head + `오늘 일정 ${list.length}개를 모두 끝냈어요. 최고예요!`;
    const nx = nextTimed();
    const on = ongoing();
    let s = head + `오늘 일정 ${list.length}개 중 ${left.length}개 남았어요.`;
    if (on) s += `\n지금은 "${on.title}" 시간이에요 (~${on.endTime}).`;
    if (nx) s += `\n다음은 ${nx.startTime} "${nx.title}"예요.`;
    else if (!on) s += '\n남은 건 종일 일정뿐이에요.';
    return s;
  }
  // 클로드에게 보낼 일정 (설정에서 허락했을 때만): 제목과 시각만
  function scheduleText() {
    if (!shareOn || !week.ok) return '';
    const DOWK = ['일', '월', '화', '수', '목', '금', '토'];
    return week.items.slice(0, 40).map((e) => {
      const d = parseYmd(e.startDate);
      const when = `${d.getMonth() + 1}/${d.getDate()}(${DOWK[d.getDay()]}) ${e.allDay ? '종일' : e.startTime + '~' + e.endTime}`;
      return `- ${when} ${e.title}${e.completed ? ' (완료)' : ''}`;
    }).join('\n') || '(이번 주 일정 없음)';
  }

  // ---------- 행동 ----------
  const SPECIAL = {
    spring: '킁킁, 벚꽃에서 달콤한 향이 나요!', summer: '딸기 아이스크림 한 입! 앗, 차가워요.',
    autumn: '팔랑팔랑, 빨간 단풍잎 잡았어요!', winter: '눈을 꼭꼭 뭉쳤어요. 눈사람 만들까요?',
  };
  const MUMBLE = {
    spring: ['머리핀에 벚꽃이 피었어요.', '꽃잎이 팔랑팔랑해요.'],
    summer: ['밀짚모자 아래는 시원해요.', '시원한 바람이 기다려져요.'],
    autumn: ['바스락, 낙엽 밟는 소리예요.', '동글동글한 도토리를 주웠어요.'],
    winter: ['손 시려워요. 호호 불어 볼까요?', '눈송이 하나가 사뿐 내려왔어요.'],
  };
  const LINES = ['달력 위가 제일 좋아요.', '오늘도 같이 힘내요!', '물 한 잔 마셨어요?', '어깨 한 번 쭉 펴 볼까요?', '토리는 선생님 팬이에요!'];
  const CLICK_LINES = ['네, 부르셨어요?', '헤헤, 안녕하세요!', '토리 여기 있어요!', '두 번 누르면 이야기할 수 있어요.'];

  function walk(direction, seconds, hop) {
    if (perch && R.on) return hopDown(() => walk(direction, seconds, hop));
    dir = direction; hopAt = hop ? rand(0.8, 1.6) : Infinity; turnSeconds = seconds; walkT = 0;
    if (R.on) tDepth = rand(0.1, 1);
    if (flip !== (dir < 0)) setState('turn', 0.22); else setState('walk', seconds);
  }
  const speed = () => TW * 0.62 * (R.on && !ride ? ks : 1); // 그림 크기에 맞춘 걷는 속도 (px/초)
  // ---------- 방 안에서 ----------
  function goTo(cx, d, then) {
    if (ride) { ride = null; sz = 1; ks = dscale(); y = floorY(); } // 막대 위였으면 바로 내려와서
    if (perch) return hopDown(() => goTo(cx, d, then)); // 가구 위면 먼저 내려옴
    go = { x: cx, depth: d, then }; setState('go', 9999);
  }
  function hopOnto(name, then) {
    const p = R.spot(name);
    hop = { from: { x, y }, to: { x: p.x - TW / 2, y: p.y - TH }, t: 0, dur: 0.5, k0: ks, k1: PERCH_K, name, then };
    setState('hop', 9999);
  }
  function hopDown(then) {
    const d = 0.12, was = perch;
    perch = null; depth = tDepth = d;
    const nx = was === 'cushion' ? x - TW * 0.3 : x + TW * 0.25;
    hop = { from: { x, y }, to: { x: clamp(nx, minX(), maxX()), y: R.footY(d) - TH }, t: 0, dur: 0.42, k0: ks, k1: dscale(), name: null, then };
    setState('hop', 9999);
  }
  const night = () => R.on && R.darkness() > 0.75;
  const WINDOW_LINES = {
    spring: ['밖에 벚꽃잎이 날려요.', '봄바람이 살랑살랑해요.'], summer: ['나뭇잎이 반짝반짝해요.', '밤에는 반딧불이 와요!'],
    autumn: ['낙엽이 빙글빙글 떨어져요.', '단풍이 예쁘게 들었어요.'], winter: ['밖에 눈이 와요!', '창문에 입김 호~'],
  };
  function playRoom(action) {
    if (!R.on) return play(action === 'nap' ? 'sleep' : action === 'cushion' ? 'sit' : 'walk');
    if (action === 'cushion' || action === 'nap') {
      const c = R.spot('cushion');
      goTo(c.x, 0.05, () => hopOnto('cushion', () => {
        if (action === 'nap') setState('sleep', rand(40, 90)); else setState('sit', rand(8, 16));
      }));
    } else if (action === 'window') {
      goTo(R.spot('window').x, 0, () => {
        flip = false; setState('look', 4);
        if (Math.random() < 0.3) say(night() ? '밤하늘에 별이 떴어요.' : pick(WINDOW_LINES[R.season] || WINDOW_LINES.winter), 3000, { noTalk: true });
      });
    } else if (action === 'rug') {
      goTo(R.spot('rug').x + rand(-TW * 0.4, TW * 0.4), rand(0.45, 0.75), () => play(pick(['sit', 'stretch', 'dance', 'shy', 'idle'])));
    }
  }
  function play(action) {
    if (['cushion', 'nap', 'window', 'rug'].includes(action)) { if (R.on) return playRoom(action); action = action === 'nap' ? 'sleep' : 'walk'; }
    if (action === 'walk' || action === 'skip') {
      const d = x - minX() < TW ? 1 : maxX() - x < TW ? -1 : pick([-1, 1]);
      walk(d, rand(2.5, 5), action === 'skip');
    } else if (action === 'follow') {
      if (!lastMouse) return play('look');
      const dx = lastMouse.x - (x + TW / 2);
      if (Math.abs(dx) > TW) walk(Math.sign(dx), Math.min(4, (Math.abs(dx) - TW * 0.6) / speed()), false);
      else { flip = dx < 0; setState('look', 2); }
    } else if (action === 'jump') { movingJump = false; setState('crouch', 0.16); }
    else if (action === 'ride') { if (!startRide()) play('walk'); }
    else if (action === 'special') { setState('special', 3.4); say(SPECIAL[info.appearance.outfit], 3200, { noTalk: true }); }
    else if (action === 'talk') {
      if (Date.now() - lastMumble < 15 * 60 * 1000) return play('sit');
      lastMumble = Date.now();
      setState('idle', 2); say(pick(MUMBLE[info.appearance.outfit].concat(LINES.slice(0, 2 + (info.level?.level || 1)))));
    } else {
      const dur = { idle: rand(2, 4), sit: rand(6, 14), sleep: rand(25, 60), look: ANIM.look.total, stretch: ANIM.stretch.total, dance: ANIM.dance.total * 2, shy: ANIM.shy.total, kiss: ANIM.kiss.total };
      setState(action, dur[action] || 2);
    }
  }
  function decide() {
    if (focus && focus.phase === 'focus') return R.on && perch !== 'chair' ? goDesk() : setState('focus', 9999);
    if (perch) return hopDown(() => setState('idle', rand(0.6, 1.4))); // 가구에서 내려온 뒤 다음 행동
    if (watching) return setState('look', 1.5);
    const busySoon = !!badge && !badge.classList.contains('hidden');
    const weights = {
      walk: 22, skip: 8, jump: 6, dance: 3, shy: 4, kiss: 1, stretch: 8, look: busySoon ? 20 : 8, special: 5, follow: 5,
      sit: ongoing() ? 26 : 14, idle: 10, talk: 3, sleep: Date.now() - lastAct > 5 * 60 * 1000 ? 18 : 2,
      ride: barsNow().length ? 9 : 0,
    };
    if (R.on) {
      const sleepy = Date.now() - lastAct > 5 * 60 * 1000 || night();
      Object.assign(weights, { sleep: 0, cushion: 10, nap: sleepy ? 22 : 2, window: 8, rug: 6 });
    }
    for (const k of Object.keys(weights)) if (!weights[k]) delete weights[k];
    delete weights[previousAction];
    let roll = Math.random() * Object.values(weights).reduce((a, b) => a + b, 0);
    for (const [a, w] of Object.entries(weights)) { roll -= w; if (roll < 0) { previousAction = a; return play(a); } }
  }

  // ---------- 여러 날 일정 막대 타기 ----------
  // 월 달력의 막대(.bar) 위로 폴짝 올라가 작아진 채 걸어 다님. 진행 중인 일정이면 오늘 칸 위에 앉음.
  // 마우스가 가까이 오거나 달력을 다시 그리면 바로 내려옴 (달력 사용을 가리지 않게)
  const evKey = (ev) => (ev.calendarId || 'primary') + '|' + ev.id + '|' + ev.startMs;
  function barsNow() {
    if (state.view !== 'month' || state.rangeZoom || state.search.open || typeof evOf === 'undefined') return [];
    const out = [];
    document.querySelectorAll('#view .bars .bar').forEach((b) => {
      const ev = evOf.get(b);
      if (!ev) return;
      const r = b.getBoundingClientRect();
      if (r.width < TW * RIDE_SZ * 0.9 || r.top < TH * RIDE_SZ + 4 || r.bottom > H() - laneH()) return;
      out.push({ b, ev, r });
    });
    return out;
  }
  function findBar(key) {
    return barsNow().find((v) => evKey(v.ev) + '|' + Math.round(v.r.top) === key) ||
      barsNow().find((v) => evKey(v.ev) === key.split('|').slice(0, 3).join('|')) || null;
  }
  function todayXOn(r) { // 오늘 칸이 이 막대 줄에 있으면 그 칸 가운데 x
    const c = document.querySelector(`#view .cell[data-day="${todayYmd()}"]`);
    if (!c) return null;
    const cr = c.getBoundingClientRect();
    const cx = (cr.left + cr.right) / 2;
    return r.top >= cr.top && r.top <= cr.bottom && cx > r.left && cx < r.right ? cx : null;
  }
  const rideX = (cx) => cx - TW / 2; // 토리 가운데를 cx 에 두는 x
  const rideY = (r) => r.top - TH + 1; // 발이 막대 윗변에 닿는 y
  function canRide() {
    return enabled && !watching && !chatOpen && !thinking && !focus && !drag &&
      !document.querySelector('dialog[open]') && document.getElementById('decorPanel').classList.contains('hidden');
  }
  function startRide() {
    const list = barsNow();
    if (!list.length || !canRide()) return false;
    // 진행 중(오늘 칸이 이 줄에 있는) 일정 막대를 먼저 고름
    const now = list.filter((v) => todayXOn(v.r) != null);
    const pickV = now.length && Math.random() < 0.7 ? pick(now) : pick(list);
    const r = pickV.r;
    const edge = Math.abs(r.left - (x + TW / 2)) < Math.abs(r.right - (x + TW / 2)) ? 'L' : 'R';
    const sx = edge === 'L' ? r.left + TW * RIDE_SZ * 0.4 : r.right - TW * RIDE_SZ * 0.4;
    const tx = todayXOn(r) ?? (edge === 'L' ? r.right - TW * RIDE_SZ * 0.4 : r.left + TW * RIDE_SZ * 0.4);
    ride = {
      ev: pickV.ev, key: evKey(pickV.ev) + '|' + Math.round(r.top), phase: 'up', t: 0, dur: 0.7,
      from: { x, y }, to: { x: rideX(sx), y: rideY(r) }, targetCx: tx, sit: rand(5, 10), said: false,
      ongoing: todayXOn(r) != null, k0: K(),
    };
    perch = null; go = null; hop = null; sz = K(); ks = 1;
    dir = sx < x + TW / 2 ? -1 : 1; flip = dir < 0;
    hideBubble();
    setState('ride', 9999);
    return true;
  }
  function endRide(quiet) {
    if (!ride) return;
    if (ride.phase === 'down') return;
    ride.phase = 'down'; ride.t = 0; ride.dur = 0.6;
    ride.from = { x, y };
    ride.to = { x: clamp(x, minX(), maxX()), y: floorY() };
    if (!quiet && Math.random() < 0.3) landMsg = pick(['영차, 내려왔어요!', '막대 산책 끝!']);
  }
  function tickRide(dt) {
    const rd = ride;
    rd.t += dt;
    const k = Math.min(1, rd.t / rd.dur);
    if (rd.phase === 'up' || rd.phase === 'down') {
      // 포물선 점프로 오르내리기 (도착점이 다시 그려져 움직였으면 따라감)
      if (rd.phase === 'up') {
        const v = findBar(rd.key);
        if (!v) { rd.phase = 'down'; rd.t = 0; rd.dur = 0.5; rd.from = { x, y }; rd.to = { x: clamp(x, minX(), maxX()), y: floorY() }; return; }
        rd.to.y = rideY(v.r);
      }
      setFrame(k < 0.15 ? 'crouch' : leapFrame(k));
      x = rd.from.x + (rd.to.x - rd.from.x) * k;
      const peak = Math.min(rd.from.y, rd.to.y) - TH * 0.35;
      y = (1 - k) * (1 - k) * rd.from.y + 2 * (1 - k) * k * peak + k * k * rd.to.y;
      sz = rd.phase === 'up' ? rd.k0 + (RIDE_SZ - rd.k0) * k : RIDE_SZ + (dscale() - RIDE_SZ) * k;
      if (k === 1) {
        if (rd.phase === 'up') { rd.phase = 'walk'; rd.t = 0; }
        else { ride = null; sz = 1; ks = dscale(); y = floorY(); setState('land', 0.2); }
      }
      return;
    }
    // 막대 위: 막대가 사라졌거나 마우스가 가까이 오면 내려옴
    const v = findBar(rd.key);
    if (!v || !canRide()) return endRide(true);
    if (lastMouse) {
      const cx = x + TW / 2, top = headTop();
      const near = lastMouse.x > cx - TW * 0.5 && lastMouse.x < cx + TW * 0.5 && lastMouse.y > top - 30 && lastMouse.y < y + TH + 12;
      if (near && !body.classList.contains('hot')) return endRide(true);
    }
    y = rideY(v.r);
    const minCx = v.r.left + TW * RIDE_SZ * 0.35, maxCx = v.r.right - TW * RIDE_SZ * 0.35;
    const target = clamp(rd.targetCx, minCx, maxCx);
    const cx = x + TW / 2;
    if (rd.phase === 'walk') {
      if (Math.abs(target - cx) < 3) {
        rd.phase = 'sit'; rd.t = 0;
        if (!rd.said && Math.random() < 0.45) {
          rd.said = true;
          const title = Array.from(rd.ev.title || '').slice(0, 14).join('') + ((rd.ev.title || '').length > 14 ? '…' : '');
          say(rd.ongoing ? `"${title}" 진행 중이에요!` : rd.ev.completed ? `"${title}" 다 끝났네요.` : `"${title}" 위를 걸었어요.`, 2600, { noTalk: true });
        }
        return;
      }
      dir = Math.sign(target - cx); flip = dir < 0;
      walkT += dt;
      setFrame(FRAMES[Math.floor(walkT / 0.08) % 8]);
      lift = 1 * Math.pow(Math.sin(Math.PI * walkT / 0.32), 2);
      x = clamp(x + dir * speed() * RIDE_SZ * dt, rideX(minCx), rideX(maxCx));
    } else { // sit: 진행 중 일정이면 앉고, 아니면 두리번
      setFrame(rd.ongoing ? 'sit' : rd.t % 3 < 1.5 ? 'look_a' : 'idle');
      if (rd.t > rd.sit) endRide(false);
    }
  }

  // ---------- 매 프레임 ----------
  function tick(now) {
    raf = 0;
    if (!enabled || document.hidden) return;
    const dt = Math.min(0.05, (now - prev) / 1000); prev = now;
    const stPrev = stT; stT += dt;
    lift = 0; scaleY = 1; tilt = 0;
    const t = Math.min(1, stT / stDur);
    if (!ride) ks = hop ? hop.k0 + (hop.k1 - hop.k0) * Math.min(1, hop.t / hop.dur) : perch ? PERCH_K : dscale();
    if (R.on && now - skyAt > 66) { skyAt = now; R.drawSky(now); }

    nextFlake -= dt;
    if (nextFlake <= 0) {
      nextFlake = rand(5, 10);
      const s = info.appearance.outfit;
      const p = document.createElement('div');
      p.className = 'tori-fx season ' + s;
      p.textContent = { spring: '❀', summer: pick(['✦', '💧']), autumn: '🍁', winter: '❄' }[s];
      p.style.left = (x + rand(0, TW)) + 'px'; p.style.top = (y + TH * 0.1) + 'px';
      layer.appendChild(p); setTimeout(() => p.remove(), 2500);
    }

    switch (st) {
      case 'idle':
        if (nextStand > 0) nextBlink -= dt; // 자세를 바꾸는 동안은 눈 깜빡임을 미룸
        nextStand -= dt; // 가끔 발끝을 톡톡 하며 자세를 바꿔 섬
        setFrame(nextStand <= 0 ? frameAt(ANIM.stand, -nextStand) : nextBlink <= 0 ? 'blink' : 'idle');
        if (nextStand <= -ANIM.stand.total) nextStand = rand(5, 11);
        if (nextBlink <= -0.12) nextBlink = rand(2.2, 6);
        scaleY += 0.014 * Math.sin(now / 520);
        if (t === 1 && nextStand > 0 && !chatOpen && !thinking) decide();
        break;
      case 'turn':
        setFrame('idle');
        if (t === 1) { flip = dir < 0; setState('walk', turnSeconds); }
        break;
      case 'walk':
        walkT += dt;
        setFrame(FRAMES[Math.floor(walkT / 0.07) % 8]);
        lift = 1.2 * Math.pow(Math.sin(Math.PI * walkT / 0.28), 2);
        x += dir * speed() * dt;
        if (R.on) depth += clamp(tDepth - depth, -0.3 * dt, 0.3 * dt);
        if (x < minX() || x > maxX()) { x = clamp(x, minX(), maxX()); walk(-dir, rand(1, 2.2), false); }
        else if (stT >= hopAt) { movingJump = true; setState('crouch', 0.12); }
        else if (t === 1) setState('idle', rand(1, 3));
        break;
      case 'crouch': setFrame('crouch'); if (t === 1) setState('jump', 0.52); break;
      case 'jump':
        setFrame(leapFrame(t));
        lift = 4 * t * (1 - t) * TH * 0.55;
        scaleY += 0.05 * Math.cos(Math.PI * t);
        if (movingJump) x = clamp(x + dir * speed() * dt, minX(), maxX());
        if (t === 1) setState('land', 0.2);
        break;
      case 'land':
        setFrame('crouch');
        scaleY = 1 - 0.15 * Math.sin(t * Math.PI);
        if (t === 1) {
          if (thinking) setState('think');
          else if (movingJump && !chatOpen) walk(dir, 1.2, false);
          else setState('idle', 2);
          movingJump = false;
          if (landMsg) { say(landMsg); landMsg = null; }
        }
        break;
      case 'dance': {
        setFrame(frameAt(ANIM.dance, stT));
        const sway = Math.sin(2 * Math.PI * stT / ANIM.dance.total); // 왼쪽 → 오른쪽으로 한 번씩
        lift = sway * sway * TH * 0.035;
        tilt = -3 * sway;
        [0.6, 1.9, 3.2, 4.4].forEach((at) => { if (stPrev < at && stT >= at) fx('♪'); });
        if (t === 1) setState('idle', 2);
        break;
      }
      case 'shy':
        setFrame(frameAt(ANIM.shy, stT));
        tilt = { shy_b: -5, shy_d: 5 }[frame] || 0;
        if (t === 1) setState(thinking ? 'think' : 'idle', 2);
        break;
      case 'kiss':
        setFrame(frameAt(ANIM.kiss, stT));
        [0.5, 0.75, 1].forEach((at) => { if (stPrev < at && stT >= at) fx('♥'); });
        if (frame === 'kiss_c') lift = Math.sin(Math.PI * clamp((stT - 0.48) / 0.8, 0, 1)) * TH * 0.07;
        if (t === 1) setState(thinking ? 'think' : 'idle', 2);
        break;
      case 'look': case 'stretch': case 'special': case 'talk': case 'happy':
        setFrame(ANIM[st] ? frameAt(ANIM[st], stT) : st);
        if (st === 'look' && watching && lastMouse) flip = lastMouse.x < x + TW / 2;
        else if (st === 'look' && previousAction === 'look') flip = t > 0.5;
        if (st === 'happy') lift = Math.abs(Math.sin(t * Math.PI * 3)) * TH * 0.1 * (1 - t);
        if (frame === 'yawn_c') scaleY += 0.04 * Math.sin(Math.PI * clamp((stT - 0.6) / 0.85, 0, 1));
        if (t === 1) setState(thinking ? 'think' : 'idle', 2);
        break;
      case 'sit':
        // 앉아 있을 때 가끔 발을 까딱까딱
        nextKick -= dt;
        setFrame(nextKick <= 0 ? frameAt(ANIM.kick, -nextKick) : 'sit');
        if (nextKick <= -ANIM.kick.total) nextKick = rand(6, 14);
        if (t === 1) { flip = false; setState('idle', 1); } break;
      case 'focus': setFrame('sit'); break;
      case 'sleep':
        flip = false;
        scaleY += 0.025 * Math.sin(stT / 0.57); // 새근새근
        setFrame(Math.sin(stT / 0.57) >= 0 ? 'sleep_a' : 'sleep_b');
        fxT += dt; if (fxT > 1.6) { fxT = 0; fx('z', 'z'); }
        if (t === 1) setState('idle', 2);
        break;
      case 'ride': if (ride) tickRide(dt); else setState('idle', 1); break;
      case 'go': {
        if (!go || !R.on) { go = null; setState('idle', 1); break; }
        const dx = go.x - (x + TW / 2);
        depth += clamp(go.depth - depth, -0.45 * dt, 0.45 * dt);
        if (Math.abs(dx) < 4 && Math.abs(go.depth - depth) < 0.03) { const fn = go.then; go = null; setFrame('idle'); fn(); break; }
        if (Math.abs(dx) >= 4) {
          dir = Math.sign(dx); flip = dir < 0; walkT += dt;
          setFrame(FRAMES[Math.floor(walkT / 0.07) % 8]);
          lift = 1.2 * Math.pow(Math.sin(Math.PI * walkT / 0.28), 2);
          x = clamp(x + dir * Math.min(Math.abs(dx), speed() * dt), minX(), maxX());
        } else setFrame('idle');
        if (stT > 14) { go = null; setState('idle', 1); }
        break;
      }
      case 'hop': {
        if (!hop) { setState('idle', 1); break; }
        hop.t += dt;
        const k = Math.min(1, hop.t / hop.dur);
        setFrame(k < 0.15 ? 'crouch' : leapFrame(k));
        const peak = Math.min(hop.from.y, hop.to.y) - TH * 0.28;
        x = hop.from.x + (hop.to.x - hop.from.x) * k;
        y = (1 - k) * (1 - k) * hop.from.y + 2 * (1 - k) * k * peak + k * k * hop.to.y;
        if (k === 1) {
          perch = hop.name; const fn = hop.then; hop = null;
          if (fn) fn(); else setState('idle', 1);
        }
        break;
      }
      case 'held': // 처음엔 버둥버둥, 곧 얌전히 매달림
        setFrame(stT < 1.44 ? frameAt(ANIM.dangle, stT) : 'dangle_b');
        tilt = Math.sin(now / 160) * (stT < 1.44 ? 5 : 2.5);
        break;
      case 'think': setFrame(stT % 4 < 2.8 ? 'look_d' : 'look_a'); break;
      case 'fall':
        setFrame(frameAt(ANIM.dangle, stT));
        const feetBefore = y + TH;
        vy += GRAV * dt; x += vx * dt; y += vy * dt;
        if (x < minX()) { x = minX(); vx = -vx * 0.5; }
        if (x > maxX()) { x = maxX(); vx = -vx * 0.5; }
        if (y < 0) { y = 0; vy = Math.abs(vy) * 0.3; }
        if (R.on) {
          const c = R.spot('cushion');
          const cx = x + TW / 2;
          if (cx > c.x0 && cx < c.x1 && vy > 0 && feetBefore <= c.y + 2 && y + TH >= c.y - 2 && fellFrom < c.y) {
            perch = 'cushion'; y = perchY(); vx = vy = 0; movingJump = false;
            setState('sit', rand(8, 15)); fx('♥'); say(pick(['폭신폭신해요!', '여기 좋아요~']), 2000, { noTalk: true });
            break;
          }
        }
        if (y >= floorY()) {
          y = floorY();
          if (vy > 520) { vy = -vy * 0.35; vx *= 0.7; }
          else { vx = vy = 0; movingJump = false; setState('land', 0.22); }
        }
        break;
    }
    if (!['held', 'fall', 'ride', 'hop'].includes(st)) y = perch && R.on ? perchY() : floorY();
    if (st === 'held' && R.on) depth = clamp(R.depthOf(y + TH), 0, 1);

    body.style.transform = `translate(${x}px, ${y}px)`;
    img.style.transform = `translateY(${-lift}px) rotate(${tilt}deg) scale(${(flip ? -1 : 1) * K() / scaleY}, ${scaleY * K()})`;
    drawShadow();
    tickTimers();
    placeBubble();
    raf = requestAnimationFrame(tick);
  }
  // 발밑 그림자: 방 안에서만. 들려 있으면 바닥에 옅게
  function drawShadow() {
    if (!R.on || ride) { shadowEl.style.opacity = '0'; img.classList.remove('night'); return; }
    const dark = R.darkness();
    img.classList.toggle('night', dark > 0.6);
    const groundY = perch ? R.spot(perch).y : hop ? hop.to.y + TH : ['held', 'fall'].includes(st) ? R.footY(depth) : y + TH;
    const up = Math.max(0, groundY - (y + TH) + lift);
    const k = K() * Math.max(0.4, 1 - up / 160);
    const w = TW * 0.46 * k, h = Math.max(3, 7 * k);
    shadowEl.style.width = w + 'px'; shadowEl.style.height = h + 'px';
    shadowEl.style.transform = `translate(${x + TW / 2 - w / 2}px, ${groundY - h * 0.6}px)`;
    shadowEl.style.opacity = String((dark > 0.6 ? 0.16 : 0.25) * Math.max(0.3, 1 - up / 120));
  }
  // 도토리가 토리 머리에서 병으로 날아감
  function flyAcorn() {
    if (!R.on) return;
    const e = document.createElement('div');
    e.className = 'tori-fly'; e.textContent = '🌰';
    const sx0 = x + TW / 2, sy0 = headTop();
    e.style.transform = `translate(${sx0}px, ${sy0}px)`;
    layer.appendChild(e);
    flying++;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const j = R.jarCenter();
      e.style.transform = `translate(${j.x - 7}px, ${j.y - 9}px) scale(.7)`;
    }));
    setTimeout(() => { e.remove(); flying--; R.setAcorns(info.acorns); }, 950);
  }
  function startLoop() { if (!raf && enabled && !document.hidden) { prev = performance.now(); raf = requestAnimationFrame(tick); } }
  function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

  function tickTimers() {
    if (focus) {
      const left = Math.max(0, focus.end - Date.now());
      const mm = Math.floor(left / 60000), ss = Math.floor(left / 1000) % 60;
      timerEl.textContent = (focus.phase === 'focus' ? '집중 ' : '휴식 ') + mm + ':' + pad(ss);
      timerEl.classList.toggle('hidden', bubble.classList.contains('show'));
      if (left <= 0) {
        if (focus.phase === 'focus') {
          focus = { phase: 'break', end: Date.now() + focus.breakMin * 60000 }; R.setLaptop(false);
          setState('happy', 2); fx('♪');
          say(`집중 끝! 이제 ${Math.round((focus.end - Date.now()) / 60000)}분 쉬어요. 기지개 쭉~`, 8000, { noTalk: true, force: true });
        } else {
          focus = null; timerEl.classList.add('hidden');
          setState('talk', 3); say('쉬는 시간 끝났어요. 다시 해 볼까요?', 8000, { force: true });
        }
      }
    }
  }

  // ---------- 30초마다: 곧 시작할 일정, 정각 기지개, 날짜 바뀜 ----------
  let lastBadgeId = '';
  function slowTick() {
    if (!enabled) return;
    loadWeek(false);
    const nx = nextTimed();
    const soon = reactOn && nx && nx.startMs - Date.now() <= 10 * 60 * 1000;
    badge.classList.toggle('hidden', !soon);
    body.title = soon ? `곧 "${nx.title}" (${nx.startTime})` : '';
    if (soon && lastBadgeId !== nx.id + nx.startMs && ['idle', 'walk', 'sit'].includes(st) && !chatOpen) {
      lastBadgeId = nx.id + nx.startMs;
      setState('look', 2.4); // 말풍선 없이 두리번 (누르면 알려 줌)
    }
    const hr = new Date().getHours();
    if (hr !== lastHour) {
      lastHour = hr;
      if (reactOn && hr >= 9 && hr <= 18 && !ongoing() && ['idle', 'walk', 'sit', 'look'].includes(st) && !focus) setState('stretch', 2.2);
    }
  }

  // ---------- 마우스 ----------
  let drag = null, patDist = 0, patLast = 0, lastMouse = null, clickTimer = null;
  function overTori(cx, cy) {
    const lx = (cx - x - TW / 2) * scaleY / K() + TW / 2;
    const ly = TH + (cy - y - TH + lift) / (scaleY * K());
    if (lx < 0 || ly < 0 || lx >= TW || ly >= TH) return false;
    let mx = Math.floor(lx / TW * MW); const my = Math.floor(ly / TH * MH);
    if (flip) mx = MW - 1 - mx;
    const a = alpha[frame];
    return !!a && a[my * MW + mx] > 30;
  }
  const onHead = (cy) => cy < headTop() + TH * 0.28 * K();

  let prevMouse = null;
  document.addEventListener('mousemove', (e) => {
    lastMouse = { x: e.clientX, y: e.clientY };
    if (!enabled || drag) return;
    const over = overTori(e.clientX, e.clientY);
    body.classList.toggle('hot', over);
    body.classList.toggle('pat', over && onHead(e.clientY));
    // 쓰다듬기: 머리 위에서 마우스를 문지르면
    const now = Date.now();
    if (over && onHead(e.clientY) && st !== 'held' && st !== 'fall' && prevMouse) {
      if (now - patLast > 600) patDist = 0;
      patDist += Math.abs(e.clientX - prevMouse.x) + Math.abs(e.clientY - prevMouse.y);
      patLast = now;
      if (patDist > 220) { patDist = 0; doPat(); }
    }
    prevMouse = over ? { x: e.clientX, y: e.clientY } : null;
  }, true);
  document.addEventListener('mouseleave', () => { body.classList.remove('hot', 'pat'); lastMouse = null; });

  function doPat() {
    lastAct = Date.now();
    if (st === 'sleep') { setState('idle', 2); say('으음… 깼어요. 헤헤.'); return; }
    if (st === 'focus') { fx('♥'); return; }
    saveInfo({ pats: (info.pats || 0) + 1 });
    const roll = Math.random();
    if (roll < 0.2 && !thinking) play('jump'); else if (roll < 0.35) play('kiss'); else if (roll < 0.75) play('shy'); else setState('happy', 1.6);
    fx('♥'); setTimeout(() => fx('♥'), 250);
  }

  body.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !overTori(e.clientX, e.clientY)) return;
    e.preventDefault();
    body.setPointerCapture(e.pointerId);
    drag = { sx: e.clientX, sy: e.clientY, x, y, moved: false, samples: [] };
  });
  body.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 5) {
      drag.moved = true; lastAct = Date.now();
      hideBubble();
      if (st === 'sleep') say('으앗, 깼어요!', 1800, { noTalk: true });
      else if (Math.random() < 0.5) say(pick(['으앗!', '어디 가요?', '높다~!']), 1600, { noTalk: true });
      ride = null; sz = 1; perch = null; hop = null; go = null;
      if (focus) R.setLaptop(false);
      setState('held', 9999); body.classList.add('dragging');
    }
    if (drag.moved) {
      x = clamp(drag.x + dx, minX(), maxX()); y = clamp(drag.y + dy, 0, frontY());
      drag.samples.push({ x: e.clientX, y: e.clientY, t: performance.now() });
      if (drag.samples.length > 6) drag.samples.shift();
    }
  });
  body.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    body.classList.remove('dragging');
    try { body.releasePointerCapture(e.pointerId); } catch { /* 무시 */ }
    if (!d.moved) return handleClick();
    const s = d.samples;
    let tvx = 0, tvy = 0;
    if (s.length >= 2) {
      const a = s[0], b = s[s.length - 1], ddt = Math.max(16, b.t - a.t) / 1000;
      tvx = (b.x - a.x) / ddt; tvy = (b.y - a.y) / ddt;
    }
    vx = clamp(tvx, -1800, 1800); vy = clamp(tvy, -1800, 1800);
    fellFrom = y + TH;
    landMsg = Math.abs(vx) + Math.abs(vy) > 1200 ? pick(['휴~ 어지러워요.', '우와, 날았어요!', '살살 해 주세요~']) : null;
    setState('fall', 9999);
  });

  function handleClick() {
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      lastAct = Date.now();
      if (st === 'sleep') { setState('idle', 2); say('으음… 깼어요. 부르셨어요?'); return; }
      if (st === 'focus') { say('집중 중이에요. 같이 힘내요!', 2500, { noTalk: true }); return; }
      if (thinking || st === 'fall') return;
      // 곧 시작할 일정 → 끝났는데 체크 안 한 일정 → 오늘 브리핑(하루 처음) → 인사
      const nx = nextTimed();
      const late = overdue();
      if (reactOn && nx && nx.startMs - Date.now() <= 10 * 60 * 1000) {
        setState('look', 2); say(`곧 "${nx.title}" 시작해요! (${nx.startTime}, ${Math.max(1, Math.round((nx.startMs - Date.now()) / 60000))}분 뒤)`, 6000, { noTalk: true });
      } else if (reactOn && late.length && Math.random() < 0.6) {
        setState('look', 2);
        say(`"${late[0].title}" 끝났어요? 다 했으면 일정을 오른쪽 클릭해서 완료로 체크해요!`, 6000, { noTalk: true });
      } else if (info.briefed !== todayYmd() && todayEvents()) {
        saveInfo({ briefed: todayYmd() });
        setState('talk', 3); say(briefing(), 9000, { noTalk: true });
      } else {
        if (Math.random() < 0.5) play('jump'); else setState('happy', 1.4);
        say(pick(CLICK_LINES), 2600, { noTalk: true });
      }
    }, 250);
  }
  body.addEventListener('dblclick', (e) => { e.preventDefault(); clearTimeout(clickTimer); openChat(); });
  body.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); toriMenu(e.clientX, e.clientY); });
  bubble.addEventListener('click', () => openChat());
  bubble.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); hideBubble(); });

  // ---------- 오른쪽 클릭 메뉴 (app.js 의 showMenu 재사용) ----------
  function toriMenu(mx, my) {
    const nx = nextTimed();
    const gap = nx ? Math.floor((nx.startMs - Date.now()) / 60000) : null;
    const gapText = gap >= 60 ? `${Math.floor(gap / 60)}시간 ${gap % 60}분` : `${gap}분`;
    const focusHint = gap != null && gap > 5 ? ` (다음 일정까지 ${gapText})` : '';
    showMenu(mx, my, [
      { label: '💬 토리와 이야기하기', fn: openChat },
      { label: '📋 오늘 일정 알려줘', fn: async () => { await loadWeek(true); setState('talk', 3); say(briefing(), 9000, { noTalk: true }); } },
      '-',
      focus
        ? { label: '⏹ 집중 타이머 멈추기', fn: () => { focus = null; R.setLaptop(false); timerEl.classList.add('hidden'); setState('idle', 2); say('타이머를 멈췄어요.', 2500); } }
        : { label: '⏱ 집중 타이머…' + focusHint, fn: () => focusMenu(mx, my, gap) },
      { label: '🎈 토리에게 부탁하기…', fn: () => askMenu(mx, my) },
      { label: `👗 옷 갈아입기… (지금: ${SEASON_KO[info.appearance.outfit]})`, fn: () => outfitMenu(mx, my) },
      { label: '↔ 토리 크기…', fn: () => sizeMenu(mx, my) },
      { label: roomWant ? '🏠 토리의 방 접기' : '🏠 토리의 방 펼치기', fn: () => setPref('toriRoom', !roomWant).catch((e) => toast(e.message, true)) },
      '-',
      { label: '클로드 로그인 (대화가 안 될 때)', fn: () => call(C.toriLogin).catch((e) => toast(e.message, true)) },
      { label: '토리 숨기기', fn: () => setPref('toriOn', false).then(() => toast('토리를 숨겼어요. ⚙ 설정이나 트레이 메뉴에서 다시 켤 수 있어요.')) },
    ]);
  }
  function focusMenu(mx, my, gap) {
    const opts = [[25, 5], [50, 10], [15, 3]];
    const items = opts.map(([m, b]) => ({
      label: `${m}분 집중 + ${b}분 휴식` + (gap != null && gap < m + 2 ? ' (다음 일정과 겹쳐요)' : ''),
      fn: () => startFocus(m, b),
    }));
    if (gap != null && gap > 8 && gap < 60) items.unshift({ label: `다음 일정 전까지 ${gap - 3}분 집중`, fn: () => startFocus(gap - 3, 0) });
    showMenu(mx, my, items);
  }
  function goDesk() {
    if (!R.on) return setState('focus', 9999);
    const c = R.spot('chair');
    goTo(c.x, 0, () => hopOnto('chair', () => { flip = false; R.setLaptop(true); setState('focus', 9999); }));
  }
  function startFocus(min, breakMin) {
    focus = { phase: 'focus', end: Date.now() + min * 60000, breakMin };
    timerEl.classList.remove('hidden');
    if (R.on && !ride && !['held', 'fall'].includes(st)) goDesk(); else setState('focus', 9999);
    say(`${min}분 동안 집중해요. 토리도 조용히 있을게요.`, 3500, { noTalk: true, force: true });
  }
  function askMenu(mx, my) {
    showMenu(mx, my, [
      { label: '💃 춤추기', fn: () => play('dance') },
      { label: '🥰 애교 부리기', fn: () => play('shy') },
      { label: '💗 하트 날리기', fn: () => play('kiss') },
      { label: '🙆 기지개 켜기', fn: () => play('stretch') },
      { label: '⤴ 점프', fn: () => play('jump') },
      { label: '✨ 계절 놀이', fn: () => play('special') },
      { label: '🚶 산책', fn: () => play('walk') },
      { label: '🛤 일정 막대 타기', disabled: !barsNow().length, hint: '월 달력에 여러 날 일정 막대가 있을 때', fn: () => { if (!startRide()) say('지금은 탈 막대가 없어요.', 2200, { noTalk: true }); } },
      { label: '🪟 창밖 구경', disabled: !R.on, hint: '토리의 방을 펼쳤을 때', fn: () => play('window') },
      { label: '🛋 쿠션에서 쉬기', disabled: !R.on, hint: '토리의 방을 펼쳤을 때', fn: () => playRoom('cushion') },
      { label: '🪑 앉기', fn: () => setState('sit', rand(20, 40)) },
      { label: '💤 낮잠', fn: () => R.on ? (play('nap'), 0) : setState('sleep', rand(90, 180)) },
    ]);
  }
  function outfitMenu(mx, my) {
    const cur = info.appearance.choice;
    showMenu(mx, my, ['auto', 'spring', 'summer', 'autumn', 'winter'].map((k) => ({
      label: (cur === k ? '✓ ' : '　') + (k === 'auto' ? '자동 (계절에 맞게)' : SEASON_KO[k]),
      fn: async () => { await saveInfo({ outfit: k }); await applyAppearance(); play('special'); },
    })));
  }
  function sizeMenu(mx, my) {
    const cur = info.size;
    showMenu(mx, my, [['s', '작게'], ['m', '보통'], ['l', '크게']].map(([k, label]) => ({
      label: (cur === k ? '✓ ' : '　') + label,
      fn: async () => { await saveInfo({ size: k }); applySize(); x = clamp(x, minX(), maxX()); y = floorY(); relayout(); },
    })));
  }

  // ---------- 대화 패널 ----------
  const chat = document.getElementById('toriChat');
  const log = document.getElementById('toriChatLog');
  const text = document.getElementById('toriChatText');
  const sendBtn = document.getElementById('toriChatSend');
  function renderLog(h) {
    log.replaceChildren();
    if (!h.messages.length) {
      const m = document.createElement('div'); m.className = 'tori-msg tori';
      m.textContent = '안녕하세요, 토리예요! 무엇이든 말 걸어 주세요.';
      log.append(m);
    }
    for (const msg of h.messages) {
      const m = document.createElement('div');
      m.className = 'tori-msg ' + msg.role;
      m.textContent = msg.text; // 답장은 글자로만 표시 (HTML 로 해석하지 않음)
      log.append(m);
    }
    if (h.thinking) {
      const m = document.createElement('div'); m.className = 'tori-msg thinking'; m.textContent = '토리가 생각하는 중…';
      log.append(m);
    }
    sendBtn.disabled = !!h.thinking;
    log.scrollTop = log.scrollHeight;
  }
  function updateShareNote() {
    document.getElementById('toriShareNote').textContent = shareOn
      ? '설정에 따라 이번 주 일정 제목·시각을 함께 보냅니다.'
      : '일정 내용은 보내지 않아요. (⚙ 설정에서 바꿀 수 있어요)';
  }
  async function openChat() {
    if (!enabled) return;
    hideBubble();
    chat.classList.remove('hidden');
    chatOpen = true;
    updateShareNote();
    renderLog(await call(C.toriHistory).catch(() => ({ messages: [], thinking })));
    text.focus();
    if (!thinking && !drag && st !== 'fall') setState('talk', 1.5);
  }
  function closeChat() { chat.classList.add('hidden'); chatOpen = false; }
  async function submit() {
    const v = text.value.trim();
    if (!v || thinking) return;
    text.value = '';
    thinking = true;
    setState('think');
    if (shareOn) await loadWeek(false);
    const h = await call(C.toriHistory).catch(() => ({ messages: [] }));
    renderLog({ messages: [...h.messages, { role: 'user', text: v }], thinking: true });
    const r = await call(C.toriSend, v, scheduleText()).catch((e) => ({ reply: e.message, failed: true }));
    thinking = false;
    if (r.cancelled || r.busy) return;
    await refreshInfo();
    if (chatOpen) {
      renderLog(await call(C.toriHistory).catch(() => ({ messages: [] })));
      fx(r.failed ? '?' : '♪');
    } else if (r.reply) {
      const chars = Array.from(r.reply.replace(/\s+/g, ' '));
      say(chars.slice(0, 70).join('') + (chars.length > 70 ? '…' : ''), 0, { reply: true, noTalk: true });
    }
    if (st !== 'fall' && !drag) setState('talk', 1.8);
  }
  document.getElementById('toriChatForm').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeChat(); }
  });
  document.getElementById('toriChatClose').onclick = closeChat;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && chatOpen && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopImmediatePropagation(); closeChat(); }
  }, true);
  document.getElementById('toriChatReset').onclick = async () => {
    if (!confirm('토리와 나눈 대화 기록을 지우고 새로 시작할까요?')) return;
    thinking = false;
    renderLog(await call(C.toriReset).catch(() => ({ messages: [] })));
  };

  // ---------- 캘린더 반응 ----------
  let celebratedDay = '', selT = null;
  window.addEventListener('calwidget', (e) => {
    const d = e.detail || {};
    if (d.type === 'prefs') return applyPrefs();
    if (!enabled) return;
    if (['completed', 'added', 'edited', 'deleted', 'moved', 'copied'].includes(d.type)) week.at = 0; // 다음에 다시 받기
    if (d.type === 'loaded') { loadWeek(false); return; }
    if (!reactOn) return;
    lastAct = Date.now();
    if (st === 'held' || st === 'fall') return;
    if (ride && ['dragstart', 'search', 'moved', 'copied', 'deleted', 'completed', 'added'].includes(d.type)) { ride = null; sz = 1; y = floorY(); setState('idle', 0.3); }
    if ((perch || go || hop) && ['moved', 'copied'].includes(d.type)) { perch = hop = go = null; y = floorY(); setState('idle', 0.3); }
    if (st === 'sleep') setState('idle', 0.5);
    switch (d.type) {
      case 'completed':
        if (d.completed) {
          saveInfo({ acornsAdd: 1 });
          if (R.on && !perch) { play('jump'); flyAcorn(); } else if (R.on) flyAcorn(); else { play('jump'); fx('🌰', 'acorn'); }
          setTimeout(() => fx('♥'), 300);
          loadWeek(true).then(() => {
            const list = todayEvents() || [];
            const mine = list.filter(editable);
            if (mine.length && mine.every((v) => v.completed) && celebratedDay !== todayYmd()) {
              celebratedDay = todayYmd();
              setTimeout(() => { setState('dance', ANIM.dance.total * 2); say('오늘 할 일을 전부 끝냈어요! 도토리 바구니가 가득해요!', 6000, { noTalk: true }); }, 900);
            } else say(pick(['도토리 하나 모았어요!', '잘했어요! 하나 끝!', '체크 완료! 헤헤.']), 2600, { noTalk: true });
          });
        } else {
          saveInfo({ acornsAdd: -1 });
          setState('crouch', 0.5); say('앗, 다시 할 일로 돌렸어요.', 2400, { noTalk: true });
        }
        break;
      case 'added':
        setState('happy', 1.6); fx('✎'); say(pick(['기억해 뒀어요!', '새 일정 꼭 기억할게요.', '달력에 콕 적었어요!']), 2400, { noTalk: true });
        break;
      case 'edited': setState('happy', ANIM.happy.total); break;
      case 'deleted': setState('look', 1.6); say('안녕, 일정아~', 2000, { noTalk: true }); break;
      case 'moved': movingJump = true; dir = flip ? -1 : 1; setState('crouch', 0.12); landMsg = '옮겼어요!'; break;
      case 'copied': setState('happy', 1.4); fx('🌰'); setTimeout(() => fx('🌰'), 200); say('똑같은 일정 하나 더!', 2200, { noTalk: true }); break;
      case 'dragstart': watching = true; hideBubble(); setState('look', 9999); break;
      case 'dragend': watching = false; if (st === 'look') setState('idle', 1); break;
      case 'search':
        watching = !!d.open;
        if (d.open) { setState('look', 9999); say('토리도 같이 찾아볼게요!', 2000, { noTalk: true }); } else if (st === 'look') setState('idle', 1);
        break;
      case 'searched':
        if (d.count) { play('jump'); landMsg = `찾았어요! ${d.count}개예요.`; } else { setState('crouch', 1.2); say('음… 못 찾았어요.', 2200, { noTalk: true }); }
        if (watching) setTimeout(() => { if (watching && st !== 'fall') setState('look', 9999); }, 1800);
        break;
      case 'select':
        // 날짜를 훑을 때마다 바뀌면 산만하니 0.8초 머물렀을 때만, 말풍선 없이 자세만
        clearTimeout(selT);
        selT = setTimeout(() => {
          if (!['idle', 'walk', 'sit', 'look'].includes(st) || watching || state.sel === todayYmd()) return;
          const list = typeof eventsOn === 'function' ? eventsOn(state.sel) : [];
          if (!list.length) setState('sit', rand(3, 6));
          else if (list.every((v) => v.completed)) setState('happy', 1.4);
          else if (list.length >= 4) setState('stretch', 2);
        }, 800);
        break;
    }
  });

  // 창을 다시 눌렀을 때: 오늘 처음이면 브리핑 (바탕화면 고정 중엔 저절로 띄우지 않고 사용자가 볼 때만)
  C.onFocus(async () => {
    if (!enabled || !reactOn || info.briefed === todayYmd() || !state.status?.connected) return;
    await loadWeek(false);
    if (!todayEvents() || chatOpen || st === 'held' || st === 'fall') return;
    saveInfo({ briefed: todayYmd() });
    const hol = todayHoliday();
    if (hol) { play('special'); setTimeout(() => say(briefing(), 9000, { noTalk: true, force: true }), 300); }
    else { setState('talk', 3); const h = new Date().getHours();
      say((h >= 5 && h < 11 ? '좋은 아침이에요! ' : '') + briefing(), 9000, { noTalk: true }); }
  });

  // ---------- 켜기/끄기 ----------
  async function setPref(key, on) {
    state.prefs = await call(C.toriSetPref, key, on);
    if (typeof refreshSettings === 'function') refreshSettings();
    else applyPrefs();
  }
  ['optToriOn:toriOn', 'optToriReact:toriReact', 'optToriShare:toriShare', 'optToriRoom:toriRoom'].forEach((pair) => {
    const [id, key] = pair.split(':');
    document.getElementById(id).addEventListener('change', (e) => setPref(key, e.target.checked).catch((err) => toast(err.message, true)));
  });
  function relayout() {
    // 길이 생기거나 사라지면 달력 칸 크기가 바뀌므로 다시 그림
    if (typeof render === 'function') requestAnimationFrame(() => render());
  }
  let started = false;
  async function applyPrefs() {
    const p = state.prefs || {};
    const want = p.toriOn !== false;
    reactOn = p.toriReact !== false;
    shareOn = p.toriShare === true;
    const roomBefore = roomWant;
    roomWant = p.toriRoom !== false;
    if (!reactOn) badge.classList.add('hidden');
    updateShareNote();
    if (want === enabled) {
      if (enabled && roomBefore !== roomWant) {
        ride = null; sz = 1;
        if (applyLane()) relayout();
        updateAcorns();
        x = clamp(x, minX(), maxX()); if (!['held', 'fall'].includes(st)) { y = floorY(); setState('idle', 0.5); }
      }
      return;
    }
    enabled = want;
    applyLane(); updateAcorns();
    document.body.classList.toggle('tori-on', enabled);
    lane.classList.toggle('hidden', !enabled);
    layer.classList.toggle('hidden', !enabled);
    if (!enabled) { ride = null; sz = 1; stopLoop(); hideBubble(); closeChat(); relayout(); return; }
    if (!started) {
      started = true;
      await refreshInfo();
      applySize();
      await applyAppearance();
      x = rand(W() * 0.15, W() * 0.6); y = -TH; vx = 0; vy = 0;
      landMsg = info.days <= 1 ? '안녕하세요! 이제 달력에서 같이 지내요.' : null;
      setState('fall', 9999);
    } else { y = -TH; vx = vy = 0; landMsg = '토리 왔어요!'; setState('fall', 9999); }
    relayout();
    loadWeek(true);
    startLoop();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopLoop(); else startLoop(); });
  window.addEventListener('resize', () => {
    if (ride) { ride = null; sz = 1; setState('idle', 0.5); }
    if (go || hop) { go = hop = null; setState('idle', 0.5); }
    if (enabled && applyLane()) { updateAcorns(); relayout(); }
    if (perch && R.on) x = R.spot(perch).x - TW / 2;
    x = clamp(x, minX(), maxX()); if (st !== 'fall' && st !== 'held') y = floorY();
  });
  roomBtn.addEventListener('click', () => setPref('toriRoom', !roomWant).catch((e) => toast(e.message, true)));
  setInterval(slowTick, 30 * 1000);
  setInterval(async () => { // 하루가 바뀌면 옷(계절)·함께한 날 다시 읽기
    if (!enabled) return;
    const before = info.appearance.outfit;
    await refreshInfo();
    if (info.appearance.outfit !== before) applyAppearance();
  }, 10 * 60 * 1000);
})();
