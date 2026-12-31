/* 词句接龙 · 游戏内核（v2）
 * 三档：k（幼儿园：词语接龙）/ g1（小学1-3：成语+诗词上下句）/ g2（小学4-6：成语+歇后语+飞花令）
 * 单人模式：3 回合，每回合一种题型；说/点「不懂」讲解后回原题。
 * 全车游玩模式：语音抢答，题目出来直接开口答，答对就夸 +10 分；不显示「可抢答」状态；家长可开进阶座位归属。
 * 无登录、无网络依赖、离线可玩；进度存 localStorage。
 */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const LS_KEY = 'car-word-chain-v1';
  const LS_SET = 'car-word-chain-settings-v1';
  const LS_FAM = 'car-word-chain-family-v1';

  // ---------- 音效 ----------
  let ac = null;
  function beep(freq, dur, type) {
    try {
      if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.12, ac.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
      o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + dur + 0.02);
    } catch (e) {}
  }
  const sfx = {
    ok() { beep(660, .12, 'triangle'); setTimeout(() => beep(880, .16, 'triangle'), 90); },
    bad() { beep(200, .22, 'sawtooth'); },
    star() { [660, 880, 1100].forEach((f, i) => setTimeout(() => beep(f, .14, 'triangle'), i * 110)); },
    tap() { beep(520, .05, 'sine'); }
  };

  // ---------- TTS：优先播放「神经网络语音包」（edge-tts 预生成，自然好听，随游戏离线打包）；
  //           语音包里没有的句子退回浏览器 SpeechSynthesis ----------
  const VOICE = {
    audio: null, speaking: false, enabled: true, rate: 1,
    pack: (typeof window !== 'undefined' && window.VOICE_PACK) ? window.VOICE_PACK : {},
    has(key) { return !!(this.pack && this.pack[key]); },
    speakKey(key, onEnd, fallbackText) {
      let done = false; const finish = () => { if (!done) { done = true; this.speaking = false; onEnd && onEnd(); } };
      try {
        if (!this.enabled || !this.has(key)) { if (fallbackText) SpeechSynthesisTTS.speak(fallbackText, finish); else finish(); return; }
        this.stop();
        const a = new Audio(this.pack[key]);
        try { a.playbackRate = Math.max(0.7, Math.min(1.3, this.rate || 1)); } catch (e) {}
        this.audio = a; this.speaking = true;
        a.onended = finish; a.onerror = finish;
        const p = a.play();
        if (p && p.catch) p.catch(() => finish());
        setTimeout(finish, 15000);
      } catch (e) { finish(); }
    },
    stop() { try { if (this.audio) { this.audio.pause(); this.audio = null; } } catch (e) {} this.speaking = false; }
  };

  // ---------- 浏览器 TTS（兜底：语音包里没有的句子/系统朗读） ----------
  const TTS = {
    enabled: true, rate: 1, voiceName: '', voice: null, speaking: false, _voices: [],
    preferred: ['Xiaoxiao', 'Xiaoyi', 'Yunxi', 'Yunyang', 'Yunjian', '晓晓', '晓伊', '云希', '云扬', 'Tingting', '婷婷', 'Meijia', '美佳', 'Lili', 'Google 普通话', 'Sinji', 'Sin-ji', 'Premium', 'Natural'],
    getSupported() { try { return 'speechSynthesis' in window; } catch (e) { return false; } },
    initVoices() {
      if (!this.getSupported()) return;
      try {
        const load = () => { this._voices = window.speechSynthesis.getVoices() || []; this.pickVoice(); };
        load();
        if (window.speechSynthesis.onvoiceschanged !== undefined) window.speechSynthesis.onvoiceschanged = load;
      } catch (e) {}
    },
    zhVoices() { return (this._voices || []).filter(v => /^zh/i.test(v.lang || '') || /中文|普通话|Chinese/i.test(v.name || '')); },
    pickVoice() {
      const vs = this.zhVoices();
      if (!vs.length) { this.voice = null; return; }
      if (this.voiceName) { const sel = vs.find(v => v.name === this.voiceName); if (sel) { this.voice = sel; return; } }
      const score = (v) => {
        let s = 0; const n = v.name || '';
        this.preferred.forEach((k, i) => { if (n.indexOf(k) >= 0) s += (this.preferred.length - i) * 10; });
        if (v.localService) s += 15;
        if (/Natural|Premium|Enhanced/i.test(n)) s += 8;
        return s;
      };
      this.voice = vs.slice().sort((a, b) => score(b) - score(a))[0] || vs[0];
    },
    fillVoiceSelect() {
      const sel = $('#set-voice'); if (!sel) return;
      const vs = this.zhVoices();
      const cur = this.voiceName || (this.voice ? this.voice.name : '');
      sel.innerHTML = '<option value="">自动（小老师语音包 · 浏览器兜底）</option>' + vs.map(v => '<option value="' + v.name.replace(/"/g, '&quot;') + '">' + v.name + '（' + (v.lang || '') + '）</option>').join('');
      sel.value = cur || '';
    },
    speak(text, onEnd) {
      let done = false; const finish = () => { if (!done) { done = true; this.speaking = false; onEnd && onEnd(); } };
      try {
        if (!this.enabled || !this.getSupported() || !text) { finish(); return; }
        window.speechSynthesis.cancel();
        const vs = this.zhVoices(); if (!this.voice || (vs.length && vs.indexOf(this.voice) < 0)) this.pickVoice();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN'; u.rate = Math.max(0.6, Math.min(1.4, this.rate)); u.pitch = 1.02; u.volume = 1;
        if (this.voice) u.voice = this.voice;
        u.onend = finish; u.onerror = finish;
        this.speaking = true;
        window.speechSynthesis.speak(u);
        setTimeout(finish, Math.min(20000, 1200 + text.length * 320 / Math.max(0.6, this.rate)));
      } catch (e) { finish(); }
    },
    stop() { try { this.speaking = false; if (this.getSupported()) window.speechSynthesis.cancel(); } catch (e) {} }
  };
  const SpeechSynthesisTTS = TTS;

  // 统一播报入口：常用短句优先用神经网络语音包，其余走浏览器 TTS
  function sayKey(key, fallbackText, onEnd) {
    try {
      if (!TTS.enabled) { onEnd && onEnd(); return; }
      TTS.stop();
      if (VOICE.has(key)) { VOICE.enabled = true; VOICE.rate = TTS.rate; VOICE.speakKey(key, onEnd, null); }
      else { TTS.speak(fallbackText || '', onEnd); }
    } catch (e) { onEnd && onEnd(); }
  }
  function say(text, onEnd) { try { if (!TTS.enabled) { onEnd && onEnd(); return; } TTS.stop(); TTS.speak(text, onEnd); } catch (e) { onEnd && onEnd(); } }
  function stopAllSpeech() { try { VOICE.stop(); TTS.stop(); } catch (e) {} }

  // ---------- 语音识别（长按/自动持续听，不支持时降级打字） ----------
  const ASR = {
    supported: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
    rec: null, active: false, onText: null, onFail: null, _restartT: null,
    begin(onText, onFail) {
      if (!this.supported) { onFail && onFail('unsupported'); return false; }
      this.onText = onText; this.onFail = onFail; this.active = true;
      try { this._start(); return true; } catch (e) { this.active = false; onFail && onFail('start'); return false; }
    },
    _start() {
      if (!this.active) return;
      try {
        if (this.rec) { try { this.rec.onend = null; this.rec.stop(); } catch (e) {} }
        const R = window.SpeechRecognition || window.webkitSpeechRecognition;
        const rec = new R(); this.rec = rec;
        rec.lang = 'zh-CN'; rec.continuous = false; rec.interimResults = false; rec.maxAlternatives = 1;
        rec.onresult = (e) => {
          try {
            const t = (e.results[0][0].transcript || '').trim();
            if (t && this.active && this.onText) this.onText(t);
          } catch (er) {}
        };
        rec.onerror = (e) => {
          const err = e && e.error;
          if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture') {
            this.active = false; this.onFail && this.onFail(err); return;
          }
          // no-speech / aborted / network：静默，靠 onend 重启
        };
        rec.onend = () => {
          if (this.active) { clearTimeout(this._restartT); this._restartT = setTimeout(() => { if (this.active) { try { this._start(); } catch (e) {} } }, 350); }
        };
        rec.start();
      } catch (e) {
        this._restartT = setTimeout(() => { if (this.active) { try { this._start(); } catch (e2) {} } }, 600);
      }
    },
    end() {
      this.active = false; this.onText = null;
      clearTimeout(this._restartT);
      try { if (this.rec) { this.rec.onend = null; this.rec.stop(); } } catch (e) {}
      this.rec = null;
    }
  };

  // ---------- 工具 ----------
  const stripPunct = (s) => (s || '').replace(/[\s，。、！？；：,.!?;:""''《》〈〉（）()【】\[\]「」『』—\-…~]/g, '');
  function shuffle(a) { const x = a.slice(); for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; }
  const rand = (a) => a[Math.floor(Math.random() * a.length)];
  function toast(msg, ms) {
    const el = $('#toast'); if (!el) return;
    el.textContent = msg; el.hidden = false; clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, ms || 2200);
  }
  function lastChar(s) { return (s || '').slice(-1); }
  function firstChar(s) { return (s || '').slice(0, 1); }
  const esc = (s) => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function pyTokens(py) { return (py || '').match(/[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü]+/g) || []; }
  function prettyPy(py) { const m = pyTokens(py); return m.join(' '); }
  function noTone(p) {
    if (!p) return '';
    try { return p.normalize ? p.normalize('NFD').replace(/[̀-ͯ]/g, '') : p.replace(/[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/g, ''); } catch (e) { return p; }
  }
  function lastPyTone(pyStr, len) { const m = pyTokens(pyStr); return m && m.length >= len ? m[m.length - 1] : ''; }
  function firstPy(pyStr) { const m = pyTokens(pyStr); return m ? m[0] : ''; }
  function commonSubstring(a, b) {
    let best = 0; for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) { let k = 0; while (a[i + k] && b[j + k] && a[i + k] === b[j + k]) k++; if (k > best) best = k; } return best;
  }


  // ---------- 玩家档案：昵称 + 座位 + 声音样本（仅本机，不上传） ----------
  const LS_PLAYERS = 'car-word-chain-players-v1';
  const SEAT_LABELS = ['主驾', '副驾', '二排左', '二排右', '三排左', '三排右'];
  const PLAYERS = { list: [] };
  function loadPlayers() { try { const a = JSON.parse(localStorage.getItem(LS_PLAYERS) || '[]'); PLAYERS.list = Array.isArray(a) ? a : []; } catch (e) { PLAYERS.list = []; } }
  function savePlayers() { try { localStorage.setItem(LS_PLAYERS, JSON.stringify(PLAYERS.list)); } catch (e) {} }

  // 从 Float32Array 音频样本提取轻量声纹：分段能量谱质心 + 过零率 + 频带能量分布（8 维向量）
  function extractVoiceprint(samples, sampleRate) {
    try {
      const n = samples.length; if (!n) return null;
      // 分 16 帧
      const frames = 16, fl = Math.max(1, Math.floor(n / frames));
      const vec = new Array(12).fill(0);
      let totalE = 0;
      for (let f = 0; f < frames; f++) {
        const st = f * fl, en = Math.min(n, st + fl);
        let e = 0, zc = 0, prev = 0, low = 0, mid = 0, high = 0;
        for (let i = st; i < en; i++) {
          const x = samples[i]; e += x * x;
          if ((x >= 0) !== (prev >= 0)) zc++;
          prev = x;
          // 粗略频带：用相邻样本差估计高频成分
          const d = i > st ? Math.abs(x - samples[i - 1]) : 0;
          high += d * d; mid += x * x * (1 - Math.min(1, d * 20)); low += Math.abs(x);
        }
        const len = Math.max(1, en - st);
        const rms = Math.sqrt(e / len);
        totalE += rms;
        const zcr = zc / len;
        vec[f % 4] += rms; vec[4 + (f % 4)] += zcr;
        vec[8 + (f % 2)] += Math.sqrt(high / len); vec[10 + (f % 2)] += Math.sqrt(mid / len);
      }
      // 归一化成特征向量
      const norm = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
      return vec.map(v => +(v / norm).toFixed(4));
    } catch (e) { return null; }
  }
  function cosineSim(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }
  // 用 getUserMedia 录一段声音 -> 转 PCM -> 声纹
  const Rec = {
    rec: null, stream: null,
    supported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext)); },
    async record(ms) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC(); const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = []; let total = 0;
      proc.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        if (total < ms * ctx.sampleRate / 1000) { chunks.push(new Float32Array(d)); total += d.length; }
      };
      src.connect(proc); proc.connect(ctx.destination);
      await new Promise(r => setTimeout(r, ms));
      try { proc.disconnect(); src.disconnect(); } catch (e) {}
      try { ctx.close(); } catch (e) {}
      try { stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      const all = new Float32Array(total); let off = 0;
      for (const c of chunks) { all.set(c, off); off += c.length; }
      return extractVoiceprint(all, ctx.sampleRate);
    }
  };
  function playersForFamily() {
    // 取有昵称的玩家；每人最多保留 3 个样本向量
    return (PLAYERS.list || []).filter(p => p && p.name && p.vp && p.vp.length).map(p => ({ name: p.name, seat: p.seat, vp: p.vp }));
  }
  function guessPlayer(vp) {
    if (!vp) return null;
    const ps = playersForFamily(); if (!ps.length) return null;
    let best = null, bestScore = -1;
    for (const p of ps) {
      let sc = -1;
      for (const v of p.vp) { const sim = cosineSim(vp, v); if (sim > sc) sc = sim; }
      if (sc > bestScore) { bestScore = sc; best = p; }
    }
    if (bestScore >= 0.55) return { player: best, score: bestScore, confident: bestScore >= 0.70 };
    return { player: best, score: bestScore, confident: false };
  }

  // ---------- 设置（持久化） ----------
  const SET = { roam: true, tts: true, rate: 1, voiceName: '', autolisten: true, diff: 'easy', theme: 'auto' };
  // diff: 'easy' 简单模式（同音字也可以） / 'hard' 挑战模式（必须同一个字开头）
  function loadSet() { try { const s = JSON.parse(localStorage.getItem(LS_SET) || '{}'); Object.assign(SET, s || {}); } catch (e) {} TTS.enabled = SET.tts; TTS.rate = SET.rate; TTS.voiceName = SET.voiceName || ''; applyTheme(SET.theme || 'auto'); }
  function saveSet() { try { localStorage.setItem(LS_SET, JSON.stringify(SET)); } catch (e) {} }
  const THEMES = ['auto', 'dark-green', 'black-tech', 'light-premium'];
  function applyTheme(t) {
    if (!THEMES.includes(t)) t = 'auto';
    SET.theme = t;
    var root = document.documentElement;
    if (t === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
    try {
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', t === 'light-premium' ? '#F7F6F4' : (t === 'black-tech' ? '#050505' : '#080F0D'));
    } catch (e) {}
    $$('.theme-chip').forEach(b => b.classList.toggle('on', b.dataset.theme === t));
    $$('.set-theme').forEach(r => { r.checked = (r.value === t); });
  }

  // ---------- 数据索引 ----------
  const D = { words: [], idioms: [], sayings: [], poems: [], xiehouyu: [], places: [] };
  const IDX = {
    wordByFirst: {}, wordByPy: {}, wordMap: {},
    idiomByFirst: {}, idiomByPy: {}, idiomMap: {},
    sayingByFirst: {}, sayingMap: {},
    poemByUp: {}, poemList: [],
    xhyByUp: {}, xhyList: [],
    placesByType: {}
  };

  const CH_PY = {}; // 字 -> 去声调拼音（由词库/成语库反推，用于同音判定）
  function buildIndex(raw) {
    D.words = raw.words || []; D.idioms = raw.idioms || []; D.sayings = raw.sayings || [];
    D.poems = raw.poems || []; D.xiehouyu = raw.xiehouyu || []; D.places = raw.places || [];
    for (const a of D.words) {
      const w = a[0]; IDX.wordMap[w] = { w, py: a[1], theme: a[2], mean: a[3], ex: a[4] };
      (IDX.wordByFirst[firstChar(w)] = IDX.wordByFirst[firstChar(w)] || []).push(w);
      const m = pyTokens(a[1] || '');
      if (m.length === w.length) { const k = noTone(m[0]); (IDX.wordByPy[k] = IDX.wordByPy[k] || []).push(w); for (let i = 0; i < w.length; i++) { if (!CH_PY[w[i]]) CH_PY[w[i]] = noTone(m[i]); } }
    }
    for (const x of D.idioms) {
      const w = x.w; IDX.idiomMap[w] = x;
      (IDX.idiomByFirst[firstChar(w)] = IDX.idiomByFirst[firstChar(w)] || []).push(w);
      const m = pyTokens(x.py || '');
      if (m.length === w.length) { const k = noTone(m[0]); (IDX.idiomByPy[k] = IDX.idiomByPy[k] || []).push(w); for (let i = 0; i < w.length; i++) { if (!CH_PY[w[i]]) CH_PY[w[i]] = noTone(m[i]); } }
    }
    for (const s of D.sayings) { IDX.sayingMap[s.w] = s; (IDX.sayingByFirst[firstChar(s.w)] = IDX.sayingByFirst[firstChar(s.w)] || []).push(s.w);
      const mp = pyTokens(s.py || ''); if (mp.length === s.w.length) for (let i = 0; i < s.w.length; i++) { if (!CH_PY[s.w[i]]) CH_PY[s.w[i]] = noTone(mp[i]); } }
    for (const p of D.poems) { IDX.poemByUp[p.up] = p; IDX.poemList.push(p); }
    for (const x of D.xiehouyu) { IDX.xhyByUp[x.up] = x; IDX.xhyList.push(x); }
    for (const pl of D.places) { (IDX.placesByType[pl.type] = IDX.placesByType[pl.type] || []).push(pl); }
  }

  function wordHasSucc(a, exclude) {
    const last = lastChar(a[0]);
    const wOk = (IDX.wordByFirst[last] || []).some(x => x[0] === last && x !== a[0] && !exclude.includes(x)) || (IDX.wordByPy[noTone(lastPyTone(a[1], a[0].length))] || []).some(x => x !== a[0] && !exclude.includes(x));
    if (wOk) return true;
    // 幼儿园词语接龙词库也包含成语
    return (IDX.idiomByFirst[last] || []).some(x => x !== a[0] && !exclude.includes(x)) || (IDX.idiomByPy[noTone(lastPyTone(a[1], a[0].length))] || []).some(x => x !== a[0] && !exclude.includes(x));
  }
  // 幼儿园词语接龙：成语也属于「词库」
  function isKIdiom(w) { return !!(IDX.idiomMap && IDX.idiomMap[w]); }
  function kIdiomPool(exclude, last) {
    let out = (IDX.idiomByFirst[last] || []).filter(x => !exclude.includes(x));
    if (!out.length) out = (IDX.idiomByPy[noTone(last)] || []).filter(x => !exclude.includes(x));
    return out;
  }
  function idiomHasSucc(x, exclude) {
    const last = lastChar(x.w);
    return (IDX.idiomByFirst[last] || []).some(y => y[0] === last && y !== x.w && !exclude.includes(y)) || (IDX.idiomByPy[noTone(lastPyTone(x.py, x.w.length))] || []).some(y => y !== x.w && !exclude.includes(y));
  }
  function sayingHasSucc(x, exclude) {
    const last = lastChar(x.w || x);
    return (IDX.sayingByFirst[last] || []).some(y => y !== (x.w || x) && !exclude.includes(y));
  }
  function pickWord(theme, exclude, needConnectable, withIdiom) {
    let pool = D.words.filter(a => (!theme || a[2] === theme) && !exclude.includes(a[0]));
    if (!pool.length) pool = D.words.filter(a => !exclude.includes(a[0]));
    if (needConnectable) {
      const c = pool.filter(a => wordHasSucc(a, exclude));
      if (!c.length) return null; // 该主题没有能接下去的词语，交给调用方换主题
      pool = c;
    }
    if (!pool.length) return null;
    // 幼儿园词库也包含成语：约 25% 概率出一个能接得下去的成语
    if (withIdiom && Math.random() < 0.25) {
      const ip = D.idioms.filter(x => !exclude.includes(x.w) && idiomHasSucc(x, exclude)).map(x => x.w);
      if (ip.length) return rand(ip);
    }
    return rand(pool)[0];
  }
  function pickIdiom(exclude, needConnectable) {
    let pool = D.idioms.filter(x => !exclude.includes(x.w));
    if (needConnectable) { const c = pool.filter(x => idiomHasSucc(x, exclude)); if (c.length) pool = c; }
    if (!pool.length) return null;
    return rand(pool).w;
  }
  function pickSaying(exclude) {
    let pool = D.sayings.filter(s => !exclude.includes(s.w));
    const c = pool.filter(s => sayingHasSucc(s, exclude));
    if (c.length) pool = c;
    return pool.length ? rand(pool).w : null;
  }
  function pickPoem(exclude) {
    const pool = D.poems.filter(p => !exclude.includes(p.up + '|' + p.down));
    if (!pool.length) return null;
    return rand(pool);
  }
  function pickXHY(exclude) {
    const pool = D.xiehouyu.filter(x => !exclude.includes(x.up));
    if (!pool.length) return null;
    return rand(pool);
  }
  const FEIHUA_CHARS = ['月', '花', '山', '水', '风', '春', '云', '雨', '江', '雪', '日', '天', '人', '鸟'];
  function pickFeihua(excludeChars) {
    const pool = FEIHUA_CHARS.filter(c => !excludeChars.includes(c));
    return pool.length ? rand(pool) : '月';
  }
  function poemHasChar(p, ch) { return (p.up + p.down).includes(ch); }

  // ---------- 通用判定（ctx 为题目上下文：mode/prompt/promptInfo/feihuaChar/feihuaUsed/used/chain/tier） ----------
  function pyOfPromptWord(ctx) { const m = IDX.wordMap[ctx.prompt] || IDX.idiomMap[ctx.prompt]; return m ? m.py : ''; }
  function pyOfPromptIdiom(ctx) { const m = IDX.idiomMap[ctx.prompt]; return m ? m.py : ''; }

  function judgeAnswer(ctx, ansRaw) {
    const ans = stripPunct(ansRaw);
    if (!ans) return { ok: false, reason: 'empty' };
    const mode = ctx.mode || '';
    if (mode.startsWith('word')) {
      const last = lastChar(ctx.prompt);
      if (ans.length < 2) return { ok: false, reason: 'short' };
      const known = IDX.wordMap[ans] || (IDX.idiomMap[ans] ? { w: ans, py: IDX.idiomMap[ans].py } : null);
      const okChar = firstChar(ans) === last;
      if (known) {
        if (firstChar(known.w) === last) return { ok: true, word: known.w, via: 'char' };
        const lp = lastPyTone(pyOfPromptWord(ctx), ctx.prompt.length);
        const fp = firstPy(known.py);
        if (SET.diff !== 'hard' && lp && fp && noTone(lp) === noTone(fp)) return { ok: true, word: known.w, via: 'pinyin' };
        return { ok: false, reason: SET.diff === 'hard' ? 'first_hard' : 'first', expected: last };
      }
      if (okChar) return { ok: true, word: ans, via: 'free', notInDict: true };
      // 简单模式同音兜底：自由词首字读音与上一词末字相同（按字典反查读音）
      if (SET.diff !== 'hard') {
        const lp = lastPyTone(pyOfPromptWord(ctx), ctx.prompt.length);
        const fp = CH_PY[firstChar(ans)];
        if (lp && fp && noTone(lp) === noTone(fp)) return { ok: true, word: ans, via: 'pinyin-free', notInDict: true };
      }
      return { ok: false, reason: SET.diff === 'hard' ? 'first_hard' : 'first', expected: last };
    }
    if (mode === 'idiom') {
      const last = lastChar(ctx.prompt);
      const known = IDX.idiomMap[ans];
      // 成语接龙：只认成语（必须在本游戏成语词库里），不是成语直接不通过并提示
      if (!known) {
        return { ok: false, reason: 'not_idiom', word: ans };
      }
      if (firstChar(known.w) === last) return { ok: true, word: known.w, via: 'char' };
      const lp = lastPyTone(pyOfPromptIdiom(ctx), ctx.prompt.length);
      const fp = firstPy(known.py);
      if (SET.diff !== 'hard' && lp && fp && noTone(lp) === noTone(fp)) return { ok: true, word: known.w, via: 'pinyin' };
      return { ok: false, reason: SET.diff === 'hard' ? 'first_hard' : 'first', expected: last };
    }
    if (mode === 'saying') {
      const last = lastChar(ctx.prompt);
      if (firstChar(ans) === last) return { ok: true, word: ans, via: 'char' };
      if (SET.diff !== 'hard') {
        const lp = lastPyTone(pyOfPromptWord(ctx), ctx.prompt.length);
        const fp = CH_PY[firstChar(ans)];
        if (lp && fp && noTone(lp) === noTone(fp)) return { ok: true, word: ans, via: 'pinyin' };
      }
      return { ok: false, reason: SET.diff === 'hard' ? 'first_hard' : 'first', expected: last };
    }
    if (mode === 'poem_down') {
      const p = ctx.promptInfo && ctx.promptInfo.poem;
      if (!p) return { ok: false, reason: 'no' };
      const target = stripPunct(p.down);
      const a = stripPunct(ans);
      if (a === target || a.includes(target) || (target.includes(a) && a.length >= 3)) return { ok: true, word: p.down, via: 'char' };
      if (a.length >= 3 && commonSubstring(a, target) >= 3) return { ok: true, word: p.down, via: 'fuzzy' };
      return { ok: false, reason: 'poem', expected: p.down };
    }
    if (mode === 'xiehouyu') {
      const x = ctx.promptInfo && ctx.promptInfo.xhy;
      if (!x) return { ok: false, reason: 'no' };
      const target = stripPunct(x.down);
      const a = stripPunct(ans);
      const core = target.split(/[（(]/)[0];
      if (a === target || a === core || a.includes(core) || (core.includes(a) && a.length >= 2)) return { ok: true, word: x.down, via: 'char' };
      return { ok: false, reason: 'xhy', expected: x.down };
    }
    if (mode === 'feihualing') {
      const ch = ctx.feihuaChar;
      const a = stripPunct(ans);
      if (!a.includes(ch)) return { ok: false, reason: 'feihua', expected: ch };
      const used = (ctx.feihuaUsed || []).map(stripPunct).concat((ctx.chain || []).map(c => stripPunct(c.text)));
      if (used.includes(a)) return { ok: false, reason: 'dup' };
      if (a.length < 4) return { ok: false, reason: 'short' };
      const hit = IDX.poemList.find(p => poemHasChar(p, ch) && (stripPunct(p.up) === a || stripPunct(p.down) === a || stripPunct(p.up).includes(a) || stripPunct(p.down).includes(a)));
      return { ok: true, word: hit ? (stripPunct(hit.up) === a ? hit.up : (stripPunct(hit.down) === a ? hit.down : ans)) : ans, via: 'char', poem: hit || null };
    }
    return { ok: false, reason: 'no' };
  }

  // 讲解内容（ctx 通用）
  function explainFor(ctx) {
    const mode = ctx.mode || '';
    const p = ctx.prompt || '今天学的这个内容';
    if (mode.startsWith('word')) {
      const w = IDX.wordMap[p];
      if (w) return { kind: '词语', title: w.w, py: prettyPy(w.py), mean: w.mean, ex: '例句：' + w.ex };
      const ix = IDX.idiomMap[p];
      if (ix) return { kind: '成语', title: ix.w, py: prettyPy(ix.py), mean: ix.mean, ex: '例句：' + ix.ex + (ix.src ? '（' + ix.src + '）' : '') };
      return { kind: '词语', title: p, py: '', mean: '这个词老师还没收录，解释不了，不过你接得很棒！', ex: '下次可以试试词库里的词，就能听到讲解啦。' };
    }
    if (mode === 'idiom') {
      const x = IDX.idiomMap[p];
      if (x) return { kind: '成语', title: x.w, py: prettyPy(x.py), mean: x.mean, ex: '例句：' + x.ex + (x.src ? '（' + x.src + '）' : '') };
      return { kind: '成语', title: p, py: '', mean: '这是一个成语。', ex: '多读几遍就记住啦。' };
    }
    if (mode === 'saying') {
      const s = IDX.sayingMap[p];
      if (s) return { kind: '俗语', title: s.w, py: prettyPy(s.py), mean: s.mean, ex: '例句：' + s.ex };
      return { kind: '俗语', title: p, py: '', mean: '这是一句俗语。', ex: '' };
    }
    if (mode === 'poem_down') {
      const poem = ctx.promptInfo && ctx.promptInfo.poem;
      if (poem) return { kind: '诗句', title: poem.up + '，' + poem.down, py: '', mean: '白话：' + poem.trans, ex: '—— ' + poem.author + '《' + poem.title + '》' };
    }
    if (mode === 'xiehouyu') {
      const x = ctx.promptInfo && ctx.promptInfo.xhy;
      if (x) return { kind: '歇后语', title: x.up + '——' + x.down, py: prettyPy(x.py || ''), mean: x.mean, ex: '例句：' + (x.ex || '') };
    }
    if (mode === 'feihualing') {
      return { kind: '飞花令', title: '令字「' + ctx.feihuaChar + '」', py: '', mean: '说一句含有「' + ctx.feihuaChar + '」字的古诗，不能重复哦。', ex: '比如：举头望明月，低头思故乡。' };
    }
    return { kind: '讲解', title: p, py: '', mean: '', ex: '' };
  }

  // 提示
  function hintFor(ctx) {
    const mode = ctx.mode || '';
    if (mode.startsWith('word')) {
      const last = lastChar(ctx.prompt);
      let cands = (IDX.wordByFirst[last] || []).filter(x => x[0] === last && x !== ctx.prompt && !(ctx.used || []).includes(x));
      if (!cands.length && SET.diff !== 'hard') cands = (IDX.wordByPy[noTone(lastPyTone(pyOfPromptWord(ctx), ctx.prompt.length))] || []).filter(x => x !== ctx.prompt && !(ctx.used || []).includes(x));
      const iCands = (IDX.idiomByFirst[last] || []).filter(x => x !== ctx.prompt && !(ctx.used || []).includes(x));
      cands = cands.concat(iCands);
      return { type: 'first', ch: last, cands: shuffle(cands).slice(0, 3), text: '小提示：首字是「' + last + '」' };
    }
    if (mode === 'idiom') {
      const last = lastChar(ctx.prompt);
      let cands = (IDX.idiomByFirst[last] || []).filter(x => x[0] === last && x !== ctx.prompt && !(ctx.used || []).includes(x));
      if (!cands.length && SET.diff !== 'hard') cands = (IDX.idiomByPy[noTone(lastPyTone(pyOfPromptIdiom(ctx), ctx.prompt.length))] || []).filter(x => x !== ctx.prompt && !(ctx.used || []).includes(x));
      return { type: 'first', ch: last, cands: shuffle(cands).slice(0, 3), text: '小提示：首字是「' + last + '」' };
    }
    if (mode === 'saying') {
      const last = lastChar(ctx.prompt);
      return { type: 'first', ch: last, cands: [], text: '小提示：首字是「' + last + '」' };
    }
    if (mode === 'poem_down') {
      const p = ctx.promptInfo && ctx.promptInfo.poem;
      return { type: 'poem', text: p ? ('提示：下一句开头是「' + p.down.slice(0, 2) + '」') : '', cands: [] };
    }
    if (mode === 'xiehouyu') {
      const x = ctx.promptInfo && ctx.promptInfo.xhy;
      return { type: 'xhy', text: x ? ('提示：后半句有「' + x.down.slice(0, 2) + '…」') : '', cands: [] };
    }
    if (mode === 'feihualing') {
      const ch = ctx.feihuaChar;
      const pool = D.poems.filter(p => poemHasChar(p, ch));
      const sample = pool.length ? rand(pool) : null;
      return { type: 'feihua', text: sample ? ('提示：' + sample.author + '「' + sample.up + '…」') : '想想学过的古诗', cands: [] };
    }
    return { type: 'none', cands: [] };
  }

  // ============================================================
  // 单人模式（原有玩法，保持兼容 + 自动语音听答）
  // ============================================================
  const TIERS = {
    k: {
      name: '幼儿园', title: '词语接龙',
      themes: ['动物', '水果', '颜色', '食物', '自然', '日常'],
      defaultCount: 'inf', counts: ['10', '20', '30', 'inf'],
      hintAfter: 10, allowPinyin: true,
    },
    g1: {
      name: '小学 1-3 年级', title: '成语 · 诗词',
      modes: ['idiom', 'poem_down'], secondary: ['poem_down', 'saying'],
      defaultCount: '20', counts: ['10', '20', '30', 'inf'],
      hintAfter: 10, allowPinyin: true,
    },
    g2: {
      name: '小学 4-6 年级', title: '成语 · 歇后语 · 飞花令',
      modes: ['idiom', 'xiehouyu', 'feihualing'],
      defaultCount: '20', counts: ['10', '20', '30', 'inf'],
      hintAfter: 10, allowPinyin: true,
    }
  };
  // 题量规则（单人模式）：小学默认 20 题；成语接龙先连续 10 题，再切换到诗词/歇后语/飞花令
  const IDIOM_FIRST = 10;
  const MODE_NAMES = { word: '词语接龙', idiom: '成语接龙', poem_down: '诗词上下句', saying: '俗语接龙', xiehouyu: '歇后语', feihualing: '诗词飞花令' };
  const MODE_RULES = {
    word: ['用上一个词的最后一个字，接一个新词', '小猫 → 猫头鹰（同音也可以哦）'],
    idiom: ['用上一个成语的最后一个字，接一个新成语', '一心一意 → 意气风发'],
    poem_down: ['我说上句，你接下句', '床前明月光 → 疑是地上霜'],
    saying: ['用上一个句子的最后一个字，接一句俗语', '百闻不如一见 → 见多识广'],
    xiehouyu: ['我说前半句，你接后半句', '外甥打灯笼 → 照旧'],
    feihualing: ['抽一个字，轮流说一句含这个字的诗', '令字「月」→ 举头望明月']
  };

  let state = null;
  let pendingTier = null;
  let pendingCount = null;
  let pendingCat = 'mixed';

  function newState(tier, count) {
    const T = TIERS[tier];
    const cnt = count || T.defaultCount || '20';
    const st = {
      tier, count: cnt, qIndex: 0, mode: 'idiom', theme: null,
      prompt: null, promptInfo: null, stars: 0,
      chain: [], used: [], learned: [], hintsLeft: 99,
      candidates: [], hintShown: false, roundStars: 0, roundCount: 0,
      complete: false, started: false, lastAnswer: '', feihuaChar: null, feihuaUsed: [],
      swapUsed: false, hintText: '', switching: false, secondaryOn: false, cat: 'mixed',
    };
    st.mode = firstModeFor(st, 0);
    return st;
  }
  // 单人模式题型调度：g1/g2 前 IDIOM_FIRST 题固定成语接龙，之后在 诗词/歇后语/飞花令 间轮换（小档含俗语）
  function firstModeFor(st, qi) {
    const tier = st.tier;
    if (tier === 'k') return 'word:' + TIERS.k.themes[qi % TIERS.k.themes.length];
    const cat = st.cat || 'mixed';
    if (cat === 'idiom') return 'idiom';
    if (cat === 'poem') {
      // 诗词接龙：小档只玩上下句；大档上下句与飞花令交替
      if (tier === 'g1') return 'poem_down';
      return (qi % 2 === 0) ? 'poem_down' : 'feihualing';
    }
    if (cat === 'xhy') return 'xiehouyu';
    // mixed：前 10 题成语接龙，之后轮换
    if (qi < IDIOM_FIRST) return 'idiom';
    const pool = (tier === 'g1') ? ['poem_down', 'saying'] : ['xiehouyu', 'feihualing', 'poem_down'];
    return pool[(qi - IDIOM_FIRST) % pool.length];
  }
  function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {} }
  function load() { try { const s = localStorage.getItem(LS_KEY); if (!s) return null; const o = JSON.parse(s); return o && o.tier && TIERS[o.tier] ? o : null; } catch (e) { return null; } }

  function startSingleRound() {
    // 单人题量制：开局第一题
    state.qIndex = 0; state.roundCount = 0; state.roundStars = 0; state.chain = []; state.used = []; state.candidates = []; state.hintShown = false; state.hintText = '';
    state.mode = firstModeFor(state, state.qIndex);
    nextSinglePrompt(true);
    state.started = true; save();
  }
  // 单人：下一题（按题量调度）
  function nextSingleQuestion() {
    // submit 已把 qIndex 设为已答题数（下一题索引），这里不再自增
    state.mode = firstModeFor(state, state.qIndex);
    if (state.mode === 'feihualing') { state.feihuaChar = pickFeihua([]); state.feihuaUsed = []; }
    state.promptInfo = null;
    nextSinglePrompt(state.mode === 'feihualing' ? false : true);
    state.candidates = []; state.hintShown = false; state.hintText = '';
    save();
  }
  function singleTotalLabel() { return state.count === 'inf' ? '无限' : (state.count + ' 题'); }
  function singleModeLabel() {
    const base = (state.mode || '').split(':')[0];
    return MODE_NAMES[base] + ((state.mode || '').startsWith('word') ? '（' + state.mode.split(':')[1] + '）' : '');
  }
  function nextSinglePrompt(first) {
    const mode = state.mode;
    if (mode.startsWith('word')) {
      const theme = mode.split(':')[1];
      state.theme = theme;
      state.prompt = pickWord(theme, state.used, true, true) || pickWord(null, state.used, true, true) || pickWord(theme, state.used, false) || pickWord(null, [], true);
      if (state.prompt) state.used.push(state.prompt);
    } else if (mode === 'idiom') {
      state.prompt = pickIdiom(state.used, true) || pickIdiom(state.used, false);
      if (state.prompt) state.used.push(state.prompt);
    } else if (mode === 'saying') {
      state.prompt = pickSaying(state.used);
      if (state.prompt) state.used.push(state.prompt);
    } else if (mode === 'poem_down') {
      const p = pickPoem(state.used);
      if (!p) { state.prompt = null; return; }
      state.prompt = p.up; state.promptInfo = { poem: p, key: p.up + '|' + p.down };
      state.used.push(p.up + '|' + p.down);
    } else if (mode === 'xiehouyu') {
      const x = pickXHY(state.used);
      if (!x) { state.prompt = null; return; }
      state.prompt = x.up; state.promptInfo = { xhy: x, key: x.up };
      state.used.push(x.up);
    } else if (mode === 'feihualing') {
      if (first) { state.feihuaChar = pickFeihua([]); state.feihuaUsed = []; }
      state.prompt = '令字：' + state.feihuaChar;
    }
    save();
  }

  function aiReply(usedWord) {
    const mode = state.mode;
    const exclude = (state.used || []).concat([usedWord]);
    const pyOfW = (w) => { if (IDX.wordMap[w]) return IDX.wordMap[w].py || ''; if (IDX.idiomMap[w]) return IDX.idiomMap[w].py || ''; return ''; };
    if (mode === 'idiom') {
      let cands = (IDX.idiomByFirst[lastChar(usedWord)] || []).filter(x => !exclude.includes(x));
      if (!cands.length) cands = (IDX.idiomByPy[noTone(lastPyTone(pyOfW(usedWord), usedWord.length))] || []).filter(x => !exclude.includes(x));
      const withSucc = cands.filter(x => {
        const left = (IDX.idiomByFirst[lastChar(x)] || []).filter(y => !exclude.includes(y) && y !== x);
        const leftPy = (IDX.idiomByPy[noTone(lastPyTone((IDX.idiomMap[x] || {}).py || '', x.length))] || []).filter(y => !exclude.includes(y) && y !== x);
        return left.length || leftPy.length;
      });
      const pool = withSucc.length ? withSucc : cands;
      if (pool.length) { pool.sort((a, b) => (IDX.idiomByFirst[lastChar(b)] || []).length - (IDX.idiomByFirst[lastChar(a)] || []).length); return rand(pool.slice(0, Math.min(5, pool.length))); }
      return null;
    }
    if (mode === 'saying') {
      const cands = (IDX.sayingByFirst[lastChar(usedWord)] || []).filter(x => !exclude.includes(x));
      const withSucc = cands.filter(x => (IDX.sayingByFirst[lastChar(x)] || []).some(y => !exclude.includes(y) && y !== x));
      const pool = withSucc.length ? withSucc : cands;
      return pool.length ? rand(pool) : null;
    }
    if (mode.startsWith('word')) {
      const lc = lastChar(usedWord);
      let cands = (IDX.wordByFirst[lc] || []).filter(x => x[0] === lc && !exclude.includes(x));
      if (!cands.length) cands = (IDX.wordByPy[noTone(lastPyTone(pyOfW(usedWord), usedWord.length))] || []).filter(x => !exclude.includes(x));
      // 幼儿园词库含成语：可接的成语也算候选
      const iCands = (IDX.idiomByFirst[lc] || []).filter(x => !exclude.includes(x));
      const hasSuccAny = (x) => {
        const a = IDX.wordMap[x]; const py = a ? a.py : (IDX.idiomMap[x] || {}).py || '';
        const byCharW = (IDX.wordByFirst[lastChar(x)] || []).some(y => y[0] === lastChar(x) && !exclude.includes(y) && y !== x);
        const byCharI = (IDX.idiomByFirst[lastChar(x)] || []).some(y => !exclude.includes(y) && y !== x);
        const byPyW = (IDX.wordByPy[noTone(lastPyTone(py, x.length))] || []).some(y => !exclude.includes(y) && y !== x);
        const byPyI = (IDX.idiomByPy[noTone(lastPyTone(py, x.length))] || []).some(y => !exclude.includes(y) && y !== x);
        return byCharW || byCharI || byPyW || byPyI;
      };
      let pool = cands.concat(iCands).filter(hasSuccAny);
      if (!pool.length) pool = cands.concat(iCands);
      if (pool.length) { pool.sort((a, b) => ((IDX.wordByFirst[lastChar(b)] || []).length + (IDX.idiomByFirst[lastChar(b)] || []).length) - ((IDX.wordByFirst[lastChar(a)] || []).length + (IDX.idiomByFirst[lastChar(a)] || []).length)); return rand(pool.slice(0, Math.min(5, pool.length))); }
      return null;
    }
    return null;
  }

  function explainCurrent() { return explainFor(state); }

  function showScreen(id) { $$('.screen').forEach(s => s.classList.toggle('active', s.id === id)); }

  function renderRoundCard() {
    // 本局说明卡：显示题量 + 题型安排
    const T = TIERS[state.tier];
    const cntLabel = state.count === 'inf' ? '无限题（随时可点结束本局）' : (state.count + ' 题');
    let plan = '';
    if (state.tier === 'k') plan = '词语接龙：' + T.themes.join(' → ') + ' 轮换';
    else if (state.tier === 'g1') plan = '前 ' + IDIOM_FIRST + ' 题：成语接龙 → 之后：诗词上下句 / 俗语接龙 轮换';
    else plan = '前 ' + IDIOM_FIRST + ' 题：成语接龙 → 之后：歇后语 / 飞花令 / 诗词上下句 轮换';
    $('#rc-step').textContent = '本局：' + cntLabel + ' · ' + T.name;
    $('#rc-title').textContent = T.title;
    $('#rc-rule').textContent = plan;
    $('#rc-example').textContent = state.tier === 'k' ? '例：小猫 → 猫头鹰（简单模式同音字也可以）' : '例：一心一意 → 意气风发';
    var sw = $('#btn-swap-mode'); if (sw) sw.hidden = true;
    showScreen('screen-roundcard');
    SingleListen.stop();
    sayKey('round1', '本局开始啦，' + T.name + '，' + plan);
  }

  function renderPlay() {
    const mode = state.mode;
    const baseMode = mode.split(':')[0];
    $('#play-step-label').textContent = '第 ' + (state.qIndex + 1) + ' 题' + (state.count === 'inf' ? '（无限）' : ' / 共 ' + state.count + ' 题') + ' · ' + singleModeLabel();
    const dots = $('#play-dots'); dots.innerHTML = '';
    const total = state.count === 'inf' ? 10 : Math.min(Number(state.count), 30);
    const shown = Math.min(total, 20);
    for (let i = 0; i < shown; i++) {
      const d = document.createElement('i');
      const qi = state.count === 'inf' ? (state.qIndex % 10) : state.qIndex;
      if (i < qi) d.className = 'done';
      if (i === qi) d.className = 'on';
      dots.appendChild(d);
    }
    $('#play-stars').textContent = '★ ' + state.stars;
    $('#hint-left').textContent = state.hintsLeft;
    const label = baseMode === 'poem_down' ? '我说上句，你接下句' : baseMode === 'xiehouyu' ? '我说前半句，你接后半句' : baseMode === 'feihualing' ? '轮流说一句含令字的诗' : '请接下一个' + (baseMode === 'word' ? '词' : '成语');
    $('#prompt-label').textContent = label;
    $('#prompt-word').textContent = state.prompt || '—';
    let sub = '';
    if (baseMode === 'word' || baseMode === 'idiom') sub = '首字要接「' + lastChar(state.prompt) + '」哦';
    else if (baseMode === 'saying') sub = '首字要接「' + lastChar(state.prompt) + '」哦';
    if (baseMode === 'poem_down') sub = '我念上句，你接下一句';
    if (baseMode === 'xiehouyu') sub = '我念前半句，你接后半句';
    if (baseMode === 'feihualing') sub = '令字「' + state.feihuaChar + '」，说一句含它的诗';
    $('#prompt-sub').textContent = sub;
    const tip = $('#prompt-tip');
    if (state.hintShown && state.hintText) { tip.hidden = false; tip.textContent = state.hintText; } else { tip.hidden = true; tip.textContent = ''; }
    const cands = $('#candidates');
    if (state.candidates && state.candidates.length) {
      cands.hidden = false; cands.innerHTML = '';
      state.candidates.forEach(c => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = c;
        b.addEventListener('click', () => submit(c));
        cands.appendChild(b);
      });
    } else { cands.hidden = true; cands.innerHTML = ''; }
    const strip = $('#chain-strip'); strip.innerHTML = '';
    (state.chain || []).forEach(it => {
      const s = document.createElement('span'); s.textContent = it.text; s.className = it.who === 'me' ? 'me' : 'ai';
      strip.appendChild(s);
    });
    strip.scrollLeft = strip.scrollWidth;
    showScreen('screen-play');
  }

  function renderSettle(finalRound) {
    SingleListen.stop();
    if (finalRound) {
      const cnt = state.count === 'inf' ? '无限' : (state.count + ' 题');
      $('#fn-title').textContent = state.stars >= 12 ? '太厉害了，满星通关！' : state.stars >= 8 ? '你真棒！' : '今天真棒，再来一次吧！';
      const n = Math.min(5, Math.max(1, Math.round(state.stars / 3)));
      $('#fn-stars').textContent = '★'.repeat(n) + '☆'.repeat(5 - n);
      $('#fn-line').textContent = '本局共 ' + state.qIndex + ' 题，答对 ' + state.stars + ' 题，学会 ' + state.learned.length + ' 个新词句。';
      $('#fn-learned').innerHTML = state.learned.length ? state.learned.map(l => '<span><b>' + esc(l.title) + '</b> ' + esc(l.kind) + '</span>').join('') : '<span>还没有问过「不懂」，下次可以多问问哦</span>';
      showScreen('screen-final');
      sayKey('congrats_final', '本局结束，你答对了' + state.stars + '题，真棒！');
    } else {
      // 中途小结（每 10 题或切换题型时）
      $('#st-step').textContent = '第 ' + state.qIndex + ' 题 · 小结';
      $('#st-title').textContent = state.stars >= state.qIndex - 2 ? '接得真棒！' : '不错哦，继续加油！';
      $('#st-stars').textContent = '★'.repeat(Math.min(3, Math.max(1, Math.round(state.stars / Math.max(1, state.qIndex) * 3)))) + '☆'.repeat(3 - Math.min(3, Math.max(1, Math.round(state.stars / Math.max(1, state.qIndex) * 3))));
      $('#st-line').textContent = '已经答对 ' + state.stars + ' 题，下面换题型继续。';
      const recent = state.learned.slice(-6);
      $('#st-learned').innerHTML = recent.length ? recent.map(l => '<span><b>' + esc(l.title) + '</b> ' + esc(l.kind) + '</span>').join('') : '<span>还没有问过「不懂」</span>';
      $('#btn-next-round').textContent = '继续下一题';
      showScreen('screen-settle');
      sayKey('nice', '接得真棒！');
    }
  }

  function catPlanText(tier, cat) {
    if (tier === 'k') return '词语接龙：' + TIERS.k.themes.join(' → ') + ' 轮换';
    if (cat === 'idiom') return '成语接龙：全是成语，一直接下去';
    if (cat === 'poem') return tier === 'g1' ? '诗词接龙：我说上句，你接下句' : '诗词接龙：上下句与飞花令交替';
    if (cat === 'xhy') return tier === 'g1' ? '歇后语接龙（小档用俗语/歇后语）' : '歇后语接龙：我说前半句，你接后半句';
    if (tier === 'g1') return '混合模式：前 ' + IDIOM_FIRST + ' 题成语接龙 → 之后：诗词上下句 / 俗语接龙 轮换';
    return '混合模式：前 ' + IDIOM_FIRST + ' 题成语接龙 → 之后：歇后语 / 飞花令 / 诗词上下句 轮换';
  }
  function openCountPicker(tier) {
    pendingTier = tier;
    const T = TIERS[tier];
    pendingCount = T.defaultCount || '20';
    pendingCat = (tier === 'k') ? 'mixed' : (pendingCat || 'mixed');
    $$('#rc-counts .fs-opt').forEach(b => b.classList.toggle('on', b.dataset.v === String(pendingCount)));
    $$('#rc-cats .fs-opt').forEach(b => b.classList.toggle('on', b.dataset.v === pendingCat));
    $('#rc-cat-box').style.display = (tier === 'k') ? 'none' : '';
    const cntLabel = pendingCount === 'inf' ? '无限题（随时可点结束本局）' : (pendingCount + ' 题');
    $('#rc-step').textContent = T.name + ' · 单人模式';
    $('#rc-title').textContent = T.title;
    $('#rc-rule').textContent = catPlanText(tier, pendingCat);
    $('#rc-example').textContent = tier === 'k' ? '例：小猫 → 猫头鹰（简单模式同音字也可以）' : (pendingCat === 'poem' ? '例：床前明月光 → 疑是地上霜' : (pendingCat === 'xhy' ? '例：外甥打灯笼 → 照旧' : '例：一心一意 → 意气风发'));
    $('#btn-round-start').textContent = '开始（' + cntLabel + '）';
    showScreen('screen-roundcard');
  }

  function startGame(tier, count, cat) {
    FAM.stop();
    state = newState(tier, count);
    state.cat = cat || 'mixed';
    state.swapUsed = false;
    save();
    beginRound(); // 题量制：选完题量直接开始第一题
  }

  function beginRound() {
    startSingleRound();
    state.lastAnswer = '';
    state.candidates = []; state.hintShown = false; state.hintText = '';
    renderPlay();
    sayKeyForPrompt();
    startHintTimer();
  }

  let hintTimer = null;
  function startHintTimer() {
    clearTimeout(hintTimer);
    const T = TIERS[state.tier];
    hintTimer = setTimeout(() => {
      if (!state || state.complete) return;
      const h = hintFor(state);
      state.hintShown = true;
      state.hintText = h.ch ? ('小提示：首字是「' + h.ch + '」') : (h.text || '');
      if (h.ch && h.cands && h.cands.length && state.hintsLeft > 0) { state.hintsLeft--; state.candidates = h.cands; }
      renderPlay();
      if (state.hintText) TTS.speak(state.hintText, () => { if (state && !state.complete) SingleListen.resume(); });
    }, T.hintAfter * 1000);
  }
  function stopHintTimer() { clearTimeout(hintTimer); }

  // 单人自动听答（题目播完就听；说「不懂」讲解；说答案直接判定）
  const SingleListen = {
    active: false,
    start() {
      if (!SET.autolisten || !ASR.supported) return;
      if (!state || state.complete || !$('#screen-play').classList.contains('active')) return;
      this.active = true;
      const ok = ASR.begin((t) => {
        if (!state || state.complete) return;
        if (/不懂|什么意思|啥意思|听不懂|不明白/.test(t)) { openExplain(); return; }
        submit(t);
      }, () => { this.active = false; });
    },
    resume() { if (this.active) { this.active = false; } this.start(); },
    stop() { this.active = false; ASR.end(); }
  };

  // 按当前题型播报题目
  function sayKeyForPrompt() {
    const mode = state.mode || ''; const base = mode.split(':')[0];
    let t = '';
    if (base === 'word') t = '请接：' + state.prompt;
    else if (base === 'idiom') t = '请接成语：' + state.prompt;
    else if (base === 'poem_down') t = '上句是：' + state.prompt + '，请接下句';
    else if (base === 'xiehouyu') t = '前半句是：' + state.prompt + '，请接后半句';
    else if (base === 'feihualing') t = '飞花令，令字是：' + state.feihuaChar + '，请说一句含有这个字的诗';
    else if (base === 'saying') t = '请接：' + state.prompt;
    if (!t) return;
    say(t, () => { if (state && !state.complete) SingleListen.start(); });
  }

  function submit(ansRaw) {
    if (!state || !state.prompt) return;
    const ans = stripPunct(String(ansRaw || ''));
    if (!ans) { toast('先说一个答案吧'); return; }
    if (/不懂|什么意思|啥意思|听不懂|不明白|不知道|不会|不会说|教我/.test(ans)) { openExplain(); return; }
    const already = (state.used || []).some(x => stripPunct(x) === ans) || (state.chain || []).some(c => stripPunct(c.text) === ans);
    if (already) { toast('这个已经接过啦，换一个', 1800); return; }
    const r = judgeAnswer(state, ans);
    if (!r.ok) {
      sfx.bad();
      if (r.reason === 'not_idiom') toast('「' + r.word + '」不是成语哦，换一个成语吧', 2400);
      else if (r.reason === 'first_hard') toast('挑战模式要接「' + r.expected + '」开头的' + (state.mode === 'idiom' ? '成语' : '词') + '哦', 2200);
      else if (r.reason === 'first') toast('首字要接「' + r.expected + '」哦，再想想', 2000);
      else if (r.reason === 'poem') toast('再想想下一句是什么？', 2000);
      else if (r.reason === 'xhy') toast('后半句还没说全哦', 2000);
      else if (r.reason === 'feihua') toast('诗句里要有令字「' + r.expected + '」哦', 2000);
      else if (r.reason === 'dup') toast('这句已经说过了，换一句', 2000);
      else toast('再接一次试试', 1800);
      return;
    }
    sfx.ok();
    const usedWord = r.word;
    if (r.notInDict) toast('「' + usedWord + '」老师还不认识，先算你接对啦', 2200);
    state.used.push(usedWord);
    state.chain.push({ text: usedWord, who: 'me' });
    state.roundCount++; state.roundStars++; state.stars++;
    if (state.mode === 'feihualing') state.feihuaUsed.push(usedWord);

    // 题量判断：有限题量答满即结束；无限模式每 10 题小结一次
    const answeredNow = state.qIndex + 1;
    if (state.count !== 'inf' && answeredNow >= Number(state.count)) {
      sfx.star(); state.complete = true; state.qIndex = answeredNow; save(); renderSettle(true); return;
    }
    if (state.count === 'inf' && answeredNow % 10 === 0) {
      sfx.star(); state.qIndex = answeredNow; save(); renderSettle(false); return;
    }
    // 题型切换点：前 IDIOM_FIRST 题成语接龙，满 10 题后切换下一题型
    if (state.tier !== 'k' && answeredNow === IDIOM_FIRST && !state.switchedOnce) {
      state.switchedOnce = true;
      sfx.star(); state.qIndex = answeredNow; save(); renderSettle(false); return;
    }
    state.qIndex = answeredNow;
    state.mode = state.mode; // 当前题继续接
    // 题量制：一道题答对后直接进入下一题（换题型按调度）
    state.candidates = []; state.hintShown = false; state.hintText = '';
    state.lastAnswer = '';
    $('#answer-input').value = '';
    nextSingleQuestion();
    renderPlay();
    sayKeyForPrompt();
    startHintTimer();
  }

  let explainCtx = null;
  function openExplain() {
    SingleListen.stop();
    let ex = null;
    if (FAM.active && FAM.ctx) ex = explainFor(FAM.ctx);
    else if (state) ex = explainFor(state);
    if (!ex || !ex.title) return;
    if (FAM.active && ex) { FAM.learned.push({ title: ex.title, kind: ex.kind }); }
    else if (state) { state.learned.push({ title: ex.title, kind: ex.kind }); save(); }
    $('#ex-kind').textContent = ex.kind + ' · 讲解';
    $('#ex-title').textContent = ex.title;
    $('#ex-py').textContent = ex.py || '';
    $('#ex-mean').textContent = ex.mean || '';
    $('#ex-ex').textContent = ex.ex || '';
    $('#overlay-explain').hidden = false;
    stopHintTimer();
    say(ex.title + '。' + (ex.mean || ''));
  }
  function closeExplain() {
    $('#overlay-explain').hidden = true;
    TTS.stop();
    if (FAM.active && FAM.ctx) { FAM.resumeListening(); return; }
    if (state) { renderPlay(); startHintTimer(); TTS.speak(state.prompt ? state.prompt : '', () => { if (state && !state.complete) SingleListen.resume(); }); }
  }

  // ============================================================
  // 全车游玩模式（语音抢答）
  // ============================================================
  const FAM_MODES = { k: 'word', g1: 'g1', g2: 'g2' };
  const FAM_THEMES = ['动物', '水果', '颜色', '食物', '自然', '日常'];
  const FAM_DEFAULT_COUNT = { k: 'inf', g1: '20', g2: '20' };
  const PRAISES = ['真棒！', '答对啦！', '太厉害了！', '好聪明呀！', '你真棒！', '答得真好！'];
  const SEATS = ['1 号座（副驾）', '2 号座（后排左）', '3 号座（后排右）', '4 号座'];

  const FAM = {
    active: false, ctx: null, tier: 'k', count: 'inf', seatMode: false,
    used: [], qIndex: 0, correct: 0, wrong: 0, score: 0, seatScores: [0, 0, 0, 0], learned: [],
    paused: false, waitingSeat: false, finished: false, hintTimer: null, praiseTimer: null, nextTimer: null, lastPraiseIdx: -1,
    feihuaIdx: -1,

    reset(tier, count, seatMode, cat) {
      this.tier = tier; this.count = count; this.seatMode = !!seatMode; this.cat = cat || 'mixed';
      this.used = []; this.qIndex = 0; this.correct = 0; this.wrong = 0; this.score = 0; this.seatScores = [0, 0, 0, 0];
      this.learned = []; this.paused = false; this.waitingSeat = false; this.finished = false; this.ctx = null; this.feihuaIdx = -1; this.lastVp = null; this.guess = null;
      this._praiseShown = false;
    },

    totalLabel() { return this.count === 'inf' ? '无限' : (this.count + ' 题'); },

    start() {
      this.active = true; this.finished = false;
      showScreen('screen-family-play');
      this.nextQuestion();
    },

    nextQuestion() {
      const tier = this.tier;
      let mode;
      if (tier === 'k') {
        const theme = FAM_THEMES[this.qIndex % FAM_THEMES.length];
        mode = 'word:' + theme;
      } else {
        const cat = this.cat || 'mixed';
        if (cat === 'idiom') mode = 'idiom';
        else if (cat === 'poem') mode = (tier === 'g1') ? 'poem_down' : ((this.qIndex % 2 === 0) ? 'poem_down' : 'feihualing');
        else if (cat === 'xhy') mode = 'xiehouyu';
        else if (tier === 'g1') mode = (this.qIndex % 2 === 0) ? 'idiom' : 'poem_down';
        else mode = ['idiom', 'xiehouyu', 'feihualing'][this.qIndex % 3];
      }
      const ctx = { mode, tier, prompt: null, promptInfo: null, theme: null, feihuaChar: null, feihuaUsed: [], used: this.used, chain: [] };
      if (mode.startsWith('word')) {
        ctx.theme = mode.split(':')[1];
        ctx.prompt = pickWord(ctx.theme, this.used, true, true) || pickWord(null, this.used, true, true) || pickWord(ctx.theme, this.used, false);
        if (ctx.prompt) this.used.push(ctx.prompt);
      } else if (mode === 'idiom') {
        ctx.prompt = pickIdiom(this.used, true) || pickIdiom(this.used, false);
        if (ctx.prompt) this.used.push(ctx.prompt);
      } else if (mode === 'poem_down') {
        const p = pickPoem(this.used);
        if (p) { ctx.prompt = p.up; ctx.promptInfo = { poem: p }; this.used.push(p.up + '|' + p.down); }
      } else if (mode === 'xiehouyu') {
        const x = pickXHY(this.used);
        if (x) { ctx.prompt = x.up; ctx.promptInfo = { xhy: x }; this.used.push(x.up); }
      } else if (mode === 'feihualing') {
        this.feihuaIdx = (this.feihuaIdx + 1) % FEIHUA_CHARS.length;
        ctx.feihuaChar = FEIHUA_CHARS[this.feihuaIdx];
        ctx.prompt = '令字：' + ctx.feihuaChar;
      }
      this.ctx = ctx;
      this.answered = false;
      this.renderQuestion();
      this.speakPromptThenListen();
      this.startHintTimer();
    },

    renderQuestion() {
      const ctx = this.ctx; if (!ctx) return;
      const baseMode = (ctx.mode || '').split(':')[0];
      $('#fp-step-label').textContent = '全车游玩 · 第 ' + (this.qIndex + 1) + ' 题（' + this.totalLabel() + '） · ' + MODE_NAMES[baseMode];
      $('#fp-score').textContent = '★ ' + this.score;
      const dots = $('#fp-dots'); dots.innerHTML = '';
      const total = this.count === 'inf' ? 10 : Math.min(this.count, 30);
      const shown = Math.min(total, 30);
      for (let i = 0; i < shown; i++) {
        const d = document.createElement('i');
        const qi = (this.count === 'inf') ? (this.qIndex % 10) : this.qIndex;
        if (i < qi) d.className = 'done';
        if (i === qi) d.className = 'on';
        dots.appendChild(d);
      }
      const labels = {
        word: '请接下一个词（首字要接「' + lastChar(ctx.prompt) + '」）',
        idiom: '请接下一个成语（首字要接「' + lastChar(ctx.prompt) + '」）',
        poem_down: '我念上句，大家接下句',
        xiehouyu: '我念前半句，大家接后半句',
        feihualing: '飞花令：说一句含「' + ctx.feihuaChar + '」字的诗'
      };
      $('#fp-label').textContent = labels[baseMode] || '大家一起听题，直接开口回答';
      $('#fp-word').textContent = ctx.prompt || '—';
      let sub = '';
      if (baseMode === 'word' || baseMode === 'idiom') sub = '首字要接「' + lastChar(ctx.prompt) + '」哦';
      if (baseMode === 'poem_down') sub = '上句：' + (ctx.promptInfo && ctx.promptInfo.poem ? ctx.promptInfo.poem.up : '');
      if (baseMode === 'xiehouyu') sub = '前半句：' + ctx.prompt;
      if (baseMode === 'feihualing') sub = '令字「' + ctx.feihuaChar + '」，不能和说过的重复';
      $('#fp-sub').textContent = sub;
      $('#fp-tip').hidden = true; $('#fp-tip').textContent = '';
      const praise = $('#fp-praise'); praise.hidden = true; praise.textContent = '';
      const strip = $('#fp-chain'); strip.innerHTML = '';
      (this.learned.slice(-8)).forEach(l => { const s = document.createElement('span'); s.textContent = l.title; s.className = 'ai'; strip.appendChild(s); });
      $('#fp-candidates').hidden = true; $('#fp-candidates').innerHTML = '';
      $('#fp-seat').hidden = true;
      const listenEl = $('#fp-listen'); listenEl.hidden = false;
      $('#fp-dot').className = 'listen-dot';
      $('#fp-listen-text').textContent = TTS.speaking ? '正在出题…' : '正在听…请直接说出答案';
      $('#fp-fallback').hidden = true;
      $('#fp-input').value = '';
    },

    speakPromptThenListen() {
      const ctx = this.ctx; if (!ctx) return;
      const baseMode = (ctx.mode || '').split(':')[0];
      let t = '';
      if (baseMode === 'word') t = '请接：' + ctx.prompt;
      else if (baseMode === 'idiom') t = '请接成语：' + ctx.prompt;
      else if (baseMode === 'poem_down') t = '上句是：' + ctx.prompt + '。请接下句';
      else if (baseMode === 'xiehouyu') t = '前半句是：' + ctx.prompt + '。请接后半句';
      else if (baseMode === 'feihualing') t = '飞花令，令字是：' + ctx.feihuaChar + '。请说一句含有这个字的诗';
      $('#fp-dot').className = 'listen-dot off';
      $('#fp-listen-text').textContent = '正在出题…';
      say(t, () => { if (this.active && !this.paused && !this.finished) this.beginListening(); });
    },

    beginListening() {
      if (!this.active || this.paused || this.finished) return;
      if (!ASR.supported) { this.showFallback('这台车机浏览器暂时不能语音识别，可以打字或用候选词回答。'); return; }
      $('#fp-listen').hidden = false;
      $('#fp-dot').className = 'listen-dot';
      $('#fp-listen-text').textContent = '正在听…请直接说出答案';
      // 开启座位归属且有玩家声音样本时，后台录一小段用于声纹猜测
      if (this.seatMode && playersForFamily().length && Rec.supported()) {
        this.lastVp = null;
        this._recStart = Date.now();
        Rec.record(2500).then(vp => { if (vp) { this.lastVp = vp; } }).catch(() => {});
      }
      ASR.begin((t) => this.onHeard(t), (err) => {
        if (err === 'unsupported' || err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture') {
          this.showFallback('没听到声音或麦克风未授权，可以打字或用候选词回答。');
        }
      });
    },

    showFallback(msg) {
      $('#fp-listen').hidden = true;
      $('#fp-fallback').hidden = false;
      $('#fp-fb-note').textContent = msg || '可以打字或用候选词回答。';
    },

    resumeListening() {
      if (!this.active || this.finished) return;
      this.paused = false;
      if (!ASR.supported) return;
      if (this.waitingSeat) return;
      this.speakPromptThenListen();
    },

    onHeard(text) {
      if (!this.active || this.finished || this.paused || this.waitingSeat || !this.ctx) return;
      if (this.answered) return;
      const ans = stripPunct(text);
      if (!ans) return;
      if (/不懂|什么意思|啥意思|听不懂|不明白|不知道|怎么读|教我/.test(ans)) { this.pauseForExplain(); return; }
      if (/^(开始|开始吧|好啦|好的|嗯|继续)$/.test(ans)) return;
      this.handleAnswer(text);
    },

    handleAnswer(ansRaw) {
      const ctx = this.ctx; const ans = stripPunct(ansRaw);
      const r = judgeAnswer(ctx, ans);
      if (!r.ok) {
        this.wrong++;
        sfx.bad();
        $('#fp-tip').hidden = false;
        $('#fp-tip').textContent = (r.reason === 'not_idiom') ? ('「' + r.word + '」不是成语哦，换一个成语吧') : ((r.reason === 'first_hard') ? ('挑战模式：要接「' + r.expected + '」开头的哦') : (r.reason === 'first' ? ('首字要接「' + r.expected + '」哦，再想想') : (r.reason === 'dup' ? '这句说过了，换一句' : (r.reason === 'feihua' ? '诗句里要有令字「' + r.expected + '」哦' : '再接一次试试'))));
        if (this.wrong >= 2 && this.wrong % 2 === 0) this.speakHint(false);
        return;
      }
      // 答对：夸奖 + 加分
      this.onCorrect(r, ansRaw);
    },

    onCorrect(r, ansRaw) {
      this.answered = true;
      sfx.ok();
      if (r.notInDict) toast('「' + r.word + '」老师还不认识，先算你接对啦', 2200);
      const praise = PRAISES[Math.floor(Math.random() * PRAISES.length)];
      this.correct++;
      if (this.ctx.mode === 'feihualing' || r.poem) this.learned.push({ title: (r.poem ? r.poem.up : r.word), kind: '诗句' });
      const thanks = '答对啦！' + praise + '加 10 分！';
      const praiseEl = $('#fp-praise');
      praiseEl.hidden = false; praiseEl.textContent = praiseEl.textContent = praise + ' +10 分';
      $('#fp-tip').hidden = true;
      if (this.seatMode) {
        this.waitingSeat = true;
        this.pendingAward = 10;
        ASR.end();
        $('#fp-seat').hidden = false;
        $('#fp-listen').hidden = true;
        const box = $('#fp-seat-btns'); box.innerHTML = '';
        const ps = playersForFamily();
        const guess = (this.lastVp && ps.length) ? guessPlayer(this.lastVp) : null;
        this.guess = guess;
        const seatNames = ps.length ? ps.map(p => p.name) : SEATS;
        seatNames.forEach((name, i) => {
          const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
          if (guess && guess.confident && guess.player && ps[i] && ps[i].name === guess.player.name) b.className = 'guess';
          if (!(guess && guess.confident) && i === 0) b.className = 'manual';
          b.addEventListener('click', () => this.awardSeat(i));
          box.appendChild(b);
        });
        const note = $('#fp-seat-note');
        if (guess && guess.confident) {
          note.textContent = '我猜是「' + guess.player.name + '」答对的，家长点一下确认（点错就点别的名字）';
          sayKey('seat_confirm', '答对啦！' + praise + '家长点一下确认是谁答对的', () => {});
        } else if (guess && guess.player) {
          note.textContent = '不太确定，家长点一下是谁答对的？';
          sayKey('seat_manual', '答对啦！' + praise + '家长点一下是谁答对的', () => {});
        } else {
          note.textContent = '家长点一下：这道题是谁答对的？';
          sayKey('seat_manual', '答对啦！' + praise + '家长点一下是谁答对的', () => {});
        }
        return;
      }
      this.score += 10;
      $('#fp-score').textContent = '★ ' + this.score;
      sayKey('praise' + (Math.floor(Math.random() * 6)), thanks, () => {});
      this.afterCorrectPause();
    },

    awardSeat(i) {
      if (!this.waitingSeat) return;
      this.waitingSeat = false;
      this.seatScores[i] = (this.seatScores[i] || 0) + 10;
      this.score += 10;
      $('#fp-seat').hidden = true;
      $('#fp-score').textContent = '★ ' + this.score;
      sfx.ok();
      const ps = playersForFamily();
      const who = ps.length ? ps[i].name : SEATS[i];
      say(who + '答对啦！加 10 分！', () => {});
      this.afterCorrectPause();
    },

    afterCorrectPause() {
      clearTimeout(this.nextTimer);
      this.nextTimer = setTimeout(() => this.advanceQuestion(), 1500);
    },

    advanceQuestion() {
      if (!this.active || this.finished) return;
      this.qIndex++;
      if (this.count !== 'inf' && this.qIndex >= Number(this.count)) { this.finish(); return; }
      // 同一题内重复作答保护：只有当前题未答对过才继续

      if (this.count === 'inf' && this.qIndex % 10 === 0) toast('已经答对 ' + this.correct + ' 题啦，继续加油！', 2200);
      this.nextQuestion();
    },

    pauseForExplain() {
      this.paused = true;
      ASR.end();
      clearTimeout(this.hintTimer);
      openExplain();
    },

    startHintTimer() {
      clearTimeout(this.hintTimer);
      const ctx = this.ctx;
      this.hintTimer = setTimeout(() => {
        if (!this.active || this.finished || this.paused || this.waitingSeat || !this.ctx) return;
        if (this.ctx !== ctx) return;
        this.speakHint(true);
      }, 10000);
    },
    speakHint(show) {
      if (!this.ctx) return;
      const h = hintFor(this.ctx);
      const text = h.ch ? ('小提示：首字是 ' + h.ch) : (h.text || '');
      if (!text) return;
      const tip = $('#fp-tip');
      if (show) { tip.hidden = false; tip.textContent = text; }
      if (h.cands && h.cands.length === 0) return;
      TTS.speak(text, () => { if (this.active && !this.paused && !this.finished && !this.waitingSeat) this.beginListening(); });
    },

    end() {
      this.active = false; this.finished = true;
      clearTimeout(this.hintTimer); clearTimeout(this.nextTimer); clearTimeout(this.praiseTimer);
      ASR.end(); TTS.stop();
      SingleListen.stop();
    },
    stop() { this.end(); },

    finish() {
      this.active = false; this.finished = true;
      clearTimeout(this.hintTimer); clearTimeout(this.nextTimer);
      ASR.end(); TTS.stop();
      const answered = this.correct;
      $('#ff-title').textContent = this.score >= 100 ? '太厉害了，全车都答对好多！' : this.score >= 50 ? '真棒，配合得真好！' : '玩得真开心，再来一局吧！';
      const n = Math.min(5, Math.max(1, Math.round(this.score / 20)));
      $('#ff-stars').textContent = '★'.repeat(n) + '☆'.repeat(5 - n);
      $('#ff-line').textContent = '一共答对 ' + answered + ' 题，全车得分 ' + this.score + ' 分。';
      const scores = $('#ff-scores');
      if (this.seatMode) {
        scores.hidden = false;
        const ps = playersForFamily();
        const names = ps.length ? ps.map(p => p.name + '（' + p.seat + '）') : SEATS;
        scores.innerHTML = names.map((s, i) => '<span>' + esc(s) + ' <b>' + (this.seatScores[i] || 0) + '</b></span>').join('');
      } else scores.hidden = true;
      $('#ff-learned').innerHTML = this.learned.length ? this.learned.slice(-12).map(l => '<span><b>' + esc(l.title) + '</b> ' + esc(l.kind) + '</span>').join('') : '<span>没有问过「不懂」哦</span>';
      showScreen('screen-family-final');
      sayKey('end_game', '本局结束，一共答对' + answered + '题，全车得分' + this.score + '分，真棒！', () => {});
    }
  };

  // 全车设置页交互
  const FS = { tier: 'k', count: 'inf', seat: false, diff: 'easy', cat: 'mixed' };
  function fsRender() {
    $$('#fs-tiers .fs-opt').forEach(b => b.classList.toggle('on', b.dataset.v === FS.tier));
    $$('#fs-count .fs-opt').forEach(b => b.classList.toggle('on', b.dataset.v === String(FS.count)));
    $$('#fs-diff .fs-opt').forEach(b => b.classList.toggle('on', b.dataset.v === (FS.diff || 'easy')));
    $$('#fs-cats .fs-opt').forEach(b => b.classList.toggle('on', b.dataset.v === (FS.cat || 'mixed')));
    var cb = $('#fs-cat-block'); if (cb) cb.style.display = FS.tier === 'k' ? 'none' : '';
    $('#fs-seat').checked = !!FS.seat;
    const note = FS.tier === 'k' ? '幼儿园档默认无限（可随时点「结束本局」）' : (FS.tier === 'g1' ? '小学 1-3 档默认 20 题，可改 10 / 20 / 30 / 无限' : '小学 4-6 档默认 20 题，可改 10 / 20 / 30 / 无限');
    $('#fs-note').textContent = note;
    try { fsRefreshPlayers(); } catch (e) {}
  }
  function fsOpen() {
    FS.tier = 'k'; FS.count = FAM_DEFAULT_COUNT.k + ''; FS.seat = false; FS.diff = SET.diff || 'easy'; FS.cat = 'mixed';
    if (FS.count === '2' + '0') FS.count = '20';
    fsRender();
    showScreen('screen-family-setup');
  }
  function fsPickTier(t) {
    FS.tier = t;
    FS.count = FAM_DEFAULT_COUNT[t] + '';
    fsRender();
  }

  // ============================================================
  // 漫游模式（富内容：典故故事、多个成语与诗句）
  // ============================================================
  const ROAM = {
    watchId: null, cooldown: {}, detailNo: null, filterType: '全部', on: true,
    locate() {
      const el = $('#roam-status');
      if (!navigator.geolocation) { el.textContent = '这台设备不支持定位，可手动选择地点听讲解'; return; }
      el.textContent = '正在获取车的位置…';
      navigator.geolocation.getCurrentPosition(pos => {
        const dists = D.places.map(p => ({ p, d: haversine(pos.coords.latitude, pos.coords.longitude, p.lat || 0, p.lng || 0) })).filter(x => x.d > 0);
        const near = dists.sort((a, b) => a.d - b.d)[0];
        if (near && near.d < 5) el.textContent = '定位成功，距离「' + near.p.name + '」约 ' + Math.round(near.d) + ' 公里';
        else el.textContent = '已获取位置。附近 5 公里暂无收录地点，可手动选择地点听讲解。';
      }, () => { el.textContent = '定位未授权，可手动选择地点听讲解（位置只在本机使用，不上传）'; }, { timeout: 5000, maximumAge: 60000 });
    },
    renderList() {
      const list = $('#roam-list'); list.innerHTML = '';
      const filter = $('#roam-filter'); filter.innerHTML = '';
      const types = ['全部', ...Object.keys(IDX.placesByType)];
      types.forEach(t => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = t;
        if (t === (this.filterType || '全部')) b.classList.add('on');
        b.addEventListener('click', () => { this.filterType = t; this.renderList(); });
        filter.appendChild(b);
      });
      const items = D.places.filter(p => !this.filterType || this.filterType === '全部' || p.type === this.filterType);
      items.forEach(p => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'roam-item' + (this.detailNo === p.no ? ' on' : '');
        b.innerHTML = '<strong>' + esc(p.name) + '</strong><small>' + esc(p.city) + ' · ' + esc(p.type) + '</small>';
        b.addEventListener('click', () => { sfx.tap(); this.openDetail(p.no); });
        list.appendChild(b);
      });
    },
    openDetail(no) {
      const p = D.places.find(x => x.no === no); if (!p) return;
      this.detailNo = no;
      const box = $('#roam-detail'); box.hidden = false;
      const idioms = (p.idiomList || []).map(x => '<li><b>' + esc(x[0]) + '</b>：' + esc(x[1]) + '</li>').join('');
      const poems = (p.poemList || []).map(x => '<div class="rv-poem-item"><div class="rv-poem">' + esc(x[0]) + '</div><div class="rv-src">—— ' + esc(x[1]) + '《' + esc(x[2]) + '》</div><div class="rv-poem-trans">' + esc(x[3] || '') + '</div></div>').join('');
      const stories = (p.stories || []).map(s => '<li>' + esc(s) + '</li>').join('');
      const xhys = (p.xhyList || []).map(s => '<li>' + esc(s) + '</li>').join('');
      box.innerHTML = '<div class="card">' +
        '<div class="rv-row"><h3>' + esc(p.name) + '</h3><div class="rv-city">' + esc(p.city) + ' · ' + esc(p.type) + '</div></div>' +
        '<div class="rv-row"><div class="rv-label">地名由来</div><div class="rv-text">' + esc(p.origin) + '</div></div>' +
        (stories ? '<div class="rv-row"><div class="rv-label">传说与典故</div><ul class="rv-list rv-story">' + stories + '</ul></div>' : '') +
        (idioms ? '<div class="rv-row"><div class="rv-label">相关成语（' + (p.idiomList || []).length + '）</div><ul class="rv-list">' + idioms + '</ul></div>' : '') +
        (poems ? '<div class="rv-row"><div class="rv-label">相关诗句（' + (p.poemList || []).length + '）</div>' + poems + '</div>' : '') +
        (xhys ? '<div class="rv-row"><div class="rv-label">歇后语 / 俗语</div><ul class="rv-list">' + xhys + '</ul></div>' : '') +
        '<div class="rv-row"><div class="rv-label">互动题</div><div class="rv-text">' + esc(p.quiz) + '</div></div>' +
        '<div class="rv-acts"><button class="btn primary" id="rv-speak">🔊 听一听</button><button class="btn ghost" id="rv-close">收起</button></div></div>';
      $('#rv-speak').addEventListener('click', () => {
        sfx.tap();
        const spoken = p.name + '。' + p.origin + '。' + (p.stories || []).join('。') + '。相关的成语有：' + (p.idiomList || []).map(x => x[0]).join('、') + '。诗句：' + (p.poemList || []).map(x => x[0] + '，' + x[1] + '《' + x[2] + '》').join('；') + '。互动题：' + p.quiz;
        TTS.speak(spoken, () => {});
      });
      $('#rv-close').addEventListener('click', () => { box.hidden = true; this.detailNo = null; this.renderList(); });
      this.renderList();
    },
    checkGeo() {
      if (!SET.roam || !navigator.geolocation) return;
      if (this.watchId != null) return;
      try {
        this.watchId = navigator.geolocation.watchPosition(pos => {
          const near = D.places.filter(p => p.lat && p.lng).map(p => ({ p, d: haversine(pos.coords.latitude, pos.coords.longitude, p.lat, p.lng) })).sort((a, b) => a.d - b.d)[0];
          if (!near || near.d > 1) return;
          const now = Date.now();
          if (this.cooldown[near.p.no] && now - this.cooldown[near.p.no] < 30 * 60 * 1000) return;
          this.cooldown[near.p.no] = now;
          toast('我们到了「' + near.p.name + '」，想知道这里有什么诗吗？', 5000);
          TTS.speak('我们到了' + near.p.name + '，你知道关于这里的诗吗？', () => {});
        }, () => { }, { enableHighAccuracy: true, maximumAge: 60000, timeout: 10000 });
      } catch (e) { }
    },
    open() {
      showScreen('screen-roam');
      this.checkGeo();
      this.renderList();
      this.locate();
    }
  };
  function haversine(lat1, lon1, lat2, lon2) {
    if (!lat2 || !lon2) return 0;
    const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // ---------- 事件 ----------
  function bind() {
    $('#btn-home').addEventListener('click', () => { stopHintTimer(); SingleListen.stop(); FAM.end(); TTS.stop(); showScreen('screen-home'); });
    $$('.tier-card').forEach(b => b.addEventListener('click', () => { sfx.tap(); openCountPicker(b.dataset.tier); }));

    // 全车游玩
    $('#btn-family').addEventListener('click', () => { sfx.tap(); fsOpen(); });
    $('#btn-family-back').addEventListener('click', () => { showScreen('screen-home'); });
    $$('#fs-tiers .fs-opt').forEach(b => b.addEventListener('click', () => { sfx.tap(); fsPickTier(b.dataset.v); }));
    $$('#fs-count .fs-opt').forEach(b => b.addEventListener('click', () => { sfx.tap(); FS.count = b.dataset.v; fsRender(); }));
    $$('#fs-diff .fs-opt').forEach(b => b.addEventListener('click', () => { sfx.tap(); FS.diff = b.dataset.v; SET.diff = FS.diff; saveSet(); fsRender(); }));
    $$('#fs-cats .fs-opt').forEach(b => b.addEventListener('click', () => { sfx.tap(); FS.cat = b.dataset.v; fsRender(); }));
    $('#fs-seat').addEventListener('change', (e) => { FS.seat = e.target.checked; });
    $('#btn-family-start').addEventListener('click', () => {
      sfx.tap();
      SingleListen.stop(); TTS.stop();
      SET.diff = FS.diff || 'easy'; saveSet();
      FAM.reset(FS.tier, FS.count, FS.seat, FS.cat);
      FAM.start();
    });
    $('#btn-family-again').addEventListener('click', () => { sfx.tap(); FAM.reset(FAM.tier, FAM.count, FAM.seatMode, FAM.cat); FAM.start(); });
    $('#btn-family-home').addEventListener('click', () => { showScreen('screen-home'); });
    $('#fp-submit').addEventListener('click', () => { const v = $('#fp-input').value; if (v) { $('#fp-input').value = ''; FAM.onHeard(v); } });
    $('#fp-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = e.target.value; e.target.value = ''; FEM_onEnter(v); } });
    function FEM_onEnter(v) { if (v) FAM.onHeard(v); }
    $$('#fp-candidates').forEach(() => {});
    $('#fp-explain').addEventListener('click', () => { if (FAM.active && FAM.ctx) FAM.pauseForExplain(); });
    $('#fp-hint').addEventListener('click', () => { if (FAM.active && FAM.ctx) FAM.speakHint(true); });
    $('#fp-end').addEventListener('click', () => { if (FAM.active) { FAM.finish(); } else showScreen('screen-home'); });

    // 单人
    $('#btn-round-start').addEventListener('click', () => { sfx.tap(); if (pendingTier) { startGame(pendingTier, pendingCount || TIERS[pendingTier].defaultCount, pendingCat); pendingTier = null; } else { beginRound(); } });
    $('#btn-count-back').addEventListener('click', () => { sfx.tap(); showScreen('screen-home'); });
    $$('#rc-counts .fs-opt').forEach(b => b.addEventListener('click', () => { sfx.tap(); pendingCount = b.dataset.v; $$('#rc-counts .fs-opt').forEach(x => x.classList.toggle('on', x.dataset.v === pendingCount)); const cntLabel = pendingCount === 'inf' ? '无限题（随时可点结束本局）' : (pendingCount + ' 题'); $('#btn-round-start').textContent = '开始（' + cntLabel + '）'; }));
    $$('#rc-cats .fs-opt').forEach(b => b.addEventListener('click', () => { sfx.tap(); pendingCat = b.dataset.v; $$('#rc-cats .fs-opt').forEach(x => x.classList.toggle('on', x.dataset.v === pendingCat)); if (pendingTier) { $('#rc-rule').textContent = catPlanText(pendingTier, pendingCat); $('#rc-example').textContent = pendingCat === 'poem' ? '例：床前明月光 → 疑是地上霜' : (pendingCat === 'xhy' ? '例：外甥打灯笼 → 照旧' : (pendingCat === 'idiom' ? '例：一心一意 → 意气风发' : '例：一心一意 → 意气风发')); } }));
    // 题量制下不再需要「换一个玩法」按钮
    $('#btn-submit').addEventListener('click', () => submit($('#answer-input').value));
    $('#answer-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(e.target.value); e.target.value = ''; } });
    $('#btn-mic').addEventListener('click', () => {
      if (!state) return;
      const btn = $('#btn-mic');
      if (SingleListen.active) { SingleListen.stop(); btn.classList.remove('listening'); toast('已停止听，请打字或再点说话'); return; }
      SingleListen.active = true;
      const started = ASR.begin((t) => {
        if (!state || state.complete) return;
        if (/不懂|什么意思|啥意思|听不懂/.test(t)) { openExplain(); return; }
        $('#answer-input').value = t; submit(t);
      }, () => { btn.classList.remove('listening'); });
      if (started) { btn.classList.add('listening'); toast('我在听，请直接说出答案'); }
    });
    $('#btn-explain').addEventListener('click', () => { openExplain(); });
    $('#btn-hint').addEventListener('click', () => {
      if (!state) return;
      if (state.hintsLeft <= 0) { toast('提示用完了，自己再想想吧'); return; }
      const h = hintFor(state);
      state.hintsLeft--; state.hintShown = true;
      state.hintText = h.ch ? ('小提示：首字是「' + h.ch + '」') : (h.text || '');
      if (h.ch && h.cands && h.cands.length) state.candidates = h.cands;
      $('#hint-left').textContent = state.hintsLeft;
      save(); renderPlay(); sfx.tap();
      if (state.hintText) TTS.speak(state.hintText, () => { if (state && !state.complete) SingleListen.resume(); });
    });
    $('#btn-quit').addEventListener('click', () => { stopHintTimer(); SingleListen.stop(); TTS.stop(); showScreen('screen-home'); });
    $$('.theme-chip').forEach(b => b.addEventListener('click', () => { sfx.tap(); applyTheme(b.dataset.theme); saveSet(); }));
    // 玩家档案（昵称 + 座位 + 声音样本）
    $('#btn-add-player').addEventListener('click', () => { sfx.tap(); if (PLAYERS.list.length >= 6) { toast('最多 6 位玩家'); return; } PLAYERS.list.push({ name: '', seat: SEAT_LABELS[PLAYERS.list.length % SEAT_LABELS.length], vp: [] }); savePlayers(); renderPlayers(); });
    $('#btn-open-players').addEventListener('click', () => { fsRefreshPlayers(); showScreen('screen-settings'); renderPlayers(); });
    renderPlayers();
    $$('.set-theme').forEach(r => r.addEventListener('change', (e) => { if (e.target.checked) { applyTheme(e.target.value); saveSet(); } }));
    $('#btn-explain-close').addEventListener('click', closeExplain);
    $('#btn-next-round').addEventListener('click', () => { sfx.tap();
      if (state.complete) { renderSettle(true); return; }
      // 继续下一题（小结后）
      state.complete = false;
      renderPlay(); sayKeyForPrompt(); startHintTimer();
    });
    $('#btn-again').addEventListener('click', () => { startGame(state.tier, state.count); });
    $('#btn-back-home').addEventListener('click', () => { showScreen('screen-home'); });
    $('#btn-roam').addEventListener('click', () => { sfx.tap(); ROAM.open(); });
    $('#btn-settings').addEventListener('click', () => { $('#set-tier').textContent = state ? TIERS[state.tier].name : '—'; syncSettingsUI(); showScreen('screen-settings'); });
    $('#btn-settings-close').addEventListener('click', () => { showScreen('screen-home'); });
    $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
    $('#set-roam').addEventListener('change', (e) => { SET.roam = e.target.checked; saveSet(); toast(SET.roam ? '漫游模式已开启' : '漫游模式已关闭'); });
    $('#set-tts').addEventListener('change', (e) => { SET.tts = e.target.checked; TTS.enabled = SET.tts; if (!TTS.enabled) TTS.stop(); saveSet(); });
    $('#set-rate').addEventListener('input', (e) => { SET.rate = Number(e.target.value) || 1; TTS.rate = SET.rate; saveSet(); });
    $('#set-voice').addEventListener('change', (e) => { SET.voiceName = e.target.value; TTS.voiceName = SET.voiceName; TTS.pickVoice(); saveSet(); sayKey('title', '你好，我是词句接龙的小老师', () => {}); });
    $('#set-autolisten').addEventListener('change', (e) => { SET.autolisten = e.target.checked; saveSet(); if (!SET.autolisten) { SingleListen.stop(); } else toast('已开启：题目出来直接开口说话就行'); });
    $$('.set-diff').forEach(r => r.addEventListener('change', (e) => { if (e.target.checked) { SET.diff = e.target.value; saveSet(); toast(SET.diff === 'hard' ? '挑战模式：必须同一个字开头' : '简单模式：同音字也可以'); } }));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { TTS.stop(); clearTimeout(hintTimer); clearTimeout(FAM.hintTimer); ASR.end(); }
      else if (state && !FAM.active && $('#screen-play').classList.contains('active')) { startHintTimer(); SingleListen.start(); }
      else if (FAM.active && !FAM.finished && !FAM.paused) { FAM.speakPromptThenListen(); }
    });
  }

  function fsRefreshPlayers() {
    const box = $('#fs-players'); if (!box) return;
    const ps = playersForFamily();
    if (!ps.length) { box.innerHTML = '<span>还没有玩家（去设置里添加昵称和声音样本）</span>'; return; }
    box.innerHTML = ps.map(p => '<span class="' + (p.vp.length ? 'ok' : '') + '">' + esc(p.name) + ' · ' + esc(p.seat) + ' · 样本 ' + p.vp.length + '</span>').join('');
  }
  function renderPlayers() {
    const box = $('#players-list'); if (!box) return;
    box.innerHTML = '';
    if (!PLAYERS.list.length) { box.innerHTML = '<p class="family-note">还没有玩家，点右上角「+ 添加玩家」开始。</p>'; fsRefreshPlayers(); return; }
    PLAYERS.list.forEach((p, idx) => {
      const row = document.createElement('div'); row.className = 'player-row';
      row.innerHTML = '<span class="p-num">' + (idx + 1) + '</span>';
      const inp = document.createElement('input'); inp.type = 'text'; inp.placeholder = '昵称（如：小明）'; inp.value = p.name || '';
      inp.addEventListener('input', () => { p.name = inp.value.trim(); savePlayers(); fsRefreshPlayers(); });
      row.appendChild(inp);
      const sel = document.createElement('select');
      SEAT_LABELS.forEach(sl => { const o = document.createElement('option'); o.value = sl; o.textContent = sl; if (p.seat === sl) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', () => { p.seat = sel.value; savePlayers(); });
      row.appendChild(sel);
      const st = document.createElement('span'); st.className = 'p-status' + ((p.vp && p.vp.length) ? ' ok' : ''); st.textContent = (p.vp && p.vp.length) ? ('已录 ' + p.vp.length + ' 条样本') : '未录声音';
      row.appendChild(st);
      const rec = document.createElement('button'); rec.type = 'button'; rec.className = 'btn ghost small'; rec.textContent = (p.vp && p.vp.length) ? '再录一条' : '录声音样本';
      rec.addEventListener('click', async () => {
        if (!p.name) { toast('先填昵称再录声音'); return; }
        if (!Rec.supported()) { toast('这台设备不支持录音，可用手动点座位'); return; }
        toast('请「' + p.name + '」说一句话：我是' + p.name + '（约 2 秒）', 3000);
        rec.disabled = true; rec.textContent = '正在录…';
        try {
          const vp = await Rec.record(2200);
          if (!vp) throw new Error('no vp');
          p.vp = (p.vp || []).slice(-2); p.vp.push(vp); savePlayers();
          toast('已录好「' + p.name + '」的声音样本'); renderPlayers(); fsRefreshPlayers();
        } catch (e) { toast('录音失败，请检查麦克风权限'); rec.disabled = false; rec.textContent = '录声音样本'; }
      });
      row.appendChild(rec);
      const play = document.createElement('button'); play.type = 'button'; play.className = 'btn ghost small'; play.textContent = '听提示';
      play.addEventListener('click', () => { TTS.speak('请' + (p.name || '小朋友') + '说：我是' + (p.name || '小朋友')); });
      row.appendChild(play);
      const del = document.createElement('button'); del.type = 'button'; del.className = 'p-del'; del.textContent = '删除';
      del.addEventListener('click', () => { PLAYERS.list.splice(idx, 1); savePlayers(); renderPlayers(); fsRefreshPlayers(); });
      row.appendChild(del);
      box.appendChild(row);
    });
    fsRefreshPlayers();
  }
  function syncSettingsUI() {
    $$('.set-diff').forEach(r => { r.checked = (r.value === (SET.diff || 'easy')); });
    $('#set-roam').checked = !!SET.roam;
    $('#set-tts').checked = !!SET.tts;
    $('#set-rate').value = SET.rate;
    $('#set-autolisten').checked = !!SET.autolisten;
    TTS.fillVoiceSelect();
  }

  function toggleFullscreen() {
    const doc = document.documentElement;
    try {
      if (!document.fullscreenElement) {
        const p = doc.requestFullscreen ? doc.requestFullscreen() : null;
        if (p && p.catch) p.catch(() => toast('无法进入全屏，当前窗口也可以玩'));
      } else if (doc.exitFullscreen) doc.exitFullscreen();
    } catch (e) { toast('无法进入全屏，当前窗口也可以玩'); }
  }

  // 启动
  async function boot() {
    loadSet();
    loadPlayers();
    TTS.initVoices();
    setTimeout(() => { TTS.pickVoice(); try { TTS.fillVoiceSelect(); } catch (e) {} }, 400);
    await window.loadGameData();
    buildIndex(window.GAME_DATA);
    bind();
    syncSettingsUI();
    FAM.seatMode = false;
    const saved = load();
    if (saved && saved.tier && TIERS[saved.tier] && !saved.complete && saved.started) {
      state = saved; state.started = true;
      if (state.mode && state.prompt) { renderPlay(); SingleListen.start(); }
      else renderRoundCard();
    } else {
      showScreen('screen-home');
    }
    if (navigator.geolocation) { ROAM.locate(); ROAM.checkGeo(); }
  }
  document.addEventListener('DOMContentLoaded', boot);

  // 调试钩子（测试用）
  window.__game = {
    getState: () => state,
    submit, startGame, beginRound, explainCurrent,
    fam: FAM, fs: FS, set: SET, tts: TTS, asr: ASR, roam: ROAM,
    getExplain: () => (FAM.active && FAM.ctx) ? explainFor(FAM.ctx) : (state ? explainFor(state) : null),
    answerFor() {
      if (!state || !state.prompt) return '';
      const ctx = state; const mode = ctx.mode;
      if (mode.startsWith('word')) {
        const last = lastChar(ctx.prompt);
        const xs = (IDX.wordByFirst[last] || []).filter(x => x[0] === last && x !== ctx.prompt && !ctx.used.includes(x));
        if (xs.length) return rand(xs);
        const isx = (IDX.idiomByFirst[last] || []).filter(x => x !== ctx.prompt && !ctx.used.includes(x));
        if (isx.length) return rand(isx);
        const ys = (IDX.wordByPy[noTone(lastPyTone(pyOfPromptWord(ctx), ctx.prompt.length))] || []).filter(x => x !== ctx.prompt && !ctx.used.includes(x));
        return ys.length ? rand(ys) : '';
      }
      if (mode === 'idiom') {
        const last = lastChar(ctx.prompt);
        const xs = (IDX.idiomByFirst[last] || []).filter(x => x[0] === last && !ctx.used.includes(x));
        if (xs.length) return rand(xs);
        const ys = (IDX.idiomByPy[noTone(lastPyTone(pyOfPromptIdiom(ctx), ctx.prompt.length))] || []).filter(x => !ctx.used.includes(x));
        return ys.length ? rand(ys) : '';
      }
      if (mode === 'saying') { const xs = (IDX.sayingByFirst[lastChar(ctx.prompt)] || []).filter(x => !ctx.used.includes(x)); return xs.length ? rand(xs) : ''; }
      if (mode === 'poem_down') { const p = ctx.promptInfo && ctx.promptInfo.poem; return p ? p.down : ''; }
      if (mode === 'xiehouyu') { const x = ctx.promptInfo && ctx.promptInfo.xhy; return x ? x.down.split(/[（(]/)[0] : ''; }
      if (mode === 'feihualing') { const ch = ctx.feihuaChar; const used = (ctx.chain || []).map(c => c.text).join(''); const p = D.poems.find(p => (p.up.includes(ch) || p.down.includes(ch)) && !used.includes(p.up) && !used.includes(p.down) && !ctx.feihuaUsed.includes(p.up) && !ctx.feihuaUsed.includes(p.down)); if (!p) return ''; return p.up.includes(ch) ? p.up : p.down; }
      return '';
    },
    famAnswerFor() {
      const ctx = FAM.ctx; if (!ctx || !ctx.prompt) return '';
      const mode = ctx.mode;
      if (mode.startsWith('word')) {
        const last = lastChar(ctx.prompt);
        const xs = (IDX.wordByFirst[last] || []).filter(x => x[0] === last && x !== ctx.prompt && !ctx.used.includes(x));
        if (xs.length) return rand(xs);
        return '';
      }
      if (mode === 'idiom') {
        const last = lastChar(ctx.prompt);
        const xs = (IDX.idiomByFirst[last] || []).filter(x => x[0] === last && !ctx.used.includes(x));
        return xs.length ? rand(xs) : '';
      }
      if (mode === 'poem_down') { const p = ctx.promptInfo && ctx.promptInfo.poem; return p ? p.down : ''; }
      if (mode === 'xiehouyu') { const x = ctx.promptInfo && ctx.promptInfo.xhy; return x ? x.down.split(/[（(]/)[0] : ''; }
      if (mode === 'feihualing') { const ch = ctx.feihuaChar; const p = D.poems.find(p => (p.up.includes(ch) || p.down.includes(ch)) && !ctx.used.includes(p.up) && !ctx.used.includes(p.down) && !p.up.includes('令')); return p ? (p.up.includes(ch) ? p.up : p.down) : ''; }
      return '';
    }
  };
})();
