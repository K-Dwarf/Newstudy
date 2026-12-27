// 토리의 방 - 달력 아래 작은 2.5D 방 (배경 그림 + 창밖 풍경 + 조명 + 도토리 병)
// tori.js 보다 먼저 읽힘. window.ToriRoom 으로 위치 계산과 연출을 제공.
(function () {
  'use strict';
  // 원본 그림(room.png 원본 2172×724) 좌표. 표시할 때 같은 비율로 줄여 씀.
  const ART_W = 2172, ART_H = 724;
  const SPOT = {
    hole: { x0: 1118, x1: 1506, y0: 68, y1: 392 }, // 창 유리 (투명)
    chair: { x: 345, y: 566 },   // 의자 위 앉는 자리 (발/엉덩이 바닥)
    cushion: { x: 1780, y: 578, x0: 1630, x1: 1930 },
    laptop: { x0: 246, x1: 368, y0: 341, y1: 417 },
    lamp: { x: 150, y: 352 },
    shelf: { x: 618, y: 242 },   // 병을 올릴 선반 윗면
    window: { x: 1312 },
    rug: { x: 1040 },
    floorBack: 622, floorFront: 712, // 토리 발이 다닐 수 있는 줄 (뒤 ~ 앞)
  };
  const JAR_H = 132; // 원본 기준 병 높이

  const roomEl = document.getElementById('toriRoom');
  const art = document.getElementById('toriRoomArt');
  const sky = document.getElementById('toriSky');
  const shade = document.getElementById('toriShade');
  const lampGlow = document.getElementById('toriLampGlow');
  const laptopGlow = document.getElementById('toriLaptopGlow');
  const jar = document.getElementById('toriJar');
  const jarFill = document.getElementById('toriJarFill');
  const g = sky.getContext('2d');

  let L = null; // 현재 배치 { top, h, w, s, ox, oy }
  let season = 'winter', acorns = 0;
  let laptopOn = false, nightLamp = true;

  // 방 높이: 창 너비의 1/3 (그림 비율), 100~180px, 창 높이의 27% 이하. 창이 너무 작으면 방 없음
  function heightFor(W, H) {
    if (H < 470 || W < 330) return 0;
    return Math.round(Math.max(100, Math.min(180, W / 3, H * 0.27)));
  }
  // 그림을 방 상자에 꽉 채움(아래·가운데 기준, 넘치는 위/좌우는 잘림)
  function layout(W, H, h) {
    if (!h) { L = null; return null; }
    // 넓은 창에서 위(창문)가 너무 잘리지 않게 확대는 1.1배까지만. 남는 양옆은 벽·바닥 색으로 이어 칠함
    const s = Math.max(h / ART_H, Math.min(W / ART_W, h * 1.1 / ART_H));
    const aw = ART_W * s, ah = ART_H * s;
    L = { top: H - h, h, w: W, s, ox: (W - aw) / 2, oy: h - ah };
    const st = (v) => (L.oy + v * s).toFixed(1) + 'px';
    roomEl.style.background = aw >= W - 1 ? '' : `linear-gradient(#c6835b ${st(0)}, #c6835b ${st(62)}, #fbe4d3 ${st(62)}, #fbe4d3 ${st(378)}, #b8bf92 ${st(378)}, #a9b183 ${st(400)}, #a9b183 ${st(552)}, #de986c ${st(552)})`;
    Object.assign(art.style, { width: aw + 'px', height: ah + 'px', left: L.ox + 'px', top: L.oy + 'px' });
    const dpr = window.devicePixelRatio || 1;
    sky.width = Math.round(W * dpr); sky.height = Math.round(h * dpr);
    sky.style.width = W + 'px'; sky.style.height = h + 'px';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 조명·병 위치
    place(lampGlow, SPOT.lamp.x, SPOT.lamp.y, 260 * s);
    const lp = SPOT.laptop;
    Object.assign(laptopGlow.style, { left: ax(lp.x0) + 'px', top: ay(lp.y0) + 'px', width: (lp.x1 - lp.x0) * s + 'px', height: (lp.y1 - lp.y0) * s + 'px' });
    const jh = JAR_H * s, jw = jh * 166 / 200;
    Object.assign(jar.style, { left: ax(SPOT.shelf.x) - jw / 2 + 'px', top: ay(SPOT.shelf.y) - jh + 'px', width: jw + 'px', height: jh + 'px' });
    jarFill.width = Math.round(jw * dpr); jarFill.height = Math.round(jh * dpr);
    drawJar();
    drawSky(performance.now());
    return L;
  }
  const ax = (v) => L.ox + v * L.s;        // 방 상자 안 x
  const ay = (v) => L.oy + v * L.s;        // 방 상자 안 y
  function place(el, x, y, size) {
    Object.assign(el.style, { left: ax(x) - size / 2 + 'px', top: ay(y) - size / 2 + 'px', width: size + 'px', height: size + 'px' });
  }

  // ---------- 화면 좌표 (창 전체 기준) ----------
  const sx = (v) => ax(v);
  const sy = (v) => L.top + ay(v);
  function footY(depth) { return sy(SPOT.floorBack + (SPOT.floorFront - SPOT.floorBack) * depth); }
  function depthOf(feetY) { return (feetY - sy(SPOT.floorBack)) / ((SPOT.floorFront - SPOT.floorBack) * L.s); }
  function spot(name) {
    const p = SPOT[name];
    if (!p) return null;
    return { x: sx(p.x), y: p.y != null ? sy(p.y) : null, x0: p.x0 != null ? sx(p.x0) : null, x1: p.x1 != null ? sx(p.x1) : null };
  }
  function jarCenter() { const r = jar.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.6 }; }

  // ---------- 시간대·계절 ----------
  // 한 시간대 안에서는 고정 색, 경계 30분은 섞음
  // 계절 × 시간대: 하늘 [위, (가운데), 아래], 먼 언덕, 가까운 언덕 (제미나이 추천 색)
  const PAL = {
    spring: { dawn: [['#b8dcff', '#ffe6ec'], '#9cc58e', '#76a868'], day: [['#8ac8ff', '#ddf2ff'], '#95c287', '#6ea360'], dusk: [['#a88bc8', '#ffa08c', '#ffd6a5'], '#7e6b78', '#5b4a58'], night: [['#1a2247', '#374478'], '#23324d', '#182238'] },
    summer: { dawn: [['#8cd3ff', '#fff4c7'], '#6db378', '#488e58'], day: [['#4da6ff', '#bfe7ff'], '#63ad6e', '#3e854e'], dusk: [['#7b5ea7', '#ff7e6b', '#ffc875'], '#69536e', '#46384f'], night: [['#121b3a', '#243b6b'], '#1b2d42', '#121f30'] },
    autumn: { dawn: [['#a7c4e0', '#f9dfc6'], '#c88d55', '#a6633c'], day: [['#72b2e8', '#dceef8'], '#c4844d', '#9e5c34'], dusk: [['#7c4d79', '#e86f52', '#f7b977'], '#7e4c46', '#593232'], night: [['#1b1b36', '#3c2f54'], '#2b253a', '#1d1829'] },
    winter: { dawn: [['#b9d2ea', '#f2e9f0'], '#cedce8', '#8ea3b8'], day: [['#98c4e6', '#ebf4fa'], '#d7e4f0', '#98acc0'], dusk: [['#6c6f9e', '#e08b93', '#f6c5af'], '#8b7e96', '#5e5269'], night: [['#10172e', '#263558'], '#26334d', '#1a2338'] },
  };
  const TREE = { spring: ['#f4b6c8', '#8a6048'], summer: ['#4f9f5c', '#6d5038'], autumn: ['#e2793f', '#7a5234'], winter: ['#5f8a8b', '#6d5a4c'] };
  function phaseAt(d) {
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 5.5 && h < 7.5) return 'dawn';
    if (h >= 7.5 && h < 17) return 'day';
    if (h >= 17 && h < 19) return 'dusk';
    return 'night';
  }
  function darkness(d) { // 0 낮 ~ 1 밤
    const h = d.getHours() + d.getMinutes() / 60;
    if (h >= 7.5 && h < 17) return 0;
    if (h >= 17 && h < 19.5) return (h - 17) / 2.5;
    if (h >= 19.5 || h < 5) return 1;
    return 1 - (h - 5) / 2.5; // 5~7.5 밝아짐
  }
  function mixHex(a, b, k) {
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const A = p(a), B = p(b);
    return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * k).toString(16).padStart(2, '0')).join('');
  }

  // 날림 효과 (창 안에서만 보임)
  let parts = [];
  function spawn(w, h, init) {
    const kind = { spring: 'petal', summer: 'firefly', autumn: 'leaf', winter: 'snow' }[season];
    return { kind, x: Math.random() * w, y: init ? Math.random() * h : -6, vx: (Math.random() - 0.3) * 8, vy: 6 + Math.random() * 10, r: 1 + Math.random() * 1.6, ph: Math.random() * 6.28 };
  }
  let lastDraw = 0;
  function drawSky(now) {
    if (!L) return;
    const dt = Math.min(0.2, (now - lastDraw) / 1000 || 0); lastDraw = now;
    const d = new Date();
    const ph = phaseAt(d), dark = darkness(d);
    const hx0 = ax(SPOT.hole.x0), hx1 = ax(SPOT.hole.x1), hy0 = ay(SPOT.hole.y0), hy1 = ay(SPOT.hole.y1);
    const w = hx1 - hx0, hh = hy1 - hy0;
    g.clearRect(0, 0, L.w, L.h);
    g.save();
    g.beginPath(); g.rect(hx0, hy0, w, hh); g.clip();
    const pal = PAL[season][ph];
    const grd = g.createLinearGradient(0, hy0, 0, hy1);
    pal[0].forEach((c, i, a) => grd.addColorStop(i / (a.length - 1), c));
    g.fillStyle = grd; g.fillRect(hx0, hy0, w, hh);
    // 해 / 달·별
    if (ph === 'night') {
      g.fillStyle = '#fff6d8';
      for (let i = 0; i < 14; i++) { const sx2 = hx0 + ((i * 53) % 97) / 97 * w, sy2 = hy0 + ((i * 31) % 61) / 61 * hh * 0.55; const tw = 0.5 + 0.5 * Math.sin(now / 700 + i); g.globalAlpha = 0.4 + 0.6 * tw; g.fillRect(sx2, sy2, 1.2, 1.2); }
      g.globalAlpha = 1; g.beginPath(); g.arc(hx0 + w * 0.72, hy0 + hh * 0.26, Math.max(4, w * 0.07), 0, 6.29); g.fill();
      g.fillStyle = pal[0][0]; g.beginPath(); g.arc(hx0 + w * 0.72 + w * 0.03, hy0 + hh * 0.26 - w * 0.02, Math.max(4, w * 0.065), 0, 6.29); g.fill();
    } else {
      g.fillStyle = ph === 'dusk' ? '#ffb070' : ph === 'dawn' ? '#ffd9a0' : '#fff3c4';
      g.globalAlpha = 0.9; g.beginPath(); g.arc(hx0 + w * (ph === 'dusk' ? 0.25 : 0.7), hy0 + hh * (ph === 'day' ? 0.25 : 0.55), Math.max(5, w * 0.08), 0, 6.29); g.fill(); g.globalAlpha = 1;
      // 구름
      g.fillStyle = ph === 'day' ? '#ffffffcc' : '#fff0e4aa';
      const cx = hx0 + ((now / 400) % (w + 60)) - 30;
      const cu = L.s * 4;
      [[0, 0, 7], [7, -2.5, 6], [13, 0.5, 5]].forEach(([dx, dy, r]) => { g.beginPath(); g.ellipse(cx + dx * cu, hy0 + hh * 0.4 + dy * cu, r * cu * 1.5, r * cu * 0.8, 0, 0, 6.29); g.fill(); });
    }
    // 원경 언덕 2겹 + 나무
    const tr0 = TREE[season];
    const tint = (c) => mixHex(c, pal[2], ph === 'night' ? 0.7 : ph === 'dusk' ? 0.35 : 0);
    const hill = (yk, amp, col, off) => {
      g.fillStyle = tint(col); g.beginPath(); g.moveTo(hx0, hy1);
      for (let i = 0; i <= 20; i++) { const px = hx0 + (i / 20) * w; g.lineTo(px, hy0 + hh * yk - Math.sin(i / 20 * 3.2 + off) * hh * amp); }
      g.lineTo(hx1, hy1); g.closePath(); g.fill();
    };
    hill(0.72, 0.08, pal[1], 0.5);
    for (let i = 0; i < 5; i++) {
      const tx = hx0 + w * (0.1 + i * 0.2), ty = hy0 + hh * (0.74 - (i % 2) * 0.04), tr = w * (0.06 + (i % 3) * 0.012);
      g.fillStyle = tint(tr0[1]); g.fillRect(tx - tr * 0.12, ty, tr * 0.24, tr * 0.9);
      if (season === 'winter') { // 눈 덮인 전나무
        g.fillStyle = tint('#5f8a8b'); g.beginPath(); g.moveTo(tx, ty - tr * 1.6); g.lineTo(tx + tr * 0.9, ty + tr * 0.3); g.lineTo(tx - tr * 0.9, ty + tr * 0.3); g.closePath(); g.fill();
        g.fillStyle = tint('#f4f8fc'); g.beginPath(); g.moveTo(tx, ty - tr * 1.6); g.lineTo(tx + tr * 0.4, ty - tr * 0.75); g.lineTo(tx - tr * 0.4, ty - tr * 0.75); g.closePath(); g.fill();
      } else { g.fillStyle = tint(tr0[0]); g.beginPath(); g.arc(tx, ty - tr * 0.2, tr, 0, 6.29); g.fill(); }
    }
    hill(0.86, 0.05, pal[2], 2);
    // 날림
    const want = season === 'summer' ? (dark > 0.5 ? 8 : 0) : 14;
    while (parts.length < want) parts.push(spawn(w, hh, true));
    if (parts.length > want) parts.length = want;
    parts.forEach((p, i) => {
      p.ph += dt * 2;
      if (p.kind === 'firefly') { p.x += Math.sin(p.ph) * 6 * dt; p.y += Math.cos(p.ph * 0.7) * 4 * dt; if (p.y < hh * 0.4) p.y = hh * 0.4; }
      else { p.x += (p.vx + Math.sin(p.ph) * 6) * dt; p.y += p.vy * dt * (p.kind === 'snow' ? 0.7 : 1); }
      if (p.y > hh + 6 || p.x < -10 || p.x > w + 10) parts[i] = spawn(w, hh, false);
      const px = hx0 + p.x, py = hy0 + p.y;
      if (p.kind === 'snow') { g.fillStyle = '#ffffff'; g.beginPath(); g.arc(px, py, p.r, 0, 6.29); g.fill(); }
      else if (p.kind === 'petal') { g.fillStyle = '#f7b8cc'; g.beginPath(); g.ellipse(px, py, p.r * 1.6, p.r, p.ph, 0, 6.29); g.fill(); }
      else if (p.kind === 'leaf') { g.fillStyle = i % 2 ? '#e07a3c' : '#d9a23b'; g.beginPath(); g.ellipse(px, py, p.r * 1.8, p.r, p.ph, 0, 6.29); g.fill(); }
      else { g.globalAlpha = 0.5 + 0.5 * Math.sin(p.ph * 3); g.fillStyle = '#fff59a'; g.beginPath(); g.arc(px, py, 1.4, 0, 6.29); g.fill(); g.globalAlpha = 1; }
    });
    g.restore();
    // 방 조명
    shade.style.opacity = (dark * 0.46).toFixed(3);
    lampGlow.style.opacity = nightLamp ? (Math.max(0, dark - 0.15) * 1.1).toFixed(3) : '0';
    laptopGlow.classList.toggle('on', laptopOn);
    roomEl.dataset.dark = dark > 0.6 ? '1' : '';
  }

  // ---------- 도토리 병 ----------
  function drawJar() {
    const c = jarFill, k = c.getContext('2d');
    const W2 = c.width, H2 = c.height;
    k.clearRect(0, 0, W2, H2);
    const n = Math.min(acorns, 18);
    if (!n) return;
    // 병 안쪽(대략 원형 몸통): 가로 14~86%, 세로 45~92%
    const left = W2 * 0.16, right = W2 * 0.84, bottom = H2 * 0.9, top = H2 * 0.42;
    const r = (right - left) / 8.5;
    let i = 0;
    for (let row = 0; i < n && bottom - r - row * r * 1.4 > top; row++) {
      const yy = bottom - r - row * r * 1.4;
      const inset = row < 1 ? r * 0.7 : 0; // 둥근 바닥
      for (let xx = left + r + inset + (row % 2) * r * 0.8; xx < right - r - inset && i < n; xx += r * 1.75, i++) acorn(k, xx, yy, r, (row * 7 + i) % 5);
    }
  }
  function acorn(k, x, y, r, v) {
    k.save(); k.translate(x, y); k.rotate((v - 2) * 0.18);
    k.fillStyle = '#c98a4f'; k.strokeStyle = '#5a3624'; k.lineWidth = Math.max(1, r * 0.18);
    k.beginPath(); k.ellipse(0, r * 0.15, r * 0.78, r * 0.9, 0, 0, 6.29); k.fill(); k.stroke();
    k.fillStyle = '#8b5a36'; k.beginPath(); k.ellipse(0, -r * 0.42, r * 0.92, r * 0.46, 0, 0, 6.29); k.fill(); k.stroke();
    k.restore();
  }

  window.ToriRoom = {
    el: roomEl, heightFor, layout, footY, depthOf, spot, jarCenter, drawSky,
    get on() { return !!L; },
    get season() { return season; },
    get box() { return L; },
    setSeason(s) { if (s !== season) { season = s; parts = []; } },
    setAcorns(n) { acorns = Math.max(0, n | 0); if (L) drawJar(); },
    setLaptop(on) { laptopOn = !!on; },
    setLamp(on) { nightLamp = !!on; },
    get lamp() { return nightLamp; },
    darkness: () => darkness(new Date()),
  };
})();
