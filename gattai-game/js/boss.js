// ラスボス戦（棒人間の格闘）。段階6どうしが合体すると始まるご褒美イベント
//   - 操作: ←→ で移動、パンチ・キック（キーボードは ←→ と Z / X）
//   - ボスの体力が20%を切るか、45秒たつと、セリフ → 顔のカットイン → 必殺技でプレイヤーは必ず負ける
//   - 下手だと必殺技の前に普通にやられる（そのときも負け）
//   - 負けたら、ボスに与えたダメージに応じてボーナス点（最大+100）を返す
window.BossBattle = (() => {
  const W = 360, H = 420;
  const FLOOR = 372;            // 地面の高さ
  const TIME_LIMIT = 45000;     // これをすぎると必殺技
  const SPECIAL_AT = 20;        // ボスの体力がこれを切ると必殺技
  const MAX_BONUS = 300; // 合体の点を増やしたので、前の100から3倍にして重みを保つ
  const LINES = [
    '本気を出す時が来たようだな…',
    'ここまでよくがんばった。だが…',
    'ふふふ…遊びは終わりだ',
    'その程度か？ では見せてやろう',
    'わたしを怒らせたな…！',
  ];
  const TIMEOUT_LINE = '待ちくたびれたぞ…終わりにしよう';
  const KO_LINE = 'まだまだだな';
  const SPECIALS = ['ファイナル・ドーン！！'];
  const MOVES = {
    punch: { dur: 260, hitAt: 110, range: 62, dmg: [5, 7], push: 10 },
    kick: { dur: 420, hitAt: 200, range: 78, dmg: [8, 11], push: 16 },
  };
  // ステージの色（段階の色。写真がない観客用）
  const STAGE_COLORS = ['#ff4d8d', '#ff8a00', '#22b35e', '#1e90ff', '#8b4dff', '#d4a000'];

  const root = document.getElementById('battle');
  const canvas = document.getElementById('battle-canvas');
  const ctx = canvas.getContext('2d');
  const resultEl = document.getElementById('battle-result');
  const resultMsg = document.getElementById('battle-msg');
  const bonusEl = document.getElementById('battle-bonus');
  const backBtn = document.getElementById('battle-back');

  let scale = 1, dpr = 1;
  let rafId = null, last = 0;
  let resolveFn = null;
  let s = null; // 1回の戦いの状態

  // ---- 効果音（Web Audio。ボタンを押したときに有効化） ----
  let ac = null;
  function unlock() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ac = new AC();
    }
    if (ac && ac.state === 'suspended') ac.resume();
  }
  function tone(freq, dur, type = 'square', vol = 0.08, delay = 0, slide = 1) {
    if (!ac) return;
    const t = ac.currentTime + delay;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(ac.destination);
    o.start(t); o.stop(t + dur);
  }
  const Sfx = {
    swing: () => tone(500, 0.06, 'triangle', 0.05, 0, 1.6),
    hit: () => { tone(160, 0.1, 'square', 0.1, 0, 0.5); tone(90, 0.12, 'sawtooth', 0.06); },
    hurt: () => tone(240, 0.12, 'sawtooth', 0.08, 0, 0.6),
    talk: () => [0, 0.12, 0.24].forEach(d => tone(110, 0.1, 'square', 0.05, d)),
    cutin: () => { tone(220, 0.5, 'sawtooth', 0.08, 0, 4); tone(330, 0.5, 'square', 0.05, 0.05, 3); },
    boom: () => { tone(70, 0.7, 'sawtooth', 0.16, 0, 0.3); tone(50, 0.9, 'square', 0.1, 0.05, 0.4); },
    lose: () => [392, 349, 311, 262].forEach((f, i) => tone(f, 0.28, 'triangle', 0.1, 0.2 + i * 0.22)),
  };

  // ---- 画面サイズ ----
  function resize() {
    const pad = root.querySelector('.battle-pad');
    const maxW = Math.min(window.innerWidth, 560);
    const maxH = window.innerHeight - pad.offsetHeight - 8;
    scale = Math.max(0.5, Math.min(maxW / W, maxH / H));
    dpr = window.devicePixelRatio || 1;
    canvas.style.width = W * scale + 'px';
    canvas.style.height = H * scale + 'px';
    canvas.width = Math.round(W * scale * dpr);
    canvas.height = Math.round(H * scale * dpr);
  }

  // ---- 観客（段階1〜6の写真。小さめ・暗め・ぼかし） ----
  function makeAudience(images) {
    const pool = [];
    for (let i = 1; i <= 6; i++) for (const img of (images && images['stage' + i]) || []) pool.push({ img, stage: i });
    const list = [];
    const rows = [{ y: 112, n: 9, size: 30 }, { y: 150, n: 8, size: 34 }];
    rows.forEach((row, ri) => {
      for (let i = 0; i < row.n; i++) {
        const pick = pool.length ? pool[Math.floor(Math.random() * pool.length)] : { img: null, stage: 1 + Math.floor(Math.random() * 6) };
        const x = (W / row.n) * (i + 0.5) + (ri ? 0 : 8) + (Math.random() - 0.5) * 8;
        const size = row.size * (0.9 + Math.random() * 0.2);
        list.push({ x, y: row.y, size, img: pick.img, stage: pick.stage, sprite: audienceSprite(pick.img, pick.stage, size), phase: Math.random() * 6.28, speed: 0.004 + Math.random() * 0.004 });
      }
    });
    return list;
  }
  // 暗くしてぼかした小さな絵を作る（Safari の canvas はぼかしフィルタがないので、小さく描いて拡大してぼかす）
  function audienceSprite(img, stage, size) {
    const px = Math.ceil(size * dpr * scale);
    const small = document.createElement('canvas');
    small.width = small.height = Math.max(4, Math.round(px / 3));
    const sg = small.getContext('2d');
    if (img) {
      const k = Math.min(small.width / img.naturalWidth, small.height / img.naturalHeight);
      const w = img.naturalWidth * k, h = img.naturalHeight * k;
      if (!img.hull) { // 切り抜きがない写真は丸く
        sg.beginPath();
        sg.arc(small.width / 2, small.height / 2, small.width / 2, 0, Math.PI * 2);
        sg.clip();
      }
      sg.drawImage(img, (small.width - w) / 2, (small.height - h) / 2, w, h);
    } else {
      sg.fillStyle = STAGE_COLORS[stage - 1];
      sg.beginPath();
      sg.arc(small.width / 2, small.height / 2, small.width / 2 - 1, 0, Math.PI * 2);
      sg.fill();
    }
    sg.globalCompositeOperation = 'source-atop';
    sg.fillStyle = 'rgba(20,10,40,.4)';
    sg.fillRect(0, 0, small.width, small.height);
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(small, 0, 0, px, px);
    return c;
  }

  // ---- 戦いの開始と終了 ----
  function newFighter(x, facing, hp) {
    return { x, facing, hp, act: null, hurtT: -1e9, walkT: 0, moving: false, vx: 0, fly: null };
  }

  // face: ボスの顔（切り抜き済みの Image、なければ null）。images: 段階ごとの写真（観客用）
  function start({ face, images }) {
    return new Promise((resolve) => {
      resolveFn = resolve;
      root.hidden = false;
      resultEl.hidden = true;
      resize();
      s = {
        t: 0,
        phase: 'fight',      // fight → talk → cutin → finish → result / fight → ko → result
        phaseT: 0,
        face,
        player: newFighter(110, 1, 100),
        boss: newFighter(250, -1, 100),
        bossNextAttack: 1200,
        bossRetreatUntil: 0,
        line: '',
        special: SPECIALS[Math.floor(Math.random() * SPECIALS.length)],
        audience: makeAudience(images),
        cheerT: -1e9,
        shake: 0,
        sparks: [],
        input: { left: false, right: false },
      };
      last = performance.now();
      if (rafId === null) rafId = requestAnimationFrame(loop);
    });
  }

  function stop() {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    root.hidden = true;
    s = null;
    resolveFn = null;
    resetZoom();
  }

  function finish() {
    const damage = 100 - Math.max(0, s.boss.hp);
    const bonus = Math.min(MAX_BONUS, Math.round(damage * 3.75));
    const res = { bonus };
    const r = resolveFn;
    stop();
    if (r) r(res);
  }
  // 拡大されていたら、表示の設定をいったん別の値に書き換えて等倍に戻させる（少し待ってから元の設定へ）
  let zoomFixing = false;
  function resetZoom() {
    const vv = window.visualViewport;
    if (!vv || vv.scale <= 1.01 || zoomFixing) return;
    const meta = document.querySelector('meta[name=viewport]');
    const c = meta.content;
    zoomFixing = true;
    meta.content = 'width=device-width, initial-scale=1.0001, maximum-scale=1.0001, user-scalable=no, viewport-fit=cover';
    setTimeout(() => { meta.content = c; zoomFixing = false; }, 300);
  }
  // 戦いの途中で拡大されても、すぐ戻す
  if (window.visualViewport) visualViewport.addEventListener('resize', () => { if (!root.hidden) resetZoom(); });
  backBtn.addEventListener('click', () => { if (s && s.phase === 'result') finish(); });

  // ---- 操作 ----
  function attack(f, kind) {
    if (f.act || s.t - f.hurtT < 220) return false;
    f.act = { kind, t: 0, done: false };
    Sfx.swing();
    return true;
  }
  function bindHold(id, key) {
    const b = document.getElementById(id);
    const on = (e) => { e.preventDefault(); unlock(); if (s) s.input[key] = true; };
    const off = () => { if (s) s.input[key] = false; };
    b.addEventListener('pointerdown', on);
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => b.addEventListener(ev, off));
  }
  function bindTap(id, kind) {
    document.getElementById(id).addEventListener('pointerdown', (e) => {
      e.preventDefault();
      unlock();
      if (s && s.phase === 'fight') attack(s.player, kind);
    });
  }
  bindHold('bt-left', 'left');
  bindHold('bt-right', 'right');
  bindTap('bt-punch', 'punch');
  bindTap('bt-kick', 'kick');
  // 長押しでメニューや拡大が出ないように
  root.addEventListener('contextmenu', e => e.preventDefault());
  // iPhone の Safari は拡大禁止の設定を無視して、連打を「ダブルタップで拡大」と受け取る。
  // ボス戦の画面では指を離したときの既定の動き（拡大・クリック合成）を止める（もどるボタンだけは通す）
  root.addEventListener('touchend', (e) => {
    if (e.target.closest && e.target.closest('button') === backBtn) return;
    e.preventDefault();
  }, { passive: false });
  root.addEventListener('dblclick', e => e.preventDefault());
  document.addEventListener('gesturestart', (e) => { if (!root.hidden) e.preventDefault(); }); // ボス戦の間は2本指の拡大も止める
  window.addEventListener('keydown', (e) => {
    if (!s) return;
    unlock();
    if (e.key === 'ArrowLeft') s.input.left = true;
    if (e.key === 'ArrowRight') s.input.right = true;
    if (s.phase === 'fight' && (e.key === 'z' || e.key === 'Z')) attack(s.player, 'punch');
    if (s.phase === 'fight' && (e.key === 'x' || e.key === 'X')) attack(s.player, 'kick');
  });
  window.addEventListener('keyup', (e) => {
    if (!s) return;
    if (e.key === 'ArrowLeft') s.input.left = false;
    if (e.key === 'ArrowRight') s.input.right = false;
  });
  window.addEventListener('resize', () => {
    if (!s) return;
    resize();
    for (const a of s.audience) a.sprite = audienceSprite(a.img, a.stage, a.size); // 解像度に合わせて作り直す
  });

  // ---- 進行 ----
  const rand = ([a, b]) => a + Math.random() * (b - a);
  function setPhase(p) { s.phase = p; s.phaseT = 0; }

  function update(dt) {
    s.t += dt;
    s.phaseT += dt;
    const { player: P, boss: B } = s;
    s.shake = Math.max(0, s.shake - dt * 0.03);
    s.sparks = s.sparks.filter(k => s.t - k.born < 300);

    if (s.phase === 'fight') {
      // プレイヤーの移動
      const dir = (s.input.right ? 1 : 0) - (s.input.left ? 1 : 0);
      P.moving = dir !== 0 && !P.act;
      if (P.moving) { P.x += dir * 0.16 * dt; P.walkT += dt; }
      // ボスの動き: 近づいて、ときどき攻撃。たまに下がる（前半は互角〜プレイヤー優勢）
      const dist = Math.abs(B.x - P.x);
      B.moving = false;
      if (!B.act && s.t - B.hurtT > 300) {
        if (s.t < s.bossRetreatUntil) {
          B.x += Math.sign(B.x - P.x) * 0.07 * dt; B.moving = true; B.walkT += dt;
        } else if (dist > 66) {
          B.x += Math.sign(P.x - B.x) * 0.085 * dt; B.moving = true; B.walkT += dt;
        } else if (s.t >= s.bossNextAttack) {
          attack(B, Math.random() < 0.6 ? 'punch' : 'kick');
          s.bossNextAttack = s.t + rand([900, 1700]);
        }
      }
      // 向きと、重なりすぎないように
      P.facing = B.x >= P.x ? 1 : -1;
      B.facing = -P.facing;
      clampFighters();
      stepAttack(P, B, true);
      stepAttack(B, P, false);
      if (P.hp <= 0) {
        P.hp = 0; P.act = null;
        s.line = KO_LINE;
        P.fly = { vx: -P.facing * 0.12, vy: -0.35, rot: 0 };
        Sfx.lose();
        setPhase('ko');
      } else if (B.hp < SPECIAL_AT || s.t >= TIME_LIMIT) {
        s.line = B.hp < SPECIAL_AT ? LINES[Math.floor(Math.random() * LINES.length)] : TIMEOUT_LINE;
        P.act = B.act = null; P.moving = B.moving = false;
        Sfx.talk();
        setPhase('talk');
      }
    } else if (s.phase === 'talk') {
      if (s.phaseT > 2400) { Sfx.cutin(); setPhase('cutin'); }
    } else if (s.phase === 'cutin') {
      if (s.phaseT > 1700) {
        setPhase('finish');
        B.act = { kind: 'kick', t: 0, done: true, special: true };
      }
    } else if (s.phase === 'finish') {
      // ボスが一気に間合いをつめて、プレイヤーを吹き飛ばす
      if (s.phaseT < 250) B.x += (P.x + P.facing * 40 - B.x) * Math.min(1, dt * 0.02);
      if (!P.fly && s.phaseT >= 250) {
        P.fly = { vx: B.facing * 0.5, vy: -0.6, rot: 0 }; // ボスの向いている方へ吹き飛ぶ
        P.hp = 0;
        s.shake = 14;
        Sfx.boom();
        addSparks(P.x, FLOOR - 80, 14);
      }
      if (s.phaseT > 600 && s.phaseT - dt <= 600) Sfx.lose();
      if (s.phaseT > 2200) showResult('やっぱり勝てなかった…');
    } else if (s.phase === 'ko') {
      if (s.phaseT > 3000) showResult('やられてしまった…');
    }
    // ふっとび
    for (const f of [P, B]) {
      if (!f.fly) continue;
      f.x += f.fly.vx * dt;
      f.fly.vy += 0.0016 * dt;
      f.fly.y = (f.fly.y || 0) + f.fly.vy * dt;
      f.fly.rot += f.fly.vx * dt * 0.02;
      if (f.fly.y > 0 && s.phase === 'ko') { f.fly.y = 0; f.fly.vx = 0; f.fly.vy = 0; } // ふつうのKOはその場に倒れる
    }
    if (B.act && B.act.special) B.act.t += dt;
  }

  function clampFighters() {
    const { player: P, boss: B } = s;
    P.x = Math.max(28, Math.min(W - 28, P.x));
    B.x = Math.max(28, Math.min(W - 28, B.x));
    const gap = 38;
    if (Math.abs(B.x - P.x) < gap) {
      const mid = (B.x + P.x) / 2, sgn = B.x >= P.x ? 1 : -1;
      B.x = mid + (sgn * gap) / 2;
      P.x = mid - (sgn * gap) / 2;
    }
  }

  function stepAttack(f, target, isPlayer) {
    if (!f.act) return;
    const mv = MOVES[f.act.kind];
    f.act.t += s.lastDt;
    if (!f.act.done && f.act.t >= mv.hitAt) {
      f.act.done = true;
      const dist = (target.x - f.x) * f.facing;
      if (dist > 0 && dist <= mv.range) {
        const dmg = Math.round(rand(mv.dmg));
        target.hp -= dmg;
        target.hurtT = s.t;
        target.act = null;
        target.x += f.facing * mv.push;
        addSparks((f.x + target.x) / 2 + f.facing * 10, FLOOR - (f.act.kind === 'kick' ? 62 : 92), 6);
        s.shake = Math.max(s.shake, f.act.kind === 'kick' ? 5 : 3);
        if (isPlayer) {
          Sfx.hit();
          s.cheerT = s.t; // 観客が沸く
          if (Math.random() < 0.25) s.bossRetreatUntil = s.t + rand([300, 700]); // ボスがひるんで下がる
        } else {
          Sfx.hurt();
        }
      }
    }
    if (f.act.t >= mv.dur) f.act = null;
  }

  function addSparks(x, y, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 0.05 + Math.random() * 0.15;
      s.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, born: s.t });
    }
  }

  function showResult(msg) {
    if (s.phase === 'result') return;
    setPhase('result');
    const damage = 100 - Math.max(0, s.boss.hp);
    const bonus = Math.min(MAX_BONUS, Math.round(damage * 3.75));
    resultMsg.textContent = msg;
    bonusEl.textContent = bonus > 0 ? `ボスに ${damage} ダメージ！ ボーナス +${bonus}点` : 'ボスにダメージを与えられなかった';
    resultEl.hidden = false;
  }

  // ---- 描画 ----
  function draw() {
    const k = scale * dpr;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const sh = s.shake ? (Math.random() - 0.5) * s.shake : 0;
    ctx.save();
    ctx.translate(sh, sh * 0.5);
    drawStage();
    drawFighter(s.player, false);
    drawFighter(s.boss, true);
    // 火花
    for (const k2 of s.sparks) {
      const age = s.t - k2.born;
      ctx.fillStyle = `rgba(255,220,80,${1 - age / 300})`;
      ctx.beginPath();
      ctx.arc(k2.x + k2.vx * age, k2.y + k2.vy * age, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    drawHud();
    if (s.phase === 'talk' || (s.phase === 'ko' && s.phaseT > 1300)) drawBubble(s.line);
    if (s.phase === 'cutin') drawCutin();
    if (s.phase === 'finish') {
      if (s.phaseT >= 250 && s.phaseT < 450) { ctx.fillStyle = `rgba(255,255,255,${1 - (s.phaseT - 250) / 200})`; ctx.fillRect(0, 0, W, H); }
      if (s.phaseT > 700) bigText('K.O.', '#ffd23f');
    }
    if (s.phase === 'ko' && s.phaseT > 300 && s.phaseT < 1300) bigText('K.O.', '#ffd23f'); // 消えてからセリフ
  }

  function drawStage() {
    // 背景（夜のリング）
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#241a3a');
    g.addColorStop(1, '#3a2850');
    ctx.fillStyle = g;
    ctx.fillRect(-20, -20, W + 40, H + 40);
    // 観客席
    ctx.fillStyle = '#2d2244';
    ctx.fillRect(-20, 92, W + 40, 92);
    const cheering = s.t - s.cheerT < 500;
    const scared = s.phase === 'talk' || s.phase === 'cutin' || s.phase === 'finish';
    for (const a of s.audience) {
      let dy = -Math.abs(Math.sin(s.t * a.speed + a.phase)) * 4;
      if (cheering) dy -= Math.sin(((s.t - s.cheerT) / 500) * Math.PI) * 10;
      const dx = scared ? (Math.random() - 0.5) * 2 : 0;
      ctx.globalAlpha = 0.85;
      ctx.drawImage(a.sprite, a.x - a.size / 2 + dx, a.y - a.size / 2 + dy, a.size, a.size);
    }
    ctx.globalAlpha = 1;
    // 床
    ctx.fillStyle = '#5a4570';
    ctx.fillRect(-20, FLOOR, W + 40, H - FLOOR + 20);
    ctx.strokeStyle = '#8a6fb0';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-20, FLOOR); ctx.lineTo(W + 20, FLOOR); ctx.stroke();
    // ロープ
    ctx.strokeStyle = 'rgba(255,90,120,.7)';
    for (const y of [FLOOR - 110, FLOOR - 70]) { ctx.beginPath(); ctx.moveTo(-20, y); ctx.lineTo(W + 20, y); ctx.stroke(); }
  }

  // 棒人間。ボスは頭が写真で大きめ
  function drawFighter(f, isBoss) {
    const hurt = s.t - f.hurtT < 220;
    const color = isBoss ? '#ffb3c1' : '#bfe3ff';
    const x = f.x, d = f.facing;
    const lean = hurt ? -d * 8 : f.act ? d * 4 : 0;
    const bob = f.moving ? Math.abs(Math.sin(f.walkT * 0.015)) * 3 : Math.sin(s.t * 0.004) * 1.5;
    ctx.save();
    if (f.fly) {
      ctx.translate(x, FLOOR - 50 + f.fly.y);
      ctx.rotate(s.phase === 'ko' ? Math.min(Math.PI / 2, s.phaseT * 0.004) * -d : f.fly.rot);
      ctx.translate(-x, -(FLOOR - 50));
    }
    const hipY = FLOOR - 48 - bob * 0.3, shoulderY = FLOOR - 92 - bob, headY = shoulderY - (isBoss ? 30 : 18);
    const hipX = x, shX = x + lean;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = hurt && Math.floor(s.t / 60) % 2 ? '#ffffff' : color;
    ctx.lineWidth = 6;
    // 足
    const swing = f.moving ? Math.sin(f.walkT * 0.015) * 12 : 0;
    const kicking = f.act && f.act.kind === 'kick' ? kickAmt(f) : 0;
    line(hipX, hipY, hipX - swing - d * 6, FLOOR);
    if (kicking > 0) line(hipX, hipY, hipX + d * (14 + 44 * kicking), hipY - 4 - 16 * kicking);
    else line(hipX, hipY, hipX + swing + d * 6, FLOOR);
    // 体
    line(hipX, hipY, shX, shoulderY);
    // 腕
    const punching = f.act && f.act.kind === 'punch' ? punchAmt(f) : 0;
    line(shX, shoulderY + 4, shX - d * 14, shoulderY + 28);
    if (punching > 0) line(shX, shoulderY + 4, shX + d * (16 + 38 * punching), shoulderY + 2);
    else line(shX, shoulderY + 4, shX + d * 16, shoulderY + 22 - (f.act ? 10 : 0));
    // 頭
    if (isBoss) drawBossHead(shX, headY, 30, hurt);
    else {
      ctx.fillStyle = '#241a3a';
      ctx.beginPath();
      ctx.arc(shX, headY, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke(); // 顔なし
    }
    ctx.restore();
  }
  const punchAmt = f => Math.sin(Math.min(1, f.act.t / MOVES.punch.dur) * Math.PI);
  const kickAmt = f => Math.sin(Math.min(1, f.act.t / MOVES.kick.dur) * Math.PI);
  function line(x1, y1, x2, y2) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }

  function drawBossHead(x, y, r, hurt) {
    if (s.face) {
      const img = s.face;
      const k = (r * 2.1) / Math.max(img.naturalWidth, img.naturalHeight);
      const w = img.naturalWidth * k, h = img.naturalHeight * k;
      ctx.save();
      if (!img.hull) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip(); }
      ctx.drawImage(img, x - w / 2, y - h / 2, w, h);
      ctx.restore();
      if (hurt) { ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
    } else {
      // 写真がないときの仮の顔（こわい顔）
      ctx.fillStyle = '#7a2d3b';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
      line(x - 16, y - 12, x - 5, y - 6); line(x + 16, y - 12, x + 5, y - 6);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(x - 9, y - 1, 3.5, 0, 7); ctx.arc(x + 9, y - 1, 3.5, 0, 7); ctx.fill();
      line(x - 10, y + 14, x + 10, y + 12);
    }
  }

  function drawHud() {
    const bar = (x, w, hp, label, right) => {
      ctx.fillStyle = 'rgba(0,0,0,.45)';
      ctx.fillRect(x, 16, w, 14);
      const fw = (w - 4) * Math.max(0, hp) / 100;
      ctx.fillStyle = hp < SPECIAL_AT ? '#ff5d5d' : right ? '#ff9db0' : '#7cc7ff';
      ctx.fillRect(right ? x + 2 + (w - 4 - fw) : x + 2, 18, fw, 10);
      ctx.fillStyle = '#fff';
      ctx.font = '800 13px system-ui, sans-serif';
      ctx.textAlign = right ? 'right' : 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(label, right ? x + w : x, 36);
    };
    bar(12, 150, s.player.hp, 'あなた', false);
    bar(W - 162, 150, s.boss.hp, 'ラスボス', true);
    ctx.fillStyle = '#ffd23f';
    ctx.font = '900 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('VS', W / 2, 14);
    if (s.phase === 'fight' && s.t < 1500) bigText('FIGHT!', '#ffffff', 1 - s.t / 1500);
  }

  function drawBubble(text) {
    const B = s.boss;
    ctx.save();
    ctx.font = '800 16px system-ui, sans-serif';
    const tw = Math.min(W - 40, ctx.measureText(text).width + 28);
    const bx = Math.max(16, Math.min(W - 16 - tw, B.x - tw / 2)), by = FLOOR - 205;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, tw, 40, 12) : ctx.rect(bx, by, tw, 40);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(B.x - 8, by + 40); ctx.lineTo(B.x + 8, by + 40); ctx.lineTo(B.x, by + 54);
    ctx.fill();
    ctx.fillStyle = '#241a3a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + tw / 2, by + 21, tw - 16);
    ctx.restore();
  }

  // 顔が画面いっぱいに出るカットイン
  function drawCutin() {
    const t = s.phaseT / 1700;
    ctx.save();
    ctx.fillStyle = 'rgba(10,0,20,.85)';
    ctx.fillRect(0, 0, W, H);
    // 集中線
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2 + s.t * 0.0004;
      const r1 = 150 + ((i * 37 + s.t * 0.3) % 60);
      line(W / 2 + Math.cos(a) * r1, H / 2 + Math.sin(a) * r1, W / 2 + Math.cos(a) * 400, H / 2 + Math.sin(a) * 400);
    }
    // 顔（右から飛びこんで、少しずつ大きくなる）
    const slide = Math.min(1, t * 4);
    const ease = 1 - Math.pow(1 - slide, 3);
    const cx = W / 2 + (1 - ease) * W, cy = H / 2 - 10;
    const r = 140 + t * 30;
    drawBossHead(cx, cy, r, false);
    // 技の名前
    if (t > 0.3) {
      ctx.font = '900 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#3a0010';
      ctx.fillStyle = '#ffd23f';
      const y = H - 70;
      ctx.strokeText('必殺！', W / 2, y - 34);
      ctx.fillText('必殺！', W / 2, y - 34);
      ctx.strokeText(s.special, W / 2, y, W - 24);
      ctx.fillText(s.special, W / 2, y, W - 24);
    }
    ctx.restore();
  }

  function bigText(text, color, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, alpha);
    ctx.font = '900 48px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#241a3a';
    ctx.strokeText(text, W / 2, H / 2 - 40);
    ctx.fillStyle = color;
    ctx.fillText(text, W / 2, H / 2 - 40);
    ctx.restore();
  }

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (!s) return;
    const dt = Math.min(50, now - last);
    last = now;
    s.lastDt = dt;
    if (s.phase !== 'result') update(dt);
    draw();
  }

  // テスト用フック
  window.__boss = {
    get phase() { return s && s.phase; },
    get hp() { return s && [s.player.hp, s.boss.hp]; },
    get t() { return s && s.t; },
    setBossHp: (v) => { if (s) s.boss.hp = v; },
    setPlayerHp: (v) => { if (s) s.player.hp = v; },
    skipTime: (ms) => { if (s) s.t += ms; },
  };

  return { start, stop };
})();
