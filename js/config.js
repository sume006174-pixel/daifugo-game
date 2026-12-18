/**
 * 大富豪 PWA - 設定・定数・ルール定義・キャラクター定義
 * GitHub Pages 公開対応 / 純粋 JavaScript
 */

// ============================================================
// GAS Webアプリ URL 設定
// Google Apps Script (gas_daifugo_code.txt) をデプロイしたURLを貼り付けると
// 「2〜4人オンライン対戦」および「歴戦100戦の共有保存」が有効になります。
// 未設定（空文字）のままでも 1人CPU対戦 & ローカル歴戦保存で快適に遊べます。
// ============================================================
const API_URL = 'https://script.google.com/macros/s/AKfycbxHkLxJZ9NkewRRRHU8yM2HHrv36uI4U7MuISd-3TxZEHAM-wNJ2mI0QkEvrzhhv6Ii/exec';

const APP_VERSION = 'v1.1';

const STORAGE_KEYS = {
  RULES: 'daifugo_rules_v1',
  CPU_CONFIG: 'daifugo_cpu_config_v1',
  SETTINGS: 'daifugo_settings_v1',
  HISTORY: 'daifugo_history_v1',
  PLAYER_NAME: 'daifugo_player_name_v1',
  ONLINE_SESSION: 'daifugo_online_session_v1',
};

// CPU思考速度プリセット（ミリ秒・見やすさとテンポを両立）
const SPEED_PRESETS = {
  slow:   { id: 'slow',   label: 'ゆっくり', short: '0.6x', playMs: 1200, passMs: 750, clearHoldMs: 1250, specialMs: 1250 },
  normal: { id: 'normal', label: '標準',     short: '1x',   playMs: 750,  passMs: 450, clearHoldMs: 1050, specialMs: 1000 },
  fast:   { id: 'fast',   label: '高速',     short: '2x',   playMs: 350,  passMs: 250, clearHoldMs: 650,  specialMs: 600  },
};

// オンライン対戦時のホスト同期ウェイト（ゲストへの伝播を待つ）
const ONLINE_TIMINGS = {
  POLL_PLAYING_MS: 700,
  POLL_LOBBY_MS: 1100,
  HOST_STEP_WAIT_MS: 1200,
  HOST_CLEAR_HOLD_MS: 1500,
};

// スート定義
const SUITS = ['S', 'H', 'D', 'C'];
const SUIT_SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣', JK: '★' };
const SUIT_COLORS = { S: 'black', H: 'red', D: 'red', C: 'black', JK: 'joker' };

// ランク表示（内部値 3..15, 16=Joker）
const RANK_LABELS = {
  3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
  11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2', 16: 'JOKER',
};

// 階級定義（人数別）
const RANKS_BY_COUNT = {
  4: [
    { id: 'daifugo',   name: '大富豪', icon: '👑', cls: 'rank-daifugo',   theme: 'theme-daifugo' },
    { id: 'fugo',      name: '富豪',   icon: '💎', cls: 'rank-fugo',      theme: 'theme-fugo' },
    { id: 'hinmin',    name: '貧民',   icon: '💧', cls: 'rank-hinmin',    theme: 'theme-hinmin' },
    { id: 'daihinmin', name: '大貧民', icon: '🏚️', cls: 'rank-daihinmin', theme: 'theme-daihinmin' },
  ],
  3: [
    { id: 'daifugo',   name: '大富豪', icon: '👑', cls: 'rank-daifugo',   theme: 'theme-daifugo' },
    { id: 'heimin',    name: '平民',   icon: '🙂', cls: 'rank-heimin',    theme: 'theme-heimin' },
    { id: 'daihinmin', name: '大貧民', icon: '🏚️', cls: 'rank-daihinmin', theme: 'theme-daihinmin' },
  ],
  2: [
    { id: 'daifugo',   name: '大富豪', icon: '👑', cls: 'rank-daifugo',   theme: 'theme-daifugo' },
    { id: 'daihinmin', name: '大貧民', icon: '🏚️', cls: 'rank-daihinmin', theme: 'theme-daihinmin' },
  ],
};

