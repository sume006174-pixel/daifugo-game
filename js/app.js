/**
 * 大富豪 PWA メインアプリコントローラ
 * 1人CPU対戦（Lv.1〜10）・2〜4人オンライン対戦・UI演出・履歴管理
 */

(() => {
  const E = DaifugoEngine;
  const AI = DaifugoAI;

  // ============================================================
  // アプリ状態
  // ============================================================
  let currentRules = loadSavedRules();
  let cpuConfig = loadSavedCpuConfig();
  let playerName = loadPlayerName();
  let speedKey = loadSavedSpeed();

  let gameMode = 'cpu'; // 'cpu' | 'online'
  let gameState = null; // ローカルまたはオンラインホストの権威状態、ゲストはサニタイズ済み状態
  let myPlayerId = 'human_me';
  let prevRanksMap = null;
  let roundCounter = 1;
  let roundRecordedKey = '';

  let selectedCardIds = new Set();
  let bomberSelectedRanks = new Set();

  let cpuTimer = null;
  let cutinTimer = null;
  let toastTimer = null;
  let lastRenderedEventSeq = 0;
  let lastAnimatedPlaySeq = -1;
  let lastSeenRecentEventSeq = 0;
  let mergedRecentEvents = [];

  // オンライン用
  let lobbyOptions = { fillWithCpu: true, cpuLevel: 5 };
  let hostProcessedMoveIds = new Set();
  let hostSyncing = false;
  let hostPendingSyncIds = [];
  let hostSyncNeeded = false;
  let ruleConfigContext = 'title'; // 'title' | 'lobby'

  // ============================================================
  // 永続化ヘルパ
  // ============================================================
  function loadSavedRules() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.RULES);
      if (raw) return { ...DEFAULT_RULES, ...JSON.parse(raw) };
    } catch (_) {}
    return { ...DEFAULT_RULES };
  }

  function saveRules(rules) {
    currentRules = { ...DEFAULT_RULES, ...rules };
    try {
      localStorage.setItem(STORAGE_KEYS.RULES, JSON.stringify(currentRules));
    } catch (_) {}
  }

  function loadSavedCpuConfig() {
    const def = { individual: false, bulkLevel: 5, levels: [5, 5, 5] };
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CPU_CONFIG);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          individual: Boolean(parsed.individual),
          bulkLevel: clampLv(parsed.bulkLevel ?? 5),
          levels: [0, 1, 2].map(i => clampLv(parsed.levels?.[i] ?? parsed.bulkLevel ?? 5)),
        };
      }
    } catch (_) {}
    return def;
  }

  function saveCpuConfig() {
    try {
      localStorage.setItem(STORAGE_KEYS.CPU_CONFIG, JSON.stringify(cpuConfig));
    } catch (_) {}
  }

  function loadPlayerName() {
    try {
      return localStorage.getItem(STORAGE_KEYS.PLAYER_NAME) || 'あなた';
    } catch (_) {
      return 'あなた';
    }
  }

  function savePlayerName(name) {
    playerName = (name || '').trim() || 'あなた';
    try {
      localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, playerName);
    } catch (_) {}
  }

  function loadSavedSpeed() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}');
      if (s.speed === 'turbo') return 'fast';
      if (s.speed && SPEED_PRESETS[s.speed]) return s.speed;
    } catch (_) {}
    return 'normal';
  }

  function saveSpeed(key) {
    speedKey = SPEED_PRESETS[key] ? key : 'normal';
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}');
      s.speed = speedKey;
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(s));
    } catch (_) {}
  }

  function clampLv(v) {
    return Math.max(1, Math.min(10, Number(v) || 5));
  }

  // ============================================================
  // DOM 参照
  // ============================================================
  const $ = (id) => document.getElementById(id);

  function showScreen(screenId) {
    ['title-screen', 'lobby-screen', 'game-screen'].forEach(id => {
      $(id).classList.toggle('active', id === screenId);
    });
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  function showToast(msg, ms = 2200) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  // ============================================================
  // テーマ（階級＆革命中）動的切替
  // ============================================================
  function applyAtmosphereTheme() {
    const body = document.body;
    body.classList.remove(
      'theme-daifugo', 'theme-fugo', 'theme-heimin',
      'theme-hinmin', 'theme-daihinmin', 'theme-revolution'
    );

    if (!gameState) {
      body.classList.add('theme-heimin');
      return;
    }

    const me = getMyPlayer();
    const rankId = (me && (me.rank || me.prevRank)) || 'heimin';
    const rInfo = getRankInfo(rankId);
    body.classList.add(rInfo.theme || 'theme-heimin');

    if (gameState.revolution) {
      body.classList.add('theme-revolution');
    }
  }

  function getMyIndex() {
    if (!gameState) return 0;
    const idx = gameState.players.findIndex(p => p.id === myPlayerId);
    return idx >= 0 ? idx : 0;
  }

  function getMyPlayer() {
    if (!gameState) return null;
    return gameState.players[getMyIndex()] || null;
  }

  // ============================================================
  // タイトル画面初期化
  // ============================================================
  function renderTitleSetup() {
    $('player-name-input').value = playerName === 'あなた' ? '' : playerName;
    renderCpuControls();
    renderRuleChips($('title-rule-chips'), currentRules);
    updateSoundButton();
    updateSpeedButton();
  }

  function renderCpuControls() {
    const indBtn = $('btn-toggle-cpu-individual');
    indBtn.classList.toggle('active', cpuConfig.individual);
    indBtn.textContent = cpuConfig.individual ? '一括設定に戻す' : '個別設定';

    $('cpu-bulk-box').classList.toggle('hidden', cpuConfig.individual);
    $('cpu-individual-box').classList.toggle('hidden', !cpuConfig.individual);

    const lv = cpuConfig.bulkLevel;
    const info = CPU_LEVEL_INFO[lv];
    $('cpu-bulk-slider').value = lv;
    $('cpu-bulk-badge').textContent = `Lv.${lv} ${info.tier}`;
    $('cpu-bulk-badge').style.borderColor = info.color;
    $('cpu-bulk-desc').textContent = info.desc;

    if (cpuConfig.individual) {
      const box = $('cpu-individual-box');
      box.innerHTML = '';
      CPU_CHARACTERS.forEach((ch, idx) => {
        const clv = cpuConfig.levels[idx];
        const cinfo = CPU_LEVEL_INFO[clv];
        const row = document.createElement('div');
        row.className = 'cpu-ind-row';
        row.innerHTML = `
          <span class="cpu-ind-name">${ch.name}</span>
          <input type="range" min="1" max="10" value="${clv}" data-seat="${idx}" />
          <span class="lv-pill" id="cpu-ind-badge-${idx}">Lv.${clv} ${cinfo.tier}</span>
        `;
        const slider = row.querySelector('input');
        slider.addEventListener('input', () => {
          const val = clampLv(slider.value);
          cpuConfig.levels[idx] = val;
          const ci = CPU_LEVEL_INFO[val];
          const b = $(`cpu-ind-badge-${idx}`);
          if (b) b.textContent = `Lv.${val} ${ci.tier}`;
          saveCpuConfig();
        });
        box.appendChild(row);
      });
    }
  }

  function renderRuleChips(container, rules) {
    const chips = getActiveRuleChips(rules);
    container.innerHTML = chips.map(c => `<span class="rule-chip">${escapeHtml(c)}</span>`).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[m]));
  }

  // ============================================================
  // ルール設定・ルール確認モーダル
  // ============================================================
  let draftRules = null;

  function openRuleConfigModal(context = 'title') {
    ruleConfigContext = context;
    draftRules = { ...currentRules };
    renderRuleConfigList();
    openModal('modal-rule-config');
  }

  function renderRuleConfigList() {
    const container = $('rule-config-list');
    container.innerHTML = '';

    for (const group of RULE_CATALOG) {
      const catEl = document.createElement('div');
      catEl.className = 'rule-cat-title';
      catEl.textContent = group.category;
      container.appendChild(catEl);

      for (const item of group.items) {
        const row = document.createElement('div');
        row.className = 'rule-row';

        const info = document.createElement('div');
        info.className = 'rule-row-info';
        info.innerHTML = `
          <div class="rule-row-name">${item.label}</div>
          <div class="rule-row-desc">${item.desc}</div>
        `;
        row.appendChild(info);

        if (item.type === 'toggle') {
          const lbl = document.createElement('label');
          lbl.className = 'switch';
          const chk = document.createElement('input');
          chk.type = 'checkbox';
          chk.checked = Boolean(draftRules[item.key]);
          chk.addEventListener('change', () => {
            draftRules[item.key] = chk.checked;
            // 依存関係の親切調整
            if (item.key === 'eightGiri' && !chk.checked) draftRules.fourDome = false;
            if (item.key === 'stairs' && !chk.checked) draftRules.stairsRevolution = false;
            renderRuleConfigList();
          });
          const sl = document.createElement('span');
          sl.className = 'switch-slider';
          lbl.appendChild(chk);
          lbl.appendChild(sl);
          row.appendChild(lbl);
        } else if (item.type === 'select') {
          const sel = document.createElement('select');
          sel.className = 'rule-select';
          for (const opt of item.options) {
            const o = document.createElement('option');
            o.value = String(opt.value);
            o.textContent = opt.label;
            if (String(draftRules[item.key]) === String(opt.value)) o.selected = true;
            sel.appendChild(o);
          }
          sel.addEventListener('change', () => {
            const val = item.key === 'jokerCount' ? Number(sel.value) : sel.value;
            draftRules[item.key] = val;
          });
          row.appendChild(sel);
        }

        container.appendChild(row);
      }
    }
  }

  function openRuleViewModal(rulesObj) {
    const r = rulesObj || (gameState ? gameState.rules : currentRules);
    const container = $('rule-view-list');
    container.innerHTML = '';

    for (const group of RULE_CATALOG) {
      const catEl = document.createElement('div');
      catEl.className = 'rule-cat-title';
      catEl.textContent = group.category;
      container.appendChild(catEl);

      for (const item of group.items) {
        const row = document.createElement('div');
        row.className = 'rule-row';
        let badgeHtml = '';
        if (item.type === 'toggle') {
          const on = Boolean(r[item.key]);
          badgeHtml = `<span class="rule-state-pill ${on ? 'on' : 'off'}">${on ? 'ON' : 'OFF'}</span>`;
        } else {
          const found = item.options.find(o => String(o.value) === String(r[item.key]));
          badgeHtml = `<span class="rule-state-pill on">${found ? found.label : r[item.key]}</span>`;
        }
        row.innerHTML = `
          <div class="rule-row-info">
            <div class="rule-row-name">${item.label}</div>
            <div class="rule-row-desc">${item.desc}</div>
          </div>
          ${badgeHtml}
        `;
        container.appendChild(row);
      }
    }
    openModal('modal-rule-view');
  }

  // ============================================================
  // 1人CPU対戦の開始・進行
  // ============================================================
  function startSoloCpuGame({ resetRanks = false } = {}) {
    SoundFX.unlock();
    savePlayerName($('player-name-input').value);
    stopCpuTimer();
    OnlineManager.stopPolling();

    gameMode = 'cpu';
    myPlayerId = 'human_me';
    if (resetRanks || !prevRanksMap) {
      prevRanksMap = null;
      roundCounter = 1;
    }

    const levels = cpuConfig.individual
      ? cpuConfig.levels
      : [cpuConfig.bulkLevel, cpuConfig.bulkLevel, cpuConfig.bulkLevel];

    const playersConfig = [
      { id: myPlayerId, name: playerName, isCpu: false, avatarIndex: 0 },
      { id: 'cpu_0', name: CPU_CHARACTERS[0].name, isCpu: true, cpuLevel: levels[0], charId: CPU_CHARACTERS[0].id },
      { id: 'cpu_1', name: CPU_CHARACTERS[1].name, isCpu: true, cpuLevel: levels[1], charId: CPU_CHARACTERS[1].id },
      { id: 'cpu_2', name: CPU_CHARACTERS[2].name, isCpu: true, cpuLevel: levels[2], charId: CPU_CHARACTERS[2].id },
    ];

    gameState = E.createRoundState({
      playersConfig,
      rules: currentRules,
      roundNumber: roundCounter,
      prevRanks: prevRanksMap,
      mode: 'cpu',
    });

    selectedCardIds.clear();
    bomberSelectedRanks.clear();
    lastRenderedEventSeq = 0;
    lastAnimatedPlaySeq = -1;
    lastSeenRecentEventSeq = 0;
    mergedRecentEvents = [];
    roundRecordedKey = '';

    // CPUのカード交換を自動実行
    autoResolveCpuExchanges(gameState);

    showScreen('game-screen');
    closeModal('modal-result');
    closeModal('modal-pause');
    renderGame();
    processGameEvents();
    scheduleNextStep();
  }

  function autoResolveCpuExchanges(state) {
    if (state.phase !== 'exchange') return;
    for (const ex of state.pendingExchanges) {
      if (ex.done) continue;
      const highP = state.players[ex.highIdx];
      if (highP && highP.isCpu) {
        const giveIds = AI.decideCardExchange(state, ex.highIdx, ex.count);
        E.submitCardExchange(state, ex.highIdx, giveIds);
      }
    }
  }

  function stopCpuTimer() {
    if (cpuTimer) {
      clearTimeout(cpuTimer);
      cpuTimer = null;
    }
  }

  function getSpeedMs(kind = 'play') {
    const preset = SPEED_PRESETS[speedKey] || SPEED_PRESETS.normal;
    if (kind === 'clear') return preset.clearHoldMs;
    if (kind === 'pass') return preset.passMs;
    if (kind === 'special') return preset.specialMs;
    return preset.playMs;
  }

  /**
   * 次の自動進行（場流し見せ間ホールド または CPU手番）をスケジュール
   * オンラインホスト時は GAS保存完了後に 1.2秒（場流し時 1.5秒）の同期ウェイトを必ず挟む
   */
  function scheduleNextStep() {
    stopCpuTimer();
    if (!gameState || gameState.phase === 'roundOver') return;
    const isOnlineHost = gameMode === 'online' && OnlineManager.getSession().isHost;
    if (gameMode === 'online' && !isOnlineHost) return;

    // 1. 場流し直前の「見せ間（clearing）」ホールド
    if (gameState.phase === 'clearing') {
      const holdMs = isOnlineHost
        ? ONLINE_TIMINGS.HOST_CLEAR_HOLD_MS
        : getSpeedMs('clear');
      cpuTimer = setTimeout(() => {
        if (!gameState || gameState.phase !== 'clearing') return;
        const r = E.finalizeClear(gameState);
        if (r.ok) {
          SoundFX.clearTable();
          afterStateMutation();
        }
      }, holdMs);
      return;
    }

    // 2. 交換フェーズでCPUが残っていれば即解決
    if (gameState.phase === 'exchange') {
      autoResolveCpuExchanges(gameState);
      if (gameState.phase === 'exchange') return;
    }

    // 3. 現在の手番がCPUなら思考ウェイト後に実行
    const actorIdx = gameState.phase === 'fourDome'
      ? gameState.fourDomeTarget
      : gameState.currentTurn;
    const actor = gameState.players[actorIdx];
    if (!actor || !actor.isCpu) return;

    const delay = isOnlineHost
      ? ONLINE_TIMINGS.HOST_STEP_WAIT_MS
      : getSpeedMs(gameState.lastActionKind || 'play');

    cpuTimer = setTimeout(() => {
      executeCpuStep(actorIdx);
    }, delay);
  }

  function executeCpuStep(actorIdx) {
    if (!gameState || gameState.phase === 'roundOver' || gameState.phase === 'clearing') return;
    const actor = gameState.players[actorIdx];
    if (!actor || !actor.isCpu) return;

    if (gameState.phase === 'choose7') {
      const act = gameState.pendingActions[0];
      const ids = AI.decideSevenPass(gameState, actorIdx, act.count);
      E.resolveSevenPass(gameState, actorIdx, ids);
    } else if (gameState.phase === 'choose10') {
      const act = gameState.pendingActions[0];
      const ids = AI.decideTenDiscard(gameState, actorIdx, act.count);
      E.resolveTenDiscard(gameState, actorIdx, ids);
    } else if (gameState.phase === 'choose12') {
      const act = gameState.pendingActions[0];
      const ranks = AI.decideTwelveBomber(gameState, actorIdx, act.count);
      E.resolveTwelveBomber(gameState, actorIdx, ranks);
    } else if (gameState.phase === 'playing' || gameState.phase === 'fourDome') {
      const decision = AI.decidePlay(gameState, actorIdx);
      if (decision.action === 'play') {
        E.playCards(gameState, actorIdx, decision.cardIds);
        SoundFX.playCard(decision.cardIds.length);
      } else {
        E.passTurn(gameState, actorIdx);
        SoundFX.pass();
      }
    }

    afterStateMutation();
  }

  /**
   * 状態変化後の共通処理（描画・イベント演出・オンライン確定同期・次ステップ予約・結果記録）
   */
  async function afterStateMutation(processedMoveIds = []) {
    stopCpuTimer();
    selectedCardIds.clear();
    renderGame();
    processGameEvents();

    const isOnlineHost = gameMode === 'online' && OnlineManager.getSession().isHost;
    if (isOnlineHost) {
      // GAS保存が完了してから次ステップの1.2秒/1.5秒ウェイトを開始（ホスト先行暴走を防止）
      const syncRes = await pushHostStateToServer(processedMoveIds);
      if (!gameState) return;
      // 同期レスポンスに新規のゲストアクションが同梱されていたら即反映
      if (syncRes && syncRes.ok && Array.isArray(syncRes.pendingMoves) && syncRes.pendingMoves.length > 0) {
        const applied = drainPendingGuestMovesOnHost(syncRes.pendingMoves);
        if (applied.changed) {
          afterStateMutation(applied.processedIds);
          return;
        }
      }
    }

    if (gameState.phase === 'roundOver') {
      handleRoundOver();
    } else {
      scheduleNextStep();
    }
  }

  // ============================================================
  // 人間プレイヤーのアクション実行
  // ============================================================
  async function handleHumanPlay() {
    if (!gameState || gameState.phase === 'clearing') return;
    if (gameMode === 'online' && OnlineManager.getSession().isHost && hostSyncing) return;
    SoundFX.unlock();
    const myIdx = getMyIndex();
    const ids = Array.from(selectedCardIds);
    if (ids.length === 0) return;

    if (gameMode === 'online' && !OnlineManager.getSession().isHost) {
      // ゲストはホストへアクション送信
      const me = getMyPlayer();
      const cards = me.hand.filter(c => selectedCardIds.has(c.id));
      if (!E.validatePlay(gameState, myIdx, cards)) {
        showToast('その組み合わせは出せません');
        return;
      }
      SoundFX.playCard(ids.length);
      selectedCardIds.clear();
      renderGame();
      await OnlineManager.sendGuestMove({ type: 'play', cardIds: ids });
      return;
    }

    const res = E.playCards(gameState, myIdx, ids);
    if (!res.ok) {
      showToast(res.error || '出せません');
      return;
    }
    SoundFX.playCard(ids.length);
    afterStateMutation();
  }

  async function handleHumanPass() {
    if (!gameState || gameState.phase === 'clearing') return;
    if (gameMode === 'online' && OnlineManager.getSession().isHost && hostSyncing) return;
    SoundFX.unlock();
    const myIdx = getMyIndex();

    if (gameMode === 'online' && !OnlineManager.getSession().isHost) {
      SoundFX.pass();
      selectedCardIds.clear();
      renderGame();
      await OnlineManager.sendGuestMove({ type: 'pass' });
      return;
    }

    const res = E.passTurn(gameState, myIdx);
    if (!res.ok) {
      showToast(res.error || 'パスできません');
      return;
    }
    SoundFX.pass();
    afterStateMutation();
  }

  async function handleSpecialConfirm() {
    if (!gameState) return;
    SoundFX.unlock();
    const myIdx = getMyIndex();
    const ids = Array.from(selectedCardIds);

    if (gameState.phase === 'fourDome') {
      await handleHumanPlay();
      return;
    }

    if (gameMode === 'online' && !OnlineManager.getSession().isHost) {
      const typeMap = { exchange: 'exchange', choose7: 'choose7', choose10: 'choose10' };
      const moveType = typeMap[gameState.phase];
      if (!moveType) return;
      SoundFX.playCard(ids.length);
      selectedCardIds.clear();
      renderGame();
      await OnlineManager.sendGuestMove({ type: moveType, cardIds: ids });
      return;
    }

    let res = { ok: false, error: '操作不可' };
    if (gameState.phase === 'exchange') {
      res = E.submitCardExchange(gameState, myIdx, ids);
    } else if (gameState.phase === 'choose7') {
      res = E.resolveSevenPass(gameState, myIdx, ids);
    } else if (gameState.phase === 'choose10') {
      res = E.resolveTenDiscard(gameState, myIdx, ids);
    }

    if (!res.ok) {
      showToast(res.error || '選択枚数を確認してください');
      return;
    }
    SoundFX.playCard(ids.length);
    afterStateMutation();
  }

  async function handleBomberConfirm() {
    if (!gameState || gameState.phase !== 'choose12') return;
    SoundFX.unlock();
    const myIdx = getMyIndex();
    const ranks = Array.from(bomberSelectedRanks);
    if (ranks.length === 0) return;

    closeModal('modal-bomber');

    if (gameMode === 'online' && !OnlineManager.getSession().isHost) {
      bomberSelectedRanks.clear();
      await OnlineManager.sendGuestMove({ type: 'choose12', ranks });
      return;
    }

    const res = E.resolveTwelveBomber(gameState, myIdx, ranks);
    if (!res.ok) {
      showToast(res.error || '数字を選択してください');
      return;
    }
    bomberSelectedRanks.clear();
    afterStateMutation();
  }

  // ============================================================
  // 盤面レンダリング
  // ============================================================
  function getSeatMap() {
    const myIdx = getMyIndex();
    const n = gameState ? gameState.players.length : 4;
    const seatMap = { left: null, top: null, right: null };
    if (n === 2) {
      seatMap.top = (myIdx + 1) % 2;
    } else if (n === 3) {
      seatMap.left = (myIdx + 1) % 3;
      seatMap.right = (myIdx + 2) % 3;
    } else {
      seatMap.left = (myIdx + 1) % 4;
      seatMap.top = (myIdx + 2) % 4;
      seatMap.right = (myIdx + 3) % 4;
    }
    return seatMap;
  }

  function getSeatPositionForPlayer(playerIdx) {
    if (playerIdx === getMyIndex()) return 'bottom';
    const seatMap = getSeatMap();
    if (seatMap.left === playerIdx) return 'left';
    if (seatMap.top === playerIdx) return 'top';
    if (seatMap.right === playerIdx) return 'right';
    return 'bottom';
  }

  function syncMergedRecentEvents(incomingEvents) {
    if (!Array.isArray(incomingEvents) || incomingEvents.length === 0) return;
    const bySeq = new Map();
    for (const ev of mergedRecentEvents) bySeq.set(ev.seq, ev);
    for (const ev of incomingEvents) {
      if (ev && typeof ev.seq === 'number') {
        bySeq.set(ev.seq, ev);
        if (ev.seq > lastSeenRecentEventSeq) {
          lastSeenRecentEventSeq = ev.seq;
        }
      }
    }
    mergedRecentEvents = Array.from(bySeq.values())
      .sort((a, b) => a.seq - b.seq)
      .slice(-5);
  }

  function renderActionLog() {
    const bar = $('action-log-bar');
    if (!bar) return;
    if (gameState && Array.isArray(gameState.recentEvents)) {
      syncMergedRecentEvents(gameState.recentEvents);
    }
    const lastTwo = mergedRecentEvents.slice(-2);
    const prev = lastTwo.length >= 2 ? lastTwo[0] : null;
    const latest = lastTwo.length >= 1 ? lastTwo[lastTwo.length - 1] : null;

    const clsFor = (ev) => {
      if (!ev) return '';
      if (ev.type === 'clear') return 'log-clear';
      if (ev.type === 'special') return 'log-special';
      if (ev.type === 'pass') return 'log-pass';
      return 'log-play';
    };

    bar.innerHTML = `
      <div class="action-log-line is-prev ${clsFor(prev)}">${prev ? escapeHtml(prev.text) : ''}</div>
      <div class="action-log-line is-latest ${clsFor(latest)}">${latest ? escapeHtml(latest.text) : 'ゲーム開始'}</div>
    `;
  }

  function renderGame() {
    if (!gameState) return;

    applyAtmosphereTheme();

    // トップバー & 直近アクションログ（2行常時表示）
    $('round-badge').textContent = `第${gameState.roundNumber}戦`;
    renderRuleChips($('ingame-rule-chips'), gameState.rules);
    renderActionLog();

    // 対戦相手シート（自分の席を基準に配置）
    renderOpponents();

    // 発動中状態バッジ
    renderStatusBadges();

    // 中央の場カード＋誰が出したかラベル＋場流しホールドバナー
    renderTablePile();

    // ターン案内・特殊選択バー
    renderTurnAndSpecialBar();

    // 自分のプレート・手札・操作ボタン
    renderMyZone();

    // 12ボンバーモーダル制御
    checkBomberModal();
  }

  function renderOpponents() {
    const seatMap = getSeatMap();

    for (const [pos, pIdx] of Object.entries(seatMap)) {
      const container = $(`seat-${pos}`);
      if (pIdx === null) {
        container.classList.add('empty-seat');
        container.innerHTML = '';
        continue;
      }
      container.classList.remove('empty-seat');
      const p = gameState.players[pIdx];
      const isTurn =
        (gameState.phase === 'playing' && gameState.currentTurn === pIdx) ||
        (gameState.phase === 'fourDome' && gameState.fourDomeTarget === pIdx) ||
        (['choose7', 'choose10', 'choose12'].includes(gameState.phase) && gameState.currentTurn === pIdx);

      const rankId = p.rank || p.prevRank || 'heimin';
      const rInfo = getRankInfo(rankId);
      const count = typeof p.handCount === 'number' ? p.handCount : (p.hand ? p.hand.length : 0);

      // キャラSVG
      let avatarSvg = '';
      if (p.charId) {
        const ch = CPU_CHARACTERS.find(c => c.id === p.charId);
        avatarSvg = ch ? ch.avatarSvg : getPlayerAvatarSvg(pIdx);
      } else {
        avatarSvg = getPlayerAvatarSvg(p.avatarIndex ?? pIdx);
      }

      // 扇状裏面カード（最大10枚分の視覚表現）
      const visualCards = Math.min(count, 10);
      let fanHtml = '';
      for (let i = 0; i < visualCards; i++) {
        const mid = (visualCards - 1) / 2;
        const rot = (i - mid) * 5;
        fanHtml += `<span class="mini-card-back" style="transform:rotate(${rot}deg)"></span>`;
      }

      const isPassSpeech = p.lastSpeech === 'パス';
      const speechHtml = p.lastSpeech
        ? `<div class="opp-speech ${isPassSpeech ? 'is-pass' : ''}">${escapeHtml(p.lastSpeech)}</div>`
        : '';

      const lvTag = p.isCpu ? `<span class="opp-lv">Lv.${p.cpuLevel}</span>` : '';

      container.innerHTML = `
        <div class="opp-card ${isTurn ? 'is-turn' : ''} ${p.finished || p.eliminated ? 'is-finished' : ''} ${p.passed ? 'is-passed' : ''}">
          ${speechHtml}
          <div class="opp-avatar-wrap">
            ${avatarSvg}
            <span class="opp-count-badge">${p.finished || p.eliminated ? '済' : count}</span>
          </div>
          <div class="opp-meta">
            <div class="opp-name-row">
              <span class="opp-name">${escapeHtml(p.name)}</span>
              ${lvTag}
            </div>
            <span class="rank-badge ${rInfo.cls}">${rInfo.icon}${rInfo.name}</span>
            <div class="opp-fan">${fanHtml}</div>
          </div>
        </div>
      `;
    }
  }

  function renderStatusBadges() {
    const box = $('status-badges');
    const badges = [];

    if (gameState.revolution) {
      badges.push(`<span class="state-badge state-rev">🔥 革命中</span>`);
    }
    if (gameState.gekishibaActive && gameState.lockedSuits) {
      const s = gameState.lockedSuits.map(x => SUIT_SYMBOLS[x] || x).join('');
      badges.push(`<span class="state-badge state-gekishiba">⚡ ${s}激しば</span>`);
    } else if (gameState.lockedSuits && gameState.lockedSuits.length > 0) {
      const s = gameState.lockedSuits.map(x => SUIT_SYMBOLS[x] || x).join('');
      badges.push(`<span class="state-badge state-shibari">🔒 ${s}しばり</span>`);
    }
    if (gameState.elevenBack) {
      badges.push(`<span class="state-badge state-11back">🔄 11バック</span>`);
    }
    if (gameState.direction === -1) {
      badges.push(`<span class="state-badge state-reverse">🔁 リバース</span>`);
    }

    box.innerHTML = badges.join('');
  }

  function renderTablePile() {
    const pileEl = $('table-pile');
    const playedByEl = $('table-played-by');
    const holdBannerEl = $('clear-hold-banner');

    // 場流しホールドバナー
    if (gameState.phase === 'clearing' && gameState.pendingClear) {
      holdBannerEl.textContent = gameState.pendingClear.bannerText || '🌊 場が流れます';
      holdBannerEl.classList.remove('hidden');
    } else {
      holdBannerEl.classList.add('hidden');
    }

    if (!gameState.tablePile || gameState.tablePile.length === 0) {
      const rev = E.isReversed(gameState);
      pileEl.innerHTML = `<div class="table-empty-hint">${rev ? '強さ反転中：3最強 ← 2最弱' : '親：好きなカードを出せます'}</div>`;
      playedByEl.classList.add('hidden');
      playedByEl.textContent = '';
      return;
    }

    // 誰が出したかラベルを常時表示
    const meta = gameState.lastPlayMeta;
    const topEntry = gameState.tablePile[gameState.tablePile.length - 1];
    const actorName = meta?.playerName || gameState.players[topEntry?.playerIdx]?.name || '';
    if (actorName) {
      playedByEl.textContent = `${actorName}が出した`;
      playedByEl.classList.remove('hidden');
    } else {
      playedByEl.classList.add('hidden');
    }

    // 新規プレイ時のみ、出した席から場の中央へ飛ぶアニメーションを発火
    const playSeq = meta?.seq ?? -1;
    const shouldAnimateFly = playSeq >= 0 && playSeq !== lastAnimatedPlaySeq;
    if (shouldAnimateFly) lastAnimatedPlaySeq = playSeq;
    const flySeat = getSeatPositionForPlayer(meta?.playerIdx ?? topEntry?.playerIdx ?? getMyIndex());

    const recent = gameState.tablePile.slice(-3);
    pileEl.innerHTML = '';
    recent.forEach((entry, idx) => {
      const isTop = idx === recent.length - 1;
      const layer = document.createElement('div');
      const flyClass = isTop && shouldAnimateFly ? `fly-from-${flySeat}` : '';
      layer.className = `pile-layer ${isTop ? 'is-top' : 'is-old'} ${flyClass}`;
      const shiftX = (idx - (recent.length - 1)) * 6;
      const shiftY = (idx - (recent.length - 1)) * -4;
      const rot = isTop ? 0 : (idx % 2 === 0 ? -4 : 4);
      layer.style.transform = `translate(${shiftX}px, ${shiftY}px) rotate(${rot}deg)`;

      entry.play.cards.forEach(c => {
        const wrap = document.createElement('div');
        wrap.className = 'pile-card-wrap';
        wrap.appendChild(createCardElement(c, { tableSize: true }));
        layer.appendChild(wrap);
      });
      pileEl.appendChild(layer);
    });
  }

  function renderTurnAndSpecialBar() {
    const banner = $('turn-banner');
    const spBar = $('special-action-bar');
    const spText = $('special-action-text');
    const spConfirm = $('btn-special-confirm');
    const spPass = $('btn-special-pass');
    const normalBtns = $('normal-action-btns');

    const myIdx = getMyIndex();
    const myTurn = gameState.currentTurn === myIdx;

    spBar.classList.add('hidden');
    spPass.classList.add('hidden');
    normalBtns.classList.remove('hidden');

    if (gameState.phase === 'exchange') {
      const myEx = gameState.pendingExchanges.find(e => e.highIdx === myIdx && !e.done);
      if (myEx) {
        const recStr = myEx.receivedCards.map(c => formatCardShort(c)).join(' ');
        const lowName = gameState.players[myEx.lowIdx].name;
        banner.textContent = `カード交換（${lowName}から ${recStr} を受領！）`;
        banner.classList.add('is-my-turn');
        spBar.classList.remove('hidden');
        normalBtns.classList.add('hidden');
        spText.textContent = `${lowName}へ渡す不要札を ${myEx.count}枚 選んでください（選択中: ${selectedCardIds.size}/${myEx.count}）`;
        spConfirm.textContent = '交換する';
        spConfirm.disabled = selectedCardIds.size !== myEx.count;
      } else {
        banner.textContent = '他のプレイヤーがカード交換中…';
        banner.classList.remove('is-my-turn');
      }
      return;
    }

    if (gameState.phase === 'fourDome') {
      const need = gameState.tableTop ? gameState.tableTop.count : 1;
      if (gameState.fourDomeTarget === myIdx) {
        banner.textContent = '🛡️ 4止めチャンス！';
        banner.classList.add('is-my-turn');
        spBar.classList.remove('hidden');
        spPass.classList.remove('hidden');
        normalBtns.classList.add('hidden');
        spText.textContent = `8切りを4（${need}枚）で止めますか？`;
        const me = getMyPlayer();
        const selCards = me.hand.filter(c => selectedCardIds.has(c.id));
        spConfirm.textContent = '🛡️ 4止め！';
        spConfirm.disabled = !E.validatePlay(gameState, myIdx, selCards);
      } else {
        const tName = gameState.players[gameState.fourDomeTarget]?.name || '';
        banner.textContent = `${tName} が4止めを検討中…`;
        banner.classList.remove('is-my-turn');
      }
      return;
    }

    if (gameState.phase === 'choose7' && myTurn) {
      const act = gameState.pendingActions[0];
      const tName = gameState.players[act.targetIdx]?.name || '次の人';
      banner.textContent = '🎁 7渡し 発動！';
      banner.classList.add('is-my-turn');
      spBar.classList.remove('hidden');
      normalBtns.classList.add('hidden');
      spText.textContent = `${tName}に渡すカードを ${act.count}枚 選択（${selectedCardIds.size}/${act.count}）`;
      spConfirm.textContent = '渡す';
      spConfirm.disabled = selectedCardIds.size !== act.count;
      return;
    }

    if (gameState.phase === 'choose10' && myTurn) {
      const act = gameState.pendingActions[0];
      banner.textContent = '🗑️ 10捨て 発動！';
      banner.classList.add('is-my-turn');
      spBar.classList.remove('hidden');
      normalBtns.classList.add('hidden');
      spText.textContent = `捨てるカードを ${act.count}枚 選択（${selectedCardIds.size}/${act.count}）`;
      spConfirm.textContent = '捨てる';
      spConfirm.disabled = selectedCardIds.size !== act.count;
      return;
    }

    if (gameState.phase === 'clearing') {
      const leadName = gameState.players[gameState.pendingClear?.nextLeadIdx]?.name || '';
      banner.textContent = leadName ? `まもなく ${leadName} の親で再開…` : '場が流れます…';
      banner.classList.remove('is-my-turn');
      return;
    }

    if (gameState.phase === 'roundOver') {
      banner.textContent = '決着！！';
      banner.classList.remove('is-my-turn');
      return;
    }

    const turnP = gameState.players[gameState.currentTurn];
    if (myTurn) {
      banner.textContent = gameState.tableTop ? 'あなたのターン！カードを選んでください' : 'あなたの親番！好きな札を出せます';
      banner.classList.add('is-my-turn');
    } else {
      banner.textContent = `${turnP ? turnP.name : ''} のターン`;
      banner.classList.remove('is-my-turn');
    }
  }

  function renderMyZone() {
    const myIdx = getMyIndex();
    const me = getMyPlayer();
    if (!me) return;

    const rInfo = getRankInfo(me.rank || me.prevRank || 'heimin');
    $('my-info-plate').innerHTML = `
      <span class="rank-badge ${rInfo.cls}">${rInfo.icon}${rInfo.name}</span>
      <span>${escapeHtml(me.name)}</span>
      <span style="color:#fde68a">${me.hand.length}枚</span>
    `;

    // 自分の吹き出し
    const mySpeechEl = $('my-speech');
    if (me.lastSpeech) {
      mySpeechEl.textContent = me.lastSpeech;
      mySpeechEl.classList.toggle('is-pass', me.lastSpeech === 'パス');
      mySpeechEl.classList.remove('hidden');
    } else {
      mySpeechEl.classList.add('hidden');
    }

    // 手札のソート表示（革命・11バック中も直感的に強さ順）
    const rev = E.isReversed(gameState);
    const hand = E.sortHand(me.hand, rev);

    const isMyNormalTurn = gameState.phase === 'playing' && gameState.currentTurn === myIdx;
    const isMyFourDome = gameState.phase === 'fourDome' && gameState.fourDomeTarget === myIdx;
    const isMyFreePick =
      (gameState.phase === 'exchange' && gameState.pendingExchanges.some(e => e.highIdx === myIdx && !e.done)) ||
      ((gameState.phase === 'choose7' || gameState.phase === 'choose10') && gameState.currentTurn === myIdx);

    // 出せる候補カードID集合（出せないカードを暗くする）
    let playableIds = null;
    if (isMyNormalTurn || isMyFourDome) {
      playableIds = E.getPlayableCardIds(gameState, myIdx);
    }

    const handEl = $('my-hand');
    handEl.innerHTML = '';

    const count = hand.length;
    const screenW = Math.min(window.innerWidth - 16, 520);
    const cardW = Math.max(54, Math.min(window.innerWidth * 0.145, 76));
    const idealSpread = count > 1 ? Math.min(cardW * 0.62, (screenW - cardW) / (count - 1)) : 0;
    const marginLeft = count > 1 ? Math.round(idealSpread - cardW) : 0;

    hand.forEach((card, idx) => {
      const mid = (count - 1) / 2;
      const offset = idx - mid;
      const maxAngle = Math.min(18, count * 1.4);
      const rot = count > 1 ? (offset / Math.max(1, mid)) * maxAngle : 0;
      const archY = Math.abs(offset) * Math.abs(offset) * (count > 8 ? 0.55 : 0.9);

      const isSelected = selectedCardIds.has(card.id);
      const isDimmed = playableIds !== null && !playableIds.has(card.id);

      const cardEl = createCardElement(card, { inHand: true });
      cardEl.style.setProperty('--fan-rot', `${rot.toFixed(1)}deg`);
      cardEl.style.setProperty('--fan-y', `${archY.toFixed(1)}px`);
      cardEl.style.zIndex = String(idx + 1);
      if (idx > 0) cardEl.style.marginLeft = `${marginLeft}px`;
      if (isSelected) cardEl.classList.add('selected');
      if (isDimmed) cardEl.classList.add('card-dimmed');

      cardEl.addEventListener('click', () => {
        SoundFX.unlock();
        if (me.finished || me.eliminated) return;
        // 自分の手番でなくても事前選択できるとテンポが良い！
        if (selectedCardIds.has(card.id)) {
          selectedCardIds.delete(card.id);
          SoundFX.deselect();
        } else {
          // 特殊選択フェーズで上限枚数チェック
          if (isMyFreePick) {
            const limit = getSpecialPickLimit();
            if (limit > 0 && selectedCardIds.size >= limit) {
              // 1枚選択なら差し替えで快適
              if (limit === 1) selectedCardIds.clear();
              else {
                showToast(`${limit}枚まで選択できます`);
                return;
              }
            }
          }
          selectedCardIds.add(card.id);
          SoundFX.select();
        }
        renderMyZone();
        renderTurnAndSpecialBar();
      });

      handEl.appendChild(cardEl);
    });

    // 「出す」「パス」ボタン状態更新
    const selCards = me.hand.filter(c => selectedCardIds.has(c.id));
    const canPlayNow = isMyNormalTurn && selCards.length > 0 && Boolean(E.validatePlay(gameState, myIdx, selCards));
    const canPassNow = isMyNormalTurn && Boolean(gameState.tableTop);

    $('btn-play').disabled = !canPlayNow;
    $('btn-pass').disabled = !canPassNow;
    $('btn-clear-select').disabled = selectedCardIds.size === 0;
  }

  function getSpecialPickLimit() {
    if (!gameState) return 0;
    const myIdx = getMyIndex();
    if (gameState.phase === 'exchange') {
      const ex = gameState.pendingExchanges.find(e => e.highIdx === myIdx && !e.done);
      return ex ? ex.count : 0;
    }
    if (gameState.phase === 'choose7' || gameState.phase === 'choose10') {
      return gameState.pendingActions[0]?.count || 0;
    }
    return 0;
  }

  function createCardElement(card, { inHand = false, tableSize = false } = {}) {
    const el = document.createElement('div');
    const colorCls = card.isJoker ? 'suit-joker' : (SUIT_COLORS[card.suit] === 'red' ? 'suit-red' : 'suit-black');
    el.className = `playing-card ${colorCls} ${inHand ? 'in-hand' : ''} ${tableSize ? 'table-size' : ''}`;

    if (card.isJoker) {
      el.innerHTML = `
        <div class="card-corner">
          <span class="card-rank">JK</span>
          <span class="card-suit-sm">★</span>
        </div>
        <div class="card-center-pip">
          <span>🃏</span>
          <span class="joker-label">JOKER</span>
        </div>
      `;
      return el;
    }

    const rLabel = RANK_LABELS[card.rank];
    const sSym = SUIT_SYMBOLS[card.suit];
    const spTag = getCardSpecialMiniTag(card);

    el.innerHTML = `
      <div class="card-corner">
        <span class="card-rank">${rLabel}</span>
        <span class="card-suit-sm">${sSym}</span>
      </div>
      <div class="card-center-pip">${sSym}</div>
      ${spTag ? `<span class="card-special-tag">${spTag}</span>` : ''}
    `;
    return el;
  }

  function getCardSpecialMiniTag(card) {
    if (!gameState || card.isJoker) return '';
    const r = gameState.rules;
    if (r.eightGiri && card.rank === 8) return '8切';
    if (r.elevenBack && card.rank === 11) return '11B';
    if (r.sevenPass && card.rank === 7) return '7渡';
    if (r.tenDiscard && card.rank === 10) return '10捨';
    if (r.fiveSkip && card.rank === 5) return '5ｽｷ';
    if (r.nineReverse && card.rank === 9) return '9ﾘﾊﾞ';
    if (r.twelveBomber && card.rank === 12) return '12爆';
    if (r.spade3 && r.jokerCount > 0 && card.suit === 'S' && card.rank === 3) return '♠3';
    return '';
  }

  function formatCardShort(card) {
    if (card.isJoker) return '🃏JK';
    return `${SUIT_SYMBOLS[card.suit]}${RANK_LABELS[card.rank]}`;
  }

  // ============================================================
  // 12ボンバー数字選択モーダル
  // ============================================================
  function checkBomberModal() {
    if (!gameState) return;
    const myIdx = getMyIndex();
    const shouldOpen = gameState.phase === 'choose12' && gameState.currentTurn === myIdx;
    const modal = $('modal-bomber');
    if (!shouldOpen) {
      modal.classList.add('hidden');
      return;
    }

    const need = gameState.pendingActions[0]?.count || 1;
    $('bomber-desc').textContent = `全員の手札から消去する数字を ${need}種類 選んでください（選択中: ${bomberSelectedRanks.size}/${need}）`;
    const grid = $('bomber-rank-grid');
    grid.innerHTML = '';

    for (let r = 3; r <= 15; r++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bomber-btn ${bomberSelectedRanks.has(r) ? 'selected' : ''}`;
      btn.textContent = RANK_LABELS[r];
      btn.addEventListener('click', () => {
        SoundFX.select();
        if (bomberSelectedRanks.has(r)) {
          bomberSelectedRanks.delete(r);
        } else {
          if (bomberSelectedRanks.size >= need) {
            if (need === 1) bomberSelectedRanks.clear();
            else return;
          }
          bomberSelectedRanks.add(r);
        }
        checkBomberModal();
      });
      grid.appendChild(btn);
    }

    $('btn-bomber-confirm').disabled = bomberSelectedRanks.size !== need;
    modal.classList.remove('hidden');
  }

  // ============================================================
  // カットイン＆効果音イベント処理
  // ============================================================
  function processGameEvents() {
    if (!gameState || !Array.isArray(gameState.events)) return;
    const fresh = gameState.events.filter(ev => (ev.seq || 0) > lastRenderedEventSeq);
    if (fresh.length === 0) return;

    const maxSeq = Math.max(...fresh.map(ev => ev.seq || 0));
    lastRenderedEventSeq = maxSeq;

    const cutins = fresh.filter(ev => ev.type === 'cutin');
    const cleared = fresh.some(ev => ev.type === 'table_clear');
    if (cleared && cutins.length === 0) {
      SoundFX.clearTable();
    }

    if (cutins.length > 0) {
      // 最重要カットインを優先表示
      const priority = ['daifugo', 'miyako', 'foul', 'revolution', 'spade3', 'twelveBomber', 'eightGiri', 'fourDome', 'elevenBack', 'sevenPass', 'tenDiscard', 'fiveSkip', 'nineReverse'];
      cutins.sort((a, b) => priority.indexOf(a.data.kind) - priority.indexOf(b.data.kind));
      showCutin(cutins[0].data);
    }
  }

  function showCutin(data) {
    const meta = {
      revolution:  { icon: '🔥', title: data.active === false ? '革命返し！！' : '革命！！', sub: `${data.name} が強さを逆転！`, cls: 'kind-revolution' },
      eightGiri:   { icon: '✂️', title: '8切り！', sub: `${data.name} が場を流した！`, cls: '' },
      fourDome:    { icon: '🛡️', title: '4止め！', sub: `${data.name} が8切りを阻止！`, cls: '' },
      spade3:      { icon: '♠️', title: 'スペ3返し！', sub: `${data.name} がジョーカー撃破！`, cls: 'kind-daifugo' },
      elevenBack:  { icon: '🔄', title: '11バック！', sub: `${data.name} が一時反転！`, cls: '' },
      sevenPass:   { icon: '🎁', title: '7渡し！', sub: `${data.name} が手札を渡す！`, cls: '' },
      tenDiscard:  { icon: '🗑️', title: '10捨て！', sub: `${data.name} が手札を捨てる！`, cls: '' },
      fiveSkip:    { icon: '⏭️', title: `${data.count || 1}スキップ！`, sub: `${data.name} が手番を飛ばした！`, cls: '' },
      nineReverse: { icon: '🔁', title: '9リバース！', sub: '手番の回り方が逆転！', cls: '' },
      twelveBomber:{ icon: '💣', title: '12ボンバー！', sub: `${data.name} が数字を爆破！`, cls: 'kind-revolution' },
      miyako:      { icon: '⚡', title: '都落ち！！', sub: `${data.name} が大貧民へ転落…`, cls: 'kind-miyako' },
      foul:        { icon: '🚫', title: '反則上がり！', sub: `${data.name}（${data.detail || '禁止札'}）`, cls: 'kind-foul' },
      daifugo:     { icon: '👑', title: '大富豪！！', sub: `${data.name} が1位上がり！`, cls: 'kind-daifugo' },
    }[data.kind];

    if (!meta) return;

    SoundFX.cutin(data.kind);

    const overlay = $('cutin-overlay');
    const banner = $('cutin-banner');
    $('cutin-icon').textContent = meta.icon;
    $('cutin-title').textContent = meta.title;
    $('cutin-sub').textContent = meta.sub;
    banner.className = `cutin-banner ${meta.cls}`;
    overlay.classList.remove('hidden');

    // アニメーション再トリガー
    banner.style.animation = 'none';
    void banner.offsetWidth;
    const dur = speedKey === 'fast' ? 600 : (speedKey === 'slow' ? 1050 : 880);
    banner.style.animation = `cutinSlide ${dur}ms cubic-bezier(0.16, 1, 0.3, 1) forwards`;

    clearTimeout(cutinTimer);
    cutinTimer = setTimeout(() => overlay.classList.add('hidden'), dur + 30);
  }

  // ============================================================
  // ラウンド終了＆歴戦記録
  // ============================================================
  function handleRoundOver() {
    stopCpuTimer();
    const rankOrder = { daifugo: 1, fugo: 2, heimin: 3, hinmin: 4, daihinmin: 5 };
    const sorted = gameState.players.slice().sort((a, b) => (rankOrder[a.rank] || 9) - (rankOrder[b.rank] || 9));

    // 次戦用の階級引き継ぎマップ保存
    const nextMap = {};
    gameState.players.forEach(p => { nextMap[p.id] = p.rank; });
    prevRanksMap = nextMap;

    // 歴戦自動記録（1ラウンド1回のみ）
    const recKey = `${gameMode}_${gameState.roundNumber}_${sorted.map(p => p.id).join(',')}`;
    if (roundRecordedKey !== recKey) {
      roundRecordedKey = recKey;
      const modeLabel = buildModeLabel();
      HistoryStore.recordMatch({
        modeLabel,
        players: gameState.players,
        rules: gameState.rules,
        myPlayerId,
        myName: playerName,
      });
    }

    // 結果モーダル描画
    $('result-title').textContent = `🏆 第${gameState.roundNumber}戦 結果`;
    const listEl = $('result-rankings');
    listEl.innerHTML = sorted.map((p, idx) => {
      const rInfo = getRankInfo(p.rank);
      const isMe = p.id === myPlayerId;
      const tags = [];
      if (p.foul) tags.push('反則');
      if (p.miyakoOchi) tags.push('都落ち');
      const tagStr = tags.length ? ` <small style="color:#fca5a5">(${tags.join('・')})</small>` : '';
      return `
        <div class="result-item ${isMe ? 'is-me' : ''}">
          <div class="result-left">
            <span>${idx + 1}位</span>
            <span class="rank-badge ${rInfo.cls}">${rInfo.icon}${rInfo.name}</span>
            <span>${escapeHtml(p.name)}${tagStr}</span>
          </div>
          ${p.isCpu ? `<span class="opp-lv">CPU Lv.${p.cpuLevel}</span>` : ''}
        </div>
      `;
    }).join('');

    const isGuestOnline = gameMode === 'online' && !OnlineManager.getSession().isHost;
    $('btn-next-round').classList.toggle('hidden', isGuestOnline);
    $('btn-result-reset-rank').classList.toggle('hidden', isGuestOnline);
    $('result-note').textContent = isGuestOnline
      ? 'ホストが次の試合を開始するのを待っています…'
      : (gameState.rules.cardExchange ? '次戦では階級に応じたカード交換が行われます！' : '階級を引き継いで次の試合へ進めます');

    setTimeout(() => openModal('modal-result'), 380);
  }

  function buildModeLabel() {
    if (gameMode === 'cpu') {
      if (cpuConfig.individual) {
        return `1人CPU戦 (Lv.${cpuConfig.levels.join('/')})`;
      }
      return `1人CPU戦 (Lv.${cpuConfig.bulkLevel})`;
    }
    const humans = gameState.players.filter(p => !p.isCpu).length;
    const cpus = gameState.players.length - humans;
    return cpus > 0 ? `オンライン${humans}人+CPU${cpus}` : `オンライン${humans}人戦`;
  }

  // ============================================================
  // 歴戦・成績モーダル
  // ============================================================
  async function openHistoryModal() {
    openModal('modal-history');
    $('history-list').innerHTML = '<div style="text-align:center;padding:20px;color:#a7f3d0">読み込み中…</div>';
    await refreshHistoryView();
  }

  async function refreshHistoryView() {
    const { source, records } = await HistoryStore.fetchHistory();
    $('history-source-badge').textContent = source === 'cloud'
      ? `☁️ クラウド共有（最新${records.length}戦）`
      : `📱 ローカル保存（最新${records.length}戦）`;

    const stats = HistoryStore.computePersonalStats(records, playerName);
    $('stats-summary').innerHTML = `
      <div class="stat-box"><div class="stat-val">${stats.total}</div><div class="stat-lbl">総試合数</div></div>
      <div class="stat-box"><div class="stat-val">${stats.daifugoCount}</div><div class="stat-lbl">👑大富豪</div></div>
      <div class="stat-box"><div class="stat-val">${stats.winRate}%</div><div class="stat-lbl">勝率</div></div>
      <div class="stat-box"><div class="stat-val">${stats.bestStreak}</div><div class="stat-lbl">最多連勝</div></div>
    `;

    const listEl = $('history-list');
    if (records.length === 0) {
      listEl.innerHTML = '<div style="text-align:center;padding:24px;color:rgba(255,255,255,0.6)">まだ対戦履歴がありません。1戦遊んでみましょう！</div>';
      return;
    }

    listEl.innerHTML = records.map(rec => {
      const rankPills = (rec.rankings || []).map(rk => `
        <span class="history-rank-pill ${rk.isMe ? 'is-me' : ''}">
          ${rk.rankIcon || ''}${escapeHtml(rk.name)}
        </span>
      `).join('');
      return `
        <div class="history-card">
          <div class="history-top">
            <span>${escapeHtml(rec.playedAt || '')}</span>
            <strong>${escapeHtml(rec.mode || '')}</strong>
          </div>
          <div class="history-ranks">${rankPills}</div>
          <div class="history-rules">ルール: ${escapeHtml(rec.rulesSummary || '-')}</div>
        </div>
      `;
    }).join('');
  }

  // ============================================================
  // オンラインロビー＆リアルタイム同期（GAS CacheService 1.2s）
  // ============================================================
  function openOnlineLobby() {
    SoundFX.unlock();
    savePlayerName($('player-name-input').value);
    showScreen('lobby-screen');
    $('api-warning-banner').classList.toggle('hidden', OnlineManager.hasApi());
    $('lobby-status-msg').textContent = '';

    const ses = OnlineManager.getSession();
    if (ses.active && ses.room) {
      renderLobbyRoom(ses.room);
    } else {
      $('lobby-entry-view').classList.remove('hidden');
      $('lobby-room-view').classList.add('hidden');
    }
  }

  async function onCreateRoom() {
    SoundFX.unlock();
    savePlayerName($('player-name-input').value);
    $('lobby-status-msg').textContent = '部屋を作成中…';
    const res = await OnlineManager.createRoom(playerName, currentRules, lobbyOptions);
    if (!res.ok) {
      $('lobby-status-msg').textContent = res.error || '部屋作成に失敗しました';
      return;
    }
    $('lobby-status-msg').textContent = '';
    myPlayerId = res.playerId;
    hostProcessedMoveIds.clear();
    renderLobbyRoom(res.room);
    startOnlinePolling();
  }

  async function onJoinRoom() {
    SoundFX.unlock();
    savePlayerName($('player-name-input').value);
    const code = $('join-room-input').value.trim();
    $('lobby-status-msg').textContent = '部屋に参加中…';
    const res = await OnlineManager.joinRoom(code, playerName);
    if (!res.ok) {
      $('lobby-status-msg').textContent = res.error || '入室に失敗しました';
      return;
    }
    $('lobby-status-msg').textContent = '';
    myPlayerId = res.playerId;
    renderLobbyRoom(res.room);
    startOnlinePolling();
  }

  function renderLobbyRoom(room) {
    if (!room) return;
    $('lobby-entry-view').classList.add('hidden');
    $('lobby-room-view').classList.remove('hidden');

    const ses = OnlineManager.getSession();
    $('lobby-room-code').textContent = room.roomId || ses.roomId;
    const members = room.members || [];
    $('lobby-member-count').textContent = String(members.length);

    $('lobby-members-list').innerHTML = members.map((m, idx) => `
      <li class="member-item">
        <span>${idx + 1}. ${escapeHtml(m.name)}</span>
        <span class="member-tag">${m.id === room.hostId ? '👑 ホスト' : '参加者'}</span>
      </li>
    `).join('');

    const rulesToShow = room.rules || currentRules;
    renderRuleChips($('lobby-rule-chips'), rulesToShow);

    const isHost = ses.isHost;
    $('lobby-host-controls').classList.toggle('hidden', !isHost);
    if (isHost) {
      $('lobby-fill-cpu').checked = Boolean(lobbyOptions.fillWithCpu);
      $('lobby-cpu-lv-row').classList.toggle('hidden', !lobbyOptions.fillWithCpu);
      $('lobby-cpu-slider').value = lobbyOptions.cpuLevel || 5;
      $('lobby-cpu-badge').textContent = `Lv.${lobbyOptions.cpuLevel || 5}`;
      // 2人以上、またはCPU補充ONなら開始可能
      const canStart = members.length >= 2 || lobbyOptions.fillWithCpu;
      $('btn-lobby-start-game').disabled = !canStart;
    }
  }

  function startOnlinePolling() {
    OnlineManager.startPolling(
      (res) => handleOnlinePollUpdate(res),
      (errMsg) => {
        $('lobby-sync-dot').textContent = '⚠ 再接続中…';
        console.warn('Online poll:', errMsg);
      }
    );
  }

  function drainPendingGuestMovesOnHost(pending) {
    let changed = false;
    const processedIds = [];
    for (const mv of pending) {
      if (!mv || !mv.moveId || hostProcessedMoveIds.has(mv.moveId)) continue;
      hostProcessedMoveIds.add(mv.moveId);
      processedIds.push(mv.moveId);
      if (applyGuestMoveOnHost(mv)) {
        changed = true;
      }
    }
    return { changed, processedIds };
  }

  function handleOnlinePollUpdate(res) {
    const ses = OnlineManager.getSession();
    const room = res.room;
    if (!room) return;

    $('lobby-sync-dot').textContent = '● 同期中';

    // 変化なし軽量レスポンスなら再描画をスキップ
    if (res.unchanged) return;

    // サーバー保持の直近5件イベントをマージ（取りこぼし防止）
    if (Array.isArray(res.recentEvents) && res.recentEvents.length > 0) {
      syncMergedRecentEvents(res.recentEvents);
    }

    // ロビー待機中
    if (room.status === 'waiting') {
      if ($('lobby-screen').classList.contains('active')) {
        renderLobbyRoom(room);
      }
      return;
    }

    // 対戦中
    if (room.status === 'playing') {
      gameMode = 'online';
      myPlayerId = ses.playerId;

      if (ses.isHost) {
        // ホスト：未処理のゲストアクションがあれば権威エンジンに適用して同期
        if (gameState && gameState.phase === 'clearing') {
          // 場流しホールド中は次ターン開始後に処理（ホールドを途中で壊さない）
          return;
        }
        const pending = Array.isArray(res.pendingMoves) ? res.pendingMoves : [];
        const { changed, processedIds } = drainPendingGuestMovesOnHost(pending);

        if (changed) {
          afterStateMutation(processedIds);
        } else if (processedIds.length > 0) {
          pushHostStateToServer(processedIds);
        }
      } else {
        // ゲスト：サーバーからサニタイズ済みの最新盤面を受け取って描画
        const srvState = res.gameState;
        if (srvState && (!gameState || srvState.seq !== gameState.seq || srvState.roundNumber !== gameState.roundNumber)) {
          const prevPhase = gameState ? gameState.phase : '';
          const isNewRound = !gameState || srvState.roundNumber !== gameState.roundNumber;
          if (isNewRound) {
            lastRenderedEventSeq = 0;
            lastAnimatedPlaySeq = -1;
            lastSeenRecentEventSeq = 0;
            mergedRecentEvents = [];
          }
          if (Array.isArray(srvState.recentEvents)) {
            syncMergedRecentEvents(srvState.recentEvents);
          }
          gameState = srvState;
          if (!$('game-screen').classList.contains('active')) {
            showScreen('game-screen');
          }
          if (prevPhase === 'roundOver' && gameState.phase !== 'roundOver') {
            closeModal('modal-result');
            roundRecordedKey = '';
          }
          selectedCardIds.clear();
          renderGame();
          processGameEvents();
          if (gameState.phase === 'roundOver') {
            handleRoundOver();
          }
        } else if (gameState && Array.isArray(res.recentEvents)) {
          renderActionLog();
        }
      }
    }
  }

  function applyGuestMoveOnHost(mv) {
    if (!gameState) return false;
    const pIdx = gameState.players.findIndex(p => p.id === mv.playerId);
    if (pIdx < 0) return false;

    if (mv.type === 'play') {
      const r = E.playCards(gameState, pIdx, mv.cardIds || []);
      if (r.ok) SoundFX.playCard((mv.cardIds || []).length);
      return r.ok;
    }
    if (mv.type === 'pass') {
      const r = E.passTurn(gameState, pIdx);
      if (r.ok) SoundFX.pass();
      return r.ok;
    }
    if (mv.type === 'exchange') {
      return E.submitCardExchange(gameState, pIdx, mv.cardIds || []).ok;
    }
    if (mv.type === 'choose7') {
      return E.resolveSevenPass(gameState, pIdx, mv.cardIds || []).ok;
    }
    if (mv.type === 'choose10') {
      return E.resolveTenDiscard(gameState, pIdx, mv.cardIds || []).ok;
    }
    if (mv.type === 'choose12') {
      return E.resolveTwelveBomber(gameState, pIdx, mv.ranks || []).ok;
    }
    return false;
  }

  async function pushHostStateToServer(processedIds = []) {
    if (!gameState) return null;
    if (processedIds.length > 0) {
      hostPendingSyncIds.push(...processedIds);
    }
    if (hostSyncing) {
      hostSyncNeeded = true;
      return null;
    }
    hostSyncing = true;
    let lastRes = null;
    try {
      do {
        hostSyncNeeded = false;
        const batchIds = hostPendingSyncIds.splice(0, hostPendingSyncIds.length);
        lastRes = await OnlineManager.syncHostState(gameState, batchIds);
      } while (hostSyncNeeded && gameState);
    } finally {
      hostSyncing = false;
    }
    return lastRes;
  }

  async function startOnlineRoundAsHost({ resetRanks = false } = {}) {
    const ses = OnlineManager.getSession();
    if (!ses.active || !ses.isHost || !ses.room) return;

    const members = ses.room.members || [];
    const opt = ses.room.lobbyOptions || lobbyOptions;
    const playersConfig = members.map((m, idx) => ({
      id: m.id,
      name: m.name,
      isCpu: false,
      avatarIndex: idx,
    }));

    // 2〜3人のとき空き席をCPUで埋める設定
    if (opt.fillWithCpu) {
      let cpuIdx = 0;
      while (playersConfig.length < 4) {
        const ch = CPU_CHARACTERS[cpuIdx % CPU_CHARACTERS.length];
        playersConfig.push({
          id: `cpu_on_${cpuIdx}`,
          name: ch.name,
          isCpu: true,
          cpuLevel: clampLv(opt.cpuLevel || 5),
          charId: ch.id,
        });
        cpuIdx++;
      }
    }

    if (playersConfig.length < 2) {
      showToast('2人以上必要です');
      return;
    }

    if (resetRanks || !prevRanksMap) {
      prevRanksMap = null;
      roundCounter = 1;
    }

    gameMode = 'online';
    myPlayerId = ses.playerId;
    hostProcessedMoveIds.clear();
    lastRenderedEventSeq = 0;
    lastAnimatedPlaySeq = -1;
    lastSeenRecentEventSeq = 0;
    mergedRecentEvents = [];
    roundRecordedKey = '';

    gameState = E.createRoundState({
      playersConfig,
      rules: ses.room.rules || currentRules,
      roundNumber: roundCounter,
      prevRanks: prevRanksMap,
      mode: 'online',
    });

    autoResolveCpuExchanges(gameState);

    const res = await OnlineManager.startGame(gameState);
    if (!res.ok) {
      showToast(res.error || '開始同期に失敗しました');
      return;
    }

    selectedCardIds.clear();
    closeModal('modal-result');
    showScreen('game-screen');
    renderGame();
    processGameEvents();
    scheduleNextStep();
  }

  // ============================================================
  // 音量・進行速度切替
  // ============================================================
  function updateSoundButton() {
    $('btn-sound-toggle').textContent = SoundFX.isMuted() ? '🔇' : '🔊';
  }

  function updateSpeedButton() {
    const preset = SPEED_PRESETS[speedKey] || SPEED_PRESETS.normal;
    const btn = $('btn-speed');
    btn.textContent = `${preset.label} ${preset.short}`;
    btn.classList.toggle('speed-fast', speedKey === 'fast');
    btn.classList.toggle('speed-slow', speedKey === 'slow');
  }

  function cycleSpeed() {
    const order = ['slow', 'normal', 'fast'];
    const next = order[(order.indexOf(speedKey) + 1) % order.length];
    saveSpeed(next);
    updateSpeedButton();
    showToast(`進行速度：${SPEED_PRESETS[next].label}`, 1200);
  }

  // ============================================================
  // イベントリスナー結線
  // ============================================================
  function bindEvents() {
    // タイトル画面
    $('player-name-input').addEventListener('change', (e) => savePlayerName(e.target.value));

    $('cpu-bulk-slider').addEventListener('input', (e) => {
      cpuConfig.bulkLevel = clampLv(e.target.value);
      cpuConfig.levels = [cpuConfig.bulkLevel, cpuConfig.bulkLevel, cpuConfig.bulkLevel];
      saveCpuConfig();
      renderCpuControls();
    });

    $('btn-toggle-cpu-individual').addEventListener('click', () => {
      cpuConfig.individual = !cpuConfig.individual;
      saveCpuConfig();
      renderCpuControls();
    });

    $('btn-start-cpu').addEventListener('click', () => startSoloCpuGame({ resetRanks: true }));
    $('btn-open-online').addEventListener('click', openOnlineLobby);
    $('btn-open-rules').addEventListener('click', () => openRuleConfigModal('title'));
    $('title-rule-preview').addEventListener('click', () => openRuleViewModal(currentRules));
    $('btn-open-history').addEventListener('click', openHistoryModal);

    // オンラインロビー
    $('btn-lobby-back').addEventListener('click', () => {
      OnlineManager.stopPolling();
      showScreen('title-screen');
    });
    $('btn-create-room').addEventListener('click', onCreateRoom);
    $('btn-join-room').addEventListener('click', onJoinRoom);
    $('btn-online-reset').addEventListener('click', async () => {
      await OnlineManager.resetConnection();
      $('lobby-entry-view').classList.remove('hidden');
      $('lobby-room-view').classList.add('hidden');
      $('join-room-input').value = '';
      $('lobby-status-msg').textContent = '';
      showToast('通信状態をリセットしました');
    });
    $('btn-copy-room-code').addEventListener('click', () => {
      const code = $('lobby-room-code').textContent;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(code).then(() => showToast(`部屋番号 ${code} をコピーしました`));
      } else {
        showToast(`部屋番号：${code}`);
      }
    });
    $('btn-lobby-edit-rules').addEventListener('click', () => openRuleConfigModal('lobby'));
    $('btn-lobby-view-rules').addEventListener('click', () => {
      const ses = OnlineManager.getSession();
      openRuleViewModal(ses.room?.rules || currentRules);
    });
    $('lobby-fill-cpu').addEventListener('change', (e) => {
      lobbyOptions.fillWithCpu = e.target.checked;
      $('lobby-cpu-lv-row').classList.toggle('hidden', !lobbyOptions.fillWithCpu);
      OnlineManager.updateLobbyRules(currentRules, lobbyOptions);
    });
    $('lobby-cpu-slider').addEventListener('input', (e) => {
      lobbyOptions.cpuLevel = clampLv(e.target.value);
      $('lobby-cpu-badge').textContent = `Lv.${lobbyOptions.cpuLevel}`;
    });
    $('lobby-cpu-slider').addEventListener('change', () => {
      OnlineManager.updateLobbyRules(currentRules, lobbyOptions);
    });
    $('btn-lobby-start-game').addEventListener('click', () => startOnlineRoundAsHost({ resetRanks: true }));
    $('btn-leave-room').addEventListener('click', async () => {
      await OnlineManager.leaveRoom();
      $('lobby-entry-view').classList.remove('hidden');
      $('lobby-room-view').classList.add('hidden');
      showToast('部屋から退出しました');
    });

    // ルール設定モーダル（プリセット＆保存）
    document.querySelectorAll('.btn-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = RULE_PRESETS[btn.dataset.preset];
        if (!p) return;
        draftRules = { ...p.rules };
        renderRuleConfigList();
        showToast(`${p.label} を適用しました`, 1400);
      });
    });

    $('btn-save-rules').addEventListener('click', async () => {
      if (draftRules) saveRules(draftRules);
      closeModal('modal-rule-config');
      renderRuleChips($('title-rule-chips'), currentRules);
      if (ruleConfigContext === 'lobby' && OnlineManager.getSession().isHost) {
        renderRuleChips($('lobby-rule-chips'), currentRules);
        await OnlineManager.updateLobbyRules(currentRules, lobbyOptions);
        showToast('ルールをロビー全員に反映しました');
      } else {
        showToast('ルールを保存しました');
      }
    });

    // 対戦画面操作
    $('btn-ingame-rules').addEventListener('click', () => openRuleViewModal());
    $('ingame-rule-chips').addEventListener('click', () => openRuleViewModal());
    $('btn-sound-toggle').addEventListener('click', () => {
      SoundFX.setMuted(!SoundFX.isMuted());
      updateSoundButton();
      if (!SoundFX.isMuted()) SoundFX.select();
    });
    $('btn-play').addEventListener('click', handleHumanPlay);
    $('btn-pass').addEventListener('click', handleHumanPass);
    $('btn-clear-select').addEventListener('click', () => {
      selectedCardIds.clear();
      SoundFX.deselect();
      renderMyZone();
      renderTurnAndSpecialBar();
    });
    $('btn-special-confirm').addEventListener('click', handleSpecialConfirm);
    $('btn-special-pass').addEventListener('click', handleHumanPass);
    $('btn-bomber-confirm').addEventListener('click', handleBomberConfirm);

    // コーナーボタン
    $('btn-pause').addEventListener('click', () => {
      const isOnline = gameMode === 'online';
      $('btn-pause-restart').classList.toggle('hidden', isOnline);
      $('btn-pause-reset-rank').classList.toggle('hidden', isOnline);
      openModal('modal-pause');
    });
    $('btn-speed').addEventListener('click', cycleSpeed);

    // ポーズメニュー
    $('btn-pause-rules').addEventListener('click', () => {
      closeModal('modal-pause');
      openRuleViewModal();
    });
    $('btn-pause-restart').addEventListener('click', () => {
      closeModal('modal-pause');
      startSoloCpuGame({ resetRanks: false });
    });
    $('btn-pause-reset-rank').addEventListener('click', () => {
      closeModal('modal-pause');
      prevRanksMap = null;
      roundCounter = 1;
      startSoloCpuGame({ resetRanks: true });
      showToast('階級をリセットしました');
    });
    $('btn-pause-title').addEventListener('click', async () => {
      stopCpuTimer();
      closeModal('modal-pause');
      if (gameMode === 'online') {
        await OnlineManager.leaveRoom();
      }
      gameState = null;
      applyAtmosphereTheme();
      showScreen('title-screen');
    });

    // 試合結果モーダル
    $('btn-next-round').addEventListener('click', () => {
      roundCounter++;
      if (gameMode === 'online') {
        startOnlineRoundAsHost({ resetRanks: false });
      } else {
        startSoloCpuGame({ resetRanks: false });
      }
    });
    $('btn-result-reset-rank').addEventListener('click', () => {
      prevRanksMap = null;
      roundCounter = 1;
      if (gameMode === 'online') {
        startOnlineRoundAsHost({ resetRanks: true });
      } else {
        startSoloCpuGame({ resetRanks: true });
      }
      showToast('階級をリセットしました');
    });
    $('btn-result-history').addEventListener('click', () => openHistoryModal());
    $('btn-result-title').addEventListener('click', async () => {
      stopCpuTimer();
      closeModal('modal-result');
      if (gameMode === 'online') {
        await OnlineManager.leaveRoom();
      }
      gameState = null;
      applyAtmosphereTheme();
      showScreen('title-screen');
    });

    // 歴戦更新
    $('btn-refresh-history').addEventListener('click', refreshHistoryView);

    // 汎用モーダル閉じるボタン＆背景タップ閉じ
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach(bg => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg && bg.id !== 'modal-bomber' && bg.id !== 'modal-result') {
          bg.classList.add('hidden');
        }
      });
    });

    // リサイズ時の手札再計算
    window.addEventListener('resize', () => {
      if (gameState && $('game-screen').classList.contains('active')) {
        renderMyZone();
      }
    });
  }

  // ============================================================
  // PWA Service Worker 登録
  // ============================================================
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // 起動
  document.addEventListener('DOMContentLoaded', () => {
    renderTitleSetup();
    bindEvents();
    registerServiceWorker();
  });
})();
