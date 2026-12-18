'use strict';
// 토리 (캘린더 안에 사는 도토리 요정) - 메인 프로세스 쪽
// - 상태 저장: userData/tori-state.json (쓰다듬기·대화 횟수, 함께한 날, 대화 기록 50개, 옷)
// - 대화: 이 PC에 설치된 Claude Code(`claude -p`)를 도구 없이 실행. 사용자가 켠 경우에만 일정 제목을 함께 보냄
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { app } = require('electron');

const CHAT_MODEL = 'haiku';
const OUTFITS = { auto: '자동(계절)', spring: '봄', summer: '여름', autumn: '가을', winter: '겨울' };
const LEVELS = [0, 15, 40, 80, 150, 300];
const monthKST = new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Asia/Seoul' });

let state = null;
let sessionId = null; // 일정 공유 여부가 바뀌면 새 대화로 (이전 세션에 일정이 남지 않게)
let sessionShared = false;
let pending = null;

const statePath = () => path.join(app.getPath('userData'), 'tori-state.json');
function todayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

function load() {
  if (state) return state;
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
  } catch {
    /* 처음 실행 */
  }
  s.firstMet = s.firstMet || new Date().toISOString();
  s.pats = Number(s.pats) || 0;
  s.days = Number(s.days) || 0;
  s.chats = Number(s.chats) || 0;
  s.acorns = Number(s.acorns) || 0; // 일정을 완료할 때마다 모으는 도토리
  if (!Object.hasOwn(OUTFITS, s.outfit)) s.outfit = 'auto';
  if (!['s', 'm', 'l'].includes(s.size)) s.size = 'm'; // 토리 크기
  s.messages = Array.isArray(s.messages)
    ? s.messages.filter((m) => m && ['user', 'tori', 'error'].includes(m.role) && typeof m.text === 'string').slice(-50)
    : [];
  s.briefed = typeof s.briefed === 'string' ? s.briefed : ''; // 오늘 아침 브리핑을 한 날짜
  if (s.lastDay !== todayKey()) {
    s.days += 1;
    s.lastDay = todayKey();
  }
  state = s;
  save();
  return state;
}
function save() {
  try {
    fs.writeFileSync(statePath(), JSON.stringify(state, null, 2), 'utf8');
  } catch {
    /* 무시 */
  }
}

function levelOf() {
  const s = load();
  const pts = s.days * 10 + s.pats + s.chats * 2 + s.acorns;
  let lv = 1;
  LEVELS.forEach((t, i) => {
    if (pts >= t) lv = i + 1;
  });
  return { level: lv, points: pts, next: LEVELS[lv] || null };
}

function appearance() {
  const s = load();
  const month = Number(monthKST.format(new Date()));
  const season = ['winter', 'spring', 'summer', 'autumn', 'winter'][Math.floor(month / 3)];
  return { season, outfit: s.outfit === 'auto' ? season : s.outfit, choice: s.outfit };
}

function info() {
  const s = load();
  return {
    pats: s.pats,
    acorns: s.acorns,
    days: s.days,
    briefed: s.briefed,
    size: s.size,
    level: levelOf(),
    appearance: appearance(),
  };
}

// 화면에서 바꿀 수 있는 값만 받음
function update(patch) {
  const s = load();
  if (!patch || typeof patch !== 'object') return info();
  if (Number.isFinite(patch.pats)) s.pats = Math.max(0, Math.floor(patch.pats));
  if (Number.isFinite(patch.acornsAdd)) s.acorns = Math.max(0, s.acorns + Math.max(-5, Math.min(5, Math.floor(patch.acornsAdd))));
  if (typeof patch.briefed === 'string') s.briefed = patch.briefed.slice(0, 10);
  if (typeof patch.outfit === 'string' && Object.hasOwn(OUTFITS, patch.outfit)) s.outfit = patch.outfit;
  if (['s', 'm', 'l'].includes(patch.size)) s.size = patch.size;
  save();
  return info();
}

// ---------- Claude 대화 ----------
function findClaude() {
  const cands = [
    path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
    path.join(process.env.APPDATA || '', 'npm', 'claude.cmd'),
  ];
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  return 'claude';
}

function openLogin() {
  const exe = findClaude();
  spawn('cmd.exe', ['/c', 'start', '"클로드 로그인"', 'cmd', '/k', '"' + exe + '"', 'auth', 'login'], {
    detached: true,
    windowsVerbatimArguments: true,
    stdio: 'ignore',
  }).unref();
}

const CLOTHES = {
  spring: '벚꽃 핀과 분홍 원피스, 크림 가디건',
  summer: '밀짚모자와 세일러 블라우스, 흰 반바지',
  autumn: '버건디 베레모와 머스터드 니트, 체크 치마',
  winter: '라벤더 구름 후드와 달 단추 도토리 코트, 목도리와 장갑',
};