const HEIMIN_RANK = { id: 'heimin', name: '平民', icon: '🙂', cls: 'rank-heimin', theme: 'theme-heimin' };

function getRankInfo(rankId) {
  if (!rankId || rankId === 'heimin') return HEIMIN_RANK;
  for (const list of Object.values(RANKS_BY_COUNT)) {
    const found = list.find(r => r.id === rankId);
    if (found) return found;
  }
  return HEIMIN_RANK;
}

// デフォルトルール（「⭐ おすすめ標準」）
const DEFAULT_RULES = {
  // 1. ゲーム進行
  parentRule: 'diamond3',     // 'diamond3' | 'daihinmin' | 'random'
  finishCardRule: 'clear',    // 'clear' (流す) | 'keep' (残す)
  cardExchange: true,         // カード交換あり/なし

  // 2. ジョーカー
  jokerCount: 2,              // 0 | 1 | 2
  spade3: true,               // スペ3返し

  // 3. 基本役・縛り
  revolution: true,           // 革命（同数字4枚以上）
  stairs: true,               // 階段（同マーク3枚以上連番）
  stairsRevolution: true,     // 階段革命（4枚以上の階段）
  shibari: true,              // しばり（同マーク連続）
  gekishiba: false,           // 激しば（マーク＋連番連続）

  // 4. 特殊カード効果
  eightGiri: true,            // 8切り
  fourDome: false,            // 4止め（8切りを4で止める）
  elevenBack: true,           // 11バック
  sevenPass: false,           // 7渡し
  tenDiscard: false,          // 10捨て
  fiveSkip: false,            // 5スキップ
  nineReverse: false,         // 9リバース
  twelveBomber: false,        // 12ボンバー

  // 5. ペナルティ・階級
  miyakoOchi: true,           // 都落ち
  forbiddenJoker: true,       // 禁止あがり：ジョーカー
  forbiddenTwo: true,         // 禁止あがり：2（革命時は3）
  forbiddenEight: true,       // 禁止あがり：8切り
  forbiddenSpade3: false,     // 禁止あがり：スペ3
  forbiddenSpecial: false,    // 禁止あがり：特殊札（7・10・Q）
};

// ワンタップ ルールプリセット
const RULE_PRESETS = {
  standard: {
    id: 'standard',
    label: '⭐ おすすめ標準',
    desc: '革命・階段・しばり・8切り・11バック・スペ3・都落ちの王道バランス',
    rules: { ...DEFAULT_RULES },
  },
  official: {
    id: 'official',
    label: '👑 連盟公式風',
    desc: 'ジョーカー1枚・革命・階段・しばり・8切り・11バック・スペ3・都落ち・反則厳選',
    rules: {
      parentRule: 'diamond3',
      finishCardRule: 'keep',
      cardExchange: true,
      jokerCount: 1,
      spade3: true,
      revolution: true,
      stairs: true,
      stairsRevolution: true,
      shibari: true,
      gekishiba: false,
      eightGiri: true,
      fourDome: false,
      elevenBack: true,
      sevenPass: false,
      tenDiscard: false,
      fiveSkip: false,
      nineReverse: false,
      twelveBomber: false,
      miyakoOchi: true,
      forbiddenJoker: true,
      forbiddenTwo: true,
      forbiddenEight: true,
      forbiddenSpade3: true,
      forbiddenSpecial: false,
    },
  },
  chaos: {
    id: 'chaos',
    label: '🔥 ハチャメチャ全盛り',
    desc: '7渡し・10捨て・5スキップ・9リバース・12ボンバー・4止め・激しば全部入り！',
    rules: {
      parentRule: 'daihinmin',
      finishCardRule: 'clear',
      cardExchange: true,
      jokerCount: 2,
      spade3: true,
      revolution: true,
      stairs: true,
      stairsRevolution: true,
      shibari: true,
      gekishiba: true,
      eightGiri: true,
      fourDome: true,
      elevenBack: true,
      sevenPass: true,
      tenDiscard: true,
      fiveSkip: true,
      nineReverse: true,
      twelveBomber: true,
      miyakoOchi: true,
      forbiddenJoker: true,
      forbiddenTwo: true,
      forbiddenEight: true,
      forbiddenSpade3: true,
      forbiddenSpecial: true,
    },
  },
};

