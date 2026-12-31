/* 词句接龙 · 游戏内核
 * 三档：k（幼儿园：词语接龙）/ g1（小学1-3：成语+诗词上下句）/ g2（小学4-6：成语+歇后语+飞花令）
 * 一局 3 回合，一回合只玩一种题型；回合卡过渡；说/点「不懂」弹出讲解后回原题。
 * 无登录、无网络依赖、离线可玩；进度存 localStorage，切后台/重载可恢复。
 */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const LS_KEY = 'car-word-chain-v1';

  // ---------- 音效（短音效，WebAudio；无持续音频） ----------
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

  // ---------- TTS（语音播报，Web Speech API，缺失则静默降级） ----------
  const TTS = {
    enabled: true, rate: 1,
    speak(text) {
      try {
        if (!this.enabled || !('speechSynthesis' in window) || !text) return;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN'; u.rate = this.rate; u.pitch = 1.05;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      } catch (e) {}
    },
    stop() { try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) {} }
  };

  // ---------- 语音识别（Web Speech API，不支持时按钮提示改用打字） ----------
  const ASR = {
    supported: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
    rec: null, listening: false,
    start(onResult, onEnd) {
      if (!this.supported) { toast('这台设备不支持语音识别，请打字或点候选词'); return false; }
      try {
        const R = window.SpeechRecognition || window.webkitSpeechRecognition;
        this.rec = new R(); this.rec.lang = 'zh-CN'; this.rec.interimResults = false; this.rec.maxAlternatives = 1;
        this.rec.onresult = (e) => { const t = e.results[0][0].transcript; onResult(t); };
        this.rec.onerror = () => { onEnd && onEnd(); };
        this.rec.onend = () => { this.listening = false; onEnd && onEnd(); };
        this.rec.start(); this.listening = true; return true;
      } catch (e) { toast('语音识别启动失败，请打字'); return false; }
    },
    stop() { try { this.rec && this.rec.stop(); } catch (e) {} this.listening = false; }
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
  function pinyinFlat(s) { // 依赖词典里的 py（声调拼音）；没有就返回原文
    return (s || '').toLowerCase();
  }
  const sameChar = (a, b) => a && b && a === b;
  function lastChar(s) { return (s || '').slice(-1); }
  function firstChar(s) { return (s || '').slice(0, 1); }
  function pyOf(s, data) { return (data.py[s] || '').replace(/\s+/g, ''); }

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
  const PY = { ch: {} }; // 字 -> 拼音（去声调）近似索引：从字典中的 py 字段推得

  function buildIndex(raw) {
    D.words = raw.words || []; D.idioms = raw.idioms || []; D.sayings = raw.sayings || [];
    D.poems = raw.poems || []; D.xiehouyu = raw.xiehouyu || []; D.places = raw.places || [];
    // words: [w, py, theme, mean, ex]
    for (const a of D.words) {
      const w = a[0]; IDX.wordMap[w] = { w, py: a[1], theme: a[2], mean: a[3], ex: a[4] };
      (IDX.wordByFirst[firstChar(w)] = IDX.wordByFirst[firstChar(w)] || []).push(w);
      const m = pyTokens(a[1] || '');
      if (m.length === w.length) { const k = noTone(m[0]); (IDX.wordByPy[k] = IDX.wordByPy[k] || []).push(w); }
    }
    for (const x of D.idioms) {
      const w = x.w; IDX.idiomMap[w] = x;
      (IDX.idiomByFirst[firstChar(w)] = IDX.idiomByFirst[firstChar(w)] || []).push(w);
      const m = pyTokens(x.py || '');
      if (m.length === w.length) { const k = noTone(m[0]); (IDX.idiomByPy[k] = IDX.idiomByPy[k] || []).push(w); }
    }
    for (const s of D.sayings) { IDX.sayingMap[s.w] = s; (IDX.sayingByFirst[firstChar(s.w)] = IDX.sayingByFirst[firstChar(s.w)] || []).push(s.w); }
    for (const p of D.poems) { IDX.poemByUp[p.up] = p; IDX.poemList.push(p); }
    for (const x of D.xiehouyu) { IDX.xhyByUp[x.up] = x; IDX.xhyList.push(x); }
    for (const pl of D.places) { (IDX.placesByType[pl.type] = IDX.placesByType[pl.type] || []).push(pl); }
  }

  // 从带声调拼音取无声调（近似：去声调符号）
  function noTone(p) {
    return p.normalize ? p.normalize('NFD').replace(/[̀-ͯ]/g, '') : p.replace(/[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/g, '');
  }
  function lastPyTone(pyStr, len) {
    const m = pyTokens(pyStr);
    return m && m.length >= len ? m[m.length - 1] : '';
  }

  // ---------- 游戏状态 ----------
  const TIERS = {
    k: {
      name: '幼儿园', title: '词语接龙',
      queues: [['word:动物', 'word:水果', 'word:颜色'], ['word:动物', 'word:食物', 'word:自然'], ['word:水果', 'word:动物', 'word:日常']],
      rounds: 3, perRound: 5, hintAfter: 10, allowPinyin: true,
    },
    g1: {
      name: '小学 1-3 年级', title: '成语 · 诗词',
      queues: [['idiom', 'poem_down', 'idiom'], ['idiom', 'poem_down', 'saying']],
      rounds: 3, perRound: 5, hintAfter: 10, allowPinyin: true,
    },
    g2: {
      name: '小学 4-6 年级', title: '成语 · 歇后语 · 飞花令',
      queues: [['idiom', 'xiehouyu', 'feihualing'], ['xiehouyu', 'feihualing', 'idiom'], ['feihualing', 'idiom', 'xiehouyu']],
      rounds: 3, perRound: 5, hintAfter: 10, allowPinyin: true,
    }
  };
  const MODE_NAMES = {
    word: '词语接龙', idiom: '成语接龙', poem_down: '诗词上下句', saying: '俗语接龙', xiehouyu: '歇后语', feihualing: '诗词飞花令'
  };
  const MODE_RULES = {
    word: ['用上一个词的最后一个字，接一个新词', '小猫 → 猫头鹰（同音也可以哦）'],
    idiom: ['用上一个成语的最后一个字，接一个新成语', '一心一意 → 意气风发'],
    poem_down: ['我说上句，你接下句', '床前明月光 → 疑是地上霜'],
    saying: ['用上一个句子的最后一个字，接一句俗语', '百闻不如一见 → 见多识广'],
    xiehouyu: ['我说前半句，你接后半句', '外甥打灯笼 → 照旧'],
    feihualing: ['抽一个字，轮流说一句含这个字的诗', '令字「月」→ 举头望明月']
  };

  let state = null; // 持久化状态

  function newState(tier) {
    const T = TIERS[tier];
    const queue = rand(T.queues).slice();
    return {
      tier, queue, round: 0, mode: queue[0], theme: null,
      prompt: null, promptInfo: null, stepInRound: 0, stars: 0,
      chain: [], used: [], learned: [], hintsLeft: 3,
      candidates: [], hintShown: false, roundStars: 0, roundCount: 0,
      complete: false, started: false, lastAnswer: '', feihuaChar: null, feihuaUsed: [],
      swapUsed: false, hintShown: false, hintText: '',
    };
  }

  function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {} }
  function load() { try { const s = localStorage.getItem(LS_KEY); if (!s) return null; const o = JSON.parse(s); return o && o.tier && TIERS[o.tier] ? o : null; } catch (e) { return null; } }
  function clearSave() { try { localStorage.removeItem(LS_KEY); } catch (e) {} }

  // ---------- 出题 & 判定 ----------
  function wordHasSucc(a, exclude) {
    const last = lastChar(a[0]);
    return (IDX.wordByFirst[last] || []).some(x => x[0] === last && x !== a[0] && !exclude.includes(x)) || (IDX.wordByPy[lastPyTone(a[1], a[0].length)] || []).some(x => x !== a[0] && !exclude.includes(x));
  }
  function idiomHasSucc(x, exclude) {
    const last = lastChar(x.w);
    return (IDX.idiomByFirst[last] || []).some(y => y[0] === last && y !== x.w && !exclude.includes(y)) || (IDX.idiomByPy[noTone(lastPyTone(x.py, x.w.length))] || []).some(y => y !== x.w && !exclude.includes(y));
  }
  function sayingHasSucc(x, exclude) {
    const last = lastChar(x.w || x);
    return (IDX.sayingByFirst[last] || []).some(y => y !== (x.w || x) && !exclude.includes(y));
  }
  function pickWord(theme, exclude, needConnectable) {
    let pool = D.words.filter(a => (!theme || a[2] === theme) && !exclude.includes(a[0]));
    if (!pool.length) pool = D.words.filter(a => !exclude.includes(a[0]));
    if (needConnectable) {
      const c = pool.filter(a => wordHasSucc(a, exclude));
      if (c.length) pool = c;
    }
    if (!pool.length) return null;
    return rand(pool)[0];
  }
  function pickIdiom(exclude, needConnectable) {
    let pool = D.idioms.filter(x => !exclude.includes(x.w));
    if (needConnectable) {
      const c = pool.filter(x => idiomHasSucc(x, exclude));
      if (c.length) pool = c;
    }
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

  // 新回合：出第一题
  function startRound() {
    const T = TIERS[state.tier];
    state.mode = state.queue[state.round];
    state.stepInRound = 0; state.roundStars = 0;
    state.chain = []; state.used = []; state.roundCount = 0; state.hintsLeft = 3; state.candidates = []; state.hintShown = false;
    nextPrompt(true);
    state.started = true; save();
  }

  function nextPrompt(first) {
    const mode = state.mode;
    if (mode.startsWith('word')) {
      const theme = mode.split(':')[1];
      state.theme = theme;
      state.prompt = pickWord(theme, state.used, true) || pickWord(null, state.used, true) || pickWord(theme, state.used, false) || pickWord(null, [], true);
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
      if (first) {
        state.feihuaChar = pickFeihua([]);
        state.feihuaUsed = [];
      }
      // 飞花令：押令字，孩子说含令字的诗句
      state.prompt = '令字：' + state.feihuaChar;
    }
    save();
  }

  // 判定当前回答是否正确
  function checkAnswer(ansRaw) {
    const ans = stripPunct(ansRaw);
    if (!ans) return { ok: false, reason: 'empty' };
    const mode = state.mode;
    if (mode.startsWith('word')) {
      const last = lastChar(state.prompt);
      if (ans.length < 2) return { ok: false, reason: 'short' };
      const known = IDX.wordMap[ans];
      // 允许：词库里以该字开头的词；同音字（按拼音同音不同调也可）
      const okChar = firstChar(ans) === last;
      let okPy = false;
      if (!okChar) {
        const p = lastPyTone(pyOfAns(ans) || '', ans.length); // 没有拼音表就跳过
        okPy = false;
      }
      if (known) {
        // 词库内的词：必须首字同字或同音
        const first = firstChar(known.w);
        if (first === last) return { ok: true, word: known.w, via: 'char' };
        // 同音兜底：末字与词首字拼音相同（去声调）
        const lp = lastPyTone(pyOfPromptWord(), state.prompt.length);
        const fp = firstPy(known.py);
        if (state.tier === 'k' && lp && fp && noTone(lp) === noTone(fp)) return { ok: true, word: known.w, via: 'pinyin' };
        return { ok: false, reason: 'first', expected: last };
      }
      // 不在词库：只接受首字相同的自由词，并加入词典解释不了 -> 仍判对但讲解走通用
      if (okChar && ans.length >= 2) return { ok: true, word: ans, via: 'free' };
      return { ok: false, reason: 'first', expected: last };
    }
    if (mode === 'idiom') {
      if (ans.length !== 4) return { ok: false, reason: 'short' };
      const known = IDX.idiomMap[ans];
      const last = lastChar(state.prompt);
      const okChar = firstChar(ans) === last;
      if (known) {
        if (firstChar(known.w) === last) return { ok: true, word: known.w, via: 'char' };
        const lp = lastPyTone(pyOfPromptIdiom(), state.prompt.length);
        const fp = firstPy(known.py);
        if (lp && fp && noTone(lp) === noTone(fp)) return { ok: true, word: known.w, via: 'pinyin' };
        return { ok: false, reason: 'first', expected: last };
      }
      if (okChar && ans.length === 4) return { ok: true, word: ans, via: 'free' };
      return { ok: false, reason: 'first', expected: last };
    }
    if (mode === 'saying') {
      const last = lastChar(state.prompt);
      if (firstChar(ans) === last) return { ok: true, word: ans, via: 'char' };
      return { ok: false, reason: 'first', expected: last };
    }
    if (mode === 'poem_down') {
      const p = state.promptInfo && state.promptInfo.poem;
      if (!p) return { ok: false, reason: 'no' };
      const target = stripPunct(p.down);
      const a = stripPunct(ans);
      if (a === target || a.includes(target) || target.includes(a) && a.length >= 3) return { ok: true, word: p.down, via: 'char' };
      // 关键字匹配（至少 3 个连续字对上）
      if (a.length >= 3 && commonSubstring(a, target) >= 3) return { ok: true, word: p.down, via: 'fuzzy' };
      return { ok: false, reason: 'poem', expected: p.down };
    }
    if (mode === 'xiehouyu') {
      const x = state.promptInfo && state.promptInfo.xhy;
      if (!x) return { ok: true, word: ans };
      const target = stripPunct(x.down);
      const a = stripPunct(ans);
      const core = target.split(/[（(]/)[0];
      if (a === target || a === core || a.includes(core) || core.includes(a) && a.length >= 2) return { ok: true, word: x.down, via: 'char' };
      return { ok: false, reason: 'xhy', expected: x.down };
    }
    if (mode === 'feihualing') {
      const ch = state.feihuaChar;
      const a = stripPunct(ans);
      if (!a.includes(ch)) return { ok: false, reason: 'feihua', expected: ch };
      const used = (state.feihuaUsed || []).map(stripPunct).concat((state.chain || []).map(c => stripPunct(c.text)));
      if (used.includes(a)) return { ok: false, reason: 'dup' };
      // 识别是课本诗句的，返回对应诗句；否则也接受（含令字、长度≥4）
      const hit = IDX.poemList.find(p => poemHasChar(p, ch) && (stripPunct(p.up) === a || stripPunct(p.down) === a || stripPunct(p.up).includes(a) || stripPunct(p.down).includes(a)));
      if (a.length < 4) return { ok: false, reason: 'short' };
      return { ok: true, word: hit ? (stripPunct(hit.up) === a ? hit.up : (stripPunct(hit.down) === a ? hit.down : ans)) : ans, via: 'char', poem: hit || null };
    }
    return { ok: false, reason: 'no' };
  }

  let _pyCache = {};
  function pyOfAns(ans) { return ''; }
  function pyOfPromptWord() {
    const m = IDX.wordMap[state.prompt]; return m ? m.py : '';
  }
  function pyOfPromptIdiom() { const m = IDX.idiomMap[state.prompt]; return m ? m.py : ''; }
  function firstPy(pyStr) { const m = pyTokens(pyStr); return m ? m[0] : ''; }
  function commonSubstring(a, b) {
    let best = 0; for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) { let k = 0; while (a[i + k] && b[j + k] && a[i + k] === b[j + k]) k++; if (k > best) best = k; } return best;
  }

  // AI 接一步（给孩子下一题）：必须选「后面还能接」的词，避免把游戏接死
  function aiReply(usedWord) {
    const mode = state.mode;
    const exclude = (state.used || []).concat([usedWord]);
    if (mode === 'idiom') {
      let cands = (IDX.idiomByFirst[lastChar(usedWord)] || []).filter(x => !exclude.includes(x));
      if (!cands.length) cands = (IDX.idiomByPy[noTone(lastPyTone(pyOfWordOrIdiom(usedWord), usedWord.length))] || []).filter(x => !exclude.includes(x));
      const withSucc = cands.filter(x => {
        const left = (IDX.idiomByFirst[lastChar(x)] || []).filter(y => !exclude.includes(y) && y !== x);
        const leftPy = (IDX.idiomByPy[lastPyTone((IDX.idiomMap[x] || {}).py || '', x.length)] || []).filter(y => !exclude.includes(y) && y !== x);
        return left.length || leftPy.length;
      });
      const pool = withSucc.length ? withSucc : cands;
      if (pool.length) {
        pool.sort((a, b) => (IDX.idiomByFirst[lastChar(b)] || []).length - (IDX.idiomByFirst[lastChar(a)] || []).length);
        return rand(pool.slice(0, Math.min(5, pool.length)));
      }
      return null;
    }
    if (mode === 'saying') {
      const cands = (IDX.sayingByFirst[lastChar(usedWord)] || []).filter(x => !exclude.includes(x));
      const withSucc = cands.filter(x => (IDX.sayingByFirst[lastChar(x)] || []).some(y => !exclude.includes(y) && y !== x));
      const pool = withSucc.length ? withSucc : cands;
      return pool.length ? rand(pool) : null;
    }
    if (mode.startsWith('word')) {
      let cands = (IDX.wordByFirst[lastChar(usedWord)] || []).filter(x => x[0] === lastChar(usedWord) && !exclude.includes(x));
      if (!cands.length) cands = (IDX.wordByPy[noTone(lastPyTone(pyOfWordOrIdiom(usedWord), usedWord.length))] || []).filter(x => !exclude.includes(x));
      // 只保留「词库里确实以该字开头」的词（同音兜底时也优先有后续的）
      cands = cands.filter(x => !exclude.includes(x));
      const withSucc = cands.filter(x => {
        const byChar = (IDX.wordByFirst[lastChar(x)] || []).some(y => y[0] === lastChar(x) && !exclude.includes(y) && y !== x);
        const a = IDX.wordMap[x];
        const byPy = a ? (IDX.wordByPy[noTone(lastPyTone(a.py || '', x.length))] || []).some(y => !exclude.includes(y) && y !== x) : false;
        return byChar || byPy;
      });
      const pool = withSucc.length ? withSucc : cands;
      if (pool.length) {
        pool.sort((a, b) => (IDX.wordByFirst[lastChar(b)] || []).length - (IDX.wordByFirst[lastChar(a)] || []).length);
        return rand(pool.slice(0, Math.min(5, pool.length)));
      }
      return null;
    }
    return null;
  }
  function pyOfWordOrIdiom(w) {
    if (IDX.wordMap[w]) return IDX.wordMap[w].py || '';
    if (IDX.idiomMap[w]) return IDX.idiomMap[w].py || '';
    return '';
  }

  // 提示：给首字或候选
  function makeHint() {
    const mode = state.mode;
    if (mode.startsWith('word')) {
      const last = lastChar(state.prompt);
      let cands = (IDX.wordByFirst[last] || []).filter(x => x[0] === last && x !== state.prompt && !state.used.includes(x));
      if (!cands.length) cands = (IDX.wordByPy[noTone(lastPyTone(pyOfPromptWord(), state.prompt.length))] || []).filter(x => x !== state.prompt && !state.used.includes(x));
      return { type: 'first', ch: last, cands: shuffle(cands).slice(0, 3) };
    }
    if (mode === 'idiom') {
      const last = lastChar(state.prompt);
      let cands = (IDX.idiomByFirst[last] || []).filter(x => x[0] === last && x !== state.prompt && !state.used.includes(x));
      if (!cands.length) cands = (IDX.idiomByPy[noTone(lastPyTone(pyOfPromptIdiom(), state.prompt.length))] || []).filter(x => x !== state.prompt && !state.used.includes(x));
      return { type: 'first', ch: last, cands: shuffle(cands).slice(0, 3) };
    }
    if (mode === 'poem_down') {
      const p = state.promptInfo && state.promptInfo.poem;
      return { type: 'poem', text: p ? ('提示：下一句开头是「' + p.down.slice(0, 2) + '」') : '', cands: [] };
    }
    if (mode === 'xiehouyu') {
      const x = state.promptInfo && state.promptInfo.xhy;
      return { type: 'xhy', text: x ? ('提示：后半句有「' + x.down.slice(0, 2) + '…」') : '', cands: [] };
    }
    if (mode === 'feihualing') {
      const ch = state.feihuaChar;
      const pool = D.poems.filter(p => poemHasChar(p, ch));
      const sample = pool.length ? rand(pool) : null;
      return { type: 'feihua', text: sample ? ('提示：' + sample.author + '「' + sample.up + '…」') : '想想学过的古诗', cands: [] };
    }
    return { type: 'none', cands: [] };
  }

  // 讲解（自定义答案不在词库时给出通用提示）
  function explainCurrent() {
    const mode = state.mode;
    const p = state.prompt || '今天学的这个内容';
    if (mode.startsWith('word')) {
      const w = IDX.wordMap[p];
      if (w) return { kind: '词语', title: w.w, py: prettyPy(w.py, w.w), mean: w.mean, ex: '例句：' + w.ex };
      return { kind: '词语', title: p, py: '', mean: '这是一个常见词语。', ex: '多读几遍就记住啦。' };
    }
    if (mode === 'idiom') {
      const x = IDX.idiomMap[p];
      if (x) return { kind: '成语', title: x.w, py: prettyPy(x.py, x.w), mean: x.mean, ex: '例句：' + x.ex + (x.src ? '（' + x.src + '）' : '') };
      return { kind: '成语', title: p, py: '', mean: '这是一个成语。', ex: '多读几遍就记住啦。' };
    }
    if (mode === 'saying') {
      const s = IDX.sayingMap[p];
      if (s) return { kind: '俗语', title: s.w, py: prettyPy(s.py, s.w), mean: s.mean, ex: '例句：' + s.ex };
      return { kind: '俗语', title: p, py: '', mean: '这是一句俗语。', ex: '' };
    }
    if (mode === 'poem_down') {
      const poem = state.promptInfo && state.promptInfo.poem;
      if (poem) return { kind: '诗句', title: poem.up + '，' + poem.down, py: '', mean: '白话：' + poem.trans, ex: '—— ' + poem.author + '《' + poem.title + '》' };
    }
    if (mode === 'xiehouyu') {
      const x = state.promptInfo && state.promptInfo.xhy;
      if (x) return { kind: '歇后语', title: x.up + '——' + x.down, py: prettyPy(x.py || '', x.down), mean: x.mean, ex: '例句：' + (x.ex || '') };
    }
    if (mode === 'feihualing') {
      return { kind: '飞花令', title: '令字「' + state.feihuaChar + '」', py: '', mean: '说一句含有「' + state.feihuaChar + '」字的古诗，不能重复哦。', ex: '比如：举头望明月，低头思故乡。' };
    }
    return { kind: '讲解', title: p, py: '', mean: '', ex: '' };
  }

  function prettyPy(py, w) {
    if (!py) return '';
    const m = py.match(/[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü]+/g);
    if (!m) return '';
    return m.join(' ');
  }
  function pyTokens(py) { return (py || '').match(/[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü]+/g) || []; }

  // ---------- 界面渲染 ----------
  function showScreen(id) {
    $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  }

  function renderRoundCard() {
    const mode = state.queue[state.round];
    const rule = MODE_RULES[mode.split(':')[0]] || ['接龙', ''];
    $('#rc-step').textContent = '第 ' + (state.round + 1) + ' / ' + state.queue.length + ' 回合';
    $('#rc-title').textContent = MODE_NAMES[mode.split(':')[0]] + (mode.startsWith('word') ? '（' + mode.split(':')[1] + '）' : '');
    $('#rc-rule').textContent = rule[0];
    $('#rc-example').textContent = '例：' + rule[1];
    $('#btn-swap-mode').hidden = state.round >= state.queue.length || state.swapUsed;
    showScreen('screen-roundcard');
    TTS.speak('第' + (state.round + 1) + '回合，' + MODE_NAMES[mode.split(':')[0]] + '。' + rule[0]);
  }

  function renderPlay() {
    const mode = state.mode;
    const baseMode = mode.split(':')[0];
    $('#play-step-label').textContent = '第 ' + (state.round + 1) + ' / ' + state.queue.length + ' 回合 · ' + MODE_NAMES[baseMode];
    // dots
    const dots = $('#play-dots'); dots.innerHTML = '';
    for (let i = 0; i < TIERS[state.tier].perRound; i++) {
      const d = document.createElement('i');
      if (i < state.roundCount) d.className = 'done';
      if (i === state.roundCount) d.className = 'on';
      dots.appendChild(d);
    }
    $('#play-stars').textContent = '★ ' + state.stars;
    $('#hint-left').textContent = state.hintsLeft;
    // prompt
    const label = baseMode === 'poem_down' ? '我说上句，你接下句' : baseMode === 'xiehouyu' ? '我说前半句，你接后半句' : baseMode === 'feihualing' ? '轮流说一句含令字的诗' : '请接下一个' + (baseMode === 'word' ? '词' : '成语');
    $('#prompt-label').textContent = label;
    $('#prompt-word').textContent = state.prompt || '—';
    let sub = '';
    if (baseMode === 'word' || baseMode === 'idiom') {
      const w = IDX.wordMap[state.prompt] || IDX.idiomMap[state.prompt];
      sub = (state.prompt || '') + (w && w.py ? '  ' + prettyPy(w.py, state.prompt) : '');
      sub = '首字要接「' + lastChar(state.prompt) + '」哦';
    } else if (baseMode === 'saying') sub = '首字要接「' + lastChar(state.prompt) + '」哦';
    if (baseMode === 'poem_down') sub = '我念上句，你接下一句';
    if (baseMode === 'xiehouyu') sub = '我念前半句，你接后半句';
    if (baseMode === 'feihualing') sub = '令字「' + state.feihuaChar + '」，说一句含它的诗';
    $('#prompt-sub').textContent = sub;
    // tip
    const tip = $('#prompt-tip');
    if (state.hintShown && state.hintText) { tip.hidden = false; tip.textContent = state.hintText; } else { tip.hidden = true; tip.textContent = ''; }
    // candidates
    const cands = $('#candidates');
    if (state.candidates && state.candidates.length) {
      cands.hidden = false; cands.innerHTML = '';
      state.candidates.forEach(c => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = c;
        b.addEventListener('click', () => submit(c));
        cands.appendChild(b);
      });
    } else { cands.hidden = true; cands.innerHTML = ''; }
    // chain strip
    const strip = $('#chain-strip'); strip.innerHTML = '';
    (state.chain || []).forEach(it => {
      const s = document.createElement('span'); s.textContent = it.text; s.className = it.who === 'me' ? 'me' : 'ai';
      strip.appendChild(s);
    });
    strip.scrollLeft = strip.scrollWidth;
    showScreen('screen-play');
    $('#answer-input').focus({ preventScroll: true });
  }

  function renderSettle(finalRound) {
    const step = finalRound ? '本局结束' : ('第 ' + (state.round + 1) + ' / ' + state.queue.length + ' 回合结束');
    if (finalRound) {
      $('#fn-title').textContent = state.stars >= 12 ? '太厉害了，满星通关！' : state.stars >= 8 ? '你真棒！' : '今天真棒，再来一次吧！';
      $('#fn-stars').textContent = '★'.repeat(Math.min(5, Math.max(1, Math.round(state.stars / 3)))) + '☆'.repeat(5 - Math.min(5, Math.max(1, Math.round(state.stars / 3))));
      $('#fn-line').textContent = '共获得 ' + state.stars + ' 颗星，学会了 ' + state.learned.length + ' 个新词句。';
      $('#fn-learned').innerHTML = state.learned.length ? state.learned.map(l => '<span><b>' + l.title + '</b> ' + l.kind + '</span>').join('') : '<span>还没有问过「不懂」，下次可以多问问哦</span>';
      showScreen('screen-final');
      TTS.speak('本局结束，你获得了' + state.stars + '颗星，真棒！');
    } else {
      $('#st-step').textContent = step;
      const rs = state.roundStars;
      $('#st-title').textContent = rs >= 4 ? '接得真棒！' : rs >= 2 ? '不错哦，继续加油！' : '没关系，下一回合再来！';
      $('#st-stars').textContent = '★'.repeat(Math.min(3, rs || 1)) + '☆'.repeat(3 - Math.min(3, rs || 1));
      $('#st-line').textContent = '这一回合接对了 ' + state.roundCount + ' 次。';
      const recent = state.learned.slice(-6);
      $('#st-learned').innerHTML = recent.length ? recent.map(l => '<span><b>' + l.title + '</b> ' + l.kind + '</span>').join('') : '<span>这一回合没有问「不懂」</span>';
      $('#btn-next-round').textContent = state.round + 1 < state.queue.length ? '进入下一回合' : '查看本局成绩';
      showScreen('screen-settle');
      TTS.speak(rs >= 4 ? '接得真棒！' : '不错哦，继续加油！');
    }
  }

  // ---------- 流程动作 ----------
  function startGame(tier) {
    state = newState(tier);
    state.swapUsed = false;
    save();
    renderRoundCard();
  }

  function beginRound() {
    if (!state.started) startRound(); else startRound();
    state.lastAnswer = '';
    state.candidates = []; state.hintShown = false; state.hintText = '';
    renderPlay();
    TTS.speak(state.prompt ? ('请接：' + state.prompt) : '');
    startHintTimer();
  }

  let hintTimer = null;
  function startHintTimer() {
    clearTimeout(hintTimer);
    const T = TIERS[state.tier];
    hintTimer = setTimeout(() => {
      if (!state || state.complete) return;
      if (state.stepInRound === state.roundCount && state.stepInRound > 0) return;
      const h = makeHint();
      state.hintShown = true;
      state.hintText = h.ch ? ('小提示：首字是「' + h.ch + '」') : (h.text || '');
      if (h.ch && h.cands && h.cands.length && state.hintsLeft > 0) { state.hintsLeft--; state.candidates = h.cands; }
      renderPlay();
    }, T.hintAfter * 1000);
  }
  function stopHintTimer() { clearTimeout(hintTimer); }

  function submit(ansRaw) {
    if (!state || !state.prompt) return;
    const ans = stripPunct(String(ansRaw || ''));
    if (!ans) { toast('先说一个答案吧'); return; }
    // 关键词意图：不懂 / 什么意思 -> 触发讲解（不判错）
    const askNotice = /不懂|什么意思|啥意思|听不懂|不明白|不知道|不会|不会说|教我/.test(ans);
    if (askNotice) { openExplain(); return; }
    const already = (state.used || []).some(x => stripPunct(x) === ans) || (state.chain || []).some(c => stripPunct(c.text) === ans);
    if (already && !/不懂|什么意思/.test(ans)) { toast('这个已经接过啦，换一个', 1800); return; }
    const r = checkAnswer(ans);
    if (!r.ok) {
      sfx.bad();
      if (r.reason === 'first') toast('首字要接「' + r.expected + '」哦，再想想', 2000);
      else if (r.reason === 'poem') toast('再想想下一句是什么？', 2000);
      else if (r.reason === 'xhy') toast('后半句还没说全哦', 2000);
      else if (r.reason === 'feihua') toast('诗句里要有令字「' + r.expected + '」哦', 2000);
      else if (r.reason === 'dup') toast('这句已经说过了，换一句', 2000);
      else toast('再接一次试试', 1800);
      return;
    }
    // 正确
    sfx.ok();
    const usedWord = r.word;
    state.used.push(usedWord);
    state.chain.push({ text: usedWord, who: 'me' });
    state.roundCount++;
    state.roundStars++;
    state.stars++;
    // 飞花令记录
    if (state.mode === 'feihualing') { state.feihuaUsed.push(usedWord); }

    if (state.roundCount >= TIERS[state.tier].perRound) {
      // 回合完成
      sfx.star();
      state.round++;
      state.candidates = []; state.hintShown = false; state.hintText = '';
      state.candidates = [];
      stopHintTimer();
      if (state.round >= state.queue.length) { state.complete = true; save(); renderSettle(true); }
      else { save(); renderSettle(false); }
      return;
    }
    // 给出下一题
    if (state.mode === 'idiom' || state.mode === 'saying' || state.mode.startsWith('word')) {
      const reply = aiReply(usedWord);
      let next = reply;
      const hasSucc = (w) => {
        if (state.mode.startsWith('word')) {
          const a = IDX.wordMap[w]; const ex = state.used.concat([w]);
          return (IDX.wordByFirst[lastChar(w)] || []).some(y => y[0] === lastChar(w) && !ex.includes(y) && y !== w) || (a && (IDX.wordByPy[noTone(lastPyTone(a.py || '', w.length))] || []).some(y => !ex.includes(y) && y !== w));
        }
        if (state.mode === 'idiom') {
          const a = IDX.idiomMap[w]; const ex = state.used.concat([w]);
          return (IDX.idiomByFirst[lastChar(w)] || []).some(y => !ex.includes(y) && y !== w) || (a && (IDX.idiomByPy[noTone(lastPyTone(a.py || '', w.length))] || []).some(y => !ex.includes(y) && y !== w));
        }
        const ex = state.used.concat([w]);
        return (IDX.sayingByFirst[lastChar(w)] || []).some(y => !ex.includes(y) && y !== w);
      };
      if (!next || !hasSucc(next)) { // 词库没有可接，换一个不接死的新词
        if (state.mode.startsWith('word')) next = pickWord(state.theme, state.used, true) || pickWord(null, state.used, true);
        else if (state.mode === 'idiom') next = pickIdiom(state.used, true);
        else next = pickSaying(state.used);
      }
      if (next) {
        state.used.push(next);
        state.chain.push({ text: next, who: 'ai' });
        state.prompt = next;
        state.promptInfo = null;
      } else { state.prompt = null; state.complete = true; save(); renderSettle(state.round >= state.queue.length); return; }
    } else if (state.mode === 'poem_down') {
      const p = pickPoem(state.used);
      if (p) { state.prompt = p.up; state.promptInfo = { poem: p, key: p.up + '|' + p.down }; state.used.push(p.up + '|' + p.down); }
      else { state.prompt = null; }
    } else if (state.mode === 'xiehouyu') {
      const x = pickXHY(state.used);
      if (x) { state.prompt = x.up; state.promptInfo = { xhy: x, key: x.up }; state.used.push(x.up); }
      else { state.prompt = null; }
    } else if (state.mode === 'feihualing') {
      // 飞花令：轮到 AI 接一句（含令字的不重复诗句），优先说含令字的那一句
      const ch = state.feihuaChar;
      const usedTexts = state.chain.map(c => c.text).join('');
      const pool = D.poems.filter(p => poemHasChar(p, ch) && !usedTexts.includes(p.up) && !usedTexts.includes(p.down));
      const pickP = pool.length ? rand(pool) : null;
      let line = '';
      if (pickP) line = pickP.up.includes(ch) ? pickP.up : pickP.down;
      if (line) { state.chain.push({ text: line, who: 'ai' }); state.prompt = line; state.promptInfo = { poem: pickP }; }
      // 下一题仍是同一个令字
    }
    state.candidates = []; state.hintShown = false; state.hintText = '';
    state.lastAnswer = '';
    $('#answer-input').value = '';
    save();
    renderPlay();
    TTS.speak(state.prompt ? state.prompt : '');
    startHintTimer();
  }

  function openExplain() {
    const ex = explainCurrent();
    if (!ex || !ex.title) return;
    state.learned.push({ title: ex.title, kind: ex.kind });
    save();
    $('#ex-kind').textContent = ex.kind + ' · 讲解';
    $('#ex-title').textContent = ex.title;
    $('#ex-py').textContent = ex.py || '';
    $('#ex-mean').textContent = ex.mean || '';
    $('#ex-ex').textContent = ex.ex || '';
    $('#overlay-explain').hidden = false;
    TTS.speak(ex.title + '。' + (ex.mean || ''));
    stopHintTimer();
  }
  function closeExplain() {
    $('#overlay-explain').hidden = true;
    TTS.stop();
    if (state) { renderPlay(); startHintTimer(); }
  }

  // ---------- 漫游模式 ----------
  const ROAM = {
    status: '未开启', watchId: null, lastPlace: null, cooldown: {}, detailNo: null,
    on: true,
    init() { },
    locate() {
      const el = $('#roam-status');
      if (!navigator.geolocation) { el.textContent = '这台设备不支持定位，可手动选择地点听讲解'; return; }
      el.textContent = '正在获取车的位置…';
      navigator.geolocation.getCurrentPosition(pos => {
        const dists = D.places.map(p => ({ p, d: haversine(pos.coords.latitude, pos.coords.longitude, p.lat || 0, p.lng || 0) })).filter(x => x.d > 0);
        const near = dists.sort((a, b) => a.d - b.d)[0];
        if (near && near.d < 5) { el.textContent = '定位成功，距离「' + near.p.name + '」约 ' + Math.round(near.d) + ' 公里'; }
        else el.textContent = '已获取位置。附近 5 公里暂无收录地点，可手动选择地点听讲解。';
      }, () => { el.textContent = '定位未授权，可手动选择地点听讲解'; }, { timeout: 5000, maximumAge: 60000 });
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
        b.innerHTML = '<strong>' + p.name + '</strong><small>' + p.city + ' · ' + p.type + '</small>';
        b.addEventListener('click', () => { sfx.tap(); this.openDetail(p.no); });
        list.appendChild(b);
      });
    },
    openDetail(no) {
      const p = D.places.find(x => x.no === no); if (!p) return;
      this.detailNo = no;
      const box = $('#roam-detail'); box.hidden = false;
      box.innerHTML = '<div class="card"><div class="rv-row"><h3>' + p.name + '</h3><div class="roam-item small muted">' + p.city + ' · ' + p.type + '</div></div>' +
        '<div class="rv-row"><div class="rv-label">地名由来</div><div class="rv-text">' + p.origin + '</div></div>' +
        '<div class="rv-row"><div class="rv-label">词语 / 成语</div><div class="rv-text">' + p.words + '</div></div>' +
        '<div class="rv-row"><div class="rv-label">诗句 / 名句</div><div class="rv-poem">' + p.poem + '</div><div class="rv-src">' + (p.src || '') + '</div></div>' +
        (p.xhy && p.xhy !== '—' ? '<div class="rv-row"><div class="rv-label">歇后语</div><div class="rv-text">' + p.xhy + '</div></div>' : '') +
        '<div class="rv-row"><div class="rv-label">互动题</div><div class="rv-text">' + p.quiz + '</div></div>' +
        '<div class="rv-acts"><button class="btn primary" id="rv-speak">🔊 听一听</button><button class="btn ghost" id="rv-close">收起</button></div></div>';
      $('#rv-speak').addEventListener('click', () => { sfx.tap(); TTS.speak(p.name + '。' + p.origin + '。' + p.words + '。' + p.poem + '。互动题：' + p.quiz); });
      $('#rv-close').addEventListener('click', () => { box.hidden = true; this.detailNo = null; this.renderList(); });
      this.renderList();
    },
    checkGeo() {
      if (!this.on || !navigator.geolocation) return;
      if (this.watchId != null) return;
      try {
        this.watchId = navigator.geolocation.watchPosition(pos => {
          const near = D.places.filter(p => p.lat && p.lng).map(p => ({ p, d: haversine(pos.coords.latitude, pos.coords.longitude, p.lat, p.lng) })).sort((a, b) => a.d - b.d)[0];
          if (!near || near.d > 1) return;
          const now = Date.now();
          if (this.cooldown[near.p.no] && now - this.cooldown[near.p.no] < 30 * 60 * 1000) return;
          this.cooldown[near.p.no] = now; this.lastPlace = near.p;
          renderRoamBanner(near.p);
        }, () => { }, { enableHighAccuracy: true, maximumAge: 60000, timeout: 10000 });
      } catch (e) { }
    },
    open() {
      showScreen('screen-roam');
      this.checkGeo();
      if (state && state.detailNo) {}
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
  function renderRoamBanner(p) {
    // 到达推送：底部 toast + 语音，不打断导航
    toast('我们到了「' + p.name + '」，想知道这里有什么诗吗？', 5000);
    TTS.speak('我们到了' + p.name + '，你知道关于这里的诗吗？');
    const b = document.createElement('div'); // 可撤回卡片
    // 仅在漫游页显示
  }

  // ---------- 事件 ----------
  function bind() {
    $('#btn-home').addEventListener('click', () => { stopHintTimer(); TTS.stop(); showScreen('screen-home'); });
    $$('.tier-card').forEach(b => b.addEventListener('click', () => { sfx.tap(); startGame(b.dataset.tier); }));
    $('#btn-round-start').addEventListener('click', () => { sfx.tap(); beginRound(); });
    $('#btn-swap-mode').addEventListener('click', () => {
      if (!state || state.swapUsed) return;
      const pool = state.queue.filter((m, i) => i !== state.round);
      if (!pool.length) return;
      state.queue[state.round] = rand(pool);
      state.swapUsed = true; state.started = false;
      save(); renderRoundCard();
    });
    $('#btn-submit').addEventListener('click', () => submit($('#answer-input').value));
    $('#answer-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(e.target.value); } });
    $('#btn-mic').addEventListener('click', () => {
      if (!state) return;
      const btn = $('#btn-mic');
      if (ASR.listening) { ASR.stop(); btn.classList.remove('listening'); return; }
      const started = ASR.start(t => {
        // 语音里可能包含 "不懂" 等意图
        if (/不懂|什么意思|啥意思|听不懂/.test(t)) { openExplain(); return; }
        $('#answer-input').value = t; submit(t);
      }, () => { btn.classList.remove('listening'); });
      if (started) { btn.classList.add('listening'); toast('我在听，请说答案'); }
    });
    $('#btn-explain').addEventListener('click', () => { openExplain(); });
    $('#btn-hint').addEventListener('click', () => {
      if (!state) return;
      if (state.hintsLeft <= 0) { toast('提示用完了，自己再想想吧'); return; }
      const h = makeHint();
      state.hintsLeft--; state.hintShown = true;
      state.hintText = h.ch ? ('小提示：首字是「' + h.ch + '」') : (h.text || '');
      if (h.ch && h.cands && h.cands.length) state.candidates = h.cands;
      $('#hint-left').textContent = state.hintsLeft;
      save(); renderPlay(); sfx.tap();
    });
    $('#btn-quit').addEventListener('click', () => { stopHintTimer(); TTS.stop(); showScreen('screen-home'); });
    $('#btn-explain-close').addEventListener('click', closeExplain);
    $('#btn-next-round').addEventListener('click', () => { sfx.tap(); if (state.round >= state.queue.length) { state.complete = true; renderSettle(true); } else renderRoundCard(); });
    $('#btn-again').addEventListener('click', () => { startGame(state.tier); });
    $('#btn-back-home').addEventListener('click', () => { showScreen('screen-home'); });
    $('#btn-roam').addEventListener('click', () => { sfx.tap(); ROAM.open(); });
    $('#btn-settings').addEventListener('click', () => { $('#set-tier').textContent = state ? TIERS[state.tier].name : '—'; showScreen('screen-settings'); });
    $('#btn-settings-close').addEventListener('click', () => { showScreen('screen-home'); });
    $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
    $('#set-roam').addEventListener('change', (e) => { ROAM.on = e.target.checked; toast(ROAM.on ? '漫游模式已开启' : '漫游模式已关闭'); });
    $('#set-tts').addEventListener('change', (e) => { TTS.enabled = e.target.checked; if (!TTS.enabled) TTS.stop(); });
    $('#set-rate').addEventListener('input', (e) => { TTS.rate = Number(e.target.value) || 1; });
    // 页面隐藏/显示：暂停语音与提示计时，保留进度（SY-3）
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { TTS.stop(); clearTimeout(hintTimer); }
      else if (state && $('#screen-play').classList.contains('active')) startHintTimer();
    });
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
    await window.loadGameData();
    buildIndex(window.GAME_DATA);
    bind();
    // 恢复进度
    const saved = load();
    if (saved && saved.tier && TIERS[saved.tier] && !saved.complete && saved.started) {
      state = saved; state.started = true;
      if (state.mode && state.prompt) { renderPlay(); }
      else renderRoundCard();
      // 提示已恢复上次进度
    } else {
      showScreen('screen-home');
    }
    if (navigator.geolocation) { ROAM.locate(); ROAM.checkGeo(); }
  }
  document.addEventListener('DOMContentLoaded', boot);
  // 调试钩子（测试用，不影响游戏）
  window.__game = {
    getState: () => state, submit, startGame, beginRound, explainCurrent,
    // 测试辅助：按当前题面推导一个正确答案
    answerFor() {
      if (!state || !state.prompt) return '';
      const mode = state.mode;
      if (mode.startsWith('word')) {
        const last = lastChar(state.prompt);
        const xs = (IDX.wordByFirst[last] || []).filter(x => x[0] === last && x !== state.prompt && !state.used.includes(x));
        if (xs.length) return rand(xs);
        const ys = (IDX.wordByPy[noTone(lastPyTone(pyOfPromptWord(), state.prompt.length))] || []).filter(x => x !== state.prompt && !state.used.includes(x));
        return ys.length ? rand(ys) : '';
      }
      if (mode === 'idiom') {
        const last = lastChar(state.prompt);
        const xs = (IDX.idiomByFirst[last] || []).filter(x => !state.used.includes(x));
        if (xs.length) return rand(xs);
        const ys = (IDX.idiomByPy[noTone(lastPyTone(pyOfPromptIdiom(), state.prompt.length))] || []).filter(x => !state.used.includes(x));
        return ys.length ? rand(ys) : '';
      }
      if (mode === 'saying') { const xs = (IDX.sayingByFirst[lastChar(state.prompt)] || []).filter(x => !state.used.includes(x)); return xs.length ? rand(xs) : ''; }
      if (mode === 'poem_down') { const p = state.promptInfo && state.promptInfo.poem; return p ? p.down : ''; }
      if (mode === 'xiehouyu') { const x = state.promptInfo && state.promptInfo.xhy; return x ? x.down.split(/[（(]/)[0] : ''; }
      if (mode === 'feihualing') { const ch = state.feihuaChar; const used = (state.chain || []).map(c => c.text).join(''); const p = D.poems.find(p => (p.up.includes(ch) || p.down.includes(ch)) && !used.includes(p.up) && !used.includes(p.down) && !state.feihuaUsed.includes(p.up) && !state.feihuaUsed.includes(p.down)); if (!p) return ''; return p.up.includes(ch) ? p.up : p.down; }
      return '';
    }
  };
})();
