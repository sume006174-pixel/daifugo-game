/**
 * 大富豪 コアゲームエンジン（純粋ロジック / DOM非依存）
 * 1人CPU対戦・オンライン対戦ホスト・テスト検証で共通使用
 */

const DaifugoEngine = (() => {
  const SUIT_ORDER = { S: 0, H: 1, D: 2, C: 3, JK: 4 };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function isReversed(state) {
    return Boolean(state.revolution) !== Boolean(state.elevenBack);
  }

  function rankStrength(rank, reversed) {
    if (rank === 16) return 100; // ジョーカーは常に最強
    return reversed ? (18 - rank) : rank;
  }

  function createDeck(jokerCount = 2) {
    const deck = [];
    for (const suit of SUITS) {
      for (let rank = 3; rank <= 15; rank++) {
        deck.push({
          id: `${suit}${rank}`,
          suit,
          rank,
          isJoker: false,
        });
      }
    }
    const jk = Math.max(0, Math.min(2, Number(jokerCount) || 0));
    for (let i = 1; i <= jk; i++) {
      deck.push({
        id: `JK${i}`,
        suit: 'JK',
        rank: 16,
        isJoker: true,
      });
    }
    return deck;
  }

  function shuffle(array) {
    const a = array.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function sortHand(hand, reversed = false) {
    return hand.slice().sort((a, b) => {
      const sa = rankStrength(a.rank, reversed);
      const sb = rankStrength(b.rank, reversed);
      if (sa !== sb) return sa - sb;
      if (SUIT_ORDER[a.suit] !== SUIT_ORDER[b.suit]) {
        return SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
      }
      return a.id.localeCompare(b.id);
    });
  }

  function getActivePlayers(state) {
    return state.players
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => !p.finished && !p.eliminated);
  }

  function getNextActiveIndex(state, fromIdx, steps = 1) {
    const n = state.players.length;
    const dir = state.direction || 1;
    let idx = fromIdx;
    let moved = 0;
    let guard = 0;
    while (moved < steps && guard < n * 4) {
      idx = (idx + dir + n) % n;
      guard++;
      const p = state.players[idx];
      if (!p.finished && !p.eliminated) {
        moved++;
      }
    }
    return idx;
  }

  /**
   * 階段の成立判定（ジョーカー補完の全配置を探索）
   */
  function findStairsPlacements(cards) {
    if (cards.length < 3) return [];
    const jokers = cards.filter(c => c.isJoker);
    const normals = cards.filter(c => !c.isJoker);
    if (normals.length === 0) return []; // ジョーカーのみの階段は不可

    const suit = normals[0].suit;
    if (!normals.every(c => c.suit === suit)) return [];

    const ranks = normals.map(c => c.rank).sort((a, b) => a - b);
    // 重複ランク不可
    for (let i = 1; i < ranks.length; i++) {
      if (ranks[i] === ranks[i - 1]) return [];
    }

    const minR = ranks[0];
    const maxR = ranks[ranks.length - 1];
    const span = maxR - minR + 1;
    const missingInside = span - normals.length;
    if (missingInside > jokers.length) return [];

    const extra = jokers.length - missingInside;
    const placements = [];
    for (let addLow = 0; addLow <= extra; addLow++) {
      const addHigh = extra - addLow;
      const low = minR - addLow;
      const high = maxR + addHigh;
      if (low >= 3 && high <= 15 && (high - low + 1) === cards.length) {
        const seqRanks = [];
        for (let r = low; r <= high; r++) seqRanks.push(r);
        placements.push({
          type: 'stairs',
          count: cards.length,
          suit,
          suits: [suit],
          lowRank: low,
          highRank: high,
          rank: low,
          seqRanks,
          isJokerOnly: false,
          cards: cards.slice(),
        });
      }
    }
    return placements;
  }

  /**
   * 選択カードから成立する役を解析
   */
  function analyzeCandidates(cards, rules) {
    if (!cards || cards.length === 0) return [];
    const results = [];
    const jokers = cards.filter(c => c.isJoker);
    const normals = cards.filter(c => !c.isJoker);

    // 1枚出し
    if (cards.length === 1) {
      const c = cards[0];
      results.push({
        type: 'single',
        count: 1,
        rank: c.rank,
        suits: [c.suit],
        isJokerOnly: c.isJoker,
        cards: cards.slice(),
      });
      return results;
    }

    // 同数字セット（ペア・トリプル・クアッド等）
    if (normals.length === 0) {
      // ジョーカー複数枚出し（最強ペア等）
      results.push({
        type: 'set',
        count: cards.length,
        rank: 16,
        suits: cards.map(() => 'JK'),
        isJokerOnly: true,
        cards: cards.slice(),
      });
    } else if (normals.every(c => c.rank === normals[0].rank)) {
      const suits = normals.map(c => c.suit).sort((a, b) => SUIT_ORDER[a] - SUIT_ORDER[b]);
      for (let i = 0; i < jokers.length; i++) suits.push('JK');
      results.push({
        type: 'set',
        count: cards.length,
        rank: normals[0].rank,
        suits,
        isJokerOnly: false,
        cards: cards.slice(),
      });
    }

    // 階段（ルールON時・3枚以上）
    if (rules.stairs && cards.length >= 3) {
      const placements = findStairsPlacements(cards);
      for (const pl of placements) {
        results.push(pl);
      }
    }

    return results;
  }

  /**
   * スート集合のマッチング（ジョーカーはワイルドカード）
   */
  function suitsMatchLocked(playSuits, lockedSuits) {
    if (!lockedSuits || lockedSuits.length === 0) return true;
    // 階段の場合は単一スート比較
    if (lockedSuits.length === 1 && playSuits.length === 1) {
      return playSuits[0] === 'JK' || playSuits[0] === lockedSuits[0];
    }
    if (playSuits.length !== lockedSuits.length) return false;
    const needed = lockedSuits.slice();
    let jkCount = 0;
    for (const s of playSuits) {
      if (s === 'JK') {
        jkCount++;
      } else {
        const pos = needed.indexOf(s);
        if (pos === -1) return false;
        needed.splice(pos, 1);
      }
    }
    return needed.length === jkCount;
  }

  /**
   * 連続2手のスートが一致して「しばり」が発動するか判定し、確定スート配列を返す
   */
  function detectShibariSuits(prevPlay, currPlay) {
    if (!prevPlay || !currPlay) return null;
    if (prevPlay.isJokerOnly || currPlay.isJokerOnly) return null;

    if (prevPlay.type === 'stairs' && currPlay.type === 'stairs') {
      return prevPlay.suit === currPlay.suit ? [currPlay.suit] : null;
    }

    if (prevPlay.suits.length !== currPlay.suits.length) return null;

    // それぞれリアルスートのみ抽出してジョーカー補完で一致可能かチェック
    const prevReal = prevPlay.suits.filter(s => s !== 'JK');
    const currReal = currPlay.suits.filter(s => s !== 'JK');
    const prevJk = prevPlay.suits.length - prevReal.length;
    const currJk = currPlay.suits.length - currReal.length;

    // 両方ともジョーカーなしなら完全一致チェック
    if (prevJk === 0 && currJk === 0) {
      const a = prevReal.slice().sort().join(',');
      const b = currReal.slice().sort().join(',');
      return a === b ? currReal.slice().sort((x, y) => SUIT_ORDER[x] - SUIT_ORDER[y]) : null;
    }

    // ジョーカーを含む場合：リアルスートが互いに包含関係にあれば縛り成立
    // 例: ♠♥ vs ♠JK -> ♠♥ で縛り
    const union = Array.from(new Set([...prevReal, ...currReal]));
    if (union.length === prevPlay.suits.length) {
      // prevReal は union の部分集合、currReal も union の部分集合（各スートは1枚ずつのため）
      return union.sort((x, y) => SUIT_ORDER[x] - SUIT_ORDER[y]);
    }
    return null;
  }

  function isConsecutiveStep(prevPlay, currPlay, reversed) {
    if (!prevPlay || !currPlay) return false;
    if (prevPlay.isJokerOnly || currPlay.isJokerOnly) return false;
    const delta = reversed ? -1 : 1;
    if (prevPlay.type === 'stairs' && currPlay.type === 'stairs') {
      return reversed
        ? currPlay.highRank === prevPlay.highRank - 1
        : currPlay.lowRank === prevPlay.lowRank + 1;
    }
    return currPlay.rank === prevPlay.rank + delta;
  }

  /**
   * 指定カードが現在の盤面で出せるか判定し、有効なプレイオブジェクトを返す（不可なら null）
   */
  function validatePlay(state, playerIndex, cards) {
    if (!cards || cards.length === 0) return null;
    const rules = state.rules;
    const rev = isReversed(state);

    // 4止めフェーズ
    if (state.phase === 'fourDome') {
      if (state.fourDomeTarget !== playerIndex) return null;
      const top = state.tableTop;
      if (!top || cards.length !== top.count) return null;
      const normals = cards.filter(c => !c.isJoker);
      if (normals.length === 0 || !normals.every(c => c.rank === 4)) return null;
      const suits = normals.map(c => c.suit).sort((a, b) => SUIT_ORDER[a] - SUIT_ORDER[b]);
      for (let i = 0; i < cards.length - normals.length; i++) suits.push('JK');
      return {
        type: cards.length === 1 ? 'single' : 'set',
        count: cards.length,
        rank: 4,
        suits,
        isJokerOnly: false,
        isFourDome: true,
        cards: cards.slice(),
      };
    }

    if (state.phase !== 'playing') return null;
    if (state.currentTurn !== playerIndex) return null;

    const candidates = analyzeCandidates(cards, rules);
    if (candidates.length === 0) return null;

    const top = state.tableTop;

    // 場が空（親）の場合：何でも有効（階段の複数配置は強さ優先で1つ選ぶ）
    if (!top) {
      // 同数字セットが成立するならセット優先（♥5+JK+JK など）
      const setCand = candidates.find(c => c.type === 'single' || c.type === 'set');
      if (setCand) return setCand;
      // 階段は通常時なら高い方、革命時なら低い方を優先
      candidates.sort((a, b) => rev ? (a.lowRank - b.lowRank) : (b.highRank - a.highRank));
      return candidates[0];
    }

    // スペ3返しチェック（単騎ジョーカーに対して ♠3）
    if (
      rules.spade3 &&
      top.count === 1 &&
      top.isJokerOnly &&
      cards.length === 1 &&
      !cards[0].isJoker &&
      cards[0].suit === 'S' &&
      cards[0].rank === 3
    ) {
      return {
        type: 'single',
        count: 1,
        rank: 3,
        suits: ['S'],
        isJokerOnly: false,
        isSpade3Counter: true,
        cards: cards.slice(),
      };
    }

    // ジョーカーのみ（単騎 or 複数）の上には出せない（♠3返しのみ上で処理済）
    if (top.isJokerOnly) return null;

    // 候補の中から場に出せるものを探索
    const validMatches = [];
    for (const cand of candidates) {
      if (cand.type !== top.type || cand.count !== top.count) continue;

      // 強さチェック
      let stronger = false;
      if (cand.type === 'stairs') {
        stronger = rev
          ? cand.highRank < top.highRank
          : cand.lowRank > top.lowRank;
      } else {
        stronger = rankStrength(cand.rank, rev) > rankStrength(top.rank, rev);
      }
      if (!stronger) continue;

      // 縛りチェック（ジョーカー単騎・全ジョーカーは縛り突破可）
      if (!cand.isJokerOnly && state.lockedSuits && state.lockedSuits.length > 0) {
        if (!suitsMatchLocked(cand.suits, state.lockedSuits)) continue;
      }

      // 激しばチェック（連番必須）
      if (!cand.isJokerOnly && state.gekishibaActive) {
        if (!isConsecutiveStep(top, cand, rev)) continue;
      }

      validMatches.push(cand);
    }

    if (validMatches.length === 0) return null;
    // 階段で複数配置が通る場合、弱めの配置を優先（無駄な強さ消費を避ける）
    validMatches.sort((a, b) => {
      if (a.type === 'stairs' && b.type === 'stairs') {
        return rev ? (b.highRank - a.highRank) : (a.lowRank - b.lowRank);
      }
      return 0;
    });
    return validMatches[0];
  }

  /**
   * 手札から出せる全合法手を列挙（UIの候補ハイライト＆AI用）
   */
  function generateLegalPlays(state, playerIndex) {
    const player = state.players[playerIndex];
    if (!player || player.finished || player.eliminated) return [];
    const hand = player.hand;
    if (hand.length === 0) return [];

    const rules = state.rules;
    const legal = [];
    const seenKeys = new Set();

    const pushIfValid = (cards) => {
      const key = cards.map(c => c.id).sort().join('|');
      if (seenKeys.has(key)) return;
      const play = validatePlay(state, playerIndex, cards);
      if (play) {
        seenKeys.add(key);
        legal.push(play);
      }
    };

    const jokers = hand.filter(c => c.isJoker);
    const normals = hand.filter(c => !c.isJoker);

    // 4止めフェーズ
    if (state.phase === 'fourDome') {
      if (state.fourDomeTarget !== playerIndex) return [];
      const need = state.tableTop.count;
      const fours = normals.filter(c => c.rank === 4);
      if (fours.length === 0 || fours.length + jokers.length < need) return [];
      const combine = (arr, k, start, cur, out) => {
        if (cur.length === k) { out.push(cur.slice()); return; }
        for (let i = start; i < arr.length; i++) {
          cur.push(arr[i]);
          combine(arr, k, i + 1, cur, out);
          cur.pop();
        }
      };
      const maxReal = Math.min(fours.length, need);
      for (let rCnt = 1; rCnt <= maxReal; rCnt++) {
        const jNeed = need - rCnt;
        if (jNeed > jokers.length) continue;
        const realCombos = [];
        combine(fours, rCnt, 0, [], realCombos);
        for (const rc of realCombos) {
          pushIfValid([...rc, ...jokers.slice(0, jNeed)]);
        }
      }
      return legal;
    }

    if (state.phase !== 'playing' || state.currentTurn !== playerIndex) return [];

    const top = state.tableTop;

    // 1. 単騎
    if (!top || top.type === 'single') {
      for (const c of hand) {
        pushIfValid([c]);
      }
    }

    // 2. 同数字セット（2枚以上）
    if (!top || top.type === 'set') {
      const byRank = new Map();
      for (const c of normals) {
        if (!byRank.has(c.rank)) byRank.set(c.rank, []);
        byRank.get(c.rank).push(c);
      }
      const combine = (arr, k, start, cur, out) => {
        if (cur.length === k) { out.push(cur.slice()); return; }
        for (let i = start; i < arr.length; i++) {
          cur.push(arr[i]);
          combine(arr, k, i + 1, cur, out);
          cur.pop();
        }
      };

      const targetCounts = top ? [top.count] : [2, 3, 4, 5, 6];
      for (const cnt of targetCounts) {
        // ジョーカーのみセット
        if (cnt >= 2 && jokers.length >= cnt) {
          pushIfValid(jokers.slice(0, cnt));
        }
        for (const [, group] of byRank.entries()) {
          if (group.length + jokers.length < cnt) continue;
          const minReal = Math.max(1, cnt - jokers.length);
          const maxReal = Math.min(group.length, cnt);
          for (let rCnt = minReal; rCnt <= maxReal; rCnt++) {
            const jNeed = cnt - rCnt;
            const realCombos = [];
            combine(group, rCnt, 0, [], realCombos);
            for (const rc of realCombos) {
              pushIfValid([...rc, ...jokers.slice(0, jNeed)]);
            }
          }
        }
      }
    }

    // 3. 階段（3枚以上）
    if (rules.stairs && (!top || top.type === 'stairs')) {
      const bySuit = { S: [], H: [], D: [], C: [] };
      for (const c of normals) bySuit[c.suit].push(c);

      for (const suit of SUITS) {
        const sCards = bySuit[suit].sort((a, b) => a.rank - b.rank);
        if (sCards.length === 0) continue;
        const rankMap = new Map();
        for (const c of sCards) rankMap.set(c.rank, c);

        const minLen = top ? top.count : 3;
        const maxLen = top ? top.count : Math.min(sCards.length + jokers.length, 13);

        for (let len = minLen; len <= maxLen; len++) {
          for (let low = 3; low <= 15 - len + 1; low++) {
            const chosen = [];
            let missing = 0;
            for (let r = low; r < low + len; r++) {
              const card = rankMap.get(r);
              if (card) chosen.push(card);
              else missing++;
            }
            if (chosen.length > 0 && missing <= jokers.length) {
              // ジョーカー過多（実カード1枚＋JK2枚等）も含めて合法なら追加
              const combo = [...chosen, ...jokers.slice(0, missing)];
              pushIfValid(combo);
            }
          }
        }
      }
    }

    return legal;
  }

  /**
   * プレイヤーが出せる候補に含まれるカードIDの集合（UIの明暗表示用）
   */
  function getPlayableCardIds(state, playerIndex) {
    const plays = generateLegalPlays(state, playerIndex);
    const ids = new Set();
    for (const pl of plays) {
      for (const c of pl.cards) ids.add(c.id);
    }
    return ids;
  }

  /**
   * 禁止あがり判定
   */
  function checkForbiddenFinish(state, play, willRevolutionToggle) {
    const rules = state.rules;
    const revAfter = (Boolean(state.revolution) !== Boolean(willRevolutionToggle)) !== Boolean(state.elevenBack);

    if (rules.forbiddenJoker && play.cards.some(c => c.isJoker)) {
      return { foul: true, reason: 'ジョーカー上がり禁止' };
    }
    if (rules.forbiddenSpade3 && rules.spade3 && play.cards.some(c => !c.isJoker && c.suit === 'S' && c.rank === 3)) {
      return { foul: true, reason: '♠3上がり禁止' };
    }
    if (rules.forbiddenEight && rules.eightGiri && play.cards.some(c => !c.isJoker && c.rank === 8)) {
      return { foul: true, reason: '8切り上がり禁止' };
    }
    if (rules.forbiddenTwo) {
      const topRank = revAfter ? 3 : 15;
      if (play.cards.some(c => !c.isJoker && c.rank === topRank)) {
        return { foul: true, reason: revAfter ? '革命時3上がり禁止' : '2上がり禁止' };
      }
    }
    if (rules.forbiddenSpecial) {
      const has7 = rules.sevenPass && play.cards.some(c => !c.isJoker && c.rank === 7);
      const has10 = rules.tenDiscard && play.cards.some(c => !c.isJoker && c.rank === 10);
      const has12 = rules.twelveBomber && play.cards.some(c => !c.isJoker && c.rank === 12);
      if (has7 || has10 || has12) {
        return { foul: true, reason: '特殊札上がり禁止' };
      }
    }
    return { foul: false, reason: '' };
  }

  /**
   * 新規ラウンド初期化
   */
  function createRoundState({
    playersConfig,
    rules,
    roundNumber = 1,
    prevRanks = null,
    mode = 'cpu',
  }) {
    const r = { ...DEFAULT_RULES, ...rules };
    const n = playersConfig.length;
    const deck = shuffle(createDeck(r.jokerCount));

    const players = playersConfig.map((cfg, idx) => ({
      id: cfg.id || `p${idx}`,
      name: cfg.name,
      isCpu: Boolean(cfg.isCpu),
      cpuLevel: cfg.cpuLevel || 5,
      charId: cfg.charId || null,
      avatarIndex: cfg.avatarIndex ?? idx,
      prevRank: prevRanks ? (prevRanks[cfg.id] || 'heimin') : 'heimin',
      rank: null,
      hand: [],
      passed: false,
      finished: false,
      eliminated: false, // 都落ち・反則で離脱
      foul: false,
      miyakoOchi: false,
      lastSpeech: '',
    }));

    // 配布開始位置（2戦目以降は大貧民から配ると公平）
    let dealStart = 0;
    if (roundNumber > 1) {
      const dh = players.findIndex(p => p.prevRank === 'daihinmin');
      if (dh >= 0) dealStart = dh;
    }
    deck.forEach((card, i) => {
      players[(dealStart + i) % n].hand.push(card);
    });
    players.forEach(p => {
      p.hand = sortHand(p.hand, false);
    });

    // 親決め
    let firstTurn = 0;
    if (r.parentRule === 'daihinmin' && roundNumber > 1) {
      const dh = players.findIndex(p => p.prevRank === 'daihinmin');
      firstTurn = dh >= 0 ? dh : Math.floor(Math.random() * n);
    } else if (r.parentRule === 'random') {
      firstTurn = Math.floor(Math.random() * n);
    } else {
      // diamond3
      const d3 = players.findIndex(p => p.hand.some(c => !c.isJoker && c.suit === 'D' && c.rank === 3));
      firstTurn = d3 >= 0 ? d3 : 0;
    }

    const state = {
      roundNumber,
      mode,
      rules: r,
      players,
      phase: 'playing', // 'exchange' | 'playing' | 'clearing' | 'fourDome' | 'choose7' | 'choose10' | 'choose12' | 'roundOver'
      currentTurn: firstTurn,
      direction: 1, // 1 = 時計回り（左→上→右→自分）, -1 = 逆回り
      revolution: false,
      elevenBack: false,
      lockedSuits: null,
      gekishibaActive: false,
      tablePile: [],    // 現在の場のプレイ履歴（最大直近数件表示用）
      tableTop: null,   // 直近の場プレイ
      lastPlayMeta: null, // { playerIdx, playerId, playerName, cardsText, seq }
      lastPlayerIdx: -1,
      pendingClear: null, // { reason, bannerText, logText, nextLeadIdx }
      lastActionKind: 'play', // 'play' | 'pass' | 'special' | 'clear'
      seenCards: [],    // カウンティング用：今ラウンドで場に出た／捨てられた全カード
      finishOrderTop: [],    // 上位確定（先着）
      finishOrderBottom: [], // 下位確定（反則・都落ち：先落ちが最下位）
      pendingActions: [],    // 特殊効果の入力待ちキュー
      pendingExchanges: [],  // カード交換待ち
      exchangeSummary: [],   // 交換ログ表示用
      fourDomeTarget: -1,
      fourDomeOrigin: -1,
      events: [],            // UI演出・SE用のイベントキュー
      recentEvents: [],      // 直近5件の行動履歴（ミニログ・取りこぼし防止用）
      eventCounter: 0,
      seq: 1,
    };

    // 2戦目以降のカード交換セットアップ
    if (roundNumber > 1 && r.cardExchange && prevRanks) {
      setupCardExchange(state);
    } else {
      const leadName = players[firstTurn]?.name || '';
      pushRecentEvent(state, {
        actorId: players[firstTurn]?.id || '',
        actorName: leadName,
        text: `第${roundNumber}戦スタート！${leadName}の親から開始`,
        type: 'info',
      });
    }

    return state;
  }

  function setupCardExchange(state) {
    const n = state.players.length;
    const dfIdx = state.players.findIndex(p => p.prevRank === 'daifugo');
    const dhIdx = state.players.findIndex(p => p.prevRank === 'daihinmin');
    const fgIdx = state.players.findIndex(p => p.prevRank === 'fugo');
    const hmIdx = state.players.findIndex(p => p.prevRank === 'hinmin');

    const pairs = [];
    if (dfIdx >= 0 && dhIdx >= 0 && dfIdx !== dhIdx) {
      pairs.push({ highIdx: dfIdx, lowIdx: dhIdx, count: 2 });
    }
    if (n === 4 && fgIdx >= 0 && hmIdx >= 0 && fgIdx !== hmIdx) {
      pairs.push({ highIdx: fgIdx, lowIdx: hmIdx, count: 1 });
    }
    if (pairs.length === 0) return;

    const pending = [];
    for (const pair of pairs) {
      const lowP = state.players[pair.lowIdx];
      const highP = state.players[pair.highIdx];
      // 下位プレイヤーは最強カードを自動献上（通常強さ順）
      const sortedDesc = lowP.hand.slice().sort((a, b) => rankStrength(b.rank, false) - rankStrength(a.rank, false));
      const taxCards = sortedDesc.slice(0, pair.count);
      const taxIds = new Set(taxCards.map(c => c.id));
      lowP.hand = lowP.hand.filter(c => !taxIds.has(c.id));
      highP.hand = sortHand([...highP.hand, ...taxCards], false);

      pending.push({
        highIdx: pair.highIdx,
        lowIdx: pair.lowIdx,
        count: pair.count,
        receivedCards: taxCards,
        done: false,
      });
    }

    state.pendingExchanges = pending;
    state.phase = 'exchange';
    pushEvent(state, 'exchange_start', { pairs: pending.map(p => ({ highIdx: p.highIdx, lowIdx: p.lowIdx, count: p.count })) });
  }

  /**
   * カード交換の返却確定（大富豪／富豪が不要札を返す）
   */
  function submitCardExchange(state, playerIndex, cardIds) {
    if (state.phase !== 'exchange') return { ok: false, error: '交換フェーズではありません' };
    const entry = state.pendingExchanges.find(e => e.highIdx === playerIndex && !e.done);
    if (!entry) return { ok: false, error: '交換対象ではありません' };
    if (!Array.isArray(cardIds) || cardIds.length !== entry.count) {
      return { ok: false, error: `${entry.count}枚選択してください` };
    }

    const highP = state.players[entry.highIdx];
    const lowP = state.players[entry.lowIdx];
    const idSet = new Set(cardIds);
    const giveCards = highP.hand.filter(c => idSet.has(c.id));
    if (giveCards.length !== entry.count) return { ok: false, error: '手札に存在しないカードです' };

    highP.hand = sortHand(highP.hand.filter(c => !idSet.has(c.id)), false);
    lowP.hand = sortHand([...lowP.hand, ...giveCards], false);
    entry.done = true;
    entry.givenCards = giveCards;

    state.exchangeSummary.push({
      highName: highP.name,
      lowName: lowP.name,
      count: entry.count,
      received: entry.receivedCards,
      given: giveCards,
    });

    // 全交換完了チェック
    if (state.pendingExchanges.every(e => e.done)) {
      state.phase = 'playing';
      // 親決めが♦3なら交換後の♦3所持者を親に再確認
      if (state.rules.parentRule === 'diamond3') {
        const d3 = state.players.findIndex(p => p.hand.some(c => !c.isJoker && c.suit === 'D' && c.rank === 3));
        if (d3 >= 0) state.currentTurn = d3;
      }
      const leadName = state.players[state.currentTurn]?.name || '';
      pushRecentEvent(state, {
        actorId: state.players[state.currentTurn]?.id || '',
        actorName: leadName,
        text: `カード交換完了！${leadName}の親から開始`,
        type: 'info',
      });
      pushEvent(state, 'exchange_complete', { summary: state.exchangeSummary });
    }
    state.seq++;
    return { ok: true };
  }

  function formatCardOne(c) {
    if (!c) return '';
    if (c.isJoker) return '🃏JK';
    return `${SUIT_SYMBOLS[c.suit] || ''}${RANK_LABELS[c.rank] || c.rank}`;
  }

  function formatCardsSummary(cards, playType = 'single') {
    if (!cards || cards.length === 0) return '';
    if (cards.length === 1) return formatCardOne(cards[0]);
    if (playType === 'stairs') {
      const normals = cards.filter(c => !c.isJoker).sort((a, b) => a.rank - b.rank);
      const suitSym = normals[0] ? SUIT_SYMBOLS[normals[0].suit] : '';
      const first = normals[0] ? `${suitSym}${RANK_LABELS[normals[0].rank]}` : formatCardOne(cards[0]);
      const last = normals[normals.length - 1] ? `${suitSym}${RANK_LABELS[normals[normals.length - 1].rank]}` : formatCardOne(cards[cards.length - 1]);
      return `${first}〜${last}（階段${cards.length}枚）`;
    }
    const parts = cards.slice(0, 3).map(formatCardOne).join('・');
    if (cards.length <= 3) return `${parts}（${cards.length}枚）`;
    return `${parts}…（${cards.length}枚）`;
  }

  function pushRecentEvent(state, { actorId = '', actorName = '', text = '', type = 'play' }) {
    state.eventCounter = (state.eventCounter || 0) + 1;
    if (!Array.isArray(state.recentEvents)) state.recentEvents = [];
    state.recentEvents.push({
      seq: state.eventCounter,
      stateSeq: state.seq,
      actorId,
      actorName,
      text,
      type,
    });
    if (state.recentEvents.length > 5) {
      state.recentEvents = state.recentEvents.slice(-5);
    }
  }

  function pushEvent(state, type, data = {}) {
    state.events.push({ type, data, seq: state.seq });
    if (state.events.length > 12) {
      state.events = state.events.slice(-12);
    }
  }

  function clearEvents(state) {
    state.events = [];
  }

  function recordSeen(state, cards) {
    for (const c of cards) {
      if (!state.seenCards.some(x => x.id === c.id)) {
        state.seenCards.push(c);
      }
    }
  }

  /**
   * 場流し直前の「見せ間（clearing）」フェーズをセット（カードは消さず残す）
   */
  function scheduleClear(state, { reason = 'all_pass', nextLeadIdx = 0 }) {
    const leadName = state.players[nextLeadIdx]?.name || '次';
    let bannerText = `🌊 場が流れます！${leadName}の親で再開`;
    let logText = `🌊 場が流れて${leadName}の親`;

    if (reason === 'eightGiri') {
      bannerText = '🌊 8切り！場が流れます';
      logText = `🌊 8切り！場が流れて${leadName}の親`;
    } else if (reason === 'spade3') {
      bannerText = '🌊 スペ3返し！場が流れます';
      logText = `🌊 スペ3返し！場が流れて${leadName}の親`;
    } else if (reason === 'all_pass') {
      bannerText = `🌊 全員パス！${leadName}の親で再開`;
      logText = `🌊 全員パス！${leadName}の親で再開`;
    } else if (reason === 'skip_all') {
      bannerText = `🌊 全員スキップ！${leadName}の親で再開`;
      logText = `🌊 全員スキップ！${leadName}の親で再開`;
    } else if (reason === 'finish_clear') {
      bannerText = `🌊 上がりで場流し！${leadName}の親で再開`;
      logText = `🌊 上がりで場が流れて${leadName}の親`;
    }

    state.phase = 'clearing';
    state.pendingClear = {
      reason,
      bannerText,
      logText,
      nextLeadIdx,
    };
    state.lastActionKind = 'clear';
    pushRecentEvent(state, {
      actorId: state.players[nextLeadIdx]?.id || '',
      actorName: leadName,
      text: logText,
      type: 'clear',
    });
    pushEvent(state, 'clear_preview', { reason, bannerText, nextLeadIdx });
  }

  /**
   * 見せ間ホールド終了後に実際に場を流して次の親から再開する
   */
  function finalizeClear(state) {
    if (!state || state.phase !== 'clearing' || !state.pendingClear) {
      return { ok: false };
    }
    const { reason, nextLeadIdx } = state.pendingClear;
    state.tablePile = [];
    state.tableTop = null;
    state.lastPlayMeta = null;
    state.elevenBack = false;
    state.lockedSuits = null;
    state.gekishibaActive = false;
    state.players.forEach(p => {
      p.passed = false;
      p.lastSpeech = '';
    });
    state.pendingClear = null;
    state.phase = 'playing';
    state.currentTurn = nextLeadIdx;
    state.lastActionKind = 'play';
    pushEvent(state, 'table_clear', { reason, nextLeadIdx });
    state.seq++;
    return { ok: true };
  }

  /**
   * プレイヤーの上がり・離脱処理とラウンド終了判定
   */
  function handlePlayerFinish(state, playerIdx, { isFoul = false, foulReason = '', isMiyakoOchi = false } = {}) {
    const p = state.players[playerIdx];
    if (p.finished || p.eliminated) return;

    if (isFoul || isMiyakoOchi) {
      p.eliminated = true;
      p.foul = isFoul;
      p.miyakoOchi = isMiyakoOchi;
      if (p.hand.length > 0) {
        recordSeen(state, p.hand);
        p.hand = [];
      }
      // 先に反則・都落ちした人が最下位側（配列の先頭が最下位）
      state.finishOrderBottom.push(playerIdx);
      if (isFoul) {
        p.lastSpeech = '反則上がり！';
        state.lastActionKind = 'special';
        pushRecentEvent(state, { actorId: p.id, actorName: p.name, text: `🚫 ${p.name}：反則上がり（${foulReason}）`, type: 'special' });
        pushEvent(state, 'cutin', { kind: 'foul', playerIdx, name: p.name, detail: foulReason });
      } else {
        p.lastSpeech = '都落ち…';
        state.lastActionKind = 'special';
        pushRecentEvent(state, { actorId: p.id, actorName: p.name, text: `⚡ ${p.name}：都落ちで大貧民へ転落`, type: 'special' });
        pushEvent(state, 'cutin', { kind: 'miyako', playerIdx, name: p.name });
      }
    } else {
      p.finished = true;
      state.finishOrderTop.push(playerIdx);
      const place = state.finishOrderTop.length;
      p.lastSpeech = place === 1 ? '👑 大富豪！' : `${place}位上がり！`;

      if (place === 1) {
        state.lastActionKind = 'special';
        pushRecentEvent(state, { actorId: p.id, actorName: p.name, text: `👑 ${p.name} が1位上がり（大富豪）！`, type: 'special' });
        pushEvent(state, 'cutin', { kind: 'daifugo', playerIdx, name: p.name });
        // 都落ちチェック：2戦目以降、前戦の大富豪が1位になれなかった瞬間
        if (state.rules.miyakoOchi && state.roundNumber > 1) {
          const prevDfIdx = state.players.findIndex(
            (pl, idx) => idx !== playerIdx && pl.prevRank === 'daifugo' && !pl.finished && !pl.eliminated
          );
          if (prevDfIdx >= 0) {
            handlePlayerFinish(state, prevDfIdx, { isMiyakoOchi: true });
          }
        }
      } else {
        pushRecentEvent(state, { actorId: p.id, actorName: p.name, text: `🎉 ${p.name} が${place}位で上がり！`, type: 'special' });
        pushEvent(state, 'player_finish', { playerIdx, name: p.name, place });
      }
    }

    checkRoundOver(state);
  }

  function checkRoundOver(state) {
    if (state.phase === 'roundOver') return true;
    const active = getActivePlayers(state);
    if (active.length <= 1) {
      if (active.length === 1) {
        const lastIdx = active[0].idx;
        state.players[lastIdx].finished = true;
        state.finishOrderTop.push(lastIdx);
      }
      // 最終順位構築：finishOrderTop（上位順）＋ finishOrderBottom の逆順（後落ちが上、先落ちが最下位）
      const finalOrder = [...state.finishOrderTop, ...state.finishOrderBottom.slice().reverse()];
      const rankDefs = RANKS_BY_COUNT[state.players.length] || RANKS_BY_COUNT[4];
      finalOrder.forEach((pIdx, rankPos) => {
        const rInfo = rankDefs[rankPos] || HEIMIN_RANK;
        state.players[pIdx].rank = rInfo.id;
      });

      state.phase = 'roundOver';
      state.pendingActions = [];
      pushEvent(state, 'round_over', {
        order: finalOrder.map(idx => ({
          idx,
          id: state.players[idx].id,
          name: state.players[idx].name,
          rank: state.players[idx].rank,
          foul: state.players[idx].foul,
          miyakoOchi: state.players[idx].miyakoOchi,
        })),
      });
      return true;
    }
    return false;
  }

  /**
   * 次の手番決定（全員パス判定・場流しホールド含む）
   */
  function advanceTurnAfterAction(state, actorIdx, { skipCount = 0, forceClear = false, clearReason = 'effect', actorKeepsLead = false } = {}) {
    if (checkRoundOver(state)) return;

    const active = getActivePlayers(state);
    const actor = state.players[actorIdx];

    if (forceClear) {
      const nextLead = (actorKeepsLead && !actor.finished && !actor.eliminated)
        ? actorIdx
        : getNextActiveIndex(state, actorIdx, 1);
      scheduleClear(state, { reason: clearReason, nextLeadIdx: nextLead });
      return;
    }

    // 5スキップで残りの他プレイヤー全員を飛び越えた場合 → 場流しホールド＆自分リード
    if (skipCount > 0 && !actor.finished && !actor.eliminated && skipCount >= active.length - 1) {
      scheduleClear(state, { reason: 'skip_all', nextLeadIdx: actorIdx });
      return;
    }

    const nextIdx = getNextActiveIndex(state, actorIdx, 1 + skipCount);
    state.currentTurn = nextIdx;

    // 場が残っていて、次の手番が最後に出した本人または全員パス済みか確認
    checkAllPassedAndClear(state);
  }

  function checkAllPassedAndClear(state) {
    if (!state.tableTop || state.phase === 'roundOver' || state.phase === 'clearing') return;
    const active = getActivePlayers(state);
    const nonPassed = active.filter(({ p }) => !p.passed);

    // 全員パス（あがり残しで親が抜けた場合）
    if (nonPassed.length === 0) {
      const leadIdx = getNextActiveIndex(state, state.lastPlayerIdx, 1);
      scheduleClear(state, { reason: 'all_pass', nextLeadIdx: leadIdx });
      return;
    }

    // 1人だけパスしていない（＝最後に出した本人）
    if (nonPassed.length === 1 && nonPassed[0].idx === state.lastPlayerIdx) {
      scheduleClear(state, { reason: 'all_pass', nextLeadIdx: state.lastPlayerIdx });
      return;
    }

    // もし現在の手番プレイヤーが既にパス済みなら、未パスの次の人へ進める
    if (state.players[state.currentTurn].passed) {
      let idx = state.currentTurn;
      for (let i = 0; i < state.players.length; i++) {
        idx = getNextActiveIndex(state, idx, 1);
        if (!state.players[idx].passed) {
          state.currentTurn = idx;
          break;
        }
      }
    }
  }

  /**
   * 保留中の特殊効果アクションを次へ進める
   */
  function processNextPendingOrFinishTurn(state) {
    if (checkRoundOver(state)) return;

    while (state.pendingActions.length > 0) {
      const next = state.pendingActions[0];
      const actor = state.players[next.playerIdx];

      if (next.type === 'choose7') {
        const targetIdx = getNextActiveIndex(state, next.playerIdx, 1);
        if (actor.finished || actor.eliminated || actor.hand.length === 0 || targetIdx === next.playerIdx) {
          state.pendingActions.shift();
          continue;
        }
        next.count = Math.min(next.count, actor.hand.length);
        next.targetIdx = targetIdx;
        state.phase = 'choose7';
        state.currentTurn = next.playerIdx;
        return;
      }

      if (next.type === 'choose10') {
        if (actor.finished || actor.eliminated || actor.hand.length === 0) {
          state.pendingActions.shift();
          continue;
        }
        next.count = Math.min(next.count, actor.hand.length);
        state.phase = 'choose10';
        state.currentTurn = next.playerIdx;
        return;
      }

      if (next.type === 'choose12') {
        if (actor.eliminated) {
          state.pendingActions.shift();
          continue;
        }
        state.phase = 'choose12';
        state.currentTurn = next.playerIdx;
        return;
      }

      if (next.type === 'resolveTurn') {
        state.pendingActions.shift();
        state.phase = 'playing';
        // もし特殊効果（10捨て・7渡し・12ボンバー）で本人が手札0になった場合の上がり確定
        if (!actor.finished && !actor.eliminated && actor.hand.length === 0) {
          handlePlayerFinish(state, next.playerIdx, { isFoul: false });
          if (checkRoundOver(state)) return;
        }
        const actorDone = actor.finished || actor.eliminated;
        if (actorDone && state.rules.finishCardRule === 'clear') {
          advanceTurnAfterAction(state, next.playerIdx, { forceClear: true, clearReason: 'finish_clear', actorKeepsLead: false });
        } else {
          advanceTurnAfterAction(state, next.playerIdx, {
            skipCount: next.skipCount || 0,
            forceClear: Boolean(next.forceClear),
            clearReason: next.clearReason || 'effect',
            actorKeepsLead: Boolean(next.actorKeepsLead),
          });
        }
        return;
      }

      state.pendingActions.shift();
    }

    state.phase = 'playing';
  }

  /**
   * 4止め可能プレイヤーを探索（手番順に最初に4を規定枚数持つアクティブプレイヤー）
   */
  function findFourDomeCandidate(state, originIdx, count) {
    const active = getActivePlayers(state);
    if (active.length <= 1) return -1;
    let idx = originIdx;
    for (let step = 0; step < state.players.length; step++) {
      idx = getNextActiveIndex(state, idx, 1);
      if (idx === originIdx) break;
      const p = state.players[idx];
      if (p.passed || p.finished || p.eliminated) continue;
      const fours = p.hand.filter(c => !c.isJoker && c.rank === 4).length;
      const jks = p.hand.filter(c => c.isJoker).length;
      if (fours >= 1 && fours + jks >= count) {
        return idx;
      }
    }
    return -1;
  }

  /**
   * カードを出す実行
   */
  function playCards(state, playerIndex, cardIds) {
    const player = state.players[playerIndex];
    if (!player) return { ok: false, error: 'プレイヤー不明' };
    const idSet = new Set(cardIds);
    const cards = player.hand.filter(c => idSet.has(c.id));
    if (cards.length !== cardIds.length) return { ok: false, error: '手札にないカードが含まれています' };

    const play = validatePlay(state, playerIndex, cards);
    if (!play) return { ok: false, error: 'その組み合わせは出せません' };

    const rules = state.rules;
    const prevTop = state.tableTop;
    const revBefore = isReversed(state);

    // 手札から除去
    player.hand = player.hand.filter(c => !idSet.has(c.id));
    recordSeen(state, cards);
    player.passed = false;
    const cardsSummary = formatCardsSummary(cards, play.type);
    const defaultSpeech = cards.length === 1 ? `${cardsSummary} を出した！` : cardsSummary;
    player.lastSpeech = defaultSpeech;
    state.lastActionKind = 'play';
    state.lastPlayMeta = {
      playerIdx: playerIndex,
      playerId: player.id,
      playerName: player.name,
      cardsText: cardsSummary,
      seq: state.seq,
    };

    // 4止めフェーズでの4出し
    if (play.isFourDome) {
      state.tableTop = play;
      state.tablePile.push({ playerIdx: playerIndex, play });
      state.lastPlayerIdx = playerIndex;
      state.fourDomeTarget = -1;
      state.fourDomeOrigin = -1;
      state.pendingActions = [];
      state.phase = 'playing';
      state.lastActionKind = 'special';
      player.lastSpeech = `🛡️ 4止め！${cardsSummary}`;
      pushRecentEvent(state, {
        actorId: player.id,
        actorName: player.name,
        text: `🛡️ ${player.name}：${cardsSummary} で4止め！`,
        type: 'special',
      });
      pushEvent(state, 'cutin', { kind: 'fourDome', playerIdx: playerIndex, name: player.name });

      // 4止めで上がった場合
      if (player.hand.length === 0) {
        const foul = checkForbiddenFinish(state, play, false);
        handlePlayerFinish(state, playerIndex, { isFoul: foul.foul, foulReason: foul.reason });
        if (!checkRoundOver(state)) {
          if (rules.finishCardRule === 'clear') {
            advanceTurnAfterAction(state, playerIndex, { forceClear: true, clearReason: 'finish_clear', actorKeepsLead: false });
          } else {
            advanceTurnAfterAction(state, playerIndex, {});
          }
        }
      } else {
        advanceTurnAfterAction(state, playerIndex, {});
      }
      state.seq++;
      return { ok: true, play };
    }

    // しばり・激しば判定（スペ3返し以外）
    if (prevTop && !play.isSpade3Counter && !play.isJokerOnly && !prevTop.isJokerOnly) {
      const matchedSuits = detectShibariSuits(prevTop, play);
      if (matchedSuits) {
        const consec = isConsecutiveStep(prevTop, play, revBefore);
        if (rules.gekishiba && consec && !state.gekishibaActive) {
          state.lockedSuits = matchedSuits;
          state.gekishibaActive = true;
          pushEvent(state, 'status', { kind: 'gekishiba', suits: matchedSuits });
        } else if (rules.shibari && !state.lockedSuits) {
          state.lockedSuits = matchedSuits;
          pushEvent(state, 'status', { kind: 'shibari', suits: matchedSuits });
        }
      }
    }

    // 場を更新
    state.tableTop = play;
    state.tablePile.push({ playerIdx: playerIndex, play });
    if (state.tablePile.length > 6) state.tablePile.shift();
    state.lastPlayerIdx = playerIndex;

    // 特殊効果カウント
    const realCards = play.cards.filter(c => !c.isJoker);
    const countRank = (r) => realCards.filter(c => c.rank === r).length;

    const isRevTrigger =
      (rules.revolution && play.type === 'set' && play.count >= 4) ||
      (rules.stairs && rules.stairsRevolution && play.type === 'stairs' && play.count >= 4);

    const hasEight = rules.eightGiri && countRank(8) > 0;
    const hasEleven = rules.elevenBack && countRank(11) > 0;
    const count7 = rules.sevenPass ? countRank(7) : 0;
    const count10 = rules.tenDiscard ? countRank(10) : 0;
    const count5 = rules.fiveSkip ? countRank(5) : 0;
    const count9 = rules.nineReverse ? countRank(9) : 0;
    const count12 = rules.twelveBomber ? countRank(12) : 0;

    // 行動ログ（通常出し・特殊出しのサマリー）
    const effectTags = [];
    if (isRevTrigger) effectTags.push(state.revolution ? '革命返し' : '革命');
    if (play.isSpade3Counter) effectTags.push('スペ3返し');
    if (hasEight) effectTags.push('8切り');
    if (hasEleven) effectTags.push('11バック');
    if (count9 > 0 && count9 % 2 === 1) effectTags.push('9リバース');
    if (count5 > 0) effectTags.push(`${count5}スキップ`);
    if (count7 > 0) effectTags.push('7渡し');
    if (count10 > 0) effectTags.push('10捨て');
    if (count12 > 0) effectTags.push('12ボンバー');

    const logSuffix = effectTags.length > 0 ? `（${effectTags.join('・')}）` : '';
    pushRecentEvent(state, {
      actorId: player.id,
      actorName: player.name,
      text: `${player.name}：${cardsSummary} を出した${logSuffix}`,
      type: effectTags.length > 0 ? 'special' : 'play',
    });

    if (effectTags.length > 0) {
      state.lastActionKind = 'special';
    }

    // 革命適用
    if (isRevTrigger) {
      state.revolution = !state.revolution;
      player.lastSpeech = `${state.revolution ? '🔥革命！' : '🔥革命返し！'} ${cardsSummary}`;
      pushEvent(state, 'cutin', {
        kind: 'revolution',
        active: state.revolution,
        playerIdx: playerIndex,
        name: player.name,
      });
    }

    // 11バック適用
    if (hasEleven) {
      state.elevenBack = !state.elevenBack;
      if (player.lastSpeech === defaultSpeech) player.lastSpeech = `🔄11バック！${cardsSummary}`;
      pushEvent(state, 'cutin', { kind: 'elevenBack', playerIdx: playerIndex, name: player.name });
    }

    // 9リバース適用
    if (count9 > 0 && count9 % 2 === 1) {
      state.direction *= -1;
      if (player.lastSpeech === defaultSpeech) player.lastSpeech = `🔁リバース！${cardsSummary}`;
      pushEvent(state, 'cutin', { kind: 'nineReverse', playerIdx: playerIndex, name: player.name });
    }

    // 5スキップ演出
    if (count5 > 0) {
      if (player.lastSpeech === defaultSpeech) player.lastSpeech = `⏭️${count5}スキップ！${cardsSummary}`;
      pushEvent(state, 'cutin', { kind: 'fiveSkip', count: count5, playerIdx: playerIndex, name: player.name });
    }

    // スペ3返し
    if (play.isSpade3Counter) {
      player.lastSpeech = `♠3 スペ3返し！`;
      pushEvent(state, 'cutin', { kind: 'spade3', playerIdx: playerIndex, name: player.name });
    }

    // 上がり判定（手札0枚になった場合）
    if (player.hand.length === 0) {
      const foul = checkForbiddenFinish(state, play, false); // 革命は既に state.revolution に反映済
      handlePlayerFinish(state, playerIndex, { isFoul: foul.foul, foulReason: foul.reason });
      if (checkRoundOver(state)) {
        state.seq++;
        return { ok: true, play };
      }
      // あがり時：スペ3・8切り・流す設定なら場流し、残す設定なら場を残して次へ
      const shouldClear = play.isSpade3Counter || hasEight || rules.finishCardRule === 'clear';
      const cReason = play.isSpade3Counter ? 'spade3' : (hasEight ? 'eightGiri' : 'finish_clear');
      advanceTurnAfterAction(state, playerIndex, {
        skipCount: shouldClear ? 0 : count5,
        forceClear: shouldClear,
        clearReason: cReason,
        actorKeepsLead: false,
      });
      state.seq++;
      return { ok: true, play };
    }

    // 8切り ＋ 4止め判定（まだ本人が手札を残している時）
    if (hasEight) {
      player.lastSpeech = `✂️8切り！${cardsSummary}`;
      pushEvent(state, 'cutin', { kind: 'eightGiri', playerIdx: playerIndex, name: player.name });

      if (rules.fourDome && !play.isSpade3Counter) {
        const stopper = findFourDomeCandidate(state, playerIndex, play.count);
        if (stopper >= 0) {
          state.phase = 'fourDome';
          state.fourDomeTarget = stopper;
          state.fourDomeOrigin = playerIndex;
          state.currentTurn = stopper;
          // 保留中アクション（7/10/12が階段等で同時発動していた場合）は後続に回す
          state.pendingActions = [];
          if (count7 > 0) state.pendingActions.push({ type: 'choose7', playerIdx: playerIndex, count: count7 });
          if (count10 > 0) state.pendingActions.push({ type: 'choose10', playerIdx: playerIndex, count: count10 });
          if (count12 > 0) state.pendingActions.push({ type: 'choose12', playerIdx: playerIndex, count: count12 });
          state.pendingActions.push({
            type: 'resolveTurn',
            playerIdx: playerIndex,
            forceClear: true,
            clearReason: 'eightGiri',
            actorKeepsLead: true,
          });
          state.seq++;
          return { ok: true, play };
        }
      }
    }

    // 特殊選択系アクション（7渡し・10捨て・12ボンバー）をキューへ
    const forceClear = Boolean(play.isSpade3Counter || hasEight);
    const clearReason = play.isSpade3Counter ? 'spade3' : (hasEight ? 'eightGiri' : 'effect');
    const actorKeepsLead = forceClear;

    state.pendingActions = [];
    if (count7 > 0) {
      pushEvent(state, 'cutin', { kind: 'sevenPass', count: count7, playerIdx: playerIndex, name: player.name });
      state.pendingActions.push({ type: 'choose7', playerIdx: playerIndex, count: count7 });
    }
    if (count10 > 0) {
      pushEvent(state, 'cutin', { kind: 'tenDiscard', count: count10, playerIdx: playerIndex, name: player.name });
      state.pendingActions.push({ type: 'choose10', playerIdx: playerIndex, count: count10 });
    }
    if (count12 > 0) {
      pushEvent(state, 'cutin', { kind: 'twelveBomber', count: count12, playerIdx: playerIndex, name: player.name });
      state.pendingActions.push({ type: 'choose12', playerIdx: playerIndex, count: count12 });
    }

    if (state.pendingActions.length > 0) {
      state.pendingActions.push({
        type: 'resolveTurn',
        playerIdx: playerIndex,
        skipCount: forceClear ? 0 : count5,
        forceClear,
        clearReason,
        actorKeepsLead,
      });
      processNextPendingOrFinishTurn(state);
    } else {
      advanceTurnAfterAction(state, playerIndex, {
        skipCount: forceClear ? 0 : count5,
        forceClear,
        clearReason,
        actorKeepsLead,
      });
    }

    state.seq++;
    return { ok: true, play };
  }

  /**
   * パス実行
   */
  function passTurn(state, playerIndex) {
    // 4止めフェーズでのパス（＝4止めしない）
    if (state.phase === 'fourDome') {
      if (state.fourDomeTarget !== playerIndex) return { ok: false, error: '手番ではありません' };
      const originIdx = state.fourDomeOrigin;
      // 次の4止め候補を探す
      const nextStopper = findNextFourDomeAfter(state, originIdx, playerIndex, state.tableTop.count);
      if (nextStopper >= 0) {
        state.fourDomeTarget = nextStopper;
        state.currentTurn = nextStopper;
      } else {
        // 誰も4止めせず → 8切り確定！
        state.fourDomeTarget = -1;
        state.fourDomeOrigin = -1;
        processNextPendingOrFinishTurn(state);
      }
      state.seq++;
      return { ok: true };
    }

    if (state.phase !== 'playing') return { ok: false, error: 'パスできません' };
    if (state.currentTurn !== playerIndex) return { ok: false, error: '手番ではありません' };
    if (!state.tableTop) return { ok: false, error: '親はパスできません' };

    const p = state.players[playerIndex];
    p.passed = true;
    p.lastSpeech = 'パス';
    state.lastActionKind = 'pass';
    pushRecentEvent(state, {
      actorId: p.id,
      actorName: p.name,
      text: `${p.name}：パス`,
      type: 'pass',
    });
    pushEvent(state, 'pass', { playerIdx: playerIndex, name: p.name });

    advanceTurnAfterAction(state, playerIndex, {});
    state.seq++;
    return { ok: true };
  }

  function findNextFourDomeAfter(state, originIdx, prevCandidateIdx, count) {
    let idx = prevCandidateIdx;
    for (let step = 0; step < state.players.length; step++) {
      idx = getNextActiveIndex(state, idx, 1);
      if (idx === originIdx) return -1;
      const p = state.players[idx];
      if (p.passed || p.finished || p.eliminated) continue;
      const fours = p.hand.filter(c => !c.isJoker && c.rank === 4).length;
      const jks = p.hand.filter(c => c.isJoker).length;
      if (fours >= 1 && fours + jks >= count) return idx;
    }
    return -1;
  }

  /**
   * 7渡し確定
   */
  function resolveSevenPass(state, playerIndex, cardIds) {
    if (state.phase !== 'choose7') return { ok: false, error: '7渡し中ではありません' };
    const act = state.pendingActions[0];
    if (!act || act.playerIdx !== playerIndex) return { ok: false, error: '対象外です' };
    const actor = state.players[playerIndex];
    const target = state.players[act.targetIdx];
    const need = Math.min(act.count, actor.hand.length);
    if (cardIds.length !== need) return { ok: false, error: `${need}枚選んでください` };

    const idSet = new Set(cardIds);
    const chosen = actor.hand.filter(c => idSet.has(c.id));
    if (chosen.length !== need) return { ok: false, error: '手札にないカードです' };

    actor.hand = actor.hand.filter(c => !idSet.has(c.id));
    target.hand = sortHand([...target.hand, ...chosen], isReversed(state));
    actor.lastSpeech = `🎁 ${target.name}へ${need}枚渡し！`;
    state.lastActionKind = 'special';
    pushRecentEvent(state, {
      actorId: actor.id,
      actorName: actor.name,
      text: `🎁 ${actor.name}：${target.name}に${need}枚渡した`,
      type: 'special',
    });
    pushEvent(state, 'effect_done', { kind: 'sevenPass', fromIdx: playerIndex, toIdx: act.targetIdx, count: need });

    state.pendingActions.shift();
    processNextPendingOrFinishTurn(state);
    state.seq++;
    return { ok: true };
  }

  /**
   * 10捨て確定
   */
  function resolveTenDiscard(state, playerIndex, cardIds) {
    if (state.phase !== 'choose10') return { ok: false, error: '10捨て中ではありません' };
    const act = state.pendingActions[0];
    if (!act || act.playerIdx !== playerIndex) return { ok: false, error: '対象外です' };
    const actor = state.players[playerIndex];
    const need = Math.min(act.count, actor.hand.length);
    if (cardIds.length !== need) return { ok: false, error: `${need}枚選んでください` };

    const idSet = new Set(cardIds);
    const chosen = actor.hand.filter(c => idSet.has(c.id));
    if (chosen.length !== need) return { ok: false, error: '手札にないカードです' };

    actor.hand = actor.hand.filter(c => !idSet.has(c.id));
    recordSeen(state, chosen);
    actor.lastSpeech = `🗑️ ${need}枚捨て！`;
    state.lastActionKind = 'special';
    pushRecentEvent(state, {
      actorId: actor.id,
      actorName: actor.name,
      text: `🗑️ ${actor.name}：手札を${need}枚捨てた`,
      type: 'special',
    });
    pushEvent(state, 'effect_done', { kind: 'tenDiscard', playerIdx: playerIndex, count: need });

    state.pendingActions.shift();
    processNextPendingOrFinishTurn(state);
    state.seq++;
    return { ok: true };
  }

  /**
   * 12ボンバー確定
   */
  function resolveTwelveBomber(state, playerIndex, ranks) {
    if (state.phase !== 'choose12') return { ok: false, error: '12ボンバー中ではありません' };
    const act = state.pendingActions[0];
    if (!act || act.playerIdx !== playerIndex) return { ok: false, error: '対象外です' };

    const uniqueRanks = Array.from(new Set(ranks.map(Number))).filter(r => r >= 3 && r <= 15);
    if (uniqueRanks.length === 0 || uniqueRanks.length > act.count) {
      return { ok: false, error: `${act.count}種類選んでください` };
    }

    const rankSet = new Set(uniqueRanks);
    let totalBombed = 0;
    const newlyEmptied = [];

    state.players.forEach((p, idx) => {
      if (p.finished || p.eliminated) return;
      const hit = p.hand.filter(c => !c.isJoker && rankSet.has(c.rank));
      if (hit.length > 0) {
        totalBombed += hit.length;
        recordSeen(state, hit);
        p.hand = p.hand.filter(c => c.isJoker || !rankSet.has(c.rank));
        if (p.hand.length === 0) newlyEmptied.push(idx);
      }
    });

    const rankNames = uniqueRanks.map(r => RANK_LABELS[r]).join('・');
    state.players[playerIndex].lastSpeech = `💣 ${rankNames}を爆破！`;
    state.lastActionKind = 'special';
    pushRecentEvent(state, {
      actorId: state.players[playerIndex].id,
      actorName: state.players[playerIndex].name,
      text: `💣 ${state.players[playerIndex].name}：「${rankNames}」を爆破（${totalBombed}枚消去）`,
      type: 'special',
    });
    pushEvent(state, 'effect_done', {
      kind: 'twelveBomber',
      playerIdx: playerIndex,
      ranks: uniqueRanks,
      totalBombed,
    });

    // ボンバーで手札0になったプレイヤーの上がり処理（ボンバー発動者を優先）
    const orderedEmptied = [
      ...newlyEmptied.filter(i => i === playerIndex),
      ...newlyEmptied.filter(i => i !== playerIndex),
    ];
    for (const idx of orderedEmptied) {
      handlePlayerFinish(state, idx, { isFoul: false });
      if (checkRoundOver(state)) break;
    }

    state.pendingActions.shift();
    if (!checkRoundOver(state)) {
      processNextPendingOrFinishTurn(state);
    }
    state.seq++;
    return { ok: true };
  }

  return {
    clone,
    isReversed,
    rankStrength,
    createDeck,
    sortHand,
    getActivePlayers,
    getNextActiveIndex,
    validatePlay,
    generateLegalPlays,
    getPlayableCardIds,
    checkForbiddenFinish,
    createRoundState,
    submitCardExchange,
    playCards,
    passTurn,
    resolveSevenPass,
    resolveTenDiscard,
    resolveTwelveBomber,
    finalizeClear,
    formatCardsSummary,
    clearEvents,
  };
})();
