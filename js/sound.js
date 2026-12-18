/**
 * Web Audio API 効果音エンジン（外部音声ファイル不要・iPhone Safari自動アンロック対応）
 */

const SoundFX = (() => {
  let ctx = null;
  let muted = false;

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}');
    if (typeof saved.muted === 'boolean') muted = saved.muted;
  } catch (_) {}

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function unlock() {
    const c = ensureCtx();
    if (!c) return;
    try {
      const buf = c.createBuffer(1, 1, 22050);
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      src.start(0);
    } catch (_) {}
  }

  function isMuted() {
    return muted;
  }

  function setMuted(val) {
    muted = Boolean(val);
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}');
      saved.muted = muted;
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(saved));
    } catch (_) {}
  }

  function tone(freq, duration, { type = 'sine', gain = 0.14, delay = 0, freqEnd = null } = {}) {
    const c = ensureCtx();
    if (!c) return;
    const t0 = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (freqEnd !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + duration);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  function noiseBurst(duration, { gain = 0.12, delay = 0, highpass = 800 } = {}) {
    const c = ensureCtx();
    if (!c) return;
    const t0 = c.currentTime + delay;
    const len = Math.max(1, Math.floor(c.sampleRate * duration));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(highpass, t0);
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(c.destination);
    src.start(t0);
  }

  return {
    unlock,
    isMuted,
    setMuted,

    select() {
      tone(680, 0.055, { type: 'triangle', gain: 0.09, freqEnd: 880 });
    },

    deselect() {
      tone(540, 0.05, { type: 'triangle', gain: 0.07, freqEnd: 410 });
    },

    playCard(count = 1) {
      noiseBurst(0.05, { gain: 0.08, highpass: 1400 });
      tone(320 + Math.min(count, 4) * 55, 0.08, { type: 'triangle', gain: 0.12, freqEnd: 180 });
    },

    pass() {
      tone(290, 0.11, { type: 'sine', gain: 0.08, freqEnd: 190 });
    },

    clearTable() {
      tone(523.25, 0.09, { type: 'sine', gain: 0.08 });
      tone(659.25, 0.11, { type: 'sine', gain: 0.08, delay: 0.05 });
    },

    cutin(kind) {
      switch (kind) {
        case 'revolution':
          noiseBurst(0.28, { gain: 0.16, highpass: 350 });
          tone(146.8, 0.45, { type: 'sawtooth', gain: 0.14, freqEnd: 293.6 });
          tone(220, 0.42, { type: 'sawtooth', gain: 0.12, delay: 0.06, freqEnd: 440 });
          tone(587.3, 0.35, { type: 'triangle', gain: 0.15, delay: 0.16 });
          break;
        case 'eightGiri':
          noiseBurst(0.12, { gain: 0.18, highpass: 2200 });
          tone(980, 0.16, { type: 'sawtooth', gain: 0.13, freqEnd: 260 });
          tone(1320, 0.12, { type: 'triangle', gain: 0.11, delay: 0.06, freqEnd: 660 });
          break;
        case 'fourDome':
          tone(220, 0.14, { type: 'square', gain: 0.12, freqEnd: 165 });
          tone(440, 0.18, { type: 'triangle', gain: 0.12, delay: 0.08 });
          break;
        case 'spade3':
          tone(587.3, 0.12, { type: 'triangle', gain: 0.14 });
          tone(880, 0.14, { type: 'triangle', gain: 0.15, delay: 0.08 });
          tone(1174.6, 0.28, { type: 'sine', gain: 0.16, delay: 0.16 });
          break;
        case 'elevenBack':
          tone(740, 0.16, { type: 'sine', gain: 0.12, freqEnd: 370 });
          tone(370, 0.18, { type: 'triangle', gain: 0.12, delay: 0.1, freqEnd: 740 });
          break;
        case 'sevenPass':
        case 'tenDiscard':
          tone(523.25, 0.1, { type: 'triangle', gain: 0.12 });
          tone(783.99, 0.16, { type: 'triangle', gain: 0.13, delay: 0.07 });
          break;
        case 'fiveSkip':
        case 'nineReverse':
          tone(440, 0.1, { type: 'sine', gain: 0.11, freqEnd: 660 });
          tone(660, 0.14, { type: 'sine', gain: 0.11, delay: 0.07, freqEnd: 523 });
          break;
        case 'twelveBomber':
          noiseBurst(0.32, { gain: 0.22, highpass: 180 });
          tone(130, 0.34, { type: 'sawtooth', gain: 0.16, freqEnd: 42 });
          break;
        case 'miyako':
          tone(466.16, 0.18, { type: 'sawtooth', gain: 0.12 });
          tone(392.0, 0.18, { type: 'sawtooth', gain: 0.12, delay: 0.14 });
          tone(293.66, 0.36, { type: 'sawtooth', gain: 0.13, delay: 0.28, freqEnd: 220 });
          break;
        case 'foul':
          tone(185, 0.2, { type: 'square', gain: 0.12 });
          tone(145, 0.32, { type: 'square', gain: 0.13, delay: 0.16 });
          break;
        case 'daifugo':
          [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
            tone(f, idx === 3 ? 0.42 : 0.14, { type: 'triangle', gain: 0.15, delay: idx * 0.08 });
          });
          break;
        default:
          tone(600, 0.12, { type: 'triangle', gain: 0.1 });
      }
    },
  };
})();
