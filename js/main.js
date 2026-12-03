(function (global) {
  'use strict';

  var G = global.DanchoGame;
  var Config = G.Config;
  var Generator = G.Generator;
  var Bubbles = G.Bubbles;
  var Sound = G.Sound;

  var POPUP_FADE_MS = 180;

  var dom = {};
  var state = {
    phase: 'title', // 'title' | 'ready' | 'active' | 'correct' | 'miss' | 'result'
    streak: 0,
    best: 0,
    currentLevel: 1,
    maxLevel: 1,
    runState: null,
    question: null,
    questionStartAt: 0,
    timeLimitMs: 2500,
    lastDefeatReason: '',
    isNewBest: false,
    timers: [],
    rafId: null,
    popups: {
      left: { visible: false, fading: false, text: '', kindClass: '', fadeTimerId: null, nudgeTimerId: null, nudgeRafId: null },
      right: { visible: false, fading: false, text: '', kindClass: '', fadeTimerId: null, nudgeTimerId: null, nudgeRafId: null }
    },
    toastTimerId: null,
    guideTimers: { left: null, right: null },
    pointer: {
      activeId: null,
      startX: 0,
      startY: 0,
      consumed: false
    }
  };

  function cacheDom() {
    dom.body = document.body;
    dom.speedLines = document.getElementById('speed-lines-svg');
    dom.hudLevel = document.getElementById('hud-level');
    dom.hudBestVal = document.getElementById('hud-best-val');
    dom.hudStreak = document.getElementById('hud-streak');
    dom.btnMute = document.getElementById('btn-mute');
    dom.muteIcon = document.getElementById('mute-icon');
    dom.playArea = document.getElementById('play-area');
    dom.toastBanner = document.getElementById('toast-banner');
    dom.charLeft = document.getElementById('char-left');
    dom.charRight = document.getElementById('char-right');
    dom.popupLeft = document.getElementById('popup-left');
    dom.popupRight = document.getElementById('popup-right');
    dom.bubbleSvg = document.getElementById('bubble-svg');
    dom.flickZone = document.getElementById('flick-zone');
    dom.flickKnob = document.getElementById('flick-knob');
    dom.btnTapLeft = document.getElementById('btn-tap-left');
    dom.btnTapRight = document.getElementById('btn-tap-right');

    dom.screenTitle = document.getElementById('screen-title');
    dom.titleBestVal = document.getElementById('title-best-val');
    dom.btnStart = document.getElementById('btn-start');

    dom.screenResult = document.getElementById('screen-result');
    dom.resultNewBest = document.getElementById('result-new-best');
    dom.resultScore = document.getElementById('result-score');
    dom.resultLevel = document.getElementById('result-level');
    dom.resultBest = document.getElementById('result-best');
    dom.resultTitle = document.getElementById('result-title');
    dom.resultReason = document.getElementById('result-reason');
    dom.btnRetry = document.getElementById('btn-retry');
    dom.btnCopy = document.getElementById('btn-copy');
    dom.btnToTitle = document.getElementById('btn-to-title');
  }

  function loadBest() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(Config.STORAGE_KEY);
      var parsed = parseInt(raw, 10);
      return isNaN(parsed) || parsed < 0 ? 0 : parsed;
    } catch (e) {
      return 0;
    }
  }

  function saveBest(val) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(Config.STORAGE_KEY, String(val));
      }
    } catch (e) {}
  }

  function scheduleTimeout(fn, ms) {
    var id = global.setTimeout(fn, ms);
    state.timers.push(id);
    return id;
  }

  function clearTimers() {
    for (var i = 0; i < state.timers.length; i++) {
      global.clearTimeout(state.timers[i]);
    }
    state.timers = [];
    if (state.rafId !== null) {
      global.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  function clearBubbles() {
    while (dom.bubbleSvg.firstChild) {
      dom.bubbleSvg.removeChild(dom.bubbleSvg.firstChild);
    }
    dom.bubbleSvg.classList.remove('is-urgent');
  }

  function getPopupNode(side) {
    return side === 'left' ? dom.popupLeft : dom.popupRight;
  }

  function resetCharacterPoses(idle, keepPopups) {
    var classes = [
      'is-idle',
      'anim-react-left',
      'anim-react-right',
      'anim-zoom-left',
      'anim-zoom-right',
      'anim-happy',
      'anim-sad-left',
      'anim-sad-right',
      'anim-confused'
    ];
    for (var i = 0; i < classes.length; i++) {
      dom.charLeft.classList.remove(classes[i]);
      dom.charRight.classList.remove(classes[i]);
    }
    if (idle) {
      dom.charLeft.classList.add('is-idle');
      dom.charRight.classList.add('is-idle');
    }
    if (!keepPopups) {
      clearPopup('left', true);
      clearPopup('right', true);
    }
  }

  function clearPopupNudge(ps, node) {
    if (ps.nudgeTimerId !== null) {
      global.clearTimeout(ps.nudgeTimerId);
      ps.nudgeTimerId = null;
    }
    if (ps.nudgeRafId !== null && global.cancelAnimationFrame) {
      global.cancelAnimationFrame(ps.nudgeRafId);
      ps.nudgeRafId = null;
    }
    node.classList.remove('is-nudged');
  }

  function clearPopup(side, immediate) {
    var ps = state.popups[side];
    var node = getPopupNode(side);
    clearPopupNudge(ps, node);

    if (immediate) {
      if (ps.fadeTimerId !== null) {
        global.clearTimeout(ps.fadeTimerId);
        ps.fadeTimerId = null;
      }
      ps.visible = false;
      ps.fading = false;
      ps.text = '';
      ps.kindClass = '';
      node.classList.remove('is-visible', 'is-popped', 'is-narmaya', 'is-seofon', 'is-miss');
      node.textContent = '';
      return;
    }

    if (!ps.visible) {
      return;
    }

    ps.visible = false;
    ps.fading = true;
    node.classList.remove('is-visible', 'is-popped');

    if (ps.fadeTimerId !== null) {
      global.clearTimeout(ps.fadeTimerId);
    }
    ps.fadeTimerId = global.setTimeout(function () {
      ps.fadeTimerId = null;
      if (!ps.visible && ps.fading) {
        ps.fading = false;
        ps.text = '';
        ps.kindClass = '';
        node.textContent = '';
        node.classList.remove('is-narmaya', 'is-seofon', 'is-miss');
      }
    }, POPUP_FADE_MS + 15);
  }

  function showPopup(side, text, kindClass) {
    var ps = state.popups[side];
    var node = getPopupNode(side);
    var resolvedKind = kindClass || ('is-' + (side === 'left' ? 'narmaya' : 'seofon'));

    if (ps.fadeTimerId !== null) {
      global.clearTimeout(ps.fadeTimerId);
      ps.fadeTimerId = null;
    }

    if (ps.visible) {
      if (ps.text === text && ps.kindClass === resolvedKind) {
        return;
      }
      ps.text = text;
      ps.kindClass = resolvedKind;
      node.textContent = text;
      node.classList.remove('is-narmaya', 'is-seofon', 'is-miss');
      node.classList.add(resolvedKind);

      clearPopupNudge(ps, node);
      var triggerNudge = function () {
        ps.nudgeRafId = null;
        if (!ps.visible) return;
        node.classList.add('is-nudged');
        ps.nudgeTimerId = global.setTimeout(function () {
          ps.nudgeTimerId = null;
          node.classList.remove('is-nudged');
        }, 170);
      };
      if (global.requestAnimationFrame) {
        ps.nudgeRafId = global.requestAnimationFrame(triggerNudge);
      } else {
        triggerNudge();
      }
      return;
    }

    ps.visible = true;
    ps.fading = false;
    ps.text = text;
    ps.kindClass = resolvedKind;
    node.textContent = text;
    node.classList.remove('is-narmaya', 'is-seofon', 'is-miss');
    node.classList.add(resolvedKind, 'is-visible', 'is-popped');
  }

  function clearToast() {
    if (state.toastTimerId !== null) {
      global.clearTimeout(state.toastTimerId);
      state.toastTimerId = null;
    }
    dom.toastBanner.classList.remove('is-shown');
  }

  function showToast(text) {
    if (state.toastTimerId !== null) {
      global.clearTimeout(state.toastTimerId);
      state.toastTimerId = null;
    }
    dom.toastBanner.textContent = text;
    dom.toastBanner.classList.add('is-shown');
    state.toastTimerId = global.setTimeout(function () {
      state.toastTimerId = null;
      dom.toastBanner.classList.remove('is-shown');
    }, 1150);
  }

  function updateHud() {
    dom.hudLevel.textContent = 'Lv.' + state.currentLevel;
    dom.hudStreak.textContent = String(state.streak);
    dom.hudBestVal.textContent = String(state.best);
    dom.titleBestVal.textContent = String(state.best);
  }

  function updateMuteButton() {
    dom.muteIcon.textContent = Sound.isMuted() ? '♪OFF' : '♪ON';
  }

  function applyAtmosphere(spec) {
    if (dom.body.getAttribute('data-sky') !== spec.skyTheme) {
      dom.body.setAttribute('data-sky', spec.skyTheme);
    }
    var opacityStr = String(spec.speedLines);
    if (dom.speedLines.style.opacity !== opacityStr) {
      dom.speedLines.style.opacity = opacityStr;
    }
  }

  function applyQuestionReaction(question) {
    var react = question.reaction;
    if (!react) {
      clearPopup('left');
      clearPopup('right');
      return;
    }

    var runReaction = function () {
      if (state.phase !== 'active' || state.question !== question) return;
      var targetEl = react.target === 'left' ? dom.charLeft : dom.charRight;
      if (react.mode === 'intrusion_zoom') {
        targetEl.classList.add(react.target === 'left' ? 'anim-zoom-left' : 'anim-zoom-right');
        showPopup(react.target, react.symbol || '！！');
      } else {
        targetEl.classList.add(react.target === 'left' ? 'anim-react-left' : 'anim-react-right');
        showPopup(react.target, react.symbol || '！');
      }
    };

    if (react.delayMs && react.delayMs > 0) {
      clearPopup('left');
      clearPopup('right');
      scheduleTimeout(runReaction, react.delayMs);
    } else {
      clearPopup(react.target === 'left' ? 'right' : 'left');
      runReaction();
    }
  }

  function tickTimer(now) {
    if (state.phase !== 'active') return;
    var elapsed = now - state.questionStartAt;
    var remainingRatio = 1 - (elapsed / state.timeLimitMs);
    if (remainingRatio <= 0) {
      Bubbles.updateTimerVisual(dom.bubbleSvg, 0);
      handleTimeout();
      return;
    }
    Bubbles.updateTimerVisual(dom.bubbleSvg, remainingRatio);
    state.rafId = global.requestAnimationFrame(tickTimer);
  }

  function startNextQuestion() {
    clearTimers();
    resetCharacterPoses(false, true);
    resetKnobVisual();

    var qNum = state.streak + 1;
    var question = Generator.generateQuestion(state.runState, qNum);
    var spec = question.levelSpec;

    var prevLevel = state.currentLevel;
    state.currentLevel = spec.level;
    if (spec.level > state.maxLevel) {
      state.maxLevel = spec.level;
    }

    applyAtmosphere(spec);
    updateHud();

    if (spec.level > prevLevel) {
      Sound.playLevelUp();
      Sound.setBgmLevel(spec.level);
      showToast('Lv.' + spec.level + ' ' + spec.label + '！');
    } else if (question.type === 'B' && prevLevel < 4) {
      showToast('板挟み問題！文字が大きい方へ！');
    }

    state.question = question;
    state.timeLimitMs = spec.timeLimitMs;
    state.phase = 'active';
    state.questionStartAt = global.performance.now();

    Bubbles.renderQuestion(dom.bubbleSvg, question);
    applyQuestionReaction(question);

    state.rafId = global.requestAnimationFrame(tickTimer);
  }

  function startNewRun() {
    Sound.unlock();
    Sound.setBgmLevel(1);
    Sound.setBgmDuck(false);
    Sound.startBgm();
    Sound.playStart();
    clearTimers();
    clearBubbles();
    clearToast();
    clearGuideLights();
    resetCharacterPoses(false);

    dom.screenTitle.classList.remove('is-visible');
    dom.screenResult.classList.remove('is-visible');

    state.streak = 0;
    state.currentLevel = 1;
    state.maxLevel = 1;
    state.isNewBest = false;
    state.lastDefeatReason = '';
    state.runState = Generator.createRunState();
    state.question = null;
    state.phase = 'ready';

    applyAtmosphere(Config.getLevelSpec(1));
    updateHud();

    scheduleTimeout(startNextQuestion, 220);
  }

  function clearGuideLights() {
    var sides = ['left', 'right'];
    for (var i = 0; i < sides.length; i++) {
      var s = sides[i];
      if (state.guideTimers[s] !== null) {
        global.clearTimeout(state.guideTimers[s]);
        state.guideTimers[s] = null;
      }
    }
    dom.btnTapLeft.classList.remove('is-lit-left');
    dom.btnTapRight.classList.remove('is-lit-right');
  }

  function flashFlickGuide(side) {
    var guide = side === 'left' ? dom.btnTapLeft : dom.btnTapRight;
    var cls = side === 'left' ? 'is-lit-left' : 'is-lit-right';
    if (state.guideTimers[side] !== null) {
      global.clearTimeout(state.guideTimers[side]);
      state.guideTimers[side] = null;
    }
    guide.classList.add(cls);
    state.guideTimers[side] = global.setTimeout(function () {
      state.guideTimers[side] = null;
      guide.classList.remove(cls);
    }, 180);
  }

  function submitAnswer(chosenSide) {
    if (state.phase !== 'active' || !state.question) return;

    clearTimers();
    flashFlickGuide(chosenSide);

    var question = state.question;
    if (chosenSide === question.answer) {
      state.phase = 'correct';
      state.streak += 1;
      if (state.streak > state.best) {
        state.best = state.streak;
        state.isNewBest = true;
        saveBest(state.best);
      }
      updateHud();
      Sound.playCorrect(state.streak);

      resetCharacterPoses(false, true);
      var winnerEl = chosenSide === 'left' ? dom.charLeft : dom.charRight;
      var otherSide = chosenSide === 'left' ? 'right' : 'left';
      var loserEl = otherSide === 'left' ? dom.charLeft : dom.charRight;

      winnerEl.classList.add('anim-happy');
      loserEl.classList.add(otherSide === 'left' ? 'anim-sad-left' : 'anim-sad-right');
      clearPopup(otherSide);
      showPopup(chosenSide, Config.CHARACTERS[chosenSide].badge);

      var intervalMs = Math.max(200, question.levelSpec.intervalMs);
      scheduleTimeout(function () {
        clearBubbles();
      }, Math.min(180, intervalMs));
      scheduleTimeout(startNextQuestion, intervalMs);
    } else {
      triggerMiss(chosenSide, false);
    }
  }

  function handleTimeout() {
    if (state.phase !== 'active' || !state.question) return;
    clearTimers();
    triggerMiss(null, true);
  }

  function triggerMiss(chosenSide, isTimeout) {
    state.phase = 'miss';
    Sound.playMiss();

    var question = state.question;
    state.lastDefeatReason = Config.getDefeatReason(question, chosenSide, isTimeout);

    resetCharacterPoses(false, true);
    Bubbles.highlightAnswer(dom.bubbleSvg, question);

    if (isTimeout) {
      dom.charLeft.classList.add('anim-confused');
      dom.charRight.classList.add('anim-confused');
      showPopup('left', '？', 'is-miss');
      showPopup('right', '？', 'is-miss');
    } else {
      var wrongEl = chosenSide === 'left' ? dom.charLeft : dom.charRight;
      wrongEl.classList.add('anim-confused');
      clearPopup(chosenSide === 'left' ? 'right' : 'left');
      showPopup(chosenSide, '？', 'is-miss');
    }

    // 0.6s freeze to show true tip/answer before Result overlay
    scheduleTimeout(showResultScreen, 600);
  }

  function showResultScreen() {
    state.phase = 'result';
    resetKnobVisual();
    Sound.setBgmDuck(true);

    dom.resultScore.textContent = String(state.streak);
    dom.resultLevel.textContent = 'Lv.' + state.maxLevel;
    dom.resultBest.textContent = state.best + '問';
    dom.resultTitle.textContent = Config.getTitleForStreak(state.streak);
    dom.resultReason.textContent = '敗因：' + state.lastDefeatReason;
    dom.resultNewBest.hidden = !state.isNewBest;
    dom.btnCopy.textContent = '結果をテキストコピー';

    dom.screenResult.classList.add('is-visible');
  }

  function buildShareText() {
    return [
      '【団長ちゃんげーむ】',
      '連続正解：' + state.streak + '問（到達 Lv.' + state.maxLevel + '）',
      '称号：' + Config.getTitleForStreak(state.streak),
      '敗因：' + state.lastDefeatReason,
      'ベスト：' + state.best + '問'
    ].join('\n');
  }

  function copyResultText() {
    var text = buildShareText();
    var onCopied = function () {
      dom.btnCopy.textContent = 'コピーしました！';
      scheduleTimeout(function () {
        if (state.phase === 'result') {
          dom.btnCopy.textContent = '結果をテキストコピー';
        }
      }, 1600);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onCopied).catch(function () {
        fallbackCopy(text);
        onCopied();
      });
    } else {
      fallbackCopy(text);
      onCopied();
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {}
    document.body.removeChild(ta);
  }

  function resetKnobVisual() {
    dom.flickKnob.style.transform = 'translateX(0px)';
  }

  function bindEvents() {
    dom.btnStart.addEventListener('click', startNewRun);
    dom.btnRetry.addEventListener('click', startNewRun);
    dom.btnCopy.addEventListener('click', copyResultText);
    dom.btnToTitle.addEventListener('click', function () {
      clearTimers();
      clearBubbles();
      clearToast();
      clearGuideLights();
      resetCharacterPoses(true);
      state.phase = 'title';
      Sound.setBgmLevel(1);
      Sound.setBgmDuck(true);
      applyAtmosphere(Config.getLevelSpec(1));
      dom.screenResult.classList.remove('is-visible');
      dom.screenTitle.classList.add('is-visible');
    });

    dom.btnMute.addEventListener('click', function () {
      Sound.toggleMute();
      updateMuteButton();
    });

    // Direct tap buttons on flick zone sides (helpful fallback & accessibility)
    dom.btnTapLeft.addEventListener('click', function (e) {
      e.stopPropagation();
      submitAnswer('left');
    });
    dom.btnTapRight.addEventListener('click', function (e) {
      e.stopPropagation();
      submitAnswer('right');
    });

    // Immediate flick detection without waiting for touchend/pointerup
    dom.playArea.addEventListener('pointerdown', function (e) {
      if (state.phase !== 'active') return;
      if (e.target && e.target.closest('button')) return;
      state.pointer.activeId = e.pointerId;
      state.pointer.startX = e.clientX;
      state.pointer.startY = e.clientY;
      state.pointer.consumed = false;
    });

    dom.playArea.addEventListener('pointermove', function (e) {
      if (state.phase !== 'active') return;
      if (state.pointer.activeId !== e.pointerId || state.pointer.consumed) return;

      var dx = e.clientX - state.pointer.startX;
      var dy = e.clientY - state.pointer.startY;
      var clampedKnob = Math.max(-44, Math.min(44, dx));
      dom.flickKnob.style.transform = 'translateX(' + clampedKnob + 'px)';

      if (Math.abs(dx) >= Config.FLICK_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * 0.75) {
        state.pointer.consumed = true;
        submitAnswer(dx < 0 ? 'left' : 'right');
      }
    });

    var endPointer = function (e) {
      if (state.pointer.activeId === e.pointerId) {
        state.pointer.activeId = null;
        state.pointer.consumed = false;
        resetKnobVisual();
      }
    };
    dom.playArea.addEventListener('pointerup', endPointer);
    dom.playArea.addEventListener('pointercancel', endPointer);

    // PC Keyboard controls
    global.addEventListener('keydown', function (e) {
      if (e.repeat) return;
      if (state.phase === 'active') {
        if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
          e.preventDefault();
          submitAnswer('left');
        } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
          e.preventDefault();
          submitAnswer('right');
        }
      } else if (state.phase === 'title' || state.phase === 'result') {
        if (e.code === 'Space' || e.code === 'Enter') {
          e.preventDefault();
          startNewRun();
        }
      }
    });
  }

  function init() {
    cacheDom();
    state.best = loadBest();
    updateHud();
    updateMuteButton();
    applyAtmosphere(Config.getLevelSpec(1));
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
