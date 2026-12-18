/**
 * 大富豪 10段階CPU AI（Lv.1〜Lv.10）
 * 純粋高速JavaScriptロジック（思考計算 1〜3ms 以内）
 * Lv.10（鬼強）：全札カウンティング・上がりルート逆算探索・徹底妨害・最適カード交換
 */

const DaifugoAI = (() => {
  const E = DaifugoEngine;

  /**
   * 相手の手札に残っている未知カードをカウンティング
   */
  function buildCardCounter(state, playerIndex) {
    const rules = state.rules;
    const myHand = state.players[playerIndex].hand;
    const knownIds = new Set();
    for (const c of state.seenCards) knownIds.add(c.id);
    for (const c of myHand) knownIds.add(c.id);

    const unseen = [];
    const unseenByRank = new Map();
    for (let r = 3; r <= 16; r++) unseenByRank.set(r, []);

    const fullDeck = E.createDeck(rules.jokerCount);
    for (const c of fullDeck) {
      if (!knownIds.has(c.id)) {
        unseen.push(c);
        unseenByRank.get(c.rank).push(c);
      }
    }

    const unseenJokers = unseenByRank.get(16).length;
    const unseenSpade3 = unseen.some(c => !c.isJoker && c.suit === 'S' && c.rank === 3);
    const unseenFours = unseenByRank.get(4).length;

    // 相手ごとの最小残り枚数・次の相手の残り枚数
    const activeOpps = state.players
      .map((p, idx) => ({ p, idx }))
      .filter(({ p, idx }) => idx !== playerIndex && !p.finished && !p.eliminated);
    const minOppCards = activeOpps.length > 0
      ? Math.min(...activeOpps.map(o => o.p.hand.length))
      : 99;
    const nextIdx = E.getNextActiveIndex(state, playerIndex, 1);
    const nextOppCards = nextIdx !== playerIndex ? state.players[nextIdx].hand.length : 99;

    return {
      unseen,
      unseenByRank,
      unseenJokers,
      unseenSpade3,
      unseenFours,
      activeOpps,
      minOppCards,
      nextIdx,
      nextOppCards,
    };
  }

  /**
   * このプレイが「確定流し（誰も返せず再び自分が親になれる手）」かどうか判定
   */
  function isGuaranteedControl(state, play, counter, playerIndex) {
    const rules = state.rules;
    const willRev =
      (rules.revolution && play.type === 'set' && play.count >= 4) ||
      (rules.stairs && rules.stairsRevolution && play.type === 'stairs' && play.count >= 4);
    const revAfter = (Boolean(state.revolution) !== Boolean(willRev)) !==
      (Boolean(state.elevenBack) !== Boolean(rules.elevenBack && play.cards.some(c => !c.isJoker && c.rank === 11)));

    // スペ3返しは確定流し
    if (play.isSpade3Counter) return true;

    // 8切り（4止めOFF、または相手の残4+JKが不足）
    if (rules.eightGiri && play.cards.some(c => !c.isJoker && c.rank === 8)) {
      if (!rules.fourDome) return true;
      if (counter.unseenFours === 0 || counter.unseenFours + counter.unseenJokers < play.count) {
        return true;
      }
      return false;
    }

    // 5スキップでアクティブな他全員を飛ばせる場合
    if (rules.fiveSkip) {
      const fives = play.cards.filter(c => !c.isJoker && c.rank === 5).length;
      if (fives > 0 && fives >= counter.activeOpps.length) return true;
    }

    // ジョーカー単騎：♠3返しOFFまたは♠3が既に場/自手札にあるなら確定流し
    if (play.isJokerOnly && play.count === 1) {
      return !rules.spade3 || !counter.unseenSpade3;
    }
    // ジョーカー2枚出しは常に確定流し
    if (play.isJokerOnly && play.count >= 2) return true;

    // 相手全員の最大手札枚数より多い枚数なら誰も返せない
    const maxOppHand = counter.activeOpps.length > 0
      ? Math.max(...counter.activeOpps.map(o => o.p.hand.length))
      : 0;
    if (play.count > maxOppHand) return true;

    // 単騎・セットの強さ上限チェック
    if (play.type === 'single' || play.type === 'set') {
      if (counter.unseenJokers >= play.count) return false;
      const myStr = E.rankStrength(play.rank, revAfter);
      // 相手側にこれより強いランクを play.count 枚揃えられる可能性があるか
      for (let r = 3; r <= 15; r++) {
        if (E.rankStrength(r, revAfter) > myStr) {
          const avail = counter.unseenByRank.get(r).length;
          if (avail > 0 && avail + counter.unseenJokers >= play.count) {
            return false;
          }
        }
      }
      // 単騎の場合はジョーカー1枚でも返される
      if (play.count === 1 && counter.unseenJokers >= 1) return false;
      return true;
    }

    // 階段：上位の同長階段が未知札で作れるかチェック
    if (play.type === 'stairs') {
      const len = play.count;
      for (const suit of SUITS) {
        if (state.lockedSuits && !state.lockedSuits.includes(suit)) continue;
        for (let low = 3; low <= 15 - len + 1; low++) {
          const high = low + len - 1;
          const beats = revAfter ? (high < play.highRank) : (low > play.lowRank);
          if (!beats) continue;
          let have = 0;
          for (let r = low; r <= high; r++) {
            if (counter.unseenByRank.get(r).some(c => c.suit === suit)) have++;
          }
          if (have > 0 && have + counter.unseenJokers >= len) return false;
        }
      }
      return true;
    }

    return false;
  }

  /**
   * プレイが禁止あがりになるか判定
   */
  function wouldBeFoulFinish(state, play, handLength) {
    if (play.cards.length < handLength) return false;
    const rules = state.rules;
    const willRev =
      (rules.revolution && play.type === 'set' && play.count >= 4) ||
      (rules.stairs && rules.stairsRevolution && play.type === 'stairs' && play.count >= 4);
    return E.checkForbiddenFinish(state, play, willRev).foul;
  }

  /**
   * 手札の「革命が有利か」スコア（正なら革命したい、負なら通常維持したい）
   */
  function evaluateRevolutionBenefit(hand, currentlyReversed) {
    let lowCount = 0;  // 3..6
    let highCount = 0; // K, A, 2
    for (const c of hand) {
      if (c.isJoker) continue;
      if (c.rank <= 6) lowCount++;
      if (c.rank >= 13) highCount++;
    }
    const delta = lowCount - highCount;
    return currentlyReversed ? -delta : delta;
  }

  /**
   * 手札の構造（ペア・トリプル・階段・革命パーツ）を解析し、各カードの温存価値を算出
   */
  function computeCardSynergyScores(hand, rules, reversed) {
    const scores = new Map();
    const byRank = new Map();
    const bySuit = { S: [], H: [], D: [], C: [] };

    for (const c of hand) {
      if (!c.isJoker) {
        if (!byRank.has(c.rank)) byRank.set(c.rank, []);
        byRank.get(c.rank).push(c);
        bySuit[c.suit].push(c);
      }
    }

    // 階段メンバー検出
    const inStairs = new Set();
    if (rules.stairs) {
      for (const suit of SUITS) {
        const sc = bySuit[suit].sort((a, b) => a.rank - b.rank);
        let run = [];
        for (let i = 0; i < sc.length; i++) {
          if (run.length === 0 || sc[i].rank === run[run.length - 1].rank + 1) {
            run.push(sc[i]);
          } else {
            if (run.length >= 3) run.forEach(c => inStairs.add(c.id));
            run = [sc[i]];
          }
        }
        if (run.length >= 3) run.forEach(c => inStairs.add(c.id));
      }
    }

    for (const c of hand) {
      let val = 0;
      if (c.isJoker) {
        val = 120;
      } else {
        const str = E.rankStrength(c.rank, reversed);
        val = str * 4;

        // 複数枚セットのパーツ価値（壊さない）
        const grpSize = (byRank.get(c.rank) || []).length;
        if (grpSize === 2) val += 14;
        if (grpSize === 3) val += 26;
        if (grpSize >= 4 && rules.revolution) val += 45;

        // 階段パーツ価値
        if (inStairs.has(c.id)) val += 24;

        // 特殊札の戦術価値
        if (rules.eightGiri && c.rank === 8) val += 36;
        if (rules.spade3 && rules.jokerCount > 0 && c.suit === 'S' && c.rank === 3) val += 32;
        if (rules.elevenBack && c.rank === 11) val += 12;
        if (rules.sevenPass && c.rank === 7) val += 15;
        if (rules.tenDiscard && c.rank === 10) val += 18;
        if (rules.twelveBomber && c.rank === 12) val += 16;
        if (rules.fiveSkip && c.rank === 5) val += 10;
      }
      scores.set(c.id, val);
    }

    return scores;
  }

  /**
   * Lv.10 終盤の必勝上がりルート逆算探索
   * 「確定流し → 7渡し/10捨て不要札処理 → 安全な上がり札」の必勝手順を探索
   */
  function findWinningPlay(state, playerIndex, legalPlays, counter) {
    const hand = state.players[playerIndex].hand;
    const rules = state.rules;

    // 1. 今この1手で合法上がりできるなら即決！
    for (const pl of legalPlays) {
      if (pl.cards.length === hand.length && !wouldBeFoulFinish(state, pl, hand.length)) {
        return pl;
      }
    }

    // 2. 7渡し・10捨てで残りの手札を全部処分して今ターンで上がれるケース！
    for (const pl of legalPlays) {
      const remCount = hand.length - pl.cards.length;
      if (remCount <= 0) continue;
      const realCards = pl.cards.filter(c => !c.isJoker);
      const disp =
        (rules.sevenPass ? realCards.filter(c => c.rank === 7).length : 0) +
        (rules.tenDiscard ? realCards.filter(c => c.rank === 10).length : 0);
      if (disp >= remCount) {
        return pl;
      }
    }

    // 3. 手札が8枚以下の場合、確定流し連鎖による必勝手順を深さ制限DFSで探索
    if (hand.length > 8) return null;

    let nodes = 0;
    const MAX_NODES = 120;

    function canForceWinFromLead(remHand, revNow) {
      if (remHand.length === 0) return true;
      if (++nodes > MAX_NODES) return false;

      // 仮想の親状態を作成
      const virtualState = {
        rules,
        revolution: revNow,
        elevenBack: false,
        lockedSuits: null,
        gekishibaActive: false,
        tableTop: null,
        phase: 'playing',
        currentTurn: 0,
        players: [{ hand: remHand, finished: false, eliminated: false }],
      };
      const plays = E.generateLegalPlays(virtualState, 0);

      // 残り手札を1手で安全に上がれるか？
      for (const pl of plays) {
        if (pl.cards.length === remHand.length) {
          const willRev =
            (rules.revolution && pl.type === 'set' && pl.count >= 4) ||
            (rules.stairs && rules.stairsRevolution && pl.type === 'stairs' && pl.count >= 4);
          if (!E.checkForbiddenFinish(virtualState, pl, willRev).foul) {
            return true;
          }
        }
      }

      // 7渡し・10捨てで即上がりできるか？
      for (const pl of plays) {
        const left = remHand.length - pl.cards.length;
        if (left <= 0) continue;
        const real = pl.cards.filter(c => !c.isJoker);
        const disp =
          (rules.sevenPass ? real.filter(c => c.rank === 7).length : 0) +
          (rules.tenDiscard ? real.filter(c => c.rank === 10).length : 0);
        if (disp >= left) return true;
      }

      // 確定流しできる手だけを試して次の親へ繋ぐ
      const controlPlays = plays.filter(pl =>
        pl.cards.length < remHand.length && isGuaranteedControl(virtualState, pl, counter, 0)
      );
      // 枚数が多い確定流しを優先
      controlPlays.sort((a, b) => b.cards.length - a.cards.length);

      for (const pl of controlPlays.slice(0, 6)) {
        const used = new Set(pl.cards.map(c => c.id));
        let nextHand = remHand.filter(c => !used.has(c.id));

        // 7渡し・10捨てがあれば最弱の不要札を自動消化した体でシミュレート
        const real = pl.cards.filter(c => !c.isJoker);
        const disp =
          (rules.sevenPass ? real.filter(c => c.rank === 7).length : 0) +
          (rules.tenDiscard ? real.filter(c => c.rank === 10).length : 0);
        if (disp > 0 && nextHand.length > 0) {
          const sortedWeak = E.sortHand(nextHand, revNow);
          nextHand = sortedWeak.slice(Math.min(disp, sortedWeak.length));
        }

        const willRev =
          (rules.revolution && pl.type === 'set' && pl.count >= 4) ||
          (rules.stairs && rules.stairsRevolution && pl.type === 'stairs' && pl.count >= 4);
        const nextRev = willRev ? !revNow : revNow;

        if (canForceWinFromLead(nextHand, nextRev)) {
          return true;
        }
      }
      return false;
    }

    // 現在の合法手から「確定流し → 必勝」を探索
    const controls = legalPlays.filter(pl => isGuaranteedControl(state, pl, counter, playerIndex));
    controls.sort((a, b) => b.cards.length - a.cards.length);

    for (const pl of controls) {
      const used = new Set(pl.cards.map(c => c.id));
      let nextHand = hand.filter(c => !used.has(c.id));
      const real = pl.cards.filter(c => !c.isJoker);
      const disp =
        (rules.sevenPass ? real.filter(c => c.rank === 7).length : 0) +
        (rules.tenDiscard ? real.filter(c => c.rank === 10).length : 0);
      const willRev =
        (rules.revolution && pl.type === 'set' && pl.count >= 4) ||
        (rules.stairs && rules.stairsRevolution && pl.type === 'stairs' && pl.count >= 4);
      const nextRev = willRev ? !state.revolution : state.revolution;
      if (disp > 0 && nextHand.length > 0) {
        nextHand = E.sortHand(nextHand, nextRev).slice(Math.min(disp, nextHand.length));
      }
      if (canForceWinFromLead(nextHand, nextRev)) {
        return pl;
      }
    }

    return null;
  }

  /**
   * 各合法手をスコアリングして最良手を選択（Lv.1〜Lv.10）
   */
  function decidePlay(state, playerIndex) {
    const player = state.players[playerIndex];
    const level = Math.max(1, Math.min(10, Number(player.cpuLevel) || 5));
    const rules = state.rules;
    const hand = player.hand;
    const rev = E.isReversed(state);
    const isLeading = !state.tableTop;

    const legalPlays = E.generateLegalPlays(state, playerIndex);

    // 4止めフェーズの判断
    if (state.phase === 'fourDome') {
      if (legalPlays.length === 0) return { action: 'pass' };
      const originCards = state.players[state.fourDomeOrigin]?.hand.length ?? 9;
      // Lv.1-3は半々、Lv.4+は相手の手札が少ないか自分の残り札が多いなら4止め発動
      if (level <= 3) {
        return Math.random() < 0.5
          ? { action: 'play', cardIds: legalPlays[0].cards.map(c => c.id) }
          : { action: 'pass' };
      }
      // ジョーカー消費を伴う4止めは相手が残り3枚以下の時のみ
      const nonJk = legalPlays.find(pl => !pl.cards.some(c => c.isJoker));
      if (nonJk) return { action: 'play', cardIds: nonJk.cards.map(c => c.id) };
      if (originCards <= 3 && level >= 7) {
        return { action: 'play', cardIds: legalPlays[0].cards.map(c => c.id) };
      }
      return { action: 'pass' };
    }

    if (legalPlays.length === 0) {
      return { action: 'pass' };
    }

    // --- Lv.1〜Lv.3（初級） ---
    if (level <= 3) {
      // Lv.1：たまに出せるのにパス（15%）、完全ランダム寄り
      if (level === 1) {
        if (!isLeading && Math.random() < 0.15) return { action: 'pass' };
        const pick = legalPlays[Math.floor(Math.random() * legalPlays.length)];
        return { action: 'play', cardIds: pick.cards.map(c => c.id) };
      }
      // Lv.2〜3：やや弱めを優先、少しだけノイズ
      const scored = legalPlays.map(pl => {
        const str = pl.type === 'stairs'
          ? E.rankStrength(rev ? pl.highRank : pl.lowRank, rev)
          : E.rankStrength(pl.rank, rev);
        let s = -str * 2 + (level === 3 ? pl.cards.length * 4 : 0);
        if (pl.cards.some(c => c.isJoker)) s -= level === 3 ? 25 : 8;
        s += (Math.random() - 0.5) * (level === 2 ? 22 : 12);
        return { pl, s };
      });
      scored.sort((a, b) => b.s - a.s);
      return { action: 'play', cardIds: scored[0].pl.cards.map(c => c.id) };
    }

    // --- Lv.4〜Lv.10（中級〜鬼強） ---
    const counter = buildCardCounter(state, playerIndex);
    const synergy = computeCardSynergyScores(hand, rules, rev);

    // 禁止あがりフィルタ（Lv.5以上は回避可能な反則を絶対に避ける）
    const safePlays = legalPlays.filter(pl => !wouldBeFoulFinish(state, pl, hand.length));
    let pool = safePlays;

    if (pool.length === 0) {
      // 出せる手がすべて反則あがりになる場合：親でなければパスして回避！
      if (!isLeading && level >= 5) {
        return { action: 'pass' };
      }
      pool = legalPlays;
    }

    // Lv.10 必勝上がりルート逆算探索（Lv.9でも手札4枚以下で簡易適用）
    if (level === 10 || (level === 9 && hand.length <= 4)) {
      const winPlay = findWinningPlay(state, playerIndex, pool, counter);
      if (winPlay) {
        return { action: 'play', cardIds: winPlay.cards.map(c => c.id) };
      }
    }

    // 1手で合法上がりできる手があれば即採用（Lv.4+）
    const instantWin = pool.find(pl => pl.cards.length === hand.length);
    if (instantWin) {
      return { action: 'play', cardIds: instantWin.cards.map(c => c.id) };
    }

    const oppDanger = counter.minOppCards <= 2;
    const oppCritical = counter.minOppCards === 1;
    const earlyGame = hand.length >= 9;

    // 戦略スコアリング
    let bestScore = -Infinity;
    let bestPlay = null;

    for (const pl of pool) {
      let score = 0;
      const cards = pl.cards;
      const usesJoker = cards.some(c => c.isJoker);
      const baseRank = pl.type === 'stairs' ? (rev ? pl.highRank : pl.lowRank) : pl.rank;
      const str = E.rankStrength(baseRank, rev);
      const remAfter = hand.length - cards.length;
      const isControl = level >= 7 ? isGuaranteedControl(state, pl, counter, playerIndex) : false;

      // 1. 基本：弱い札から消化、複数枚出しを優遇
      score += cards.length * (isLeading ? 16 : 10);
      score -= str * (oppDanger ? 1.0 : 2.6);

      // 2. 強い札・ジョーカー温存（序盤〜中盤）
      if (usesJoker) {
        if (pl.isJokerOnly && earlyGame && !oppDanger) score -= (level >= 7 ? 55 : 30);
        else if (!pl.isJokerOnly && !oppDanger && remAfter > 3) score -= (level >= 7 ? 42 : 22);
        // ♠3が相手に残っているのに単騎ジョーカーを雑に出さない（Lv.8+）
        if (level >= 8 && pl.isJokerOnly && pl.count === 1 && rules.spade3 && counter.unseenSpade3 && remAfter > 1) {
          score -= 48;
        }
      }

      // 最強数札（2 / 革命時3）温存
      const topNumRank = rev ? 3 : 15;
      if (!pl.isJokerOnly && cards.some(c => !c.isJoker && c.rank === topNumRank) && earlyGame && !oppDanger) {
        score -= (level >= 7 ? 32 : 16);
      }

      // 3. ペア・階段・革命パーツの分解ペナルティ（Lv.6+）
      if (level >= 6 && pl.type === 'single' && !cards[0].isJoker) {
        const syn = synergy.get(cards[0].id) || 0;
        const baseOnly = str * 4;
        const extraSyn = syn - baseOnly;
        if (extraSyn > 0) {
          score -= extraSyn * (level >= 9 ? 1.1 : 0.7);
        }
      }

      // 4. 特殊カード戦術
      // スペ3返し：絶好のチャンスなので高評価
      if (pl.isSpade3Counter) {
        score += 75;
      }

      // 8切り
      if (rules.eightGiri && cards.some(c => !c.isJoker && c.rank === 8)) {
        if (isLeading && earlyGame && !oppDanger) {
          // 親からわざわざ8切りを消費しない（Lv.7+）
          score -= (level >= 7 ? 26 : 8);
        } else if (!isLeading) {
          score += oppDanger ? 42 : 22;
        } else if (remAfter <= 3) {
          score += 30;
        }
      }

      // 革命・階段革命
      const triggersRev =
        (rules.revolution && pl.type === 'set' && pl.count >= 4) ||
        (rules.stairs && rules.stairsRevolution && pl.type === 'stairs' && pl.count >= 4);
      if (triggersRev) {
        const remHand = hand.filter(c => !cards.some(u => u.id === c.id));
        const revBenefit = evaluateRevolutionBenefit(remHand, state.revolution);
        if (level >= 7) {
          score += revBenefit * 16 + (revBenefit >= 0 ? 20 : -30);
        } else {
          score += 22;
        }
      }

      // 11バック
      if (rules.elevenBack && cards.some(c => !c.isJoker && c.rank === 11)) {
        const remHand = hand.filter(c => !cards.some(u => u.id === c.id));
        const revBenefit = evaluateRevolutionBenefit(remHand, rev);
        if (level >= 7) {
          score += revBenefit * 8 + (oppDanger ? 14 : 4);
        } else {
          score += 8;
        }
      }

      // 7渡し・10捨て（手札を減らせる強力札）
      if (rules.sevenPass && cards.some(c => !c.isJoker && c.rank === 7)) {
        const c7 = cards.filter(c => !c.isJoker && c.rank === 7).length;
        score += c7 * (level >= 7 ? 18 : 10);
      }
      if (rules.tenDiscard && cards.some(c => !c.isJoker && c.rank === 10)) {
        const c10 = cards.filter(c => !c.isJoker && c.rank === 10).length;
        score += c10 * (level >= 7 ? 24 : 14);
      }

      // 5スキップ：次の人が残り1〜2枚なら超優先で飛ばす！
      if (rules.fiveSkip && cards.some(c => !c.isJoker && c.rank === 5)) {
        if (counter.nextOppCards <= 2 && level >= 7) {
          score += 48;
        } else {
          score += 10;
        }
      }

      // 12ボンバー：相手が少ない時や不要札を消せる時に強い
      if (rules.twelveBomber && cards.some(c => !c.isJoker && c.rank === 12)) {
        score += oppDanger ? 34 : 15;
      }

      // しばり・激しば発動ボーナス（Lv.6+）
      if (level >= 6 && state.tableTop && !pl.isJokerOnly && !state.tableTop.isJokerOnly && !state.lockedSuits) {
        const sameSuit = pl.suits.join(',') === state.tableTop.suits.join(',');
        if (sameSuit && (rules.shibari || rules.gekishiba)) {
          // 自分がそのスートの強い札をまだ持っているなら縛り狙い
          const mySuitStrong = hand.filter(c =>
            !c.isJoker &&
            !cards.some(u => u.id === c.id) &&
            pl.suits.includes(c.suit) &&
            E.rankStrength(c.rank, rev) > str
          ).length;
          if (mySuitStrong > 0 || oppDanger) {
            score += (level >= 8 ? 22 : 12);
          }
        }
      }

      // 5. 終盤の禁止あがり罠回避（最後の1枚が反則札だけにならないよう事前調整・Lv.8+）
      if (level >= 8 && remAfter === 1) {
        const lastCard = hand.find(c => !cards.some(u => u.id === c.id));
        if (lastCard) {
          const lastDummyPlay = { type: 'single', count: 1, rank: lastCard.rank, suits: [lastCard.suit], isJokerOnly: lastCard.isJoker, cards: [lastCard] };
          const willFoulLast = E.checkForbiddenFinish(state, lastDummyPlay, triggersRev).foul;
          if (willFoulLast) {
            score -= 65; // ラスト1枚が禁止札にならないよう強く回避！
          }
        }
      }

      // 6. 相手が残り1〜2枚（妨害モード・Lv.7〜10）
      if (oppDanger && level >= 7) {
        if (isControl) score += oppCritical ? 55 : 32;
        score += str * (oppCritical ? 2.8 : 1.4); // 強い札で蓋をする
        if (isLeading && pl.cards.length >= 2 && counter.minOppCards === 1) {
          // 残り1枚の相手に単騎で上がらせないためペア/階段を優先！
          score += 50;
        }
      }

      // 7. 確定流しで場を取る価値（中終盤）
      if (isControl && !isLeading && remAfter <= 5 && level >= 8) {
        score += 20;
      }

      // レベルに応じた微小ノイズ（Lv.10は完全決定的＝ノイズ0）
      if (level < 10) {
        const jitter = (10 - level) * 1.4;
        score += (Math.random() - 0.5) * jitter;
      }

      if (score > bestScore) {
        bestScore = score;
        bestPlay = pl;
      }
    }

    // パス判断（親でなく、かつ強札の無駄遣いになりそうな序盤・相手余裕ありの時）
    if (!isLeading && bestPlay && !oppDanger && level >= 7) {
      const onlyUsesPremium = bestPlay.cards.some(c => c.isJoker) && earlyGame && hand.length >= 8;
      if (onlyUsesPremium && bestScore < -20) {
        return { action: 'pass' };
      }
    }

    return bestPlay
      ? { action: 'play', cardIds: bestPlay.cards.map(c => c.id) }
      : { action: 'pass' };
  }

  /**
   * 7渡し・10捨て・カード交換用の「手放すカード」選択
   */
  function pickCardsToGiveAway(state, playerIndex, count, purpose = 'discard') {
    const player = state.players[playerIndex];
    const level = Math.max(1, Math.min(10, Number(player.cpuLevel) || 5));
    const hand = player.hand;
    const rev = purpose === 'exchange' ? false : E.isReversed(state);

    if (hand.length <= count) return hand.map(c => c.id);

    // Lv.1〜2：単純に一番弱い札から
    if (level <= 2) {
      return E.sortHand(hand, rev).slice(0, count).map(c => c.id);
    }

    const synergy = computeCardSynergyScores(hand, state.rules, rev);
    const ranked = hand.map(c => {
      let keepVal = synergy.get(c.id) || 0;
      // 7渡しで次プレイヤーが残り1枚かつ禁止あがり回避したい時は、弱い単発を渡す（強い札は絶対渡さない）
      if (purpose === 'sevenPass' && level >= 8) {
        if (c.isJoker) keepVal += 200;
        const topR = rev ? 3 : 15;
        if (!c.isJoker && c.rank === topR) keepVal += 100;
      }
      // 10捨て・7渡しで「残り1枚が禁止札」にならないよう、もし残り枚数が少ない場合は禁止札を優先処分！
      if ((purpose === 'discard' || purpose === 'sevenPass') && level >= 7 && hand.length - count <= 2) {
        const dummy = { type: 'single', count: 1, rank: c.rank, suits: [c.suit], isJokerOnly: c.isJoker, cards: [c] };
        if (E.checkForbiddenFinish(state, dummy, false).foul) {
          // 10捨てなら反則札をゴミ箱に捨てるのが超お得！
          if (purpose === 'discard') keepVal -= 90;
        }
      }
      return { c, keepVal };
    });

    // 温存価値が低い（単発の不要札）ものから選ぶ
    ranked.sort((a, b) => a.keepVal - b.keepVal);
    return ranked.slice(0, count).map(x => x.c.id);
  }

  function decideSevenPass(state, playerIndex, count) {
    return pickCardsToGiveAway(state, playerIndex, count, 'sevenPass');
  }

  function decideTenDiscard(state, playerIndex, count) {
    return pickCardsToGiveAway(state, playerIndex, count, 'discard');
  }

  function decideCardExchange(state, playerIndex, count) {
    return pickCardsToGiveAway(state, playerIndex, count, 'exchange');
  }

  /**
   * 12ボンバーの爆破ランク選択（Lv.10は相手妨害＆自分の不要札処理の両立）
   */
  function decideTwelveBomber(state, playerIndex, count) {
    const player = state.players[playerIndex];
    const level = Math.max(1, Math.min(10, Number(player.cpuLevel) || 5));
    const hand = player.hand;
    const rev = E.isReversed(state);
    const counter = buildCardCounter(state, playerIndex);

    const candidates = [];
    for (let r = 3; r <= 15; r++) {
      const myCount = hand.filter(c => !c.isJoker && c.rank === r).length;
      const oppUnseen = counter.unseenByRank.get(r).length;
      let score = 0;

      if (level <= 3) {
        score = Math.random() * 10;
      } else {
        const str = E.rankStrength(r, rev);
        // 相手が残り1〜2枚のときは最強札（2/A/Q/8/革命時3）を狙い撃ち！
        if (counter.minOppCards <= 2 && level >= 7) {
          score += oppUnseen * str * 2.5;
          if (r === (rev ? 3 : 15) && oppUnseen > 0) score += 45;
          if (state.rules.eightGiri && r === 8 && oppUnseen > 0) score += 30;
          if (state.rules.twelveBomber && r === 12 && oppUnseen > 0) score += 25;
          // 自分の強い札は巻き込まない
          if (myCount > 0 && str >= 12) score -= 60;
        } else {
          // 通常時：自分の弱い不要札を消しつつ、相手が持つ強札も削る
          if (myCount > 0 && str <= 7) score += myCount * 28;
          if (myCount === 0 && oppUnseen > 0) score += oppUnseen * str * 1.4;
          if (myCount > 0 && str >= 12) score -= myCount * 45;
          if (state.rules.eightGiri && r === 8 && myCount > 0) score -= 50;
          if (state.rules.spade3 && r === 3 && hand.some(c => c.suit === 'S' && c.rank === 3)) score -= 45;
        }
        // 自分がそのランクだけで上がれるなら即爆破で上がり！
        if (myCount > 0 && myCount === hand.length) {
          score += 500;
        }
      }
      candidates.push({ r, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, count).map(x => x.r);
  }

  return {
    decidePlay,
    decideSevenPass,
    decideTenDiscard,
    decideTwelveBomber,
    decideCardExchange,
    buildCardCounter,
    isGuaranteedControl,
  };
})();
