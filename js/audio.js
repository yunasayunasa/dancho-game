(function (global) {
  'use strict';

  var Config = (typeof module !== 'undefined' && module.exports)
    ? require('./config.js')
    : global.DanchoGame.Config;

  var ctx = null;
  var muted = false;

  try {
    muted = global.localStorage && global.localStorage.getItem(Config.MUTE_STORAGE_KEY) === '1';
  } catch (e) {
    muted = false;
  }

  // BGM state
  var bgmWanted = false;
  var bgmPlaying = false;
  var bgmDucked = false;
  var bgmLevel = 1;
  var bgmGain = null;
  var bgmFilter = null;
  var schedulerId = null;
  var currentStep = 0;
  var nextNoteTime = 0;

  var BGM_GAIN_NORMAL = 0.85;
  var BGM_GAIN_DUCKED = 0.48;
  var LOOKAHEAD_SEC = 0.12;
  var SCHEDULER_MS = 30;
  var LOOP_STEPS = 64; // 8 bars * 8 eighth-notes

  // 8-bar cheerful C-major minigame progression:
  // C | G | Am | F->G | F | C | Dm | G7
  var MELODY_MIDI = [
    // Bar 1 (C)
    76, 0, 79, 76, 72, 74, 76, 0,
    // Bar 2 (G)
    74, 0, 79, 74, 71, 74, 76, 74,
    // Bar 3 (Am)
    72, 0, 76, 72, 69, 72, 76, 79,
    // Bar 4 (F -> G)
    77, 76, 74, 72, 74, 0, 79, 0,
    // Bar 5 (F)
    81, 0, 79, 77, 76, 77, 79, 0,
    // Bar 6 (C)
    76, 0, 72, 74, 76, 79, 84, 0,
    // Bar 7 (Dm)
    81, 79, 77, 74, 77, 0, 76, 74,
    // Bar 8 (G7)
    79, 0, 74, 77, 76, 74, 71, 74
  ];

  // Offbeat light chord accompaniment (2 notes per offbeat step)
  var CHORD_BY_BAR = [
    [64, 67], // C
    [62, 67], // G
    [64, 69], // Am
    null,     // F -> G handled per half-bar
    [65, 69], // F
    [64, 67], // C
    [62, 65], // Dm
    null      // G7 handled per half-bar
  ];

  var BASS_MIDI = new Array(LOOP_STEPS);
  (function initBassPattern() {
    for (var i = 0; i < LOOP_STEPS; i++) {
      BASS_MIDI[i] = 0;
    }
    BASS_MIDI[0] = 48; BASS_MIDI[4] = 55;   // C3 - G3
    BASS_MIDI[8] = 43; BASS_MIDI[12] = 50;  // G2 - D3
    BASS_MIDI[16] = 45; BASS_MIDI[20] = 52; // A2 - E3
    BASS_MIDI[24] = 41; BASS_MIDI[28] = 43; // F2 - G2
    BASS_MIDI[32] = 41; BASS_MIDI[36] = 48; // F2 - C3
    BASS_MIDI[40] = 48; BASS_MIDI[44] = 55; // C3 - G3
    BASS_MIDI[48] = 50; BASS_MIDI[52] = 45; // D3 - A2
    BASS_MIDI[56] = 43; BASS_MIDI[60] = 50; BASS_MIDI[62] = 47; // G2 - D3 - B2 pickup
  })();

  function syncPlayingFlag(val) {
    bgmPlaying = Boolean(val);
    global.__bgmPlaying = bgmPlaying;
  }

  syncPlayingFlag(false);

  function isPageHidden() {
    return typeof document !== 'undefined' &&
      (document.hidden === true || document.visibilityState === 'hidden');
  }

  function midiToFreq(midi, semitoneShift) {
    return 440 * Math.pow(2, (midi + (semitoneShift || 0) - 69) / 12);
  }

  function getBgmParams() {
    var lv = Math.max(1, bgmLevel | 0);
    var bpm = 132 + Math.min(7, lv - 1) * 4;
    var semitoneShift = lv >= 6 ? 2 : (lv >= 4 ? 1 : 0);
    return {
      stepSec: 60 / bpm / 2, // eighth note duration
      semitoneShift: semitoneShift
    };
  }

  function ensureContext() {
    if (muted) return null;
    if (!ctx) {
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(function () {});
    }
    return ctx;
  }

  function ensureBgmBus(ac) {
    if (!ac) return null;
    if (!bgmFilter) {
      bgmFilter = ac.createBiquadFilter();
      bgmFilter.type = 'lowpass';
      bgmFilter.frequency.value = 2600;
      bgmFilter.Q.value = 0.7;
    }
    if (!bgmGain) {
      bgmGain = ac.createGain();
      bgmGain.gain.setValueAtTime(0.0001, ac.currentTime);
      bgmFilter.connect(bgmGain);
      bgmGain.connect(ac.destination);
    }
    return bgmFilter;
  }

  function applyBgmGain(immediate) {
    if (!ctx || !bgmGain) return;
    var target = (muted || !bgmWanted || !bgmPlaying)
      ? 0.0001
      : (bgmDucked ? BGM_GAIN_DUCKED : BGM_GAIN_NORMAL);
    var now = ctx.currentTime;
    try {
      if (immediate) {
        bgmGain.gain.cancelScheduledValues(now);
        bgmGain.gain.setValueAtTime(target, now);
      } else {
        bgmGain.gain.setTargetAtTime(target, now, 0.04);
      }
    } catch (e) {}
  }

  function scheduleBgmVoice(ac, freq, startTime, durationSec, oscType, peakVol) {
    if (!bgmFilter) return;
    var osc = ac.createOscillator();
    var env = ac.createGain();
    osc.type = oscType;
    osc.frequency.setValueAtTime(freq, startTime);

    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakVol, startTime + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    osc.connect(env);
    env.connect(bgmFilter);

    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.02);
  }

  function getChordForStep(step) {
    if (step % 2 === 0) return null; // offbeats only
    var bar = Math.floor(step / 8);
    var inBar = step % 8;
    if (bar === 3) {
      return inBar < 4 ? [65, 69] : [62, 67];
    }
    if (bar === 7) {
      return inBar < 4 ? [62, 65] : [65, 67];
    }
    return CHORD_BY_BAR[bar];
  }

  function scheduleStep(ac, step, time, params) {
    var shift = params.semitoneShift;
    var stepSec = params.stepSec;

    var mel = MELODY_MIDI[step];
    if (mel) {
      var nextStep = (step + 1) % LOOP_STEPS;
      var hold = MELODY_MIDI[nextStep] === 0 ? stepSec * 1.55 : stepSec * 0.85;
      scheduleBgmVoice(ac, midiToFreq(mel, shift), time, hold, 'triangle', 0.032);
    }

    var chord = getChordForStep(step);
    if (chord) {
      for (var i = 0; i < chord.length; i++) {
        scheduleBgmVoice(ac, midiToFreq(chord[i], shift), time, stepSec * 0.65, 'sine', 0.015);
      }
    }

    var bass = BASS_MIDI[step];
    if (bass) {
      scheduleBgmVoice(ac, midiToFreq(bass, shift), time, stepSec * 1.6, 'sine', 0.034);
    }
  }

  function stopScheduler() {
    if (schedulerId !== null) {
      global.clearInterval(schedulerId);
      schedulerId = null;
    }
  }

  function schedulerTick() {
    if (muted || !bgmWanted || isPageHidden() || !ctx) {
      pauseBgmInternal();
      return;
    }
    if (ctx.state !== 'running') {
      return;
    }
    var now = ctx.currentTime;
    if (nextNoteTime < now - 0.5 || nextNoteTime === 0) {
      nextNoteTime = now + 0.04;
    }
    var params = getBgmParams();
    while (nextNoteTime < now + LOOKAHEAD_SEC) {
      scheduleStep(ctx, currentStep, nextNoteTime, params);
      nextNoteTime += params.stepSec;
      currentStep = (currentStep + 1) % LOOP_STEPS;
    }
  }

  function startScheduler() {
    if (schedulerId !== null) return;
    if (ctx) {
      nextNoteTime = ctx.currentTime + 0.04;
    }
    schedulerId = global.setInterval(schedulerTick, SCHEDULER_MS);
    schedulerTick();
  }

  function pauseBgmInternal() {
    stopScheduler();
    syncPlayingFlag(false);
    applyBgmGain(false);
  }

  function startBgm() {
    bgmWanted = true;
    if (muted || isPageHidden()) {
      pauseBgmInternal();
      return false;
    }
    var ac = ensureContext();
    if (!ac) {
      syncPlayingFlag(false);
      return false;
    }
    ensureBgmBus(ac);
    syncPlayingFlag(true);
    applyBgmGain(false);
    startScheduler();
    return true;
  }

  function stopBgm() {
    bgmWanted = false;
    pauseBgmInternal();
  }

  function setBgmLevel(level) {
    var lv = Math.max(1, (level | 0) || 1);
    bgmLevel = lv;
  }

  function setBgmDuck(ducked) {
    bgmDucked = Boolean(ducked);
    applyBgmGain(false);
  }

  function isBgmPlaying() {
    return bgmPlaying;
  }

  function tone(freq, durationSec, type, volume, delaySec, endFreq) {
    var ac = ensureContext();
    if (!ac) return;
    var now = ac.currentTime + (delaySec || 0);
    var osc = ac.createOscillator();
    var gain = ac.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + durationSec);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume || 0.12, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  function playStart() {
    tone(523.25, 0.09, 'triangle', 0.10, 0);
    tone(659.25, 0.11, 'triangle', 0.10, 0.06);
  }

  function playCorrect(streak) {
    var semitoneBoost = Math.min(10, Math.floor((streak || 0) / 3));
    var base = 523.25 * Math.pow(2, semitoneBoost / 12);
    tone(base, 0.08, 'triangle', 0.11, 0);
    tone(base * 1.25, 0.11, 'sine', 0.11, 0.045);
  }

  function playMiss() {
    tone(240, 0.18, 'sawtooth', 0.09, 0, 145);
    tone(165, 0.24, 'square', 0.07, 0.10, 105);
  }

  function playLevelUp() {
    tone(587.33, 0.08, 'triangle', 0.10, 0);
    tone(739.99, 0.08, 'triangle', 0.10, 0.06);
    tone(880.0, 0.14, 'triangle', 0.12, 0.12);
  }

  function isMuted() {
    return muted;
  }

  function toggleMute() {
    muted = !muted;
    try {
      if (global.localStorage) {
        global.localStorage.setItem(Config.MUTE_STORAGE_KEY, muted ? '1' : '0');
      }
    } catch (e) {}

    if (muted) {
      pauseBgmInternal();
      if (ctx && ctx.state === 'running' && ctx.suspend) {
        ctx.suspend().catch(function () {});
      }
    } else if (bgmWanted && !isPageHidden()) {
      startBgm();
    }
    return muted;
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
      if (isPageHidden()) {
        pauseBgmInternal();
        if (ctx && ctx.state === 'running' && ctx.suspend) {
          ctx.suspend().catch(function () {});
        }
      } else if (bgmWanted && !muted) {
        startBgm();
      }
    });
  }

  var Sound = {
    unlock: ensureContext,
    startBgm: startBgm,
    stopBgm: stopBgm,
    setBgmLevel: setBgmLevel,
    setBgmDuck: setBgmDuck,
    isBgmPlaying: isBgmPlaying,
    playStart: playStart,
    playCorrect: playCorrect,
    playMiss: playMiss,
    playLevelUp: playLevelUp,
    isMuted: isMuted,
    toggleMute: toggleMute
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Sound;
  } else {
    global.DanchoGame = global.DanchoGame || {};
    global.DanchoGame.Sound = Sound;
  }
})(typeof window !== 'undefined' ? window : globalThis);
