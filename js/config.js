(function (global) {
  'use strict';

  var STAGE = {
    W: 390,
    H: 450
  };

  var FLICK_THRESHOLD_PX = 26;
  var STORAGE_KEY = 'dancho_game_best_v1';
  var MUTE_STORAGE_KEY = 'dancho_game_muted_v1';

  var CHARACTERS = {
    left: {
      id: 'left',
      name: 'ナルメア',
      themeFill: '#fff2f7',
      themeStroke: '#e26196',
      badge: '♥',
      altBadge: '✿',
      decoyActionText: 'ぴょんぴょんアピール'
    },
    right: {
      id: 'right',
      name: 'シエテ',
      themeFill: '#eefaff',
      themeStroke: '#289fd6',
      badge: '♪',
      altBadge: '✦',
      decoyActionText: 'ドヤ顔アピール'
    }
  };

  // All tip coordinates strictly live on their character's side (left <= 164, right >= 226)
  var TIP_ANCHORS = {
    left: {
      head: { x: 104, y: 224, label: '頭上' },
      mouth: { x: 138, y: 290, label: '口元' },
      outer_shoulder: { x: 34, y: 296, label: '肩横' },
      inner_waist: { x: 164, y: 346, label: '腰横' },
      feet: { x: 102, y: 406, label: '足元' },
      behind_top: { x: 46, y: 238, label: '斜め後ろ' }
    },
    right: {
      head: { x: 284, y: 224, label: '頭上' },
      mouth: { x: 250, y: 290, label: '口元' },
      outer_shoulder: { x: 356, y: 296, label: '肩横' },
      inner_waist: { x: 226, y: 346, label: '腰横' },
      feet: { x: 288, y: 406, label: '足元' },
      behind_top: { x: 344, y: 238, label: '斜め後ろ' }
    }
  };

  var COMMON_LINES = [
    { text: '団長ちゃん！', weight: 55 },
    { text: 'だんちょうちゃーん！', weight: 14 },
    { text: '団長ちゃんっ', weight: 12 },
    { text: 'ねえ、団長ちゃん', weight: 10 },
    { text: 'おーい、団長ちゃん！', weight: 9 }
  ];

  var RARE_LINES = [
    '団長ちゃん、こっちこっち！',
    '団長ちゃん、今いい？',
    '団長ちゃんってば〜',
    'ねぇねぇ団長ちゃん！',
    '団長ちゃん、お願い〜！'
  ];

  var TYPE_B_WEAK_LINES = [
    '団長ちゃん？',
    '……団長ちゃん',
    '……'
  ];

  var LEVEL_6_TIMES = [1200, 1130, 1060, 1000, 950];

  /**
   * Returns level configuration for 1-based questionNumber (= streak + 1).
   * Matches the PLAN.md level curve table.
   */
  function getLevelSpec(questionNumber) {
    var q = Math.max(1, questionNumber | 0);
    if (q <= 3) {
      return {
        level: 1,
        timeLimitMs: 2500,
        intervalMs: 450,
        skyTheme: 'day',
        speedLines: 0,
        label: '素直な呼びかけ'
      };
    }
    if (q <= 7) {
      return {
        level: 2,
        timeLimitMs: 2200,
        intervalMs: 400,
        skyTheme: 'day',
        speedLines: 0,
        label: 'デコイ反応解禁'
      };
    }
    if (q <= 12) {
      return {
        level: 3,
        timeLimitMs: 1900,
        intervalMs: 350,
        skyTheme: 'afternoon',
        speedLines: 0,
        label: '横断・Uターン・先端散らし'
      };
    }
    if (q <= 17) {
      return {
        level: 4,
        timeLimitMs: 1600,
        intervalMs: 300,
        skyTheme: 'afternoon',
        speedLines: 0.15,
        label: 'キャラ偽装＆板挟み解禁'
      };
    }
    if (q <= 23) {
      return {
        level: 5,
        timeLimitMs: 1300,
        intervalMs: 250,
        skyTheme: 'sunset',
        speedLines: 0.45,
        label: '時間差・破線分岐・割り込み'
      };
    }

    var lv = 6 + Math.floor((q - 24) / 5);
    var timeIdx = Math.min(LEVEL_6_TIMES.length - 1, lv - 6);
    var timeLimitMs = Math.max(950, LEVEL_6_TIMES[timeIdx]);
    return {
      level: lv,
      timeLimitMs: timeLimitMs,
      intervalMs: 200,
      skyTheme: lv <= 7 ? 'twilight' : 'night',
      speedLines: Math.min(1, 0.65 + (lv - 6) * 0.1),
      label: '全複合＋リズム崩し'
    };
  }

  /**
   * Returns a humorous title (称号) based on achieved streak.
   */
  function getTitleForStreak(streak) {
    if (streak <= 2) return '寝起きのだんちょー';
    if (streak <= 6) return '団長ちゃん見習い';
    if (streak <= 11) return '空の聞き分けマスター';
    if (streak <= 16) return 'とんがり見極め師';
    if (streak <= 22) return '十天衆と胡蝶の板挟み';
    if (streak <= 29) return '修羅場くぐりの団長ちゃん';
    if (streak <= 34) return '板挟みマエストロ';
    if (streak <= 39) return '全空一の聖徳太子団長';
    if (streak <= 49) return '伝説の「団長ちゃん」';
    if (streak <= 74) return '神話の「団長ちゃん」';
    if (streak <= 99) return '終末すら聞き分ける団長ちゃん';
    return '伝説を超えた、真の「団長ちゃん」';
  }

  /**
   * Returns a specific, funny defeat reason (敗因) based on what tricked the player.
   */
  function getDefeatReason(question, chosenSide, isTimeout) {
    if (!question) {
      return '2人の圧に押し切られて敗北';
    }

    if (question.type === 'B') {
      var winner = CHARACTERS[question.winner];
      var loser = CHARACTERS[question.loser];
      if (isTimeout) {
        return '同時に「団長ちゃん！」と呼ばれて優柔不断フリーズ';
      }
      if (question.tricks && question.tricks.indexOf('sprite_zoom') !== -1) {
        return loser.name + 'のどアップ圧に押されて、小さい声を拾ってしまった';
      }
      if (question.tricks && question.tricks.indexOf('box_invert') !== -1) {
        return loser.name + 'のデカ枠・小文字トラップに幻惑されて敗北';
      }
      if (question.tricks && question.tricks.indexOf('weak_call') !== -1) {
        return loser.name + 'の遠慮がちな小声にうっかり反応してしまった';
      }
      return winner.name + 'の大声を聞き逃し、板挟みで沈没';
    }

    var speaker = CHARACTERS[question.speaker];
    var decoy = CHARACTERS[question.decoy];

    if (isTimeout) {
      if (question.tailType === 'uturn') {
        return 'Uターンする吹き出しの尻尾を追いかけて時間切れ';
      }
      if (question.tailType === 'cross') {
        return '画面を横断する尻尾を目で追って時間切れ';
      }
      return speaker.name + 'の呼びかけに迷っているうちにタイムアウト';
    }

    if (question.stroopDisguise) {
      return decoy.name + '風の偽装カラー＆記号に脳がバグって敗北';
    }
    if (question.reaction && question.reaction.mode === 'intrusion_zoom') {
      return decoy.name + 'の割り込みズーム主張に完全に釣られて敗北';
    }
    if (question.reaction && question.reaction.mode === 'delayed_decoy') {
      return '0.12秒遅れて動いた' + decoy.name + 'に視線を奪われて敗北';
    }
    if (question.tailType === 'branch') {
      return '破線で途切れたダミー分岐のフェイントに引っかかり敗北';
    }
    if (question.tailType === 'uturn') {
      return decoy.name + '側に伸びて急折れするUターン尻尾に釣られて敗北';
    }
    if (question.tailType === 'covered') {
      return '根元を隠した吹き出しのトリックを見抜けず敗北';
    }
    if (question.tailType === 'cross') {
      return decoy.name + '側から伸びた横断吹き出しに反射で反応して敗北';
    }
    if (question.taillessDummy) {
      return decoy.name + 'の尻尾なしダミー吹き出しに釣られて敗北';
    }
    if (question.reaction && question.reaction.mode === 'decoy') {
      return decoy.name + 'の' + decoy.decoyActionText + 'に釣られて敗北';
    }
    return 'うっかり逆の' + (chosenSide ? CHARACTERS[chosenSide].name : decoy.name) + 'へ返事をしてしまった';
  }

  var Config = {
    STAGE: STAGE,
    FLICK_THRESHOLD_PX: FLICK_THRESHOLD_PX,
    STORAGE_KEY: STORAGE_KEY,
    MUTE_STORAGE_KEY: MUTE_STORAGE_KEY,
    CHARACTERS: CHARACTERS,
    TIP_ANCHORS: TIP_ANCHORS,
    COMMON_LINES: COMMON_LINES,
    RARE_LINES: RARE_LINES,
    TYPE_B_WEAK_LINES: TYPE_B_WEAK_LINES,
    getLevelSpec: getLevelSpec,
    getTitleForStreak: getTitleForStreak,
    getDefeatReason: getDefeatReason
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Config;
  } else {
    global.DanchoGame = global.DanchoGame || {};
    global.DanchoGame.Config = Config;
  }
})(typeof window !== 'undefined' ? window : globalThis);