// ルールカテゴリ定義（設定UI・ルール確認UI共通）
const RULE_CATALOG = [
  {
    category: '1. ゲーム進行',
    items: [
      {
        key: 'parentRule', type: 'select', label: '親決め',
        desc: '最初にカードを出すプレイヤーの決め方',
        options: [
          { value: 'diamond3', label: '♦3所持者' },
          { value: 'daihinmin', label: '大貧民（2戦目〜）' },
          { value: 'random', label: 'ランダム' },
        ],
      },
      {
        key: 'finishCardRule', type: 'select', label: 'あがりカードの扱い',
        desc: '誰かが上がった時に場のカードを流すか残すか',
        options: [
          { value: 'clear', label: '流す' },
          { value: 'keep', label: '残す' },
        ],
      },
      {
        key: 'cardExchange', type: 'toggle', label: 'カード交換',
        desc: '2戦目以降、大貧民↔大富豪で2枚・貧民↔富豪で1枚を交換',
      },
    ],
  },
  {
    category: '2. ジョーカー',
    items: [
      {
        key: 'jokerCount', type: 'select', label: 'ジョーカー枚数',
        desc: 'デッキに入れるジョーカーの枚数（デフォルト2枚＝計54枚）',
        options: [
          { value: 0, label: '0枚' },
          { value: 1, label: '1枚' },
          { value: 2, label: '2枚' },
        ],
      },
      {
        key: 'spade3', type: 'toggle', label: 'スペ3返し',
        chip: '♠3返し',
        desc: 'ジョーカー1枚出しに対して♠3で返して即座に場を流せる',
      },
    ],
  },
  {
    category: '3. 基本役・縛り',
    items: [
      {
        key: 'revolution', type: 'toggle', label: '革命',
        chip: '革命',
        desc: '同じ数字を4枚以上出すと強さが逆転（革命返し対応）',
      },
      {
        key: 'stairs', type: 'toggle', label: '階段',
        chip: '階段',
        desc: '同じマークの3枚以上の連番をまとめて出せる',
      },
      {
        key: 'stairsRevolution', type: 'toggle', label: '階段革命',
        chip: '階段革命',
        desc: '4枚以上の階段を出すと革命が発生する',
      },
      {
        key: 'shibari', type: 'toggle', label: 'しばり',
        chip: 'しばり',
        desc: '同じマークが連続して出ると場が流れるまでそのマークしか出せない',
      },
      {
        key: 'gekishiba', type: 'toggle', label: '激しば',
        chip: '激しば',
        desc: '同じマークかつ連番が連続すると、以降も連番＋同マークのみに縛られる',
      },
    ],
  },
  {
    category: '4. 特殊カード効果',
    items: [
      {
        key: 'eightGiri', type: 'toggle', label: '8切り',
        chip: '8切り',
        desc: '8を出すと強制的に場を流して再び親になれる',
      },
      {
        key: 'fourDome', type: 'toggle', label: '4止め',
        chip: '4止め',
        desc: '8切りに対して同じ枚数の4を出して場流しを阻止できる',
      },
      {
        key: 'elevenBack', type: 'toggle', label: '11バック',
        chip: '11バック',
        desc: 'Jを出すと場が流れるまで一時的に強さが反転する',
      },
      {
        key: 'sevenPass', type: 'toggle', label: '7渡し',
        chip: '7渡し',
        desc: '出した7の枚数分、次のプレイヤーに好きな手札を渡せる',
      },
      {
        key: 'tenDiscard', type: 'toggle', label: '10捨て',
        chip: '10捨て',
        desc: '出した10の枚数分、自分の好きな手札を捨てられる',
      },
      {
        key: 'fiveSkip', type: 'toggle', label: '5スキップ',
        chip: '5スキップ',
        desc: '出した5の枚数分、次のプレイヤーの手番を飛ばす',
      },
      {
        key: 'nineReverse', type: 'toggle', label: '9リバース',
        chip: '9リバース',
        desc: '9を出すと手番の進行方向が逆回りになる',
      },
      {
        key: 'twelveBomber', type: 'toggle', label: '12ボンバー',
        chip: '12ボンバー',
        desc: '出したQの枚数分、選んだ数字を全員の手札から消去する',
      },
    ],
  },
  {
    category: '5. ペナルティ・階級',
    items: [
      {
        key: 'miyakoOchi', type: 'toggle', label: '都落ち',
        chip: '都落ち',
        desc: '前戦の大富豪が1位になれなかった瞬間に大貧民へ転落',
      },
      {
        key: 'forbiddenJoker', type: 'toggle', label: '禁止あがり：ジョーカー',
        chip: 'JK禁',
        desc: 'ジョーカーで上がると反則負け（最下位）',
      },
      {
        key: 'forbiddenTwo', type: 'toggle', label: '禁止あがり：2（革命時は3）',
        chip: '2禁',
        desc: '最強の数札（通常2・革命時3）で上がると反則負け',
      },
      {
        key: 'forbiddenEight', type: 'toggle', label: '禁止あがり：8切り',
        chip: '8禁',
        desc: '8切りで上がると反則負け',
      },
      {
        key: 'forbiddenSpade3', type: 'toggle', label: '禁止あがり：スペ3',
        chip: '♠3禁',
        desc: '♠3で上がると反則負け',
      },
      {
        key: 'forbiddenSpecial', type: 'toggle', label: '禁止あがり：特殊札（7・10・Q）',
        chip: '特殊禁',
        desc: '有効な特殊効果札（7・10・Q）で上がると反則負け',
      },
    ],
  },
];