// schedule: 사용자가 "일정 제목 알려주기"를 켰을 때만 화면에서 넘어오는 짧은 목록 (제목·시각만)
function persona(schedule) {
  const now = new Date();
  const a = appearance();
  const lv = levelOf();
  const lines = [
    '너는 "토리"라는 이름의 아기 도토리 요정이다. 사용자의 바탕화면 캘린더 위젯 안에 살고 있다.',
    '사용자는 아동생활시설에서 아이들을 돌보는 선생님이다. 일정 관리를 곁에서 응원하고 말동무가 되며, 물어보면 성실하게 도와준다.',
    '말투: 다정하고 귀여운 존댓말. "~요", "~해요"를 쓰고 가끔 "헤헤", "음~" 같은 감탄사를 쓴다. 이모지는 거의 쓰지 않는다.',
    '보통은 1~3문장으로 대화하고 필요한 설명은 문단으로 나눠 준다. 마크다운은 쓰지 않는다.',
    '모르는 사실을 지어내지 않는다. 인터넷 검색, 파일 작업, 캘린더 일정 추가·수정은 직접 할 수 없다. 일정 추가가 필요하면 위젯 아래 "빠른 추가" 칸에 적어 달라고 안내한다.',
    `한국의 현재 계절은 ${OUTFITS[a.season]}이고, 지금 ${OUTFITS[a.outfit]} 옷(${CLOTHES[a.outfit]})을 입고 있다.`,
    `현재 시각: ${now.toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} (한국 시간). 선생님과 함께한 지 ${state.days}일째, 친밀도 Lv.${lv.level}(최대 6), 모은 도토리 ${state.acorns}개.`,
  ];
  if (schedule) {
    lines.push('아래는 선생님이 보여 주기로 허락한 캘린더 일정이다(제목과 시각만). 물어보면 이것을 바탕으로 답하고, 없는 일정을 지어내지 않는다.');
    lines.push(schedule);
  } else {
    lines.push('선생님의 캘린더 일정 내용은 받지 않았다. 일정에 대해 물으면 위젯 설정에서 "토리에게 일정 제목 알려주기"를 켜면 알 수 있다고 안내한다.');
  }
  return lines.join('\n');
}

function askClaude(text, schedule, signal) {
  return new Promise((resolve) => {
    const dir = path.join(app.getPath('userData'), 'tori-chat');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* 무시 */
    }
    const shared = !!schedule;
    if (shared !== sessionShared) {
      sessionId = null;
      sessionShared = shared;
    }
    const args = ['-p', '--output-format', 'json', '--model', CHAT_MODEL, '--tools', '', '--strict-mcp-config', '--system-prompt', persona(schedule)];
    if (sessionId) args.push('--resume', sessionId);
    let out = '';
    let err = '';
    let done = false;
    let child;
    try {
      child = spawn(findClaude(), args, { cwd: dir, windowsHide: true });
    } catch {
      return resolve({ error: 'missing' });
    }
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* 무시 */
      }
      finish({ error: 'timeout' });
    }, 120000);
    signal.addEventListener(
      'abort',
      () => {
        try {
          child.kill();
        } catch {
          /* 무시 */
        }
        finish({ error: 'cancelled' });
      },
      { once: true },
    );
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', () => finish({ error: 'missing' }));
    child.on('close', () => {
      if (done) return;
      let j = null;
      try {
        j = JSON.parse(out.trim().split('\n').pop());
      } catch {
        /* 아래 처리 */
      }
      const msg = String(j?.result || err || out);
      if (!j || j.is_error || !j.result) {
        if (/not recognized|ENOENT|cannot find/i.test(msg) && !j) return finish({ error: 'missing' });
        if (/auth|log(?:ged)?\s*in|sign\s*in|401/i.test(msg)) return finish({ error: 'login' });
        if (/limit|usage|rate limit|429/i.test(msg)) return finish({ error: 'limit' });
        if (sessionId && /session|resume|conversation/i.test(msg)) sessionId = null;
        return finish({ error: 'unknown' });
      }
      if (j.session_id) sessionId = j.session_id;
      state.chats += 1;
      finish({ text: msg.trim() });
    });
    child.stdin.end(text, 'utf8');
  });
}

const CHAT_ERRORS = {
  missing: '이 PC에서 클로드 코드를 찾지 못했어요. 클로드 코드를 설치하고 로그인해야 토리와 이야기할 수 있어요.',
  login: '클로드 로그인이 필요해요. 토리를 오른쪽 클릭하고 "클로드 로그인"을 눌러 주세요.',
  limit: '클로드 사용량 한도에 도달했어요. 잠시 후 다시 말 걸어 주세요.',
  timeout: '2분 동안 답이 없어 멈췄어요. 다시 보내 주세요.',
  unknown: '답장을 받지 못했어요. 잠시 후 다시 해 주세요.',
};

function remember(role, text) {
  state.messages.push({ role, text });
  state.messages = state.messages.slice(-50);
  save();
}

function history() {
  return { messages: load().messages, thinking: !!pending };
}

// 보내기: 끝나면 {reply, failed} 로 답함
async function send(input, schedule) {
  load();
  if (pending) return { busy: true };
  if (typeof input !== 'string' || !input.trim()) return { empty: true };
  const text = input.trim().slice(0, 2000);
  const sched = typeof schedule === 'string' && schedule.trim() ? schedule.slice(0, 4000) : null;
  const req = (pending = new AbortController());
  remember('user', text);
  const r = await askClaude(text, sched, req.signal).catch(() => ({ error: 'unknown' }));
  if (pending !== req) return { cancelled: true };
  pending = null;
  if (r.error === 'cancelled') return { cancelled: true };
  const answer = r.text || CHAT_ERRORS[r.error] || CHAT_ERRORS.unknown;
  remember(r.text ? 'tori' : 'error', answer);
  return { reply: answer, failed: !r.text };
}

function reset() {
  load();
  const old = pending;
  pending = null;
  if (old) old.abort();
  sessionId = null;
  state.messages = [];
  save();
  return history();
}

module.exports = { load, info, update, appearance, history, send, reset, openLogin, save };
