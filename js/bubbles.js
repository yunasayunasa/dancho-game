(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var INK_COLOR = '#3a251c';
  var FONT_FAMILY = '"Hiragino Maru Gothic ProN", "Yu Gothic", "Meiryo", sans-serif';

  var Config = (typeof module !== 'undefined' && module.exports)
    ? require('./config.js')
    : global.DanchoGame.Config;

  var TYPE_A_PAD_X = 18;
  var TYPE_A_STROKE = 4;
  var TYPE_A_RING_INSET = 4.2;
  var TYPE_A_RING_STROKE = 3.2;

  var TYPE_B_PAD_X = 17;
  var TYPE_B_PAD_Y = 14;
  var TYPE_B_STROKE = 3.6;
  var TYPE_B_RING_INSET = 3.5;
  var TYPE_B_RING_STROKE = 2.8;

  var DUMMY_OVAL_PAD_X = 18;
  var DUMMY_CLOUD_PAD_X = 22;

  var _measureCanvasCtx = null;

  function el(tag, attrs, textContent) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      var keys = Object.keys(attrs);
      for (var i = 0; i < keys.length; i++) {
        node.setAttribute(keys[i], String(attrs[keys[i]]));
      }
    }
    if (textContent !== undefined) {
      node.textContent = textContent;
    }
    return node;
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function dist(a, b) {
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function normalize(v) {
    var len = Math.sqrt(v.x * v.x + v.y * v.y);
    if (len < 1e-6) return { x: 0, y: 1 };
    return { x: v.x / len, y: v.y / len };
  }

  function fmt(n) {
    return Number(n).toFixed(2);
  }

  /**
   * Measures rendered width of Japanese/mixed text at a given fontSize.
   * Uses live connected SVG DOM first, then Canvas 2D, then conservative CJK estimation.
   */
  function measureTextWidth(svgEl, text, fontSize, isSoftFont) {
    var str = String(text || '');
    if (!str.length) return 0;
    var weight = isSoftFont ? '800' : '900';
    var letterSpacingEm = isSoftFont ? 0.04 : 0.01;

    if (svgEl && svgEl.isConnected && typeof document !== 'undefined') {
      var probe = el('text', {
        x: -9999,
        y: -9999,
        opacity: '0',
        'font-size': fmt(fontSize),
        'font-weight': weight,
        'letter-spacing': letterSpacingEm + 'em',
        'font-family': FONT_FAMILY
      }, str);
      svgEl.appendChild(probe);
      var w = 0;
      try {
        var computed = typeof probe.getComputedTextLength === 'function' ? probe.getComputedTextLength() : 0;
        var bboxW = typeof probe.getBBox === 'function' ? probe.getBBox().width : 0;
        w = Math.max(computed, bboxW);
      } catch (e) {
        w = 0;
      }
      svgEl.removeChild(probe);
      if (w > 0) return w;
    }

    if (typeof document !== 'undefined') {
      if (!_measureCanvasCtx) {
        var c = document.createElement('canvas');
        _measureCanvasCtx = c.getContext ? c.getContext('2d') : null;
      }
      if (_measureCanvasCtx) {
        _measureCanvasCtx.font = weight + ' ' + fontSize + 'px ' + FONT_FAMILY;
        var baseW = _measureCanvasCtx.measureText(str).width;
        if (baseW > 0) {
          var spacingPx = str.length > 1 ? (str.length - 1) * fontSize * letterSpacingEm : 0;
          return baseW + spacingPx;
        }
      }
    }

    // Conservative CJK-aware fallback (used in headless Node checks)
    var est = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      var isHalf = code <= 0x00ff || (code >= 0xff61 && code <= 0xff9f);
      est += fontSize * (isHalf ? 0.62 : 1.04);
    }
    if (str.length > 1) {
      est += (str.length - 1) * fontSize * letterSpacingEm;
    }
    return est;
  }

  /**
   * Evaluates cubic Bezier point, first derivative, and second derivative at t in [0, 1].
   */
  function evalCubic(seg, t) {
    var mt = 1 - t;
    var mt2 = mt * mt;
    var t2 = t * t;
    var p0 = seg.p0;
    var p1 = seg.p1;
    var p2 = seg.p2;
    var p3 = seg.p3;

    var x = mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x;
    var y = mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y;

    var dx = 3 * mt2 * (p1.x - p0.x) + 6 * mt * t * (p2.x - p1.x) + 3 * t2 * (p3.x - p2.x);
    var dy = 3 * mt2 * (p1.y - p0.y) + 6 * mt * t * (p2.y - p1.y) + 3 * t2 * (p3.y - p2.y);

    var ddx = 6 * mt * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x);
    var ddy = 6 * mt * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y);

    return {
      x: x,
      y: y,
      dx: dx,
      dy: dy,
      ddx: ddx,
      ddy: ddy
    };
  }

  /**
   * Samples 1 or 2 C1-continuous cubic Bezier spine segments and returns left/right
   * edge knot arrays + tangents with curvature-clamped inner offsets.
   */
  function sampleSpineEdges(segments, halfBase, tipHalfWidth) {
    var samples = [];
    var endHalfW = tipHalfWidth || 0;

    for (var s = 0; s < segments.length; s++) {
      var seg = segments[s];
      var steps = seg.steps || 12;
      var startIdx = s === 0 ? 0 : 1;
      for (var i = startIdx; i <= steps; i++) {
        var t = i / steps;
        var ev = evalCubic(seg, t);
        samples.push({
          x: ev.x,
          y: ev.y,
          dx: ev.dx,
          dy: ev.dy,
          ddx: ev.ddx,
          ddy: ev.ddy,
          isKnot: (i === 0 || i === steps || i % 2 === 0)
        });
      }
    }

    var n = samples.length;
    var cumLen = [0];
    for (var k = 1; k < n; k++) {
      cumLen[k] = cumLen[k - 1] + dist(samples[k - 1], samples[k]);
    }
    var totalLen = Math.max(1, cumLen[n - 1]);

    var rightPts = [];
    var leftPts = [];

    for (var j = 0; j < n; j++) {
      var sm = samples[j];
      var f = cumLen[j] / totalLen;
      var w = endHalfW + (halfBase - endHalfW) * Math.pow(Math.max(0, 1 - f), 1.2);
      if (j === n - 1) w = endHalfW;

      var tan;
      if (j === 0 && segments[0].lockStartTan) {
        tan = normalize(segments[0].lockStartTan);
      } else if (Math.hypot(sm.dx, sm.dy) > 1e-4) {
        tan = normalize({ x: sm.dx, y: sm.dy });
      } else if (j < n - 1) {
        tan = normalize({ x: samples[j + 1].x - sm.x, y: samples[j + 1].y - sm.y });
      } else {
        tan = normalize({ x: sm.x - samples[j - 1].x, y: sm.y - samples[j - 1].y });
      }

      // Travel direction down (+y): screen-left normal is (-tan.y, tan.x), screen-right is (tan.y, -tan.x)
      var nLeft = { x: -tan.y, y: tan.x };
      var nRight = { x: tan.y, y: -tan.x };

      var wLeft = w;
      var wRight = w;

      if (j > 0 && j < n - 1) {
        var speedSq = sm.dx * sm.dx + sm.dy * sm.dy;
        if (speedSq > 1e-4) {
          var crossVal = sm.dx * sm.ddy - sm.dy * sm.ddx;
          var kappa = crossVal / Math.pow(speedSq, 1.5);
          var absK = Math.abs(kappa);
          if (absK > 1e-4) {
            var maxInner = 0.55 / absK;
            // crossVal > 0 bends toward nLeft; crossVal < 0 bends toward nRight
            if (crossVal > 0) {
              wLeft = Math.min(wLeft, maxInner);
            } else {
              wRight = Math.min(wRight, maxInner);
            }
          }
        }
      }

      rightPts.push({
        x: sm.x + nRight.x * wRight,
        y: sm.y + nRight.y * wRight,
        isKnot: sm.isKnot
      });
      leftPts.push({
        x: sm.x + nLeft.x * wLeft,
        y: sm.y + nLeft.y * wLeft,
        isKnot: sm.isKnot
      });
    }

    // Filter down to clean knots for cubic Bezier C-span emission
    var rKnots = [];
    var lKnots = [];
    for (var m = 0; m < n; m++) {
      if (m === 0 || m === n - 1 || samples[m].isKnot) {
        rKnots.push({ x: rightPts[m].x, y: rightPts[m].y });
        lKnots.push({ x: leftPts[m].x, y: leftPts[m].y });
      }
    }

    return {
      rightKnots: rKnots,
      leftKnots: lKnots,
      samples: samples
    };
  }

  /**
   * Computes unit-averaged chordal tangents for a knot list, optionally locking start tangent.
   */
  function computeKnotTangents(knots, lockStartTan) {
    var m = knots.length;
    var tans = [];
    for (var i = 0; i < m; i++) {
      if (i === 0 && lockStartTan) {
        tans.push(normalize(lockStartTan));
      } else if (i === 0) {
        tans.push(normalize({ x: knots[1].x - knots[0].x, y: knots[1].y - knots[0].y }));
      } else if (i === m - 1) {
        tans.push(normalize({ x: knots[m - 1].x - knots[m - 2].x, y: knots[m - 1].y - knots[m - 2].y }));
      } else {
        var vPrev = normalize({ x: knots[i].x - knots[i - 1].x, y: knots[i].y - knots[i - 1].y });
        var vNext = normalize({ x: knots[i + 1].x - knots[i].x, y: knots[i + 1].y - knots[i].y });
        tans.push(normalize({ x: vPrev.x + vNext.x, y: vPrev.y + vNext.y }));
      }
    }
    return tans;
  }

  /**
   * Emits smooth SVG cubic Bezier 'C' commands through a sequence of knots.
   */
  function emitSmoothCubicCommands(knots, lockStartTan) {
    if (knots.length < 2) return '';
    var tans = computeKnotTangents(knots, lockStartTan);
    var cmds = [];
    for (var i = 0; i < knots.length - 1; i++) {
      var a = knots[i];
      var b = knots[i + 1];
      var d = dist(a, b);
      var h = d / 3;
      var cp1x = a.x + tans[i].x * h;
      var cp1y = a.y + tans[i].y * h;
      var cp2x = b.x - tans[i + 1].x * h;
      var cp2y = b.y - tans[i + 1].y * h;
      cmds.push(
        'C ' + fmt(cp1x) + ' ' + fmt(cp1y) + ', ' +
        fmt(cp2x) + ' ' + fmt(cp2y) + ', ' +
        fmt(b.x) + ' ' + fmt(b.y)
      );
    }
    return cmds.join(' ');
  }

  /**
   * Builds ONE single continuous closed SVG path containing both the rounded-rect
   * bubble body and the smooth tapered Bezier tail (zero internal seams).
   */
  function buildUnifiedBubbleTailPath(box, rootX, flare, flareY, halfBase, segments) {
    var x = box.x;
    var y = box.y;
    var w = box.w;
    var h = box.h;
    var rx = Math.min(box.rx || 24, w * 0.5 - 1, h * 0.5 - 1);
    var bottomY = y + h;

    var minRoot = x + rx + halfBase + flare + 4;
    var maxRoot = x + w - rx - halfBase - flare - 4;
    var safeRootX = clamp(rootX, minRoot, maxRoot);

    var edgeData = sampleSpineEdges(segments, halfBase, 0);
    var rightKnots = edgeData.rightKnots;
    var leftKnots = edgeData.leftKnots;

    // Ensure exact root alignment with flare exit points
    rightKnots[0] = { x: safeRootX + halfBase, y: bottomY + flareY };
    leftKnots[0] = { x: safeRootX - halfBase, y: bottomY + flareY };

    var tipPt = rightKnots[rightKnots.length - 1];
    leftKnots[leftKnots.length - 1] = { x: tipPt.x, y: tipPt.y };

    var rightCubic = emitSmoothCubicCommands(rightKnots, { x: 0, y: 1 });
    var revLeftKnots = leftKnots.slice().reverse();
    // Reverse left edge back to left flare exit; lock ending tangent to (0, -1)
    var leftTans = computeKnotTangents(revLeftKnots, null);
    leftTans[leftTans.length - 1] = { x: 0, y: -1 };
    var leftCmds = [];
    for (var i = 0; i < revLeftKnots.length - 1; i++) {
      var a = revLeftKnots[i];
      var b = revLeftKnots[i + 1];
      var d = dist(a, b);
      var handle = d / 3;
      var cp1x = a.x + leftTans[i].x * handle;
      var cp1y = a.y + leftTans[i].y * handle;
      var cp2x = b.x - leftTans[i + 1].x * handle;
      var cp2y = b.y - leftTans[i + 1].y * handle;
      leftCmds.push(
        'C ' + fmt(cp1x) + ' ' + fmt(cp1y) + ', ' +
        fmt(cp2x) + ' ' + fmt(cp2y) + ', ' +
        fmt(b.x) + ' ' + fmt(b.y)
      );
    }

    var baseRightEntryX = safeRootX + halfBase + flare;
    var baseLeftExitX = safeRootX - halfBase - flare;

    var parts = [
      'M', fmt(x + rx), fmt(y),
      'L', fmt(x + w - rx), fmt(y),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x + w), fmt(y + rx),
      'L', fmt(x + w), fmt(y + h - rx),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x + w - rx), fmt(bottomY),
      'L', fmt(baseRightEntryX), fmt(bottomY),
      'Q', fmt(safeRootX + halfBase), fmt(bottomY), fmt(safeRootX + halfBase), fmt(bottomY + flareY),
      rightCubic,
      leftCmds.join(' '),
      'Q', fmt(safeRootX - halfBase), fmt(bottomY), fmt(baseLeftExitX), fmt(bottomY),
      'L', fmt(x + rx), fmt(bottomY),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x), fmt(y + h - rx),
      'L', fmt(x), fmt(y + rx),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x + rx), fmt(y),
      'Z'
    ];

    return {
      path: parts.join(' '),
      safeRootX: safeRootX,
      rightKnots: rightKnots,
      leftKnots: leftKnots,
      samples: edgeData.samples
    };
  }

  /**
   * Builds an open inner timer-ring path inset from the bubble wall that stops on
   * either side of the tail root mouth (so no timer line crosses the tail opening).
   */
  function buildOpenTimerPath(box, safeRootX, halfMouth, inset) {
    var x = box.x + inset;
    var y = box.y + inset;
    var w = box.w - inset * 2;
    var h = box.h - inset * 2;
    var rx = Math.max(6, Math.min(box.rx || 24, box.w * 0.5 - 1, box.h * 0.5 - 1) - inset);
    var bottomY = y + h;

    var startX = Math.max(x + rx + 2, safeRootX - halfMouth);
    var endX = Math.min(x + w - rx - 2, safeRootX + halfMouth);

    return [
      'M', fmt(startX), fmt(bottomY),
      'L', fmt(x + rx), fmt(bottomY),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x), fmt(y + h - rx),
      'L', fmt(x), fmt(y + rx),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x + rx), fmt(y),
      'L', fmt(x + w - rx), fmt(y),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x + w), fmt(y + rx),
      'L', fmt(x + w), fmt(y + h - rx),
      'A', fmt(rx), fmt(rx), '0 0 1', fmt(x + w - rx), fmt(bottomY),
      'L', fmt(endX), fmt(bottomY)
    ].join(' ');
  }

  /**
   * Builds a smooth tapered cubic-Bezier shape for the dashed cut-off decoy branch.
   */
  function buildSmoothBranchPath(forkPt, forkTan, endPt, dirDecoy, halfStart, halfEnd) {
    var seg = {
      p0: forkPt,
      p1: { x: forkPt.x + dirDecoy * 14 + forkTan.x * 10, y: forkPt.y + 18 },
      p2: { x: endPt.x - dirDecoy * 10, y: endPt.y - 14 },
      p3: endPt,
      steps: 12,
      lockStartTan: normalize({ x: dirDecoy * 14 + forkTan.x * 10, y: 18 })
    };
    var edgeData = sampleSpineEdges([seg], halfStart, halfEnd);
    var rKnots = edgeData.rightKnots;
    var lKnots = edgeData.leftKnots;
    var rightCubic = emitSmoothCubicCommands(rKnots, seg.lockStartTan);
    var revLeft = lKnots.slice().reverse();
    var leftCubic = emitSmoothCubicCommands(revLeft, null);

    var rEnd = rKnots[rKnots.length - 1];
    var lEnd = lKnots[lKnots.length - 1];

    return [
      'M', fmt(lKnots[0].x), fmt(lKnots[0].y),
      'L', fmt(rKnots[0].x), fmt(rKnots[0].y),
      rightCubic,
      'Q', fmt(endPt.x + (rEnd.x - endPt.x) * 0.2), fmt(endPt.y + 3), fmt(lEnd.x), fmt(lEnd.y),
      leftCubic,
      'Z'
    ].join(' ');
  }

  function getBubbleColors(theme) {
    if (theme === 'left') {
      return {
        fill: Config.CHARACTERS.left.themeFill,
        accent: Config.CHARACTERS.left.themeStroke,
        badge: Config.CHARACTERS.left.badge
      };
    }
    if (theme === 'right') {
      return {
        fill: Config.CHARACTERS.right.themeFill,
        accent: Config.CHARACTERS.right.themeStroke,
        badge: Config.CHARACTERS.right.badge
      };
    }
    return {
      fill: '#ffffff',
      accent: '#ff8a3d',
      badge: null
    };
  }

  /**
   * Fits Type A bubble text & box size using real measured text width.
   * Guarantees >= 12px inner padding inside the timer ring on both sides.
   */
  function fitTypeABubble(svgEl, line, baseBoxW, boxH, isSoft) {
    var maxBoxW = 356;
    var minFontSize = 15.5;
    var fontSize = 22;
    var boxW = baseBoxW;

    var measured = measureTextWidth(svgEl, line, fontSize, isSoft);
    var avail = boxW - TYPE_A_PAD_X * 2;

    if (measured > avail) {
      fontSize = Math.max(minFontSize, fontSize * (avail / measured) * 0.98);
      measured = measureTextWidth(svgEl, line, fontSize, isSoft);
    }

    if (measured > boxW - TYPE_A_PAD_X * 2) {
      boxW = Math.min(maxBoxW, Math.ceil(measured + TYPE_A_PAD_X * 2));
    }

    var guard = 0;
    while (measured > boxW - TYPE_A_PAD_X * 2 && guard < 12) {
      fontSize = fontSize * ((boxW - TYPE_A_PAD_X * 2) / measured) * 0.97;
      measured = measureTextWidth(svgEl, line, fontSize, isSoft);
      guard += 1;
    }

    return {
      boxW: boxW,
      boxH: boxH,
      fontSize: Number(fontSize.toFixed(2)),
      measuredWidth: measured
    };
  }

  /**
   * Fits Type B winner & loser bubbles together while applying the exact same scale
   * factor to both font sizes so winnerFontSize / loserFontSize (>= 1.4x) is preserved.
   */
  function fitTypeBBubbles(svgEl, question) {
    var isInvert = question.tricks && question.tricks.indexOf('box_invert') !== -1;
    var winW = question.winnerBox.w;
    var winH = question.winnerBox.h;
    var loseW = question.loserBox.w;
    var loseH = question.loserBox.h;

    var totalMaxW = 364; // leftMargin(8) + gap(10) + rightMargin(8) = 26 -> 390 - 26 = 364
    var winRawW = measureTextWidth(svgEl, question.winnerLine, question.winnerFontSize, false);
    var loseRawW = measureTextWidth(svgEl, question.loserLine, question.loserFontSize, false);

    if (isInvert) {
      // Preserve smaller-box-wins visual trick while giving enough room for readable text
      var desiredWinW = Math.min(172, Math.max(winW, Math.ceil(winRawW * 0.68 + TYPE_B_PAD_X * 2)));
      winW = Math.max(winW, desiredWinW);
      loseW = Math.min(totalMaxW - winW, Math.max(loseW, winW + 16));
      if (winW >= loseW) {
        winW = loseW - 16;
      }
    } else {
      winW = Math.min(212, totalMaxW - loseW, Math.max(winW, Math.ceil(winRawW + TYPE_B_PAD_X * 2)));
      loseW = Math.min(168, totalMaxW - winW, Math.max(loseW, Math.ceil(loseRawW + TYPE_B_PAD_X * 2)));
    }

    var winAvailW = winW - TYPE_B_PAD_X * 2;
    var loseAvailW = loseW - TYPE_B_PAD_X * 2;
    var winAvailH = winH - TYPE_B_PAD_Y * 2;
    var loseAvailH = loseH - TYPE_B_PAD_Y * 2;

    var scaleWinW = winRawW > 0 ? winAvailW / winRawW : 1;
    var scaleLoseW = loseRawW > 0 ? loseAvailW / loseRawW : 1;
    var scaleWinH = winAvailH / question.winnerFontSize;
    var scaleLoseH = loseAvailH / question.loserFontSize;

    var scale = Math.min(1, scaleWinW, scaleLoseW, scaleWinH, scaleLoseH);

    // Re-measure loop to handle non-linear font kerning/hinting
    var guard = 0;
    while (guard < 10) {
      var wf = question.winnerFontSize * scale;
      var lf = question.loserFontSize * scale;
      var mw = measureTextWidth(svgEl, question.winnerLine, wf, false);
      var ml = measureTextWidth(svgEl, question.loserLine, lf, false);
      if (mw <= winAvailW && ml <= loseAvailW) {
        break;
      }
      var fixW = mw > winAvailW ? (winAvailW / mw) * 0.985 : 1;
      var fixL = ml > loseAvailW ? (loseAvailW / ml) * 0.985 : 1;
      scale *= Math.min(fixW, fixL);
      guard += 1;
    }

    return {
      winnerBox: { w: winW, h: winH },
      loserBox: { w: loseW, h: loseH },
      winnerFontSize: Number((question.winnerFontSize * scale).toFixed(2)),
      loserFontSize: Number((question.loserFontSize * scale).toFixed(2)),
      scale: scale
    };
  }

  /**
   * Fits tailless dummy (oval or cloud) text & width.
   */
  function fitDummyBubble(svgEl, dummy) {
    var isSoft = dummy.kind === 'cloud';
    var padX = isSoft ? DUMMY_CLOUD_PAD_X : DUMMY_OVAL_PAD_X;
    var w = isSoft ? 136 : 128;
    var h = isSoft ? 56 : 50;
    var maxW = 176;
    var fontSize = 15;
    var minFont = 12.5;

    var measured = measureTextWidth(svgEl, dummy.text, fontSize, isSoft);
    if (measured > w - padX * 2) {
      fontSize = Math.max(minFont, fontSize * ((w - padX * 2) / measured) * 0.98);
      measured = measureTextWidth(svgEl, dummy.text, fontSize, isSoft);
    }
    if (measured > w - padX * 2) {
      w = Math.min(maxW, Math.ceil(measured + padX * 2));
    }
    var guard = 0;
    while (measured > w - padX * 2 && guard < 10) {
      fontSize = fontSize * ((w - padX * 2) / measured) * 0.97;
      measured = measureTextWidth(svgEl, dummy.text, fontSize, isSoft);
      guard += 1;
    }

    return {
      w: w,
      h: h,
      fontSize: Number(fontSize.toFixed(2)),
      isSoft: isSoft
    };
  }

  function computeTypeALayout(question, svgEl) {
    var speaker = question.speaker;
    var decoy = question.decoy;
    var tip = question.tip;
    var effectiveTail = question.tailType === 'covered'
      ? question.baseTailForCovered
      : question.tailType;

    var isSoft = question.bubbleTheme === 'left';
    var baseW = question.line.length > 9 ? 228 : 196;
    var fit = fitTypeABubble(svgEl || null, question.line, baseW, 74, isSoft);
    var boxW = fit.boxW;
    var boxH = fit.boxH;
    var boxX;
    var boxY = 66;

    if (effectiveTail === 'straight') {
      boxX = speaker === 'left' ? 18 : (390 - 18 - boxW);
      boxY = tip.slot === 'head' ? 68 : 62;
    } else if (effectiveTail === 'cross') {
      boxX = decoy === 'left' ? 14 : (390 - 14 - boxW);
      boxY = 60;
    } else if (effectiveTail === 'uturn') {
      boxX = decoy === 'left' ? 42 : (390 - 42 - boxW);
      boxY = 58;
    } else if (effectiveTail === 'branch') {
      boxX = (390 - boxW) / 2;
      boxY = 56;
    } else {
      boxX = (390 - boxW) / 2;
      boxY = 64;
    }

    boxX = clamp(boxX, 14, 390 - 14 - boxW);
    boxY = Math.max(20, boxY);

    var box = { x: boxX, y: boxY, w: boxW, h: boxH, rx: 24 };
    var halfBase = 13;
    var flare = 7;
    var flareY = 8;
    var bottomY = boxY + boxH;
    var cx = boxX + boxW / 2;

    var minRoot = boxX + box.rx + halfBase + flare + 4;
    var maxRoot = boxX + boxW - box.rx - halfBase - flare - 4;
    var desiredRootX;

    if (effectiveTail === 'straight') {
      desiredRootX = cx + (speaker === 'left' ? 8 : -8);
    } else if (effectiveTail === 'cross') {
      desiredRootX = decoy === 'left' ? boxX + 54 : boxX + boxW - 54;
    } else if (effectiveTail === 'uturn') {
      var dirDecoy = decoy === 'left' ? -1 : 1;
      desiredRootX = cx + dirDecoy * 18;
    } else {
      desiredRootX = cx;
    }

    var safeRootX = clamp(desiredRootX, minRoot, maxRoot);
    var s0 = { x: safeRootX, y: bottomY + flareY };
    var segments = [];

    if (effectiveTail === 'straight') {
      var dyS = tip.y - s0.y;
      segments.push({
        p0: s0,
        p1: { x: s0.x, y: s0.y + dyS * 0.42 },
        p2: {
          x: tip.x + (s0.x - tip.x) * 0.22 + (speaker === 'left' ? -8 : 8),
          y: tip.y - dyS * 0.30
        },
        p3: tip,
        steps: 14,
        lockStartTan: { x: 0, y: 1 }
      });
    } else if (effectiveTail === 'cross') {
      var dyC = tip.y - s0.y;
      segments.push({
        p0: s0,
        p1: { x: s0.x, y: s0.y + Math.max(48, dyC * 0.50) },
        p2: { x: tip.x + (s0.x - tip.x) * 0.28, y: tip.y - Math.max(36, dyC * 0.34) },
        p3: tip,
        steps: 18,
        lockStartTan: { x: 0, y: 1 }
      });
    } else if (effectiveTail === 'uturn') {
      var dirU = decoy === 'left' ? -1 : 1;
      var apexX = clamp(safeRootX + dirU * 68, 28, 362);
      var apexY = bottomY + 46;
      var apex = { x: apexX, y: apexY };
      var dyLeg2 = Math.max(30, tip.y - apexY);

      segments.push({
        p0: s0,
        p1: { x: s0.x, y: s0.y + 24 },
        p2: { x: apexX, y: apexY - 22 },
        p3: apex,
        steps: 12,
        lockStartTan: { x: 0, y: 1 }
      });
      segments.push({
        p0: apex,
        p1: { x: apexX, y: apexY + Math.max(30, dyLeg2 * 0.45) },
        p2: {
          x: tip.x - (tip.x - apexX) * 0.32,
          y: Math.max(apexY + 32, tip.y - dyLeg2 * 0.22)
        },
        p3: tip,
        steps: 16,
        lockStartTan: { x: 0, y: 1 }
      });
    } else if (effectiveTail === 'branch') {
      var dyB = tip.y - s0.y;
      segments.push({
        p0: s0,
        p1: { x: s0.x, y: s0.y + Math.max(42, dyB * 0.45) },
        p2: { x: tip.x + (s0.x - tip.x) * 0.25, y: tip.y - Math.max(26, dyB * 0.28) },
        p3: tip,
        steps: 16,
        lockStartTan: { x: 0, y: 1 }
      });
    } else {
      var dyD = tip.y - s0.y;
      segments.push({
        p0: s0,
        p1: { x: s0.x, y: s0.y + dyD * 0.4 },
        p2: { x: tip.x, y: tip.y - dyD * 0.3 },
        p3: tip,
        steps: 12,
        lockStartTan: { x: 0, y: 1 }
      });
    }

    var unified = buildUnifiedBubbleTailPath(box, safeRootX, flare, flareY, halfBase, segments);
    var timerPath = buildOpenTimerPath(box, unified.safeRootX, halfBase + flare - 2, TYPE_A_RING_INSET);

    var decoyBranch = null;
    if (question.tailType === 'branch') {
      var mainSeg = segments[0];
      var forkT = 0.24;
      var forkEv = evalCubic(mainSeg, forkT);
      var forkPt = { x: forkEv.x, y: forkEv.y };
      var forkTan = normalize({ x: forkEv.dx, y: forkEv.dy });
      var decoyHead = Config.TIP_ANCHORS[decoy].head;
      var stopRatio = 0.60;
      var endPt = {
        x: forkPt.x + (decoyHead.x - forkPt.x) * stopRatio,
        y: forkPt.y + (decoyHead.y - forkPt.y) * stopRatio
      };
      var dirDecoy = decoy === 'left' ? -1 : 1;
      var halfFork = halfBase * Math.pow(1 - forkT, 1.2);
      var branchPath = buildSmoothBranchPath(forkPt, forkTan, endPt, dirDecoy, Math.max(6.5, halfFork), 2.2);
      decoyBranch = {
        path: branchPath,
        forkPt: forkPt,
        endPt: endPt
      };
    }

    return {
      box: box,
      fontSize: fit.fontSize,
      isSoft: isSoft,
      rootPt: { x: unified.safeRootX, y: bottomY },
      unifiedPath: unified.path,
      timerPath: timerPath,
      tailRightKnots: unified.rightKnots,
      tailLeftKnots: unified.leftKnots,
      spineSamples: unified.samples,
      decoyBranch: decoyBranch,
      effectiveTail: effectiveTail
    };
  }

  function appendCenteredText(parentGroup, text, cx, cy, fontSize, fill, isSoftFont) {
    var txt = el('text', {
      x: fmt(cx),
      y: fmt(cy),
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      fill: fill || INK_COLOR,
      'font-size': fmt(fontSize),
      'font-weight': isSoftFont ? '800' : '900',
      'letter-spacing': isSoftFont ? '0.04em' : '0.01em',
      'font-family': FONT_FAMILY
    }, text);
    parentGroup.appendChild(txt);
    return txt;
  }

  function renderCoveredSticker(parentGroup, rootPt) {
    var g = el('g', { class: 'cover-sticker' });
    var cx = rootPt.x;
    var cy = rootPt.y + 8;
    var pts = [];
    var spikes = 10;
    for (var i = 0; i < spikes * 2; i++) {
      var ang = (Math.PI * i) / spikes;
      var rad = i % 2 === 0 ? 22 : 14;
      pts.push(fmt(cx + Math.cos(ang) * rad) + ',' + fmt(cy + Math.sin(ang) * rad * 0.82));
    }
    g.appendChild(el('polygon', {
      points: pts.join(' '),
      fill: '#ffe66d',
      stroke: INK_COLOR,
      'stroke-width': 3.5,
      'stroke-linejoin': 'round'
    }));
    appendCenteredText(g, '！？', cx, cy + 0.5, 14, INK_COLOR, false);
    parentGroup.appendChild(g);
  }

  /**
   * Builds a single smooth scalloped cloud outline SVG path inside (x, y, w, h).
   */
  function buildCloudPath(x, y, w, h) {
    var cx = x + w / 2;
    var cy = y + h / 2;
    var rx = w * 0.5;
    var ry = h * 0.5;
    var p = [
      { x: cx - rx * 0.72, y: cy - ry * 0.25 },
      { x: cx - rx * 0.36, y: cy - ry * 0.88 },
      { x: cx + rx * 0.22, y: cy - ry * 0.92 },
      { x: cx + rx * 0.72, y: cy - ry * 0.34 },
      { x: cx + rx * 0.88, y: cy + ry * 0.32 },
      { x: cx + rx * 0.44, y: cy + ry * 0.88 },
      { x: cx - rx * 0.16, y: cy + ry * 0.92 },
      { x: cx - rx * 0.72, y: cy + ry * 0.48 }
    ];
    var d = ['M', fmt(p[0].x), fmt(p[0].y)];
    for (var i = 0; i < p.length; i++) {
      var curr = p[i];
      var next = p[(i + 1) % p.length];
      var mx = (curr.x + next.x) * 0.5;
      var my = (curr.y + next.y) * 0.5;
      var vx = mx - cx;
      var vy = my - cy;
      var len = Math.max(1, Math.hypot(vx, vy));
      var bulge = 11;
      var ctrlX = mx + (vx / len) * bulge;
      var ctrlY = my + (vy / len) * bulge;
      d.push('Q', fmt(ctrlX), fmt(ctrlY), fmt(next.x), fmt(next.y));
    }
    d.push('Z');
    return d.join(' ');
  }

  function renderTaillessDummy(parentGroup, dummy, mainBox, svgEl) {
    var fit = fitDummyBubble(svgEl, dummy);
    var w = fit.w;
    var h = fit.h;
    var x = dummy.side === 'left' ? 14 : (390 - 14 - w);
    x = clamp(x, 12, 390 - 12 - w);

    var y = 148;
    var mainRight = mainBox.x + mainBox.w;
    var horizOverlap = x < mainRight + 6 && (x + w) > mainBox.x - 6;
    if (horizOverlap && mainBox.y + mainBox.h > y - 8) {
      y = Math.min(162, mainBox.y + mainBox.h + 10);
    }

    var colors = getBubbleColors(dummy.side);
    var g = el('g', {
      class: 'dummy-bubble',
      'data-box-x': fmt(x),
      'data-box-y': fmt(y),
      'data-box-w': fmt(w),
      'data-box-h': fmt(h)
    });

    if (dummy.kind === 'cloud') {
      var cx = x + w / 2;
      var cy = y + h / 2;
      g.appendChild(el('path', {
        d: buildCloudPath(x, y, w, h),
        fill: colors.fill,
        stroke: INK_COLOR,
        'stroke-width': 3.6,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round'
      }));
      // Small round detached thought dots (explicitly NOT a tail)
      g.appendChild(el('circle', {
        cx: fmt(cx + (dummy.side === 'left' ? -10 : 10)),
        cy: fmt(cy + h * 0.5 + 11),
        r: 4.5,
        fill: colors.fill,
        stroke: INK_COLOR,
        'stroke-width': 2.5
      }));
      g.appendChild(el('circle', {
        cx: fmt(cx + (dummy.side === 'left' ? -16 : 16)),
        cy: fmt(cy + h * 0.5 + 22),
        r: 3,
        fill: colors.fill,
        stroke: INK_COLOR,
        'stroke-width': 2.2
      }));
      appendCenteredText(g, dummy.text, cx, cy, fit.fontSize, INK_COLOR, true);
    } else {
      g.appendChild(el('rect', {
        x: fmt(x),
        y: fmt(y),
        width: fmt(w),
        height: fmt(h),
        rx: fmt(h / 2),
        fill: colors.fill,
        stroke: INK_COLOR,
        'stroke-width': 3.6
      }));
      appendCenteredText(g, dummy.text, x + w / 2, y + h / 2, fit.fontSize, INK_COLOR, false);
    }

    parentGroup.appendChild(g);
  }

  function renderTypeA(svgEl, question) {
    var layout = computeTypeALayout(question, svgEl);
    var box = layout.box;
    var colors = getBubbleColors(question.bubbleTheme);

    var bubbleGroup = el('g', { class: 'main-bubble-group' });

    // 1. Optional dashed decoy branch (rendered behind opaque unified bubble + tail)
    if (layout.decoyBranch) {
      var db = layout.decoyBranch;
      bubbleGroup.appendChild(el('path', {
        d: db.path,
        fill: colors.fill,
        'fill-opacity': '0.62',
        stroke: INK_COLOR,
        'stroke-width': 3.6,
        'stroke-linejoin': 'round',
        'stroke-linecap': 'round',
        'stroke-dasharray': '7 6',
        class: 'decoy-branch-path'
      }));
      var ex = db.endPt.x;
      var ey = db.endPt.y;
      var xGroup = el('g', { class: 'branch-cutoff-x' });
      xGroup.appendChild(el('circle', {
        cx: fmt(ex), cy: fmt(ey), r: 10,
        fill: '#fff0f0', stroke: '#d93848', 'stroke-width': 2.4
      }));
      xGroup.appendChild(el('path', {
        d: 'M ' + fmt(ex - 4.5) + ' ' + fmt(ey - 4.5) + ' L ' + fmt(ex + 4.5) + ' ' + fmt(ey + 4.5) +
           ' M ' + fmt(ex + 4.5) + ' ' + fmt(ey - 4.5) + ' L ' + fmt(ex - 4.5) + ' ' + fmt(ey + 4.5),
        stroke: '#d93848',
        'stroke-width': 2.6,
        'stroke-linecap': 'round'
      }));
      bubbleGroup.appendChild(xGroup);
    }

    // 2. Single continuous unified bubble + tail contour (zero seams, zero double strokes)
    bubbleGroup.appendChild(el('path', {
      d: layout.unifiedPath,
      fill: colors.fill,
      stroke: INK_COLOR,
      'stroke-width': TYPE_A_STROKE,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      class: 'bubble-unified-outline',
      'data-box-x': fmt(box.x),
      'data-box-y': fmt(box.y),
      'data-box-w': fmt(box.w),
      'data-box-h': fmt(box.h)
    }));

    // 3. Open inner perimeter timer gauge stopping cleanly at the tail mouth
    bubbleGroup.appendChild(el('path', {
      d: layout.timerPath,
      fill: 'none',
      stroke: colors.accent,
      'stroke-width': TYPE_A_RING_STROKE,
      pathLength: '100',
      'stroke-dasharray': '100',
      'stroke-dashoffset': '0',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      class: 'bubble-timer-ring'
    }));

    // 4. Auto-fitted, vertically & horizontally centered text
    appendCenteredText(
      bubbleGroup,
      question.line,
      box.x + box.w / 2,
      box.y + box.h / 2,
      layout.fontSize,
      INK_COLOR,
      layout.isSoft
    );

    // 5. Optional character disguise badge placed on the top-right rim (never overlapping text)
    if (colors.badge) {
      var badgeX = box.x + box.w - 14;
      var badgeY = box.y - 2;
      bubbleGroup.appendChild(el('circle', {
        cx: fmt(badgeX), cy: fmt(badgeY), r: 11.5,
        fill: colors.accent, stroke: INK_COLOR, 'stroke-width': 2.5
      }));
      appendCenteredText(bubbleGroup, colors.badge, badgeX, badgeY + 0.5, 12.5, '#ffffff', false);
    }

    if (question.isRareLine) {
      var tagX = box.x + 28;
      var tagY = box.y - 2;
      bubbleGroup.appendChild(el('rect', {
        x: fmt(tagX - 20), y: fmt(tagY - 9), width: 40, height: 18, rx: 9,
        fill: '#ffd94a', stroke: INK_COLOR, 'stroke-width': 2.2
      }));
      appendCenteredText(bubbleGroup, 'RARE', tagX, tagY + 0.5, 10, INK_COLOR, false);
    }

    // 6. Cover sticker over root if 'covered'
    if (question.tailType === 'covered') {
      renderCoveredSticker(bubbleGroup, layout.rootPt);
    }

    var frag = document.createDocumentFragment();
    frag.appendChild(bubbleGroup);

    // 7. Optional tailless dummy bubble on decoy side (single-commit same-frame draw)
    if (question.taillessDummy) {
      renderTaillessDummy(frag, question.taillessDummy, box, svgEl);
    }

    svgEl.appendChild(frag);

    return layout;
  }

  function computeTypeBLayout(question, svgEl) {
    var fitted = fitTypeBBubbles(svgEl || null, question);
    var leftIsWinner = question.winner === 'left';

    var leftCfg = leftIsWinner ? fitted.winnerBox : fitted.loserBox;
    var rightCfg = !leftIsWinner ? fitted.winnerBox : fitted.loserBox;

    var leftX = 8;
    var rightX = 390 - 8 - rightCfg.w;
    // Ensure >= 10px center gap
    if (leftX + leftCfg.w + 10 > rightX) {
      var excess = leftX + leftCfg.w + 10 - rightX;
      leftX = Math.max(4, leftX - excess * 0.5);
      rightX = Math.min(390 - 4 - rightCfg.w, rightX + excess * 0.5);
    }

    function buildSide(side, boxCfg, boxX, lineText, fontSize, isWinner) {
      var tip = Config.TIP_ANCHORS[side].head;
      var boxW = boxCfg.w;
      var boxH = boxCfg.h;
      var boxY = clamp(72 + (100 - boxH) * 0.35, 58, 168 - boxH);
      var box = { x: boxX, y: boxY, w: boxW, h: boxH, rx: 20 };

      var halfBase = 10;
      var flare = 6;
      var flareY = 7;
      var bottomY = boxY + boxH;
      var desiredRootX = boxX + boxW / 2;
      var minRoot = boxX + box.rx + halfBase + flare + 4;
      var maxRoot = boxX + boxW - box.rx - halfBase - flare - 4;
      var safeRootX = clamp(desiredRootX, minRoot, maxRoot);

      var s0 = { x: safeRootX, y: bottomY + flareY };
      var dy = tip.y - s0.y;
      var seg = {
        p0: s0,
        p1: { x: s0.x, y: s0.y + dy * 0.42 },
        p2: { x: tip.x + (s0.x - tip.x) * 0.25, y: tip.y - dy * 0.30 },
        p3: tip,
        steps: 12,
        lockStartTan: { x: 0, y: 1 }
      };

      var unified = buildUnifiedBubbleTailPath(box, safeRootX, flare, flareY, halfBase, [seg]);
      var timerPath = buildOpenTimerPath(box, unified.safeRootX, halfBase + flare - 2, TYPE_B_RING_INSET);

      return {
        side: side,
        box: box,
        lineText: lineText,
        fontSize: fontSize,
        isWinner: isWinner,
        unifiedPath: unified.path,
        timerPath: timerPath,
        rightKnots: unified.rightKnots,
        leftKnots: unified.leftKnots
      };
    }

    return {
      left: buildSide(
        'left',
        leftCfg,
        leftX,
        leftIsWinner ? question.winnerLine : question.loserLine,
        leftIsWinner ? fitted.winnerFontSize : fitted.loserFontSize,
        leftIsWinner
      ),
      right: buildSide(
        'right',
        rightCfg,
        rightX,
        !leftIsWinner ? question.winnerLine : question.loserLine,
        !leftIsWinner ? fitted.winnerFontSize : fitted.loserFontSize,
        !leftIsWinner
      ),
      winnerFontSize: fitted.winnerFontSize,
      loserFontSize: fitted.loserFontSize,
      scale: fitted.scale
    };
  }

  function renderSingleTypeBBubble(parentGroup, sideLayout) {
    var side = sideLayout.side;
    var box = sideLayout.box;
    var colors = getBubbleColors(side);

    var g = el('g', {
      class: 'typeb-bubble ' + (sideLayout.isWinner ? 'typeb-winner-bubble' : 'typeb-loser-bubble'),
      'data-side': side
    });

    g.appendChild(el('path', {
      d: sideLayout.unifiedPath,
      fill: colors.fill,
      stroke: INK_COLOR,
      'stroke-width': TYPE_B_STROKE,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      class: 'typeb-frame bubble-unified-outline',
      'data-box-x': fmt(box.x),
      'data-box-y': fmt(box.y),
      'data-box-w': fmt(box.w),
      'data-box-h': fmt(box.h)
    }));

    g.appendChild(el('path', {
      d: sideLayout.timerPath,
      fill: 'none',
      stroke: colors.accent,
      'stroke-width': TYPE_B_RING_STROKE,
      pathLength: '100',
      'stroke-dasharray': '100',
      'stroke-dashoffset': '0',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      class: 'bubble-timer-ring'
    }));

    appendCenteredText(
      g,
      sideLayout.lineText,
      box.x + box.w / 2,
      box.y + box.h / 2,
      sideLayout.fontSize,
      INK_COLOR,
      false
    );

    parentGroup.appendChild(g);
    return box;
  }

  function renderTypeB(svgEl, question) {
    var layout = computeTypeBLayout(question, svgEl);
    var group = el('g', { class: 'main-bubble-group typeb-group' });

    group.appendChild(el('rect', {
      x: 92, y: 18, width: 206, height: 30, rx: 15,
      fill: '#ffef9f', stroke: INK_COLOR, 'stroke-width': 3
    }));
    appendCenteredText(group, '文字が大きい方へ！', 195, 33, 14, INK_COLOR, false);

    renderSingleTypeBBubble(group, layout.left);
    renderSingleTypeBBubble(group, layout.right);

    svgEl.appendChild(group);
    return layout;
  }

  function renderQuestion(svgEl, question) {
    while (svgEl.firstChild) {
      svgEl.removeChild(svgEl.firstChild);
    }
    svgEl.classList.remove('is-urgent');

    if (question.type === 'B') {
      return renderTypeB(svgEl, question);
    }
    return renderTypeA(svgEl, question);
  }

  function updateTimerVisual(svgEl, ratio) {
    var clamped = Math.max(0, Math.min(1, ratio));
    var offset = (1 - clamped) * 100;
    var rings = svgEl.querySelectorAll('.bubble-timer-ring');
    for (var i = 0; i < rings.length; i++) {
      rings[i].setAttribute('stroke-dashoffset', offset.toFixed(2));
      if (clamped < 0.35) {
        rings[i].setAttribute('stroke', '#e52b38');
      }
    }
    if (clamped < 0.35) {
      svgEl.classList.add('is-urgent');
    } else {
      svgEl.classList.remove('is-urgent');
    }
  }

  function highlightAnswer(svgEl, question) {
    svgEl.classList.remove('is-urgent');

    if (question.type === 'A') {
      var unifiedOutline = svgEl.querySelector('.bubble-unified-outline');
      if (unifiedOutline) {
        unifiedOutline.setAttribute('stroke', '#e52b38');
        unifiedOutline.setAttribute('stroke-width', '5.5');
      }
      var tip = question.tip;
      var marker = el('g', { class: 'answer-tip-highlight' });
      marker.appendChild(el('circle', {
        cx: fmt(tip.x), cy: fmt(tip.y), r: 22,
        fill: 'rgba(229, 43, 56, 0.25)',
        stroke: '#e52b38',
        'stroke-width': 4,
        class: 'tip-pulse-ring'
      }));
      marker.appendChild(el('circle', {
        cx: fmt(tip.x), cy: fmt(tip.y), r: 7,
        fill: '#e52b38',
        stroke: '#ffffff',
        'stroke-width': 2
      }));
      var labelY = tip.y > 380 ? tip.y - 30 : tip.y + 30;
      var labelX = clamp(tip.x, 46, 344);
      marker.appendChild(el('rect', {
        x: fmt(labelX - 32), y: fmt(labelY - 12), width: 64, height: 24, rx: 12,
        fill: '#e52b38', stroke: '#ffffff', 'stroke-width': 2.5
      }));
      appendCenteredText(marker, 'ここ！', labelX, labelY, 13, '#ffffff', false);
      svgEl.appendChild(marker);
    } else {
      var winGroup = svgEl.querySelector('.typeb-winner-bubble');
      if (winGroup) {
        var frame = winGroup.querySelector('.typeb-frame');
        if (frame) {
          frame.setAttribute('stroke', '#e52b38');
          frame.setAttribute('stroke-width', '5.5');
          var bx = parseFloat(frame.getAttribute('data-box-x')) + parseFloat(frame.getAttribute('data-box-w')) / 2;
          var by = parseFloat(frame.getAttribute('data-box-y')) - 10;
          var badge = el('g', { class: 'answer-tip-highlight' });
          badge.appendChild(el('rect', {
            x: fmt(bx - 52), y: fmt(by - 12), width: 104, height: 24, rx: 12,
            fill: '#e52b38', stroke: '#ffffff', 'stroke-width': 2.5
          }));
          appendCenteredText(badge, 'こっちが大きい！', bx, by, 12, '#ffffff', false);
          svgEl.appendChild(badge);
        }
      }
    }
  }

  var Bubbles = {
    measureTextWidth: measureTextWidth,
    computeTypeALayout: computeTypeALayout,
    computeTypeBLayout: computeTypeBLayout,
    fitDummyBubble: fitDummyBubble,
    buildUnifiedBubbleTailPath: buildUnifiedBubbleTailPath,
    renderQuestion: renderQuestion,
    updateTimerVisual: updateTimerVisual,
    highlightAnswer: highlightAnswer
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Bubbles;
  } else {
    global.DanchoGame = global.DanchoGame || {};
    global.DanchoGame.Bubbles = Bubbles;
  }
})(typeof window !== 'undefined' ? window : globalThis);