// CPU強さレベルの説明
const CPU_LEVEL_INFO = {
  1:  { tier: '初級', color: '#38bdf8', desc: 'のんびり入門。出せる札を気ままに出します' },
  2:  { tier: '初級', color: '#38bdf8', desc: '少し落ち着いて弱めの札から出します' },
  3:  { tier: '初級', color: '#2dd4bf', desc: 'ペアも使い始めますが、温存はまだ控えめ' },
  4:  { tier: '中級', color: '#34d399', desc: '弱い札から丁寧に消化し、強い札を少し温存' },
  5:  { tier: '中級', color: '#4ade80', desc: '8切りや革命も狙う、遊びやすい標準レベル' },
  6:  { tier: '中級', color: '#a3e635', desc: 'しばりや特殊効果も織り交ぜて攻めてきます' },
  7:  { tier: '上級', color: '#facc15', desc: '2・JK・8切り・♠3を温存し、反則上がりも回避' },
  8:  { tier: '上級', color: '#fb923c', desc: '特殊札コンボと縛りで主導権を握る実力派' },
  9:  { tier: '上級', color: '#f87171', desc: 'カウンティングと妨害を駆使する手強い上級者' },
  10: { tier: '鬼強', color: '#e879f9', desc: '全札記憶・確定流し逆算・徹底妨害の最強AI！' },
};

