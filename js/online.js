/**
 * 2〜4人オンライン対戦（GAS CacheService 1.2秒ポーリング）
 * ＋ 歴戦100戦＆マイレコード保存（GAS スプレッドシート / ローカルフォールバック）
 */

const OnlineManager = (() => {
  const POLL_MS = 1200;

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
  let pollingInFlight = false;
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
      lastSeq: 0,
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
      lastSeq: 0,
      room: res.room,
    };
    saveSessionLocal();
    return res;
  }

  async function updateLobbyRules(rules, lobbyOptions) {
    if (!session.active || !session.isHost) return { ok: false };
    return apiCall({
      action: 'df_rule',
      roomId: session.roomId,
      playerId: session.playerId,
      rules,
      lobbyOptions,
    });
  }

  async function startGame(fullGameState) {
    if (!session.active || !session.isHost) return { ok: false };
    return apiCall({
      action: 'df_start',
      roomId: session.roomId,
      playerId: session.playerId,
      gameState: fullGameState,
    });
  }

  // ゲストが行動を送信
  async function sendGuestMove(move) {
    if (!session.active) return { ok: false };
    return apiCall({
      action: 'df_action',
      roomId: session.roomId,
      playerId: session.playerId,
      move: {
        ...move,
        moveId: `mv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        playerId: session.playerId,
      },
    });
  }

  // ホストが権威ある最新盤面を同期
  async function syncHostState(fullGameState, processedMoveIds = []) {
    if (!session.active || !session.isHost) return { ok: false };
    return apiCall({
      action: 'df_action',
      roomId: session.roomId,
      playerId: session.playerId,
      syncState: fullGameState,
      processedMoveIds,
    });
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

  function startPolling(onState, onError) {
    stopPolling();
    onStateCallback = onState;
    onErrorCallback = onError;

    const tick = async () => {
      if (!session.active || pollingInFlight) return;
      pollingInFlight = true;
      try {
        const res = await apiCall({
          action: 'df_state',
          roomId: session.roomId,
          playerId: session.playerId,
        });
        if (!session.active) return;
        if (res.ok) {
          session.room = res.room;
          if (onStateCallback) onStateCallback(res);
        } else if (onErrorCallback) {
          onErrorCallback(res.error || '状態取得に失敗しました');
        }
      } finally {
        pollingInFlight = false;
      }
    };

    tick();
    pollTimer = setInterval(tick, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    pollingInFlight = false;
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
    // 自分が参加した記録を抽出（ローカル記録は isMe 付き、クラウド記録は名前一致も補完）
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

    // 新しい順（インデックス0が最新）で連勝計算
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
