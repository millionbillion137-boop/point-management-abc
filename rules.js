// クイズ形式ごとの得点計算。
// 状態は「プレイヤー一覧 + 操作の記録（events）」だけを持ち、表示はそこから毎回計算し直す。
// こうしておくと「元に戻す」は最後の記録を消すだけで済み、途中で数値設定を変えても正しく再計算される。
(function (root) {
  'use strict';

  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

  // ---------- 共通の処理 ----------
  function win(g, p) {
    if (p.status !== 'active') return;
    p.status = 'win';
    p.order = ++g.winCount;
  }
  function lose(g, p) {
    if (p.status !== 'active') return;
    p.status = 'lose';
    p.order = ++g.loseCount;
  }
  const active = g => g.players.filter(p => p.status === 'active');
  const bySeed = (a, b) => a.seed - b.seed;

  // 勝ち抜け枠が埋まったら終了。残りの人数が残り枠以下になったら、残り全員を判定基準の順で勝ち抜けにする。
  function checkSlots(g) {
    const slots = num(g.cfg.slots, 0);
    if (!slots || g.over) return;
    const wins = g.players.filter(p => p.status === 'win').length;
    if (wins >= slots) { g.over = true; return; }
    const rest = active(g);
    const someoneLost = g.players.some(p => p.status === 'lose');
    if (someoneLost && rest.length > 0 && rest.length <= slots - wins) {
      rest.sort(g.rule.compare).forEach(p => win(g, p));
      g.msg = '残り全員が勝ち抜け';
      g.over = true;
    }
  }

  // 制限時間で終了（Number N）：残りの勝ち抜け枠を判定基準の順に埋める。
  // 枠の境目で判定基準まで並んだら、その人たちだけで早押しプレーオフ（1問正解で勝ち抜け・1問誤答で敗退）
  function timeUp(g) {
    if (g.over || g.timeUp) return false;
    const rule = g.rule;
    if (rule.prepareCompare) rule.prepareCompare(g);
    g.timeUp = true;
    g.over = true;
    const slots = num(g.cfg.slots, 0);
    const need = slots ? slots - g.players.filter(p => p.status === 'win').length : 0;
    const list = active(g).sort(rule.compare);
    if (need <= 0 || !list.length) { g.msg = '時間切れで終了'; return true; }
    if (list.length <= need) { list.forEach(p => win(g, p)); g.msg = '時間切れ：残り全員が勝ち抜け'; return true; }
    const border = list[need - 1];
    const crit = rule.crit || (() => 0);
    if (crit(list[need], border) !== 0) {
      list.slice(0, need).forEach(p => win(g, p));
      g.msg = `時間切れ：${list.slice(0, need).map(p => p.call).join('・')} が勝ち抜け`;
      return true;
    }
    const above = list.filter(p => crit(p, border) < 0);
    const tied = list.filter(p => crit(p, border) === 0);
    above.forEach(p => win(g, p));
    g.playoff = [{ kind: 'win', n: need - above.length, ids: tied.map(p => p.id) }];
    g.msg = `時間切れ：勝ち抜け${need - above.length}枠をプレーオフ（${tied.map(p => p.call).join('・')}）`;
    return true;
  }

  // 早押しプレーオフ：判定対象者だけで解答する。
  // 勝ち抜けのプレーオフは 正解→勝ち抜け／誤答→敗退（プレーオフから外れる）。
  // 脱落のプレーオフは 正解→残留（プレーオフから外れる）／誤答→失格。
  // 残り枠と残りの人数が同じになったら、残った人はそのまま決まる。
  function poState(g, po) {
    po.out = po.out || [];
    const done = po.ids.filter(id => g.byId[id] && g.byId[id].status === po.kind).length;
    const cand = po.ids.map(id => g.byId[id]).filter(p => p && p.status === 'active' && !po.out.includes(p.id));
    return { left: po.n - done, cand };
  }
  function poSettle(g) {
    (g.playoff || []).forEach(po => {
      const { left, cand } = poState(g, po);
      if (left > 0 && cand.length && cand.length <= left) cand.forEach(p => (po.kind === 'win' ? win : lose)(g, p));
    });
    g.poActive = (g.playoff || []).find(po => { const { left, cand } = poState(g, po); return left > 0 && cand.length > 0; }) || null;
  }
  const poWord = g => g.rule.poWord || 'プレーオフ';   // 同点のときの決め方の呼び名（500問耐久クイズはサドンデス）
  function poAnswer(g, p, ok) {
    const po = g.poActive;
    if (po.kind === 'win') { if (ok) win(g, p); else po.out.push(p.id); }
    else { if (ok) po.out.push(p.id); else lose(g, p); }
    g.msg = `${poWord(g)}：${p.call} ${ok ? (po.kind === 'win' ? g.rule.winWord || '勝ち抜け' : '残留') : (po.kind === 'win' ? '敗退' : '失格')}`;
    poSettle(g);
  }

  // 誤答で失格になる回数の表示（0 = 制限なし）
  const wrongMarks = (p, max) => (max > 0 ? { used: p.wrongs, max } : null);

  // ---------- 各ルール ----------
  const RULES = {};

  RULES.rentou = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 12,     // この形式を選んだときの参加人数
    name: '連答つき N○M×',
    title: c => `連答つき ${c.target}○${c.maxWrong}×`,
    usesSlots: true,
    defaults: { target: 5, maxWrong: 2, correctPt: 1, chainPt: 2, slots: 5 },
    fields: [
      { k: 'target', label: '勝ち抜けポイント', min: 1 },
      { k: 'maxWrong', label: '失格になる誤答数（0=なし）', min: 0 },
      { k: 'correctPt', label: '正解のポイント', min: 0 },
      { k: 'chainPt', label: '連答権ありで正解のポイント', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [['pts', 'ポイント'], ['wrongs', '誤答']],
    init: (p, c) => { p.pts = p.adv; p.wrongs = 0; },
    correct(g, p) {
      const c = g.cfg;
      if (g.chain === p.id) { p.pts += num(c.chainPt, 2); g.chain = null; }
      else { p.pts += num(c.correctPt, 1); g.chain = p.id; }
      this.check(g, p);
    },
    wrong(g, p) {
      p.wrongs++;
      if (g.chain === p.id) g.chain = null;
      this.check(g, p);
    },
    check(g, p) {
      const c = g.cfg;
      if (p.pts >= num(c.target, 5)) win(g, p);
      else if (c.maxWrong > 0 && p.wrongs >= c.maxWrong) lose(g, p);
      if (p.status !== 'active' && g.chain === p.id) g.chain = null;
    },
    compare: (a, b) => b.pts - a.pts || a.wrongs - b.wrongs || bySeed(a, b),
    view: (g, p) => ({
      main: p.pts,
      badges: g.chain === p.id ? [{ text: '連答権', cls: 'chain' }] : [],
      marks: wrongMarks(p, num(g.cfg.maxWrong, 0)),
    }),
  };

  RULES.nox = {
    group: 'other',   // ルール選択の区分（abc / その他）
    players: 1,     // この形式を選んだときの参加人数
    name: 'N○M×',
    title: c => `${c.target}○${c.maxWrong}×`,
    usesSlots: true,
    defaults: { target: 7, maxWrong: 3, slots: 0 },
    fields: [
      { k: 'target', label: '勝ち抜けの正解数', min: 1 },
      { k: 'maxWrong', label: '失格になる誤答数（0=なし）', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [],
    init: (p) => { p.correct = p.adv; p.wrongs = 0; },
    correct(g, p) { p.correct++; this.check(g, p); },
    wrong(g, p) { p.wrongs++; this.check(g, p); },
    check(g, p) {
      if (p.correct >= num(g.cfg.target, 7)) win(g, p);
      else if (g.cfg.maxWrong > 0 && p.wrongs >= g.cfg.maxWrong) lose(g, p);
    },
    compare: (a, b) => b.correct - a.correct || a.wrongs - b.wrongs || bySeed(a, b),
    view: (g, p) => ({ main: p.correct, marks: wrongMarks(p, num(g.cfg.maxWrong, 0)) }),
  };

  // N○M休：誤答するとM問休み（毎回同じ）
  RULES.nrest = {
    group: 'other',   // ルール選択の区分（abc / その他）
    players: 1,     // この形式を選んだときの参加人数
    name: 'N○M休',
    title: c => `${c.target}○${c.rest}休`,
    usesSlots: true,
    defaults: { target: 7, rest: 1, slots: 0 },
    fields: [
      { k: 'target', label: '勝ち抜けの正解数', min: 1 },
      { k: 'rest', label: '誤答したときの休み（問）', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [],
    init: (p) => { p.correct = p.adv; p.wrongs = 0; p.rest = 0; p.skip = false; },
    canAnswer: (g, p) => p.rest <= 0,
    correct(g, p) { p.correct++; this.check(g, p); },
    wrong(g, p) {
      p.wrongs++;
      p.rest = num(g.cfg.rest, 1);
      p.skip = true;   // 誤答した問題そのものは休みに数えない
    },
    onQuestionEnd(g) { RULES.freeze.onQuestionEnd(g); },
    check(g, p) { if (p.correct >= num(g.cfg.target, 7)) win(g, p); },
    compare: (a, b) => b.correct - a.correct || a.wrongs - b.wrongs || bySeed(a, b),
    view: (g, p) => ({
      main: p.correct,
      info: [`誤答 ${p.wrongs}`],   // 管理画面だけに出す
      badges: p.status === 'active' && p.rest > 0 ? [{ text: `休み ${p.rest}`, cls: 'rest' }] : [],
      frozen: p.status === 'active' && p.rest > 0,
    }),
  };

  // NewYork（+N/−M）：正解でN点、誤答でM点減。勝ち抜け点は任意
  RULES.plusminus = {
    group: 'other',   // ルール選択の区分（abc / その他）
    players: 1,     // この形式を選んだときの参加人数
    name: 'NewYork',
    title: c => `NewYork（+${c.plus}/−${c.minus}）`,
    usesSlots: true,
    defaults: { plus: 1, minus: 1, target: 10, slots: 0 },
    fields: [
      { k: 'plus', label: '正解で増える点', min: 0 },
      { k: 'minus', label: '誤答で減る点', min: 0 },
      { k: 'target', label: '勝ち抜けの点（0=なし）', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [],
    init: (p) => { p.pts = p.adv; p.wrongs = 0; },
    correct(g, p) { p.pts += num(g.cfg.plus, 1); this.check(g, p); },
    wrong(g, p) { p.pts -= num(g.cfg.minus, 1); p.wrongs++; },
    check(g, p) { if (g.cfg.target > 0 && p.pts >= g.cfg.target) win(g, p); },
    compare: (a, b) => b.pts - a.pts || a.wrongs - b.wrongs || bySeed(a, b),
    view: (g, p) => ({ main: p.pts }),
  };

  RULES.updown = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 5,     // この形式を選んだときの参加人数
    family: 'number', // Number N としてまとめて選ぶ
    name: 'N up-down',
    title: c => `${c.target} up-down`,
    usesSlots: true,
    defaults: { target: 10, maxWrong: 2, slots: 2, timerMin: 15 },
    fields: [
      { k: 'target', label: '勝ち抜けポイント', min: 1 },
      { k: 'maxWrong', label: '失格になる誤答数（0=なし）', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
      { k: 'timerMin', label: '制限時間（分、0=なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [['pts', 'ポイント'], ['wrongs', '誤答']],
    init: (p) => { p.pts = p.adv; p.wrongs = 0; },
    correct(g, p) { p.pts++; this.check(g, p); },
    wrong(g, p) { p.pts = 0; p.wrongs++; this.check(g, p); },
    check(g, p) {
      if (p.pts >= num(g.cfg.target, 10)) win(g, p);
      else if (g.cfg.maxWrong > 0 && p.wrongs >= g.cfg.maxWrong) lose(g, p);
    },
    crit: (a, b) => b.pts - a.pts,   // 判定基準：(1)ポイントが多い順
    compare: (a, b) => RULES.updown.crit(a, b) || bySeed(a, b),
    view: (g, p) => ({ main: p.pts, marks: wrongMarks(p, num(g.cfg.maxWrong, 0)) }),
  };

  RULES.freeze = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 5,     // この形式を選んだときの参加人数
    family: 'number', // Number N としてまとめて選ぶ
    name: 'Freeze N',
    title: c => `Freeze ${c.target}`,
    usesSlots: true,
    defaults: { target: 10, restPer: 1, maxWrong: 0, slots: 2, timerMin: 15 },
    fields: [
      { k: 'target', label: '勝ち抜けの正解数', min: 1 },
      { k: 'restPer', label: '休み＝誤答回数 × この数', min: 0 },
      { k: 'maxWrong', label: '失格になる誤答数（0=なし）', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
      { k: 'timerMin', label: '制限時間（分、0=なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [['correct', '正解'], ['wrongs', '誤答'], ['rest', '休み']],
    init: (p) => { p.correct = p.adv; p.wrongs = 0; p.rest = 0; p.skip = false; },
    canAnswer: (g, p) => p.rest <= 0,
    correct(g, p) { p.correct++; this.check(g, p); },
    wrong(g, p) {
      p.wrongs++;
      p.rest = p.wrongs * num(g.cfg.restPer, 1);
      p.skip = true;   // 誤答した問題そのものは休みに数えない
      this.check(g, p);
    },
    onQuestionEnd(g) {
      g.players.forEach(p => {
        if (p.skip) p.skip = false;
        else if (p.rest > 0) p.rest--;
      });
    },
    check(g, p) {
      if (p.correct >= num(g.cfg.target, 10)) win(g, p);
      else if (g.cfg.maxWrong > 0 && p.wrongs >= g.cfg.maxWrong) lose(g, p);
    },
    crit: (a, b) => b.correct - a.correct || a.wrongs - b.wrongs,   // 判定基準：(1)正解数 (2)誤答回数が少ない順
    compare: (a, b) => RULES.freeze.crit(a, b) || bySeed(a, b),
    view: (g, p) => ({
      main: p.correct,
      info: [`誤答 ${p.wrongs}`],   // 管理画面だけに出す
      badges: p.status === 'active' && p.rest > 0 ? [{ text: `休み ${p.rest}`, cls: 'rest' }] : [],
      marks: wrongMarks(p, num(g.cfg.maxWrong, 0)),
      frozen: p.status === 'active' && p.rest > 0,
    }),
  };

  // 誤答時の×の数。「1,2,2,3,…」の n 番目が正解数 n のときの×。最後の値がそれ以降も続く。
  function swedishTable(c) {
    const t = String(c.table || '').split(/[,、\s]+/).map(Number).filter(n => Number.isFinite(n));
    return t.length ? t : [1];
  }
  RULES.swedish = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 5,     // この形式を選んだときの参加人数
    family: 'number', // Number N としてまとめて選ぶ
    name: 'Swedish N',
    title: c => `Swedish ${c.target}`,
    usesSlots: true,
    defaults: { target: 10, xLimit: 10, table: '1,2,2,3,3,3,4,4,4,4', slots: 2, timerMin: 15 },
    fields: [
      { k: 'target', label: '勝ち抜けの正解数', min: 1 },
      { k: 'xLimit', label: '失格になる×の数', min: 1 },
      { k: 'table', label: '誤答でつく×の数（正解数0,1,2,…の順。最後の値が以降も続く）', type: 'text' },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
      { k: 'timerMin', label: '制限時間（分、0=なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [['correct', '正解'], ['x', '×']],
    init: (p) => { p.correct = p.adv; p.x = 0; },
    correct(g, p) { p.correct++; this.check(g, p); },
    wrong(g, p) {
      const t = swedishTable(g.cfg);
      p.x += t[Math.min(Math.max(p.correct, 0), t.length - 1)];
      this.check(g, p);
    },
    check(g, p) {
      if (p.correct >= num(g.cfg.target, 10)) win(g, p);
      else if (p.x >= num(g.cfg.xLimit, 10)) lose(g, p);
    },
    crit: (a, b) => b.correct - a.correct || a.x - b.x,   // 判定基準：(1)正解数 (2)×の数が少ない順
    compare: (a, b) => RULES.swedish.crit(a, b) || bySeed(a, b),
    view: (g, p) => {
      const t = swedishTable(g.cfg);
      const next = t[Math.min(Math.max(p.correct, 0), t.length - 1)];
      return {
        main: p.correct,
        sub: p.status === 'active' ? [`次の誤答 +${next}×`] : [],
        marks: { used: Math.min(p.x, num(g.cfg.xLimit, 10)), max: num(g.cfg.xLimit, 10) },
      };
    },
  };

  RULES.nbyn = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 5,     // この形式を選んだときの参加人数
    family: 'number', // Number N としてまとめて選ぶ
    name: 'N by N',
    title: c => `${c.wrongInit} by ${c.wrongInit}`,
    usesSlots: true,
    defaults: { wrongInit: 10, target: 100, maxWrong: 6, slots: 2, timerMin: 15 },
    fields: [
      { k: 'wrongInit', label: '誤答ポイントの初期値', min: 1 },
      { k: 'target', label: '勝ち抜けの総合ポイント（以上）', min: 1 },
      { k: 'maxWrong', label: '失格になる誤答数（0=誤答ポイント0で失格）', min: 0 },
      { k: 'slots', label: '勝ち抜け人数（0=制限なし）', min: 0 },
      { k: 'timerMin', label: '制限時間（分、0=なし）', min: 0 },
    ],
    usesAdv: true,
    adjust: [['correct', '正解P'], ['wrongs', '誤答']],
    init: (p) => { p.correct = p.adv; p.wrongs = 0; },
    wp: (g, p) => num(g.cfg.wrongInit, 10) - p.wrongs,
    correct(g, p) { p.correct++; this.check(g, p); },
    wrong(g, p) { p.wrongs++; this.check(g, p); },
    check(g, p) {
      const w = this.wp(g, p);
      if (p.correct * w >= num(g.cfg.target, 100)) win(g, p);
      else if (w <= 0 || (g.cfg.maxWrong > 0 && p.wrongs >= g.cfg.maxWrong)) lose(g, p);
    },
    crit: (a, b) => b._total - a._total,   // 判定基準：(1)総合ポイントが多い順
    compare: (a, b) => RULES.nbyn.crit(a, b) || bySeed(a, b),
    prepareCompare(g) { g.players.forEach(p => { p._total = p.correct * this.wp(g, p); }); },
    view(g, p) {
      const w = this.wp(g, p);
      return {
        main: p.correct * w,
        sub: [`${p.correct} × ${w}`],
        marks: wrongMarks(p, num(g.cfg.maxWrong, 0)),
      };
    },
  };

  // Nine Hundred（セット制タイムレース）。セットごとに正解・誤答のポイントと勝ち抜け・失格人数を決める。
  const defaultSets = () => [
    { o: 1, x: 1, win: 1, lose: 2 },
    { o: 1, x: 2, win: 1, lose: 2 },
    { o: 2, x: 2, win: 1, lose: 2 },
  ];
  function nhSet(g) {
    const sets = Array.isArray(g.cfg.sets) && g.cfg.sets.length ? g.cfg.sets : defaultSets();
    return sets[Math.min(g.set, sets.length - 1)];
  }
  RULES.ninehundred = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 9,     // この形式を選んだときの参加人数
    name: 'Nine Hundred',
    title: () => 'Nine Hundred',
    usesSlots: false,
    hasSets: true,
    defaults: { sets: defaultSets(), timerMin: 5 },
    fields: [{ k: 'timerMin', label: '1セットの時間（分、0=タイマーなし）', min: 0 }, { k: 'sets', type: 'sets' }],
    usesAdv: true,
    adjust: [['pts', 'ポイント']],
    init: (p) => { p.pts = p.adv; p.wrongs = 0; },
    setup(g) { g.setsDone = []; },   // 終えたセット
    setCount: g => (Array.isArray(g.cfg.sets) && g.cfg.sets.length) || 3,
    correct(g, p) { p.pts += num(nhSet(g).o, 1); },
    wrong(g, p) { p.pts -= Math.abs(num(nhSet(g).x, 1)); p.wrongs++; },
    check() {},
    // タイムレース：セット開始〜セット終了の間だけ解答でき、その間は表示画面で点数を隠す
    canAnswer: g => g.running,
    startSet(g) { if (!g.over) { g.running = true; g.msg = ''; g.playoff = []; } },
    endSet(g) {
      g.running = false;
      const s = nhSet(g);
      const list = active(g).sort(this.compare);
      const notes = [];
      g.playoff = [];
      // 上位 s.win 名を勝ち抜け。ボーダー上の同点はプレーオフ（手動で決める）
      const pick = (arr, n, label, fn) => {
        if (n <= 0 || !arr.length) return [];
        if (arr.length <= n) { arr.forEach(fn); return arr; }
        const border = arr[n - 1].pts;
        if (arr[n].pts !== border) { arr.slice(0, n).forEach(fn); return arr.slice(0, n); }
        const above = arr.filter(p => (label === '勝ち抜け' ? p.pts > border : p.pts < border));
        const tied = arr.filter(p => p.pts === border).sort(bySeed);
        above.forEach(fn);
        notes.push(`${label}${n - above.length}枠をプレーオフ: ${tied.map(p => p.call).join('・')}`);
        g.playoff.push({ kind: label === '勝ち抜け' ? 'win' : 'lose', n: n - above.length, ids: tied.map(p => p.id) });
        return above.concat(tied);
      };
      pick(list, num(s.win, 1), '勝ち抜け', p => win(g, p));
      // 失格の判定は、勝ち抜けが決まった人を除いた全員から（勝ち抜けのプレーオフに回った人も、敗れれば失格の対象になる）
      const rest = list.filter(p => p.status === 'active').reverse();   // 下位から
      pick(rest, Math.min(num(s.lose, 2), rest.length), '失格', p => lose(g, p));
      g.msg = notes.join(' / ');
      // 次は、これより後のまだやっていないセットへ。なければ終了（セットを手動で選ぶと順番どおりとは限らない）
      g.setsDone.push(g.set);
      do g.set++; while (g.setsDone.includes(g.set));
      if (g.set >= this.setCount(g)) { g.set = this.setCount(g); g.over = true; }
    },
    // セットの手動選択：点数はそのまま。全セット終了後も、残っている人がいれば選び直して続けられる
    canSelectSet: g => !g.poActive && active(g).length > 0,
    setBusy: g => g.running,
    selectSet(g) { g.running = false; g.over = false; g.playoff = []; },
    compare: (a, b) => b.pts - a.pts || bySeed(a, b),
    view: (g, p) => ({ main: p.pts }),
    header(g) {
      if (g.over) return `全${this.setCount(g)}セット終了`;
      const s = nhSet(g);
      return `第${g.set + 1}セット${g.running ? '' : '（開始前）'}　正解 +${s.o} / 誤答 −${Math.abs(s.x)}`;
    },
  };

  RULES.triple7 = {
    group: 'abc',   // ルール選択の区分（abc / その他）
    players: 3,     // この形式を選んだときの参加人数
    name: 'トリプルセブン',
    title: () => 'トリプルセブン',
    usesSlots: false,
    hasSets: true,
    defaults: { setsToWin: 3, perSet: 7, wrongLimit: 3 },
    fields: [
      { k: 'setsToWin', label: '優勝に必要なセット数', min: 1 },
      { k: 'perSet', label: 'セット獲得の正解数', min: 1 },
      { k: 'wrongLimit', label: 'そのセットで失格になる誤答数（0=なし）', min: 0 },
    ],
    usesAdv: false,
    adjust: [['sets', 'セット'], ['correct', '正解'], ['wrongs', '誤答']],
    init: (p) => { p.sets = 0; p.correct = 0; p.wrongs = 0; p.setOut = false; },
    canAnswer: (g, p) => !g.setDone && !p.setOut,
    setWin(g, p) {
      p.sets++;
      g.setDone = true;
      g.msg = `${p.call} が第${g.set + 1}セット獲得`;
      if (p.sets >= num(g.cfg.setsToWin, 3)) {
        win(g, p);
        g.msg = `${p.call} 優勝`;
        g.over = true;
      }
    },
    correct(g, p) { p.correct++; this.check(g, p); },
    wrong(g, p) { p.wrongs++; this.check(g, p); },
    check(g, p) {
      if (g.setDone) return;
      if (p.correct >= num(g.cfg.perSet, 7)) { this.setWin(g, p); return; }
      if (g.cfg.wrongLimit > 0 && p.wrongs >= g.cfg.wrongLimit) p.setOut = true;
      const left = active(g).filter(q => !q.setOut);
      if (left.length === 1 && g.players.length > 1) this.setWin(g, left[0]);
      else if (left.length === 0) { g.setDone = true; g.msg = `第${g.set + 1}セットは獲得者なし`; }
    },
    endSet(g) {
      if (g.over) return;
      g.set++;
      this.selectSet(g);
    },
    // 優勝が決まるまでに最大でかかるセット数（獲得者なしのセットで超えたら、今のセットまで）
    setCount: g => Math.max(g.set + 1, g.players.length * (num(g.cfg.setsToWin, 3) - 1) + 1),
    // セットの手動選択：獲得セット数はそのまま、セット内の正解・誤答は最初から
    canSelectSet: g => !g.over,
    setBusy: g => !g.setDone && g.players.some(p => p.correct || p.wrongs),
    selectSet(g) {
      g.setDone = false;
      g.msg = '';
      g.players.forEach(p => { p.correct = 0; p.wrongs = 0; p.setOut = false; });
    },
    compare: (a, b) => b.sets - a.sets || b.correct - a.correct || bySeed(a, b),
    view: (g, p) => ({
      main: p.correct,
      stars: { got: p.sets, max: num(g.cfg.setsToWin, 3) },
      marks: wrongMarks(p, num(g.cfg.wrongLimit, 0)),
      badges: p.setOut && p.status === 'active' ? [{ text: 'このセット失格', cls: 'out' }] : [],
      dim: p.setOut,
    }),
    header(g) {
      if (g.over) return '試合終了';
      return `第${g.set + 1}セット` + (g.setDone ? '（終了）' : '');
    },
  };

  // AQL（2チーム対抗）。座席順で 1〜N人目がチームA、N+1〜2N人目がチームBの1〜N番。
  // 各番号のポイントの積がチーム得点。番号ごとに誤答を数え、規定回数目の誤答でその番号は解答権を失う。
  // 相手チームの誰かが誤答すると、解答権を失った番号は「1回誤答した状態」で復活する。
  const aqlN = g => Math.max(1, num(g.cfg.slots, 5));
  RULES.aql = {
    group: 'other',   // ルール選択の区分（abc / その他）
    players: 10,     // この形式を選んだときの参加人数
    name: 'AQL',
    title: () => 'AQL',
    usesSlots: false,
    usesAdv: false,
    teams: true,
    pairs: true,   // 1つの番号に名前を2人まで
    defaults: { slots: 5, target: 200, maxQ: 40, lockFrom: 2, teamA: 'チームA', teamB: 'チームB' },
    fields: [
      { k: 'slots', label: '1チームの番号の数', min: 1 },
      { k: 'target', label: '勝利の得点（以上）', min: 1 },
      { k: 'maxQ', label: '問題数（0=制限なし）', min: 0 },
      { k: 'lockFrom', label: '解答権を失う誤答（その番号の何回目から）', min: 1 },
    ],
    hint: () => 'チーム名と各番号の名前は、下の参加者欄でチームごとに入力します。1つの番号に2人いるときは「2人目」にも入れてください。',
    adjust: [],
    init(p, c) {
      const n = Math.max(1, num(c.slots, 5));
      p.team = p.seed < n ? 0 : p.seed < n * 2 ? 1 : -1;
      p.num = (p.seed % n) + 1;
      p.pts = 1; p.wrongs = 0; p.locked = false;
    },
    canAnswer: (g, p) => p.team >= 0 && !p.locked,
    members: (g, t) => g.players.filter(p => p.team === t),
    score(g, t) { return this.members(g, t).reduce((a, p) => a * p.pts, 1); },
    correct(g, p) { p.pts++; this.check(g, p); },
    wrong(g, p) {
      const lockFrom = Math.max(1, num(g.cfg.lockFrom, 2));
      p.wrongs++;
      p.pts = 1;
      if (p.wrongs >= lockFrom) p.locked = true;
      // 相手チームで解答権を失っている番号は、1回誤答した状態で復活
      this.members(g, 1 - p.team).forEach(q => { if (q.locked) { q.locked = false; q.wrongs = lockFrom - 1; } });
      this.check(g, p);
    },
    finish(g, winner, why) {
      g.over = true;
      g.winnerTeam = winner;
      const names = [g.cfg.teamA, g.cfg.teamB];
      g.players.forEach(p => { if (p.team >= 0) { p.status = winner < 0 ? 'active' : p.team === winner ? 'win' : 'lose'; } });
      g.msg = winner < 0 ? `${why}　引き分け` : `${why}　${names[winner]} の勝利`;
    },
    check(g, p) {
      if (g.over || p.team < 0) return;
      const target = num(g.cfg.target, 200);
      for (const t of [0, 1]) {
        if (this.score(g, t) >= target) return this.finish(g, t, `${target}点到達`);
      }
      for (const t of [0, 1]) {
        const m = this.members(g, t);
        if (m.length && m.every(q => q.locked)) return this.finish(g, 1 - t, '全員が解答権を失った');
      }
    },
    onQuestionEnd(g) {
      const maxQ = num(g.cfg.maxQ, 40);
      if (g.over || !maxQ || g.q <= maxQ) return;
      const a = this.score(g, 0), b = this.score(g, 1);
      this.finish(g, a > b ? 0 : b > a ? 1 : -1, `${maxQ}問終了`);
    },
    prepareCompare(g) {
      // 勝利の得点を超えても、表示は勝利の得点で止める（例：200点以上は200）
      const cap = num(g.cfg.target, 200);
      g.teamScores = [0, 1].map(t => Math.min(this.score(g, t), cap));
      g.teamNames = [g.cfg.teamA, g.cfg.teamB];
      g.teamFormulas = [0, 1].map(t => this.members(g, t).map(p => p.pts).join(' × '));
      g.players.forEach(p => { p._team = p.team >= 0 ? g.teamScores[p.team] : -1; });
    },
    compare: (a, b) => b._team - a._team || a.seed - b.seed,
    view(g, p) {
      const lockFrom = Math.max(1, num(g.cfg.lockFrom, 2));
      return {
        main: p.pts,
        label: p.team < 0 ? '—' : `${'AB'[p.team]}${p.num}`,
        top: `${p.num}番`,
        marks: { used: Math.min(p.wrongs, lockFrom), max: lockFrom },
        badges: p.locked ? [{ text: '解答権なし', cls: 'out' }] : this.reach(g, p) ? [{ text: 'リーチ', cls: 'reach' }] : [],
        dim: p.locked,
      };
    },
    // 次にこの番号が正解したら勝利の得点に届くか
    reach(g, p) {
      if (g.over || p.team < 0 || p.locked || p.status !== 'active' || !p.pts) return false;
      return this.score(g, p.team) / p.pts * (p.pts + 1) >= num(g.cfg.target, 200);
    },
    header(g) {
      const maxQ = num(g.cfg.maxQ, 40);
      if (g.over) return '試合終了';
      return maxQ ? `第${Math.min(g.q, maxQ)}問 / ${maxQ}問` : `第${g.q}問`;
    },
  };

  // 500問耐久クイズ：決まった問題数×セット数。誰かが押したら正誤に関係なくその問題は終わる（標準の動き）。
  // 正解+1・誤答−1、点数はセットごとにリセット。
  // スター：人数が一定以上なら目標点に達した人、それより少ないならセットの最上位が獲得。
  // 点の到達でスターを獲得した人は、そのセットの残りには参加できない（次のセットから戻る）。
  // 各セットの最下位にイエローカード、決まった枚数で失格。
  // レッドカード問題：セット開始前に数を決めて抽選（何問目かはランダム）。そこで誤答すると即失格。
  // 何問目だったかは管理画面にも出さず、セットが終わったときに発表する。
  // 最終セットは全問レッドカード問題：誤答でレッドカード（失格）。スターを1つ使って回避できる（持っていれば自動で使う）。
  // さらに最終セットでは、トップと決まった点差がついた人も失格（スターでは防げない）。
  // 最後まで残り、最終セットで最上位になった人が優勝。
  // 完走：失格せずに最終問題まで残った人全員。途中で残り1人になったときは、
  // その後1問も押さなくても（＝毎セット最下位でイエローカードをもらい続けても）最後まで残れるなら完走。
  RULES.endurance = {
    group: 'other',
    players: 10,
    name: '500問耐久クイズ',
    title: c => `${num(c.perSet, 50) * num(c.sets, 10)}問耐久クイズ`,
    usesSlots: false,
    usesAdv: false,
    hasSets: true,
    poWord: 'サドンデス',   // 優勝が同点のときの呼び名
    winWord: '優勝',
    redCard: true,   // 管理画面にレッドカード問題の抽選を出す
    defaults: { perSet: 50, sets: 10, plus: 1, minus: 1, starPoint: 10, starMin: 6, yellowOut: 2, sdQ: 3, redCount: 2, gapOut: 7 },
    fields: [
      { k: 'perSet', label: '1セットの問題数', min: 1 },
      { k: 'sets', label: 'セット数（最後が最終セット）', min: 1 },
      { k: 'plus', label: '正解で増える点', min: 0 },
      { k: 'minus', label: '誤答で減る点', min: 0 },
      { k: 'starPoint', label: 'スターを獲得する点', min: 1 },
      { k: 'starMin', label: '点到達でスターにする人数（これ未満はセット最上位）', min: 1 },
      { k: 'yellowOut', label: '失格になるイエローカードの枚数', min: 1 },
      { k: 'sdQ', label: '最下位決定サドンデスの問題数', min: 1 },
      { k: 'redCount', label: 'レッドカード問題の数（抽選時の初期値）', min: 0 },
      { k: 'gapOut', label: '最終セットで失格になるトップとの点差（0=なし）', min: 0 },
    ],
    hint: () => 'レッドカード問題は、各セットの開始前に管理画面で数を決めて抽選します（何問目かはランダム）。何問目だったかは、セット終了時に表示します。最終セットは全問レッドカード問題で、誤答した人はスターがあれば1つ使ってレッドカードを回避します。トップとの点差による失格は、スターでは防げません。',
    adjust: [],
    init: (p) => { p.pts = 0; p.stars = 0; p.yellow = 0; p.red = false; p.starSet = false; p.correct = 0; p.wrongs = 0; p.finished = false; },
    setup(g) { g.redQs = []; g.redShown = null; g.setStarted = false; g.setPlayers = active(g).length; g.sd = null; },
    // 最下位決定サドンデス中は g.sd = { ids: 残っている候補, q: 終わった問題数, out: 誤答した人, last: 直前の結果, notes: セット終了時の案内 }
    canAnswer(g, p) { return g.sd ? g.sd.ids.includes(p.id) : !p.starSet; },   // スターを獲得した人はそのセットの残りは休み
    isRed(g) { return this.isFinal(g) || g.redQs.includes(g.q); },   // 最終セットは全問
    isFinal: g => g.set >= num(g.cfg.sets, 10) - 1,
    starByPoint: g => g.setPlayers >= num(g.cfg.starMin, 6),
    // セットが終わったら、何問目がレッドカード問題だったかを発表する。g.redShown = { set, qs } は管理画面に残す
    revealRed(g) {
      if (this.isFinal(g) || !g.redQs.length) return [];
      g.redShown = { set: g.set, qs: g.redQs };
      return [`レッドカード問題: ${g.redQs.join('・')}問目`];
    },
    // レッドカード問題の抽選結果 { t:'redDraw', qs:[何問目, ...] }。そのセットの1問目が終わる前だけ受け付ける
    redDraw(g, qs) {
      if (g.over || g.setStarted || this.isFinal(g)) return false;
      const per = num(g.cfg.perSet, 50);
      g.redQs = [...new Set((qs || []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= per))].sort((a, b) => a - b);
      return true;
    },
    correct(g, p) {
      if (g.sd) { g.sd.ids = g.sd.ids.filter(id => id !== p.id); g.sd.last = `${p.call} 正解で勝ち残り`; return; }
      g.msg = ''; g.setStarted = true;
      p.pts += num(g.cfg.plus, 1); p.correct++;
      if (!this.isFinal(g) && this.starByPoint(g) && !p.starSet && p.pts >= num(g.cfg.starPoint, 10)) {
        p.stars++; p.starSet = true; g.msg = `${p.call} がスター獲得`;
      }
      this.checkGap(g);
      this.checkLast(g);
    },
    wrong(g, p) {
      if (g.sd) { g.sd.out = [p.id]; g.sd.last = `${p.call} 誤答`; return; }
      g.msg = ''; g.setStarted = true;
      p.pts -= num(g.cfg.minus, 1); p.wrongs++;
      if (this.isFinal(g) && p.stars > 0) { p.stars--; g.msg = `${p.call} スターを使ってレッドカードを回避`; }
      else if (this.isRed(g)) { lose(g, p); p.red = true; g.msg = `${p.call} ${this.isFinal(g) ? 'レッドカード' : 'レッドカード問題で誤答'} → 失格`; }
      this.checkGap(g);
      this.checkLast(g);
    },
    // 最終セット：残っている人の中のトップと決まった点差がついた人は失格
    checkGap(g) {
      const gap = num(g.cfg.gapOut, 7);
      if (!this.isFinal(g) || gap <= 0) return;
      const left = active(g);
      const top = Math.max(...left.map(p => p.pts));
      const out = left.filter(p => top - p.pts >= gap).sort((a, b) => a.pts - b.pts || b.seed - a.seed);
      if (!out.length) return;
      out.forEach(p => lose(g, p));
      g.msg = [g.msg, `${out.map(p => p.call).join('・')} トップと${gap}点差 → 失格`].filter(Boolean).join('　');
    },
    // 残り1人が、この先1問も押さなくても最終問題まで残れるか。最終セット以外は、今のセットも含めて1セットに1枚イエローカードをもらう
    canCoast: (g, p) => p.yellow + (num(g.cfg.sets, 10) - 1 - g.set) < num(g.cfg.yellowOut, 2),
    // 残りが1人になったらその人が優勝
    checkLast(g) {
      const left = active(g);
      if (!g.over && left.length === 1 && g.players.length > 1) {
        const p = left[0];
        p.finished = this.canCoast(g, p);
        win(g, p); g.over = true;
        g.msg = [g.msg, `${p.call} 優勝（${p.finished ? '完走' : '完走者なし'}）`, ...this.revealRed(g)].filter(Boolean).join('　');
      }
      if (!left.length) g.over = true;
    },
    check() {},
    onQuestionEnd(g) {
      if (g.sd) { this.sdNext(g); return; }
      g.setStarted = true;
      if (!g.over && g.q > num(g.cfg.perSet, 50)) this.endSet(g);
    },
    endSet(g) {
      if (g.over || g.sd) return;
      const list = active(g).sort((a, b) => b.pts - a.pts || bySeed(a, b));
      const notes = this.revealRed(g);
      if (list.length) {
        const top = list[0].pts, bottom = list[list.length - 1].pts;
        if (this.isFinal(g)) {
          // 最終セット：残っている全員が完走、最上位が優勝。同点ならサドンデス
          list.forEach(p => { p.finished = true; });
          const tied = list.filter(p => p.pts === top);
          if (tied.length === 1) { win(g, tied[0]); notes.push(`${tied[0].call} 優勝`); }
          else { g.playoff = [{ kind: 'win', n: 1, ids: tied.map(p => p.id) }]; notes.push(`優勝決定サドンデス: ${tied.map(p => p.call).join('・')}`); }
          notes.push(`完走 ${list.length}人`);
          g.over = true;
          g.msg = notes.join('　');
          return;
        }
        // 全員が同点のときは、スターもイエローカードも出さない
        if (top !== bottom && !this.starByPoint(g)) {
          list.filter(p => p.pts === top).forEach(p => { p.stars++; notes.push(`${p.call} スター`); });
        }
        if (list.length > 1 && top !== bottom) {
          const bottoms = list.filter(p => p.pts === bottom);
          if (bottoms.length === 1) this.giveYellow(g, bottoms, notes);
          else {
            // 最下位が並んだら、並んだ人だけでサドンデス（正解で勝ち残り、誤答でその人が最下位）
            g.sd = { ids: bottoms.map(p => p.id), q: 0, out: null, last: '', notes };
            g.msg = `第${g.set + 1}セット終了　` + notes.concat(`最下位決定サドンデス: ${bottoms.map(p => p.call).join('・')}`).join('　');
            return;
          }
        }
      }
      this.nextSet(g, notes);
    },
    giveYellow(g, ps, notes) {
      ps.forEach(p => {
        p.yellow++;
        if (p.yellow >= num(g.cfg.yellowOut, 2)) { lose(g, p); notes.push(`${p.call} イエロー${p.yellow}枚目 → 失格`); }
        else notes.push(`${p.call} イエロー`);
      });
    },
    // サドンデスの1問が終わるたびに呼ぶ
    sdNext(g) {
      const sd = g.sd;
      sd.q++;
      let yellows = null;
      if (sd.out) yellows = sd.out;                                  // 誤答した人が最下位
      else if (sd.ids.length <= 1) yellows = sd.ids;                 // 正解で抜けて1人残ったらその人が最下位
      else if (sd.q >= num(g.cfg.sdQ, 3)) yellows = sd.ids;          // 決まらなければ残り全員
      if (!yellows) { g.msg = [sd.last, `サドンデス 残り: ${sd.ids.map(id => g.byId[id].call).join('・')}`].filter(Boolean).join('　'); sd.last = ''; return; }
      const notes = sd.notes.slice();
      if (sd.last) notes.push(sd.last);
      g.sd = null;
      this.giveYellow(g, yellows.map(id => g.byId[id]), notes);
      this.nextSet(g, notes);
    },
    nextSet(g, notes) {
      g.msg = `第${g.set + 1}セット終了　` + notes.join('　');
      g.set++;
      this.selectSet(g);
      this.checkLast(g);
    },
    setCount: g => num(g.cfg.sets, 10),
    // セットの手動選択：スター・カードはそのまま、点数・問題番号・レッドカード問題の抽選は最初から
    canSelectSet: g => !g.over && !g.sd,
    setBusy: g => g.setStarted || g.redQs.length > 0,
    selectSet(g) {
      g.q = 1;
      g.redQs = [];
      g.setStarted = false;
      g.setPlayers = active(g).length;
      g.players.forEach(p => { p.pts = 0; p.starSet = false; });
    },
    compare: (a, b) => b.pts - a.pts || b.stars - a.stars || bySeed(a, b),
    view: (g, p) => ({
      main: p.pts,
      stars: p.stars > 0 ? { got: p.stars, max: p.stars } : null,
      marks: { used: Math.min(p.yellow, num(g.cfg.yellowOut, 2)), max: num(g.cfg.yellowOut, 2), label: 'イエロー', cls: 'yellow' },
      redCard: p.red,
      info: [`正解 ${p.correct}`, `誤答 ${p.wrongs}`],
      badges: p.finished ? [{ text: '完走', cls: 'fin' }] : g.sd && g.sd.ids.includes(p.id) ? [{ text: 'サドンデス', cls: 'sd' }]
        : p.starSet && p.status === 'active' ? [{ text: 'スター獲得', cls: 'star' }] : [],
      starred: p.starSet && p.status === 'active',   // 名前だけ薄くし、点数と「スター獲得」の帯・★はそのまま見せる
    }),
    header(g) {
      if (g.over && g.players.some(p => p.status === 'win')) return '試合終了';
      if (g.over) return '優勝決定サドンデス';
      const per = num(g.cfg.perSet, 50);
      if (g.sd) return `第${g.set + 1}セット 最下位決定サドンデス　第${g.sd.q + 1}問 / ${num(g.cfg.sdQ, 3)}問`;
      // レッドカード問題かどうかは、どの画面にも出さない（セット終了時に発表する）
      return `${this.isFinal(g) ? '最終セット' : `第${g.set + 1}セット`}　第${Math.min(g.q, per)}問 / ${per}問`;
    },
  };

  // TOMOE 3X3：各チームのメンバーがαとβのポジションに分かれ、チーム得点は α×β（どちらも初期値1）。
  // 正解でその人のポジションに+1。誤答した人は、チームの誰かが正解するまで解答できない。
  // 先に目標点に達するか、問題数を読み切った時点で得点の高いほうが勝ち。
  // ポジション変更は1チームにつき決まった回数まで（3人全員を片方のポジションにしてもよい）。
  RULES.tomoe = {
    group: 'other',
    players: 6,
    name: 'TOMOE 3X3',
    title: () => 'TOMOE 3X3',
    usesSlots: false,
    usesAdv: false,
    teams: true,
    positions: true,   // 参加者ごとに初期ポジション（α/β）を選ぶ
    defaults: { slots: 3, target: 25, maxQ: 30, changesA: 1, changesB: 1, teamA: 'チームA', teamB: 'チームB' },
    fields: [
      { k: 'slots', label: '1チームの人数', min: 1 },
      { k: 'target', label: '勝利の得点（以上）', min: 1 },
      { k: 'maxQ', label: '問題数（0=制限なし）', min: 0 },
    ],
    hint: () => 'チーム名・名前・最初のポジション（α/β）・ポジション変更の回数は、下の参加者欄でチームごとに入力します。',
    adjust: [],
    init(p, c, sp) {
      const n = Math.max(1, num(c.slots, 3));
      p.team = p.seed < n ? 0 : p.seed < n * 2 ? 1 : -1;
      p.num = (p.seed % n) + 1;
      p.pos = sp && (sp.pos === 'a' || sp.pos === 'b') ? sp.pos : (p.num === 1 ? 'a' : 'b');
      p.startPos = p.pos;   // ポジション変更で動いた人を表示で目立たせるため
      p.correct = 0; p.locked = false;
    },
    setup(g) { g.posPts = [{ a: 1, b: 1 }, { a: 1, b: 1 }]; g.posChanges = [0, 0]; },
    canAnswer: (g, p) => p.team >= 0 && !p.locked,
    members: (g, t) => g.players.filter(p => p.team === t),
    score: (g, t) => g.posPts[t].a * g.posPts[t].b,
    formula: (g, t) => `α ${g.posPts[t].a} × β ${g.posPts[t].b}`,
    correct(g, p) {
      g.posPts[p.team][p.pos]++;
      p.correct++;
      this.members(g, p.team).forEach(q => { q.locked = false; });   // チームの誰かの正解で解答権が戻る
      this.check(g, p);
    },
    wrong(g, p) { p.locked = true; },
    // チームごとのポジション変更の回数（片方のチームだけ変更できる形にもできる）
    posLimit: (g, t) => Math.max(0, num(t === 0 ? g.cfg.changesA : g.cfg.changesB, num(g.cfg.changes, 1))),
    // ポジション変更：{ t:'pos', team, pos: { [id]: 'a'|'b' } }
    changePositions(g, team, pos) {
      if (g.over || (team !== 0 && team !== 1)) return false;
      if (g.posChanges[team] >= this.posLimit(g, team)) return false;
      this.members(g, team).forEach(p => { if (pos && (pos[p.id] === 'a' || pos[p.id] === 'b')) p.pos = pos[p.id]; });
      g.posChanges[team]++;
      g.msg = `${[g.cfg.teamA, g.cfg.teamB][team]} がポジションを変更`;
      return true;
    },
    finish: (g, winner, why) => RULES.aql.finish(g, winner, why),
    check(g, p) {
      if (g.over || p.team < 0) return;
      const target = num(g.cfg.target, 25);
      for (const t of [0, 1]) if (this.score(g, t) >= target) return this.finish(g, t, `${target}点到達`);
    },
    onQuestionEnd(g) {
      const maxQ = num(g.cfg.maxQ, 30);
      if (g.over || !maxQ || g.q <= maxQ) return;
      const a = this.score(g, 0), b = this.score(g, 1);
      this.finish(g, a > b ? 0 : b > a ? 1 : -1, `${maxQ}問終了`);
    },
    prepareCompare(g) {
      g.teamScores = [this.score(g, 0), this.score(g, 1)];
      g.teamNames = [g.cfg.teamA, g.cfg.teamB];
      g.teamFormulas = [this.formula(g, 0), this.formula(g, 1)];
      g.posLimit = [0, 1].map(t => this.posLimit(g, t));
      g.posLeft = [0, 1].map(t => Math.max(0, g.posLimit[t] - g.posChanges[t]));
      g.players.forEach(p => { p._team = p.team >= 0 ? g.teamScores[p.team] : -1; });
    },
    compare: (a, b) => b._team - a._team || a.seed - b.seed,
    view(g, p) {
      const P = p.pos === 'a' ? 'α' : 'β';
      return {
        main: p.team < 0 ? '—' : g.posPts[p.team][p.pos],
        label: p.team < 0 ? '—' : `${'AB'[p.team]}${p.num} ${P}`,
        top: P,
        topCls: p.pos !== p.startPos ? 'moved' : '',
        info: [`正解 ${p.correct}`],   // 管理画面だけに出す
        badges: p.locked ? [{ text: '解答権なし', cls: 'out' }] : [],
        dim: p.locked,
      };
    },
    header(g) {
      const maxQ = num(g.cfg.maxQ, 30);
      if (g.over) return '試合終了';
      return maxQ ? `第${Math.min(g.q, maxQ)}問 / ${maxQ}問` : `第${g.q}問`;
    },
  };

  // ---------- 設定 ----------
  function config(rule, saved) {
    const r = RULES[rule] || RULES.rentou;
    const c = { ...JSON.parse(JSON.stringify(r.defaults)), ...(saved || {}) };
    r.fields.forEach(f => {
      if (!f.type) c[f.k] = Math.max(f.min ?? -Infinity, Math.round(num(c[f.k], r.defaults[f.k])));
    });
    return c;
  }
  function title(rule, cfg) { const r = RULES[rule] || RULES.rentou; return r.title(config(rule, cfg)); }

  // ---------- 記録から現在の状況を計算 ----------
  // state: { rule, cfgs: { [rule]: {...} }, players: [{id, name, adv}], events: [...] }
  function compute(state) {
    const ruleKey = RULES[state.rule] ? state.rule : 'rentou';
    const rule = RULES[ruleKey];
    const cfg = config(ruleKey, state.cfgs && state.cfgs[ruleKey]);
    const g = {
      rule, ruleKey, cfg, playoff: [], running: false, q: 1, set: 0, over: false, msg: '', chain: null, setDone: false,
      winCount: 0, loseCount: 0, players: [], byId: {},
    };
    (state.players || []).forEach((sp, i) => {
      // チーム戦（AQL）は1つの番号に名前を1人か2人。メッセージなどでは「名前・名前」とつなげて使う
      const names = [sp.name, rule.pairs ? sp.name2 : ''].map(x => String(x || '').trim()).filter(Boolean);
      const p = { id: sp.id, name: names.join('・'), call: names.join('・') || `${i + 1}番席`, names, seed: i, adv: rule.usesAdv ? num(sp.adv, 0) : 0, status: 'active', order: 0 };
      rule.init(p, cfg, sp);
      g.players.push(p);
      g.byId[p.id] = p;
    });
    // 通常は正解・誤答・スルーのどれでも次の問題へ進む。
    // エンドレスチャンスでは誤答しても同じ問題が続き、その問題で誤答した人は解答できない。
    // 正解・スルー、または解答できる人が全員誤答したら次の問題へ。
    if (rule.setup) rule.setup(g);
    const endless = !!state.endless;
    g.endless = endless;
    g.locked = new Set();
    // 問題CSVを読み込んでいるとき：問題が終わったら答えを見せる間は進めず（判定も受け付けない）、「次の問題へ」(next) で次へ
    g.qaOn = !!(state.qa && Array.isArray(state.qa.list) && state.qa.list.length);
    g.qaIdx = 0; g.qaPending = false; g.qaHeld = '';
    // Nine Hundred：セット中は答えを出さずに次々進め、セット終了（得点公開）のあとでそのセットの問題を1問ずつ見せる
    g.qaDefer = g.qaOn && ruleKey === 'ninehundred';
    g.qaSetFrom = 0; g.qaLast = null; g.qaRev = -1;
    const headerNow = () => rule.header ? rule.header(g) : `第${g.q}問`;
    const endQuestion = () => {
      if (g.qaDefer) g.qaIdx++;
      else if (g.qaOn) { g.qaHeld = headerNow(); g.qaPending = true; }   // 番号は答えを見せている間、この問題のまま表示する
      g.q++; g.locked.clear(); if (rule.onQuestionEnd) rule.onQuestionEnd(g);
    };
    g.poActive = null;
    // プレーオフ中は判定対象者だけが解答できる
    const ruleOk = p => p && !g.qaPending && p.status === 'active' && (g.poActive ? poState(g, g.poActive).cand.includes(p)
      : !g.over && (!rule.canAnswer || rule.canAnswer(g, p)));
    const canAnswer = p => ruleOk(p) && !g.locked.has(p.id);

    (state.events || []).forEach(e => {
      const p = e.p != null ? g.byId[e.p] : null;
      if (!rule.hasSets) g.msg = '';
      switch (e.t) {
        case 'o':
          if (!canAnswer(p)) return;
          if (g.poActive) poAnswer(g, p, true); else rule.correct(g, p);
          endQuestion();
          break;
        case 'x':
          if (!canAnswer(p)) return;
          if (g.poActive) poAnswer(g, p, false); else rule.wrong(g, p);
          if (!endless) endQuestion();
          else {
            g.locked.add(p.id);
            if (!g.players.some(canAnswer)) endQuestion();   // 全員誤答
          }
          break;
        case 'thru':
          if ((g.over && !g.poActive) || g.qaPending) return;
          endQuestion();
          break;
        case 'next':   // 次の問題へ（問題CSVを読み込んでいるとき）
          if (!g.qaPending) return;
          g.qaPending = false; g.qaHeld = ''; g.qaIdx++;
          break;
        case 'redDraw':   // レッドカード問題の抽選（500問耐久クイズ）
          if (!rule.redDraw || !rule.redDraw(g, e.qs)) return;
          break;
        case 'pos':
          if (!rule.changePositions || !rule.changePositions(g, e.team, e.pos)) return;
          break;
        case 'timeup':   // 制限時間で終了（Number N）
          if (rule.family !== 'number' || !timeUp(g)) return;
          break;
        case 'start':
          if (g.poActive) return;   // プレーオフが終わるまで次のセットは始めない
          if (rule.startSet) rule.startSet(g);
          g.qaRev = -1;
          break;
        case 'rev':   // セット終了後に、そのセットの k 問目を見せる（-1 で消す）
          if (!g.qaLast || e.k < -1 || e.k >= g.qaLast.to - g.qaLast.from) return;
          g.qaRev = e.k;
          break;
        case 'set':
          if (g.poActive) return;   // プレーオフ中はセットを終えない
          if (rule.endSet && !g.over) {
            rule.endSet(g); g.q = 1; g.locked.clear(); g.qaHeld = '';
            if (g.qaDefer) { g.qaLast = { from: g.qaSetFrom, to: g.qaIdx }; g.qaSetFrom = g.qaIdx; g.qaRev = -1; }
          }
          break;
        case 'goto': {   // やるセットを手動で選ぶ（set は0から）。途中のセットは判定せずに離れる
          if (!rule.selectSet || !rule.canSelectSet(g)) return;
          if (!Number.isInteger(e.set) || e.set < 0 || e.set >= rule.setCount(g) || (e.set === g.set && !g.over)) return;
          if (g.qaDefer && g.running) { g.qaLast = { from: g.qaSetFrom, to: g.qaIdx }; g.qaSetFrom = g.qaIdx; }
          rule.selectSet(g);
          g.set = e.set; g.q = 1; g.locked.clear(); g.msg = ''; g.qaHeld = ''; g.qaRev = -1;
          break;
        }
        case 'adj': {
          if (!p || !rule.adjust.some(a => a[0] === e.f)) return;
          p[e.f] = num(p[e.f], 0) + num(e.d, 0);
          if (p.status === 'active') rule.check(g, p);
          break;
        }
        case 'st':
          if (!p || p.status === e.s) return;
          p.status = 'active';
          p.order = 0;
          if (e.s === 'win') win(g, p);
          else if (e.s === 'lose') lose(g, p);
          else g.over = false;   // 手動で解答席に戻したら続行
          break;
        default:
          return;
      }
      if (rule.prepareCompare) rule.prepareCompare(g);
      if (rule.usesSlots) checkSlots(g);
      poSettle(g);   // プレーオフ（手動の勝ち抜け・失格も含めて）の残り枠を確かめる
    });
    if (rule.prepareCompare) rule.prepareCompare(g);

    // 順位：勝ち抜けた順 → 残っている人（判定基準の順） → 失格した人（後に失格した人が上）
    const winners = g.players.filter(p => p.status === 'win').sort((a, b) => a.order - b.order);
    const alive = active(g).sort(rule.compare);
    const losers = g.players.filter(p => p.status === 'lose').sort((a, b) => b.order - a.order || rule.compare(a, b));
    [...winners, ...alive, ...losers].forEach((p, i) => { p.rank = i + 1; });
    g.players.forEach(p => {
      p.view = rule.view(g, p);
      p.canAnswer = canAnswer(p);
      // プレーオフの対象者には印をつける
      if (g.poActive && poState(g, g.poActive).cand.includes(p)) p.view.badges = [...(p.view.badges || []).filter(b => b.cls !== 'fin'), { text: poWord(g), cls: 'chain' }];   // 「完走」の帯は決着してから出す
    });
    g.title = rule.title(cfg);
    g.header = g.qaPending && g.qaHeld ? g.qaHeld : headerNow();
    return g;
  }

  const api = { RULES, compute, config, title, swedishTable };
  root.QuizRules = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