// CPUキャラクター定義（親しみやすいSVGアバター付き）
const CPU_CHARACTERS = [
  {
    id: 'arisugawa',
    name: '有栖川',
    title: '華麗なる令嬢',
    accent: '#f472b6',
    bg: '#fdf2f8',
    avatarSvg: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
      <circle cx="32" cy="32" r="30" fill="#fce7f3" stroke="#f472b6" stroke-width="2.5"/>
      <path d="M14 54 C14 40 22 36 32 36 C42 36 50 40 50 54 Z" fill="#ec4899"/>
      <path d="M16 30 C16 14 48 14 48 30 L50 44 C44 40 44 34 44 29 C38 22 26 22 20 29 C20 34 20 40 14 44 Z" fill="#9d174d"/>
      <circle cx="32" cy="30" r="12" fill="#fde6d2"/>
      <path d="M20 27 C23 19 41 19 44 27 C40 23 24 23 20 27 Z" fill="#9d174d"/>
      <circle cx="27.5" cy="30.5" r="1.8" fill="#1f2937"/>
      <circle cx="36.5" cy="30.5" r="1.8" fill="#1f2937"/>
      <circle cx="24.5" cy="33.5" r="2" fill="#fda4af" opacity="0.7"/>
      <circle cx="39.5" cy="33.5" r="2" fill="#fda4af" opacity="0.7"/>
      <path d="M29 35.5 Q32 38 35 35.5" fill="none" stroke="#9d174d" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M25 14 L29 19 L32 13 L35 19 L39 14 L38 21 L26 21 Z" fill="#fbbf24" stroke="#d97706" stroke-width="1"/>
    </svg>`,
  },
  {
    id: 'saionji',
    name: '西園寺',
    title: '冷静な策士',
    accent: '#60a5fa',
    bg: '#eff6ff',
    avatarSvg: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
      <circle cx="32" cy="32" r="30" fill="#dbeafe" stroke="#3b82f6" stroke-width="2.5"/>
      <path d="M14 55 C14 41 22 37 32 37 C42 37 50 41 50 55 Z" fill="#1e3a8a"/>
      <path d="M29 38 L32 46 L35 38 Z" fill="#f8fafc"/>
      <path d="M31 40 L33 40 L32.7 48 L31.3 48 Z" fill="#ef4444"/>
      <circle cx="32" cy="29" r="12" fill="#fce3cc"/>
      <path d="M19 28 C18 15 46 14 45 28 C41 22 36 21 31 23 C26 21 22 23 19 28 Z" fill="#1e293b"/>
      <rect x="23" y="27.5" width="7.5" height="5" rx="1.5" fill="none" stroke="#334155" stroke-width="1.5"/>
      <rect x="33.5" y="27.5" width="7.5" height="5" rx="1.5" fill="none" stroke="#334155" stroke-width="1.5"/>
      <line x1="30.5" y1="30" x2="33.5" y2="30" stroke="#334155" stroke-width="1.4"/>
      <circle cx="26.8" cy="30" r="1.4" fill="#0f172a"/>
      <circle cx="37.2" cy="30" r="1.4" fill="#0f172a"/>
      <path d="M29 35.5 Q32 37 35 35" fill="none" stroke="#475569" stroke-width="1.5" stroke-linecap="round"/>
    </svg>`,
  },
  {
    id: 'ijuin',
    name: '伊集院',
    title: '豪快な勝負師',
    accent: '#fbbf24',
    bg: '#fffbeb',
    avatarSvg: `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
      <circle cx="32" cy="32" r="30" fill="#fef3c7" stroke="#f59e0b" stroke-width="2.5"/>
      <path d="M13 55 C13 41 21 37 32 37 C43 37 51 41 51 55 Z" fill="#0f766e"/>
      <circle cx="32" cy="30" r="12.5" fill="#f7d5b4"/>
      <path d="M18 27 L21 17 L27 21 L32 14 L37 21 L43 17 L46 27 C41 23 23 23 18 27 Z" fill="#7c2d12"/>
      <path d="M24 27 L30 28.5" stroke="#7c2d12" stroke-width="2" stroke-linecap="round"/>
      <path d="M40 27 L34 28.5" stroke="#7c2d12" stroke-width="2" stroke-linecap="round"/>
      <circle cx="27" cy="31" r="1.8" fill="#1c1917"/>
      <circle cx="37" cy="31" r="1.8" fill="#1c1917"/>
      <path d="M27.5 35.5 Q32 39.5 36.5 35.5 Z" fill="#ffffff" stroke="#7c2d12" stroke-width="1.3"/>
    </svg>`,
  },
];

