// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// ad.js — 投放面播放页（独立广告窗）
//
// 零网络 / 零存储 / 无导航：只读主进程给的 info()，播完（或计时满 dur）→ ended()。
// 发奖判据在服务端时钟（ad.start 记 t0 → ad.claim 要求 now - t0 ≥ dur），本页报的
// ended 只是「可以试着领了」的信号，伪造它拿不到任何东西。
// ============================================================================
(function () {
  'use strict';
  var api = window.qqqideAd;
  var elTitle = document.getElementById('t');
  var elStage = document.getElementById('stage');
  var elPlay = document.getElementById('play');
  var elPlayTx = document.getElementById('playtx');
  var elClose = document.getElementById('close');
  var elFill = document.getElementById('barfill');
  var elNote = document.getElementById('note');

  var info = null;
  var video = null;
  var startedAt = 0;
  var mediaDone = false;
  var finished = false;
  var timer = 0;

  function finish() {
    if (finished) return;
    finished = true;
    if (timer) { clearInterval(timer); timer = 0; }
    elPlay.hidden = true;
    elFill.style.width = '100%';
    elNote.textContent = '✓';
    elNote.className = 'done';
    try { api.ended(); } catch (e) { }
  }

  function tick() {
    if (!startedAt || finished || !info) return;
    var elapsed = (Date.now() - startedAt) / 1000;
    var p = Math.min(1, elapsed / info.dur);
    elFill.style.width = (p * 100).toFixed(1) + '%';
    if (elapsed < info.dur) return;
    // 视频：等它自然播完（最多再等 1.5s）；图片：时间到即完成
    if (info.kind === 'video' && !mediaDone && elapsed < info.dur + 1.5) return;
    finish();
  }

  function start() {
    if (startedAt || !info) return;
    startedAt = Date.now();
    elPlay.hidden = true;
    try { api.play(); } catch (e) { }
    if (video) { try { video.play(); } catch (e) { } }
    timer = setInterval(tick, 200);
  }

  function mount() {
    if (info.kind === 'video') {
      video = document.createElement('video');
      video.src = info.media;
      video.playsInline = true;
      video.preload = 'auto';
      video.addEventListener('ended', function () { mediaDone = true; tick(); });
      video.addEventListener('error', function () { mediaDone = true; });
      elStage.appendChild(video);
    } else {
      var img = document.createElement('img');
      img.src = info.media;
      img.alt = '';
      img.addEventListener('load', function () { mediaDone = true; });
      img.addEventListener('error', function () { mediaDone = true; });
      elStage.appendChild(img);
    }
  }

  elPlay.addEventListener('click', start);
  elClose.addEventListener('click', function () { try { api.close(); } catch (e) { } });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { try { api.close(); } catch (err) { } }
    else if (e.key === ' ' || e.key === 'Enter') { start(); }
  });

  if (!api || !api.info) {
    elNote.textContent = '!';
    return;
  }
  elNote.textContent = '…';
  api.info().then(function (i) {
    if (!i) { elNote.textContent = '!'; return; }
    info = i;
    elTitle.textContent = i.title || '';
    elPlayTx.textContent = i.btn || '';
    elNote.textContent = i.sub || '';
    mount();
  }, function () { elNote.textContent = '!'; });
})();
