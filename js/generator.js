(function (global) {
  'use strict';

  var Config = (typeof module !== 'undefined' && module.exports)
    ? require('./config.js')
    : global.DanchoGame.Config;

  function pickRandom(arr, rng) {
    var r = rng || Math.random;
    return arr[Math.floor(r() * arr.length)];
  }

  function pickWeighted(items, rng) {
    var r = rng || Math.random;
    var total = 0;
    for (var i = 0; i < items.length; i++) total += items[i].weight;
    var roll = r() * total;
    var acc = 0;
    for (var j = 0; j < items.length; j++) {
      acc += items[j].weight;
      if (roll <= acc) return items[j].value !== undefined ? items[j].value : items[j];
    }
    var last = items[items.length - 1];
    return last.value !== undefined ? last.value : last;
  }

  function oppositeSide(side) {
    return side === 'left' ? 'right' : 'left';
  }

  function createRunState() {
    return {
      recentSpeakers: [],
      rhythmPlan: null,
      typeBCountInLv4: 0,
      lastTipSlot: null
    };
  }

  function pickSpeaker(runState, level, rng) {
    var r = rng || Math.random;
    var recent = runState.recentSpeakers;

    // Rhythm breaker in Lv6+: occasionally queue 3 identical speakers followed by a sharp flip
    if (level >= 6) {
      if (runState.rhythmPlan && runState.rhythmPlan.length > 0) {
        var planned = runState.rhythmPlan.shift();
        recent.push(planned);
        if (recent.length > 6) recent.shift();
        return planned;
      }
      if (r() < 0.24) {
        var streakSide = r() < 0.5 ? 'left' : 'right';
        var flipSide = oppositeSide(streakSide);
        runState.rhythmPlan = [streakSide, streakSide, flipSide];
        recent.push(streakSide);
        if (recent.length > 6) recent.shift();
        return streakSide;
      }
    }

    // Avoid accidental >3 repeats in normal flow
    var candidate = r() < 0.5 ? 'left' : 'right';
    if (recent.length >= 2 &&
        recent[recent.length - 1] === candidate &&
        recent[recent.length - 2] === candidate) {
      if (level < 6 || r() < 0.75) {
        candidate = oppositeSide(candidate);
      }
    }

    recent.push(candidate);
    if (recent.length > 6) recent.shift();
    return candidate;
  }

  function pickDialogueLine(rng) {
    var r = rng || Math.random;
    if (r() < 0.10) {
      return { text: pickRandom(Config.RARE_LINES, r), isRare: true };
    }
    var picked = pickWeighted(Config.COMMON_LINES, r);
    return { text: picked.text, isRare: false };
  }

  function pickTipSlot(speaker, allowedSlots, runState, rng) {
    var r = rng || Math.random;
    var pool = allowedSlots.slice();
    if (pool.length > 1 && runState.lastTipSlot) {
      pool = pool.filter(function (s) { return s !== runState.lastTipSlot; });
    }
    var slot = pickRandom(pool, r);
    runState.lastTipSlot = slot;
    var anchor = Config.TIP_ANCHORS[speaker][slot];
    return {
      slot: slot,
      x: anchor.x,
      y: anchor.y
    };
  }

  function generateTypeA(runState, questionNumber, levelSpec, rng) {
    var r = rng || Math.random;
    var lv = levelSpec.level;
    var speaker = pickSpeaker(runState, lv, r);
    var decoy = oppositeSide(speaker);
    var lineInfo = pickDialogueLine(r);

    var tailType = 'straight';
    var baseTailForCovered = 'straight';
    var tipSlotInfo;
    var reaction = { mode: 'honest', target: speaker, delayMs: 0, symbol: Config.CHARACTERS[speaker].badge };
    var stroopDisguise = false;
    var taillessDummy = null;

    if (lv === 1) {
      tipSlotInfo = pickTipSlot(speaker, ['head', 'mouth'], runState, r);
      reaction = {
        mode: 'honest',
        target: speaker,
        delayMs: 0,
        symbol: Config.CHARACTERS[speaker].badge
      };
    } else if (lv === 2) {
      tipSlotInfo = pickTipSlot(speaker, ['head', 'mouth'], runState, r);
      var useDecoy2 = r() < 0.65;
      var target2 = useDecoy2 ? decoy : speaker;
      reaction = {
        mode: useDecoy2 ? 'decoy' : 'honest',
        target: target2,
        delayMs: 0,
        symbol: r() < 0.5 ? '！' : Config.CHARACTERS[target2].badge
      };
    } else if (lv === 3) {
      tailType = pickWeighted([
        { value: 'straight', weight: 15 },
        { value: 'cross', weight: 35 },
        { value: 'uturn', weight: 30 },
        { value: 'covered', weight: 20 }
      ], r);
      baseTailForCovered = pickRandom(['straight', 'cross', 'uturn'], r);
      tipSlotInfo = pickTipSlot(
        speaker,
        ['head', 'mouth', 'outer_shoulder', 'inner_waist', 'feet', 'behind_top'],
        runState,
        r
      );
      var useDecoy3 = r() < 0.72;
      var target3 = useDecoy3 ? decoy : speaker;
      reaction = {
        mode: useDecoy3 ? 'decoy' : 'honest',
        target: target3,
        delayMs: 0,
        symbol: r() < 0.45 ? '！' : Config.CHARACTERS[target3].badge
      };
    } else if (lv === 4) {
      tailType = pickWeighted([
        { value: 'straight', weight: 12 },
        { value: 'cross', weight: 33 },
        { value: 'uturn', weight: 33 },
        { value: 'covered', weight: 22 }
      ], r);
      baseTailForCovered = pickRandom(['cross', 'uturn'], r);
      tipSlotInfo = pickTipSlot(
        speaker,
        ['head', 'mouth', 'outer_shoulder', 'inner_waist', 'feet', 'behind_top'],
        runState,
        r
      );
      var useDecoy4 = r() < 0.78;
      var target4 = useDecoy4 ? decoy : speaker;
      reaction = {
        mode: useDecoy4 ? 'decoy' : 'honest',
        target: target4,
        delayMs: 0,
        symbol: r() < 0.4 ? '！' : Config.CHARACTERS[target4].badge
      };
      stroopDisguise = r() < 0.58;
      if (r() < 0.45) {
        taillessDummy = {
          side: decoy,
          kind: r() < 0.5 ? 'cloud' : 'oval',
          text: r() < 0.4 ? '……？' : '団長ちゃん！'
        };
      }
    } else {
      // Lv5 and Lv6+
      var comboBoost = lv >= 6 ? Math.min(0.25, (lv - 5) * 0.05) : 0;
      tailType = pickWeighted([
        { value: 'straight', weight: 8 },
        { value: 'cross', weight: 22 },
        { value: 'uturn', weight: 26 },
        { value: 'covered', weight: 16 },
        { value: 'branch', weight: 28 }
      ], r);
      baseTailForCovered = pickRandom(['cross', 'uturn'], r);
      tipSlotInfo = pickTipSlot(
        speaker,
        ['head', 'mouth', 'outer_shoulder', 'inner_waist', 'feet', 'behind_top'],
        runState,
        r
      );

      var reactMode = pickWeighted([
        { value: 'intrusion_zoom', weight: 34 },
        { value: 'delayed_decoy', weight: 32 },
        { value: 'decoy', weight: 24 },
        { value: 'honest', weight: 10 }
      ], r);

      var rTarget = reactMode === 'honest' ? speaker : decoy;
      reaction = {
        mode: reactMode,
        target: rTarget,
        delayMs: reactMode === 'delayed_decoy' ? 120 : 0,
        symbol: reactMode === 'intrusion_zoom' ? '！！' : (r() < 0.5 ? '！' : Config.CHARACTERS[rTarget].badge)
      };

      stroopDisguise = r() < (0.60 + comboBoost);
      if (r() < (0.42 + comboBoost)) {
        taillessDummy = {
          side: decoy,
          kind: r() < 0.55 ? 'cloud' : 'oval',
          text: r() < 0.4 ? 'ねぇねぇ' : '団長ちゃんっ'
        };
      }
    }

    var bubbleTheme = 'neutral';
    if (lv === 1) {
      bubbleTheme = speaker;
    } else if (stroopDisguise) {
      bubbleTheme = decoy;
    } else if (lv >= 4 && r() < 0.25) {
      bubbleTheme = speaker;
    }

    return {
      id: questionNumber,
      type: 'A',
      level: lv,
      levelSpec: levelSpec,
      answer: speaker,
      speaker: speaker,
      decoy: decoy,
      line: lineInfo.text,
      isRareLine: lineInfo.isRare,
      tailType: tailType,
      baseTailForCovered: baseTailForCovered,
      tip: tipSlotInfo,
      reaction: reaction,
      stroopDisguise: stroopDisguise,
      bubbleTheme: bubbleTheme,
      taillessDummy: taillessDummy
    };
  }

  function generateTypeB(runState, questionNumber, levelSpec, rng) {
    var r = rng || Math.random;
    var lv = levelSpec.level;
    var winner = pickSpeaker(runState, lv, r);
    var loser = oppositeSide(winner);

    // Strictly guarantee winnerFontSize / loserFontSize >= 1.4 (here 28..33 vs 14..17 => >= 1.64x)
    var winnerFontSize = 28 + Math.floor(r() * 6); // 28..33
    var loserFontSize = 14 + Math.floor(r() * 4);  // 14..17

    var allTricks = ['sprite_zoom', 'box_invert', 'weak_call'];
    var tricks = [];
    var firstTrick = pickRandom(allTricks, r);
    tricks.push(firstTrick);

    if (lv >= 5 && r() < 0.55) {
      var remaining = allTricks.filter(function (t) { return t !== firstTrick; });
      tricks.push(pickRandom(remaining, r));
    }

    var hasZoom = tricks.indexOf('sprite_zoom') !== -1;
    var hasBoxInvert = tricks.indexOf('box_invert') !== -1;
    var hasWeakCall = tricks.indexOf('weak_call') !== -1;

    var winnerLine = r() < 0.7 ? '団長ちゃん！' : '団長ちゃんっ';
    var loserLine = hasWeakCall ? pickRandom(Config.TYPE_B_WEAK_LINES, r) : '団長ちゃん';

    var winnerBox = hasBoxInvert
      ? { w: 146, h: 66 }
      : { w: 162, h: 86 };
    var loserBox = hasBoxInvert
      ? { w: 170, h: 96 }
      : { w: 148, h: 64 };

    var reaction = hasZoom
      ? { mode: 'intrusion_zoom', target: loser, delayMs: 0, symbol: '！！！' }
      : { mode: 'decoy', target: loser, delayMs: 0, symbol: '！' };

    return {
      id: questionNumber,
      type: 'B',
      level: lv,
      levelSpec: levelSpec,
      answer: winner,
      winner: winner,
      loser: loser,
      winnerFontSize: winnerFontSize,
      loserFontSize: loserFontSize,
      winnerLine: winnerLine,
      loserLine: loserLine,
      winnerBox: winnerBox,
      loserBox: loserBox,
      tricks: tricks,
      reaction: reaction,
      tip: {
        slot: 'head',
        x: Config.TIP_ANCHORS[winner].head.x,
        y: Config.TIP_ANCHORS[winner].head.y
      }
    };
  }

  function generateQuestion(runState, questionNumber, rng) {
    var r = rng || Math.random;
    var state = runState || createRunState();
    var spec = Config.getLevelSpec(questionNumber);
    var lv = spec.level;

    var useTypeB = false;
    if (lv === 4) {
      // Ensure players get to experience Type B at least once in Lv4 (Q13..17)
      if (questionNumber === 16 && state.typeBCountInLv4 === 0) {
        useTypeB = true;
      } else {
        useTypeB = r() < 0.22;
      }
      if (useTypeB) state.typeBCountInLv4 += 1;
    } else if (lv >= 5) {
      useTypeB = r() < 0.30;
    }

    if (useTypeB) {
      return generateTypeB(state, questionNumber, spec, r);
    }
    return generateTypeA(state, questionNumber, spec, r);
  }

  var Generator = {
    createRunState: createRunState,
    generateQuestion: generateQuestion
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Generator;
  } else {
    global.DanchoGame = global.DanchoGame || {};
    global.DanchoGame.Generator = Generator;
  }
})(typeof window !== 'undefined' ? window : globalThis);