// オンラインプレイヤー用の汎用アバターSVG生成
function getPlayerAvatarSvg(seedIndex = 0) {
  const palettes = [
    { bg: '#dcfce7', stroke: '#10b981', shirt: '#059669', hair: '#1e293b' },
    { bg: '#ede9fe', stroke: '#8b5cf6', shirt: '#7c3aed', hair: '#4c1d95' },
    { bg: '#ffedd5', stroke: '#f97316', shirt: '#ea580c', hair: '#7c2d12' },
    { bg: '#e0f2fe', stroke: '#0ea5e9', shirt: '#0284c7', hair: '#0f172a' },
  ];
  const p = palettes[Math.abs(seedIndex) % palettes.length];
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <circle cx="32" cy="32" r="30" fill="${p.bg}" stroke="${p.stroke}" stroke-width="2.5"/>
    <path d="M14 55 C14 41 22 37 32 37 C42 37 50 41 50 55 Z" fill="${p.shirt}"/>
    <circle cx="32" cy="29" r="12" fill="#fde3cb"/>
    <path d="M19 28 C19 15 45 15 45 28 C40 22 24 22 19 28 Z" fill="${p.hair}"/>
    <circle cx="27.5" cy="30" r="1.8" fill="#0f172a"/>
    <circle cx="36.5" cy="30" r="1.8" fill="#0f172a"/>
    <path d="M28.5 35 Q32 38 35.5 35" fill="none" stroke="#334155" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`;
}

// 有効ルールからチップ一覧を生成
function getActiveRuleChips(rules) {
  const chips = [];
  chips.push(`JK${rules.jokerCount}枚`);
  if (rules.revolution) chips.push('革命');
  if (rules.stairs) chips.push(rules.stairsRevolution ? '階段革命' : '階段');
  if (rules.shibari) chips.push('しばり');
  if (rules.gekishiba) chips.push('激しば');
  if (rules.eightGiri) chips.push(rules.fourDome ? '8切り/4止め' : '8切り');
  if (rules.spade3 && rules.jokerCount > 0) chips.push('♠3返し');
  if (rules.elevenBack) chips.push('11バック');
  if (rules.sevenPass) chips.push('7渡し');
  if (rules.tenDiscard) chips.push('10捨て');
  if (rules.fiveSkip) chips.push('5スキップ');
  if (rules.nineReverse) chips.push('9リバース');
  if (rules.twelveBomber) chips.push('12ボンバー');
  if (rules.miyakoOchi) chips.push('都落ち');
  if (!rules.cardExchange) chips.push('交換なし');
  if (rules.finishCardRule === 'keep') chips.push('あがり残し');
  const bans = [];
  if (rules.forbiddenJoker && rules.jokerCount > 0) bans.push('JK');
  if (rules.forbiddenTwo) bans.push('2');
  if (rules.forbiddenEight && rules.eightGiri) bans.push('8');
  if (rules.forbiddenSpade3 && rules.spade3) bans.push('♠3');
  if (rules.forbiddenSpecial) bans.push('特殊');
  if (bans.length > 0) chips.push(`禁:${bans.join('/')}`);
  return chips;
}

function summarizeRulesShort(rules) {
  const chips = getActiveRuleChips(rules);
  if (chips.length <= 6) return chips.join('・');
  return chips.slice(0, 6).join('・') + ` 他${chips.length - 6}件`;
}
