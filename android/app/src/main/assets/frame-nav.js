// Injected into every frame of a player tab (see TabManager.java).
// Reports video facts to NOVA and lets the TV remote drive the provider's
// own controls (episode, voice, settings…) with spatial navigation.
// The probe placeholder below is replaced with NOVA's VIDEO_PROBE expression.
(function () {
  if (window.__novaFrame) return;
  window.__novaFrame = 1;
  var id = Math.random().toString(36).slice(2);
  var bridge = window.novaBridge;
  function send(message) { try { bridge && bridge.postMessage(JSON.stringify(message)); } catch (e) {} }
  function probe() { try { return __NOVA_PROBE__; } catch (e) { return []; } }

  function bestVideo() {
    var videos = [].slice.call(document.querySelectorAll('video'));
    videos.sort(function (a, b) { return (b.videoWidth * b.videoHeight) - (a.videoWidth * a.videoHeight) || (b.duration || 0) - (a.duration || 0); });
    return videos[0];
  }

  setInterval(function () {
    if (!document.querySelector('video')) return;
    var facts = probe();
    if (facts && facts.length) send({ type: 'facts', frame: id, videos: facts });
  }, 2000);

  // ---------- remote-control navigation over the provider's controls ----------
  var current = null, ring = null, wakeTimer = null;

  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    var s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) < 0.1) return false;
    for (var p = el; p && p !== document.documentElement; p = p.parentElement) {
      var ps = getComputedStyle(p);
      if (Number(ps.opacity) < 0.1 || ps.visibility === 'hidden') return false;
    }
    return true;
  }

  function controls() {
    var list = [];
    var all = document.querySelectorAll('button,a[href],[role="button"],[role="menuitem"],[role="option"],[role="slider"],select,[tabindex],li,div,span,svg');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest('#nova-tv-ring')) continue;
      var tag = el.tagName;
      var native = tag === 'BUTTON' || tag === 'A' || tag === 'SELECT' || el.hasAttribute('role') || (el.hasAttribute('tabindex') && el.tabIndex >= 0);
      var pointer = getComputedStyle(el).cursor === 'pointer';
      if (!native && !pointer) continue;
      // Keep the outermost clickable element of a nested group.
      var parent = el.parentElement;
      if (parent && parent !== document.body && getComputedStyle(parent).cursor === 'pointer' && !native) continue;
      if (el.tagName === 'VIDEO') continue;
      if (!visible(el)) continue;
      var r = el.getBoundingClientRect();
      if (r.width > innerWidth * 0.8 && r.height > innerHeight * 0.6) continue; // the video surface itself
      list.push(el);
    }
    return list.filter(function (el) { return !list.some(function (other) { return other !== el && other.contains(el) && (other.tagName === 'BUTTON' || other.tagName === 'A'); }); });
  }

  function wake() {
    // Provider controls auto-hide; a synthetic mouse move shows them again.
    var v = bestVideo();
    var target = (v && v.parentElement) || document.body;
    var r = target.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height * 0.6;
    ['pointermove', 'mousemove', 'mouseover'].forEach(function (type) {
      try { target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })); } catch (e) {}
    });
    if (current) try { current.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); } catch (e) {}
  }

  function showRing(el) {
    if (!ring) {
      ring = document.createElement('div');
      ring.id = 'nova-tv-ring';
      ring.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:3px solid #ffb02e;border-radius:10px;box-shadow:0 0 0 3px rgba(0,0,0,.45);transition:all .12s ease';
      (document.body || document.documentElement).appendChild(ring);
    }
    if (!el) { ring.style.display = 'none'; return; }
    var r = el.getBoundingClientRect();
    ring.style.display = 'block';
    ring.style.left = (r.left - 4) + 'px'; ring.style.top = (r.top - 4) + 'px';
    ring.style.width = (r.width + 8) + 'px'; ring.style.height = (r.height + 8) + 'px';
  }

  function center(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

  function move(direction) {
    var list = controls();
    if (!list.length) return false;
    if (!current || list.indexOf(current) < 0) {
      // Start at the play button in the bottom bar, else the bottom-left control.
      list.sort(function (a, b) { var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return (rb.bottom - ra.bottom) || (ra.left - rb.left); });
      current = list[0];
      showRing(current);
      return true;
    }
    var o = current.getBoundingClientRect(), a = center(o), best = null, score = Infinity;
    list.forEach(function (el) {
      if (el === current) return;
      var r = el.getBoundingClientRect(), b = center(r), primary, gap;
      if (direction === 'right') { if (b.x <= a.x + 2) return; primary = Math.max(0, r.left - o.right); gap = Math.max(0, r.top - o.bottom, o.top - r.bottom); }
      if (direction === 'left') { if (b.x >= a.x - 2) return; primary = Math.max(0, o.left - r.right); gap = Math.max(0, r.top - o.bottom, o.top - r.bottom); }
      if (direction === 'down') { if (b.y <= a.y + 2) return; primary = Math.max(0, r.top - o.bottom); gap = Math.max(0, r.left - o.right, o.left - r.right); }
      if (direction === 'up') { if (b.y >= a.y - 2) return; primary = Math.max(0, o.top - r.bottom); gap = Math.max(0, r.left - o.right, o.left - r.right); }
      var value = primary + gap * 2.5 + Math.abs((direction === 'up' || direction === 'down') ? b.x - a.x : b.y - a.y) * 0.1;
      if (value < score) { score = value; best = el; }
    });
    if (!best) return direction !== 'down';
    current = best;
    showRing(current);
    return true;
  }

  // Frame offset inside the top page (same-origin parents only; provider
  // iframes are full-size at 0,0 otherwise).
  function frameOffset() {
    var x = 0, y = 0, w = window;
    try {
      while (w !== w.top && w.frameElement) { var r = w.frameElement.getBoundingClientRect(); x += r.left; y += r.top; w = w.parent; }
    } catch (e) {}
    return { x: x, y: y, width: (function () { try { return w.top.innerWidth; } catch (e) { return innerWidth; } })() };
  }

  function click(el) {
    if (el.tagName === 'SELECT') { try { el.showPicker(); return; } catch (e) {} }
    // A real tap from Android: providers ignore synthetic (untrusted) clicks.
    var r = el.getBoundingClientRect(), o = frameOffset();
    send({ type: 'tap', frame: id, x: o.x + r.left + r.width / 2, y: o.y + r.top + r.height / 2, width: o.width });
  }

  function stop() {
    current = null; showRing(null);
    clearInterval(wakeTimer); wakeTimer = null;
  }

  function command(c) {
    var v = bestVideo();
    if (c === 'toggle') { if (!v) return; if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); } else v.pause(); return; }
    if (c === 'pause') { if (v) v.pause(); return; }
    if (c.indexOf('seek:') === 0) {
      if (!v) return;
      var t = v.currentTime + Number(c.slice(5));
      if (isFinite(v.duration)) t = Math.min(t, v.duration - 1);
      v.currentTime = Math.max(0, t);
      return;
    }
    // Navigation only in the frame that holds the video.
    if (!v) return;
    if (c === 'nav:enter') {
      wake();
      clearInterval(wakeTimer); wakeTimer = setInterval(function () { wake(); send({ type: 'wake', frame: id }); }, 1500);
      var tries = 0;
      (function attempt() {
        if (move('up')) return;
        if (++tries < 6) { setTimeout(attempt, 150); return; }
        stop(); send({ type: 'nav-exit', frame: id });
      })();
      return;
    }
    if (c === 'nav:exit') { stop(); return; }
    if (c.indexOf('nav:') === 0 && c !== 'nav:click') {
      wake();
      var direction = c.slice(4);
      setTimeout(function () {
        if (!move(direction)) { stop(); send({ type: 'nav-exit', frame: id }); }
      }, 60);
      return;
    }
    if (c === 'nav:click' && current) {
      wake();
      click(current);
      // Menus open after a click: keep the ring on a still-visible target.
      setTimeout(function () { if (current && !visible(current)) { current = null; move('down'); } else showRing(current); }, 250);
    }
  }

  if (bridge) {
    send({ type: 'hello', frame: id });
    bridge.onmessage = function (event) { command(String(event.data || '')); };
  }
})();
