/**
 * 2〜4人オンライン対戦（GAS CacheService × seq軽量差分 × 0.7秒チェインポーリング）
 * ＋ 歴戦100戦＆マイレコード保存（GAS スプレッドシート / ローカルフォールバック）
 */

const OnlineManager = (() => {
  let session = {
    active: false,
    roomId: '',
    playerId: '',
    playerName: '',
    isHost: false,
    lastSeq: 0,
    room: null,
  };

  let pollTimer = null;
  let pollGeneration = 0;
  let pollingActive = false;
  let onStateCallback = null;
  let onErrorCallback = null;

  function hasApi() {
    return typeof API_URL === 'string' && API_URL.trim().length > 0;
  }

  async function apiCall(payload) {
    if (!hasApi()) {
      return { ok: false, error: 'API_URL が未設定です（js/config.js に GAS WebアプリURLを設定してください）' };
    }
    try {
      // iPhone Safari の CORS プリフライトを回避するため text/plain を使用
      const res = await fetch(API_URL.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        redirect: 'follow',
      });
      if (!res.ok) {
        return { ok: false, error: `通信エラー (HTTP ${res.status})` };
      }
      const data = await res.json();
      return data;
    } catch (err) {
      return { ok: false, error: 'サーバーに接続できませんでした。電波状況とAPI_URLを確認してください。' };
    }
  }

  function getSession() {
    return { ...session };
  }

  function saveSessionLocal() {
    try {
      if (session.active) {
        localStorage.setItem(STORAGE_KEYS.ONLINE_SESSION, JSON.stringify({
          roomId: session.roomId,
          playerId: session.playerId,
          playerName: session.playerName,
          isHost: session.isHost,
        }));
      } else {
        localStorage.removeItem(STORAGE_KEYS.ONLINE_SESSION);
      }
    } catch (_) {}
  }

  function ingestServerResponse(res, { notify = true } = {}) {
    if (!res || !res.ok || !session.active) return;
    if (typeof res.seq === 'number' && res.seq >= session.lastSeq) {
      session.lastSeq = res.seq;
    }
    if (res.room) {
      session.room = res.room;
    }
    if (notify && onStateCallback && !res.unchanged) {
      onStateCallback(res);
    }
  }

  async function createRoom(playerName, rules, lobbyOptions) {
    stopPolling();
    const res = await apiCall({
      action: 'df_create',
      playerName: playerName || 'ホスト',
      rules,
      lobbyOptions,
    });
    if (!res.ok) return res;
    session = {
      active: true,
      roomId: res.roomId,
      playerId: res.playerId,
      playerName: playerName || 'ホスト',
      isHost: true,
      lastSeq: typeof res.seq === 'number' ? res.seq : 1,
      room: res.room,
    };
    saveSessionLocal();
    return res;
  }

  async function joinRoom(roomId, playerName) {
    stopPolling();
    const code = String(roomId || '').trim().toUpperCase();
    if (!code) return { ok: false, error: '部屋番号を入力してください' };
    const res = await apiCall({
      action: 'df_join',
      roomId: code,
      playerName: playerName || 'ゲスト',
    });
    if (!res.ok) return res;
    session = {
      active: true,
      roomId: res.roomId,
      playerId: res.playerId,
      playerName: playerName || 'ゲスト',
      isHost: false,
      lastSeq: typeof res.seq === 'number' ? res.seq : 1,
      room: res.room,
    };
    saveSessionLocal();
    return res;
  }

  async function updateLobbyRules(rules, lobbyOptions) {
    if (!session.active || !session.isHost) return { ok: false };
    const res = await apiCall({
      action: 'df_rule',
      roomId: session.roomId,
      playerId: session.playerId,
      rules,
      lobbyOptions,
    });
    ingestServerResponse(res, { notify: false });
    return res;
  }

  async function startGame(fullGameState) {
    if (!session.active || !session.isHost) return { ok: false };
    const res = await apiCall({
      action: 'df_start',
      roomId: session.roomId,
      playerId: session.playerId,
      gameState: fullGameState,
    });
    ingestServerResponse(res, { notify: false });
    return res;
  }

  // ゲストが行動を送信（レスポンスに最新状態が即返却される）
  async function sendGuestMove(move) {
    if (!session.active) return { ok: false };
    const res = await apiCall({
      action: 'df_action',
      roomId: session.roomId,
      playerId: session.playerId,
      move: {
        ...move,
        moveId: `mv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        playerId: session.playerId,
      },
    });
    ingestServerResponse(res, { notify: true });
    return res;
  }

  // ホストが権威ある最新盤面を同期（レスポンスの pendingMoves も即時取得）
  async function syncHostState(fullGameState, processedMoveIds = []) {
    if (!session.active || !session.isHost) return { ok: false };
    const res = await apiCall({
      action: 'df_action',
      roomId: session.roomId,
      playerId: session.playerId,
      syncState: fullGameState,
      processedMoveIds,
    });
    if (res && res.ok) {
      if (typeof res.seq === 'number' && res.seq >= session.lastSeq) {
        session.lastSeq = res.seq;
      }
      if (res.room) session.room = res.room;
    }
    return res;
  }

  async function leaveRoom() {
    stopPolling();
    if (session.active && hasApi()) {
      await apiCall({
        action: 'df_leave',
        roomId: session.roomId,
        playerId: session.playerId,
      });
    }
    clearLocalSession();
  }

  async function resetConnection() {
    stopPolling();
    if (session.active && hasApi()) {
      await apiCall({
        action: 'df_reset',
        roomId: session.roomId,
        playerId: session.playerId,
      }).catch(() => {});
    }
    clearLocalSession();
    return { ok: true };
  }

  function clearLocalSession() {
    session = {
      active: false,
      roomId: '',
      playerId: '',
      playerName: '',
      isHost: false,
      lastSeq: 0,
      room: null,
    };
    saveSessionLocal();
  }

  function getNextPollIntervalMs() {
    const isPlaying = session.room && session.room.status === 'playing';
    if (typeof ONLINE_TIMINGS !== 'undefined') {
      return isPlaying ? ONLINE_TIMINGS.POLL_PLAYING_MS : ONLINE_TIMINGS.POLL_LOBBY_MS;
    }
    return isPlaying ? 700 : 1100;
  }

  /**
   * 前の通信完了後に setTimeout で次を呼ぶチェイン方式（通信詰まりゼロ）
   * 対戦中は 0.7秒間隔、seq 変化なしならサーバーから超軽量 unchanged 応答のみ
   */
  function startPolling(onState, onError) {
    stopPolling();
    onStateCallback = onState;
    onErrorCallback = onError;
    pollingActive = true;
    const gen = ++pollGeneration;

    const loop = async () => {
      if (!pollingActive || gen !== pollGeneration || !session.active) return;

      try {
        const res = await apiCall({
          action: 'df_state',
          roomId: session.roomId,
          playerId: session.playerId,
          seq: session.lastSeq,
        });

        if (!pollingActive || gen !== pollGeneration || !session.active) return;

        if (res.ok) {
          if (res.unchanged) {
            // 変化なし：軽量応答で接続OKのみ反映
            if (typeof res.seq === 'number') session.lastSeq = res.seq;
            if (onStateCallback) onStateCallback({ ok: true, unchanged: true, seq: session.lastSeq, room: session.room });
          } else {
            ingestServerResponse(res, { notify: true });
          }
        } else if (onErrorCallback) {
          onErrorCallback(res.error || '状態取得に失敗しました');
        }
      } finally {
        if (pollingActive && gen === pollGeneration && session.active) {
          pollTimer = setTimeout(loop, getNextPollIntervalMs());
        }
      }
    };

    loop();
  }

  function stopPolling() {
    pollingActive = false;
    pollGeneration++;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  return {
    hasApi,
    apiCall,
    getSession,
    createRoom,
    joinRoom,
    updateLobbyRules,
    startGame,
    sendGuestMove,
    syncHostState,
    leaveRoom,
    resetConnection,
    clearLocalSession,
    startPolling,
    stopPolling,
  };
})();

/**
 * 歴戦100戦＆個人成績マネージャ（GASスプレッドシート＋ローカル自動同期）
 */
const HistoryStore = (() => {
  const MAX_RECORDS = 100;

  function loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.HISTORY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function saveLocal(list) {
    try {
      localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(list.slice(0, MAX_RECORDS)));
    } catch (_) {}
  }

  function formatNow() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function recordMatch({ modeLabel, players, rules, myPlayerId, myName }) {
    const rankOrder = { daifugo: 1, fugo: 2, heimin: 3, hinmin: 4, daihinmin: 5 };
    const sorted = players.slice().sort((a, b) => (rankOrder[a.rank] || 9) - (rankOrder[b.rank] || 9));
    const winner = sorted[0] ? sorted[0].name : '-';
    const me = players.find(p => p.id === myPlayerId);

    const record = {
      matchId: `df_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      playedAt: formatNow(),
      mode: modeLabel,
      winner,
      myName: myName || (me ? me.name : 'あなた'),
      myRank: me ? me.rank : 'heimin',
      rulesSummary: summarizeRulesShort(rules),
      rankings: sorted.map((p, idx) => {
        const rInfo = getRankInfo(p.rank);
        return {
          place: idx + 1,
          name: p.name,
          rank: p.rank,
          rankName: rInfo.name,
          rankIcon: rInfo.icon,
          isMe: p.id === myPlayerId,
          foul: Boolean(p.foul),
          miyakoOchi: Boolean(p.miyakoOchi),
        };
      }),
    };

    // ローカル保存（重複防止）
    const local = loadLocal();
    if (!local.some(r => r.matchId === record.matchId)) {
      local.unshift(record);
      saveLocal(local);
    }

    // GAS設定時はスプレッドシートにも共有保存
    if (OnlineManager.hasApi()) {
      OnlineManager.apiCall({
        action: 'df_history_save',
        record,
      }).catch(() => {});
    }

    return record;
  }

  async function fetchHistory() {
    const local = loadLocal();
    if (!OnlineManager.hasApi()) {
      return { source: 'local', records: local };
    }
    const res = await OnlineManager.apiCall({ action: 'df_history_list' });
    if (res.ok && Array.isArray(res.records)) {
      // サーバーの最新100戦とローカルを matchId でマージ（重複除去・新しい順）
      const map = new Map();
      for (const r of res.records) map.set(r.matchId, r);
      for (const r of local) {
        if (!map.has(r.matchId)) map.set(r.matchId, r);
      }
      const merged = Array.from(map.values())
        .sort((a, b) => String(b.playedAt || '').localeCompare(String(a.playedAt || '')))
        .slice(0, MAX_RECORDS);
      saveLocal(merged);
      return { source: 'cloud', records: merged };
    }
    return { source: 'local', records: local };
  }

  function computePersonalStats(records, myName) {
    const myMatches = records.filter(r => {
      if (Array.isArray(r.rankings) && r.rankings.some(x => x.isMe)) return true;
      if (myName && r.myName === myName) return true;
      return false;
    });

    const total = myMatches.length;
    let daifugoCount = 0;
    let currentStreak = 0;
    let bestStreak = 0;
    let countingCurrent = true;
    let running = 0;

    for (const r of myMatches) {
      const meEntry = Array.isArray(r.rankings)
        ? (r.rankings.find(x => x.isMe) || r.rankings.find(x => x.name === myName))
        : null;
      const isWin = (meEntry ? meEntry.rank === 'daifugo' : r.myRank === 'daifugo');
      if (isWin) {
        daifugoCount++;
        running++;
        if (countingCurrent) currentStreak++;
        if (running > bestStreak) bestStreak = running;
      } else {
        countingCurrent = false;
        running = 0;
      }
    }

    const winRate = total > 0 ? Math.round((daifugoCount / total) * 1000) / 10 : 0;
    return { total, daifugoCount, winRate, currentStreak, bestStreak };
  }

  return {
    recordMatch,
    fetchHistory,
    loadLocal,
    computePersonalStats,
  };
})();
