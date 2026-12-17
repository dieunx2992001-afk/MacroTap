// RemoteView - trang dieu khien (chay tren trinh duyet may tinh, dien thoai,
// trong app Windows va trong app Android).
'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const WS_URL =
    params.get('server') ||
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';

  const ui = {
    connectView: $('connectView'), remoteView: $('remoteView'), form: $('connectForm'),
    id: $('peerId'), pw: $('peerPw'), name: $('myName'), btn: $('connectBtn'), status: $('status'),
    stage: $('stage'), video: $('video'), overlay: $('overlay'), kbd: $('kbd'),
    toolbar: $('toolbar'), stats: $('stats'),
  };

  let ws = null, pc = null, dc = null, sid = null;
  let platform = 'windows';
  let pendingCandidates = [];
  let statsTimer = null;

  // ---------------- Tien ich ----------------
  function setStatus(text, isErr = false) {
    ui.status.textContent = text;
    ui.status.classList.toggle('err', isErr);
  }
  function setPlatform(p) {
    platform = p === 'android' ? 'android' : 'windows';
    document.body.classList.toggle('p-android', platform === 'android');
    document.body.classList.toggle('p-windows', platform === 'windows');
  }
  function setOverlay(text) {
    ui.overlay.querySelector('.overlay-text').textContent = text;
    ui.overlay.classList.remove('hidden');
  }
  function sendWs(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
  function sendCtl(msg) { if (dc && dc.readyState === 'open') dc.send(JSON.stringify(msg)); }

  $('togglePw').addEventListener('click', (e) => {
    const show = ui.pw.type === 'password';
    ui.pw.type = show ? 'text' : 'password';
    e.currentTarget.classList.toggle('on', show);
  });

  try { ui.name.value = localStorage.getItem('rv_name') || ''; } catch {}
  ui.id.addEventListener('input', () => {
    const d = ui.id.value.replace(/\D/g, '').slice(0, 9);
    ui.id.value = d.replace(/(\d{3})(?=\d)/g, '$1 ');
  });

  // ---------------- Ket noi ----------------
  ui.form.addEventListener('submit', (e) => {
    e.preventDefault();
    connect(ui.id.value.replace(/\D/g, ''), ui.pw.value.trim(), ui.name.value.trim());
  });

  function connect(id, password, name) {
    if (!/^\d{9}$/.test(id)) return setStatus('ID phải gồm 9 chữ số', true);
    try { localStorage.setItem('rv_name', name); } catch {}
    ui.btn.disabled = true;
    setStatus('Đang kết nối tới máy chủ…');
    cleanup(false);
    ws = new WebSocket(WS_URL);
    ws.onopen = () => sendWs({ type: 'connect', id, password, name: name || defaultName() });
    ws.onerror = () => {
      setStatus('Không kết nối được máy chủ. Nếu máy chủ đặt trên Render (gói miễn phí), hãy đợi khoảng 1 phút cho máy chủ khởi động rồi thử lại.', true);
      ui.btn.disabled = false;
    };
    ws.onclose = () => { if (sid) endSession('Mất kết nối máy chủ'); ui.btn.disabled = false; };
    ws.onmessage = (ev) => onWsMessage(JSON.parse(ev.data));
  }

  function defaultName() {
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) return 'Điện thoại Android';
    if (/iPhone|iPad/i.test(ua)) return 'iPhone/iPad';
    if (/Windows/i.test(ua)) return 'Máy tính Windows';
    if (/Mac/i.test(ua)) return 'Máy Mac';
    return 'Trình duyệt';
  }

  async function onWsMessage(msg) {
    switch (msg.type) {
      case 'error':
        setStatus(msg.message || 'Lỗi', true);
        ui.btn.disabled = false;
        ws.close();
        break;
      case 'waiting':
        sid = msg.sid;
        setPlatform(msg.platform);
        setStatus('Đang chờ máy kia bấm Chấp nhận…');
        break;
      case 'accepted':
        setPlatform(msg.platform);
        setStatus('Đã được chấp nhận, đang mở kết nối…');
        createPeer(msg.iceServers);
        showRemote();
        break;
      case 'signal':
        await onSignal(msg.data);
        break;
      case 'hangup': {
        const reasons = {
          rejected: 'Máy kia đã từ chối kết nối',
          host_left: 'Máy kia đã tắt chia sẻ',
          hangup: 'Phiên đã kết thúc',
        };
        endSession(reasons[msg.reason] || 'Phiên đã kết thúc');
        break;
      }
    }
  }

  function createPeer(iceServers) {
    pc = new RTCPeerConnection({ iceServers });
    pc.onicecandidate = (e) => { if (e.candidate) sendWs({ type: 'signal', sid, data: { candidate: e.candidate } }); };
    pc.ontrack = (e) => {
      ui.video.srcObject = e.streams[0] || new MediaStream([e.track]);
      ui.video.play().catch(() => {});
    };
    ui.video.onloadeddata = () => ui.overlay.classList.add('hidden');
    pc.ondatachannel = (e) => {
      dc = e.channel;
      dc.onmessage = (ev) => {
        try {
          const m = JSON.parse(ev.data);
          if (m.t === 'hello') setPlatform(m.platform);
        } catch {}
      };
    };
    pc.onconnectionstatechange = () => {
      const s = pc && pc.connectionState;
      if (s === 'failed') endSession('Không kết nối trực tiếp được. Cần cấu hình máy chủ TURN (xem README).');
      if (s === 'disconnected') setOverlay('Mạng chập chờn, đang thử lại…');
      if (s === 'connected') ui.overlay.classList.add('hidden');
    };
  }

  async function onSignal(data) {
    if (!pc) return;
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp);
      for (const c of pendingCandidates) await pc.addIceCandidate(c).catch(() => {});
      pendingCandidates = [];
      if (data.sdp.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendWs({ type: 'signal', sid, data: { sdp: pc.localDescription } });
      }
    } else if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
      else pendingCandidates.push(data.candidate);
    }
  }

  function showRemote() {
    ui.connectView.classList.add('hidden');
    ui.remoteView.classList.remove('hidden');
    setOverlay('Đang chờ hình ảnh…');
    statsTimer = setInterval(updateStats, 2000);
    if (matchMedia('(pointer: fine)').matches) focusKbd(); // may tinh: san sang nhan phim
  }

  function endSession(text) {
    if (sid) sendWs({ type: 'hangup', sid });
    cleanup(true);
    ui.remoteView.classList.add('hidden');
    ui.connectView.classList.remove('hidden');
    setStatus(text, true);
    ui.btn.disabled = false;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  function cleanup(closeWs) {
    releaseAllKeys();
    clearInterval(statsTimer);
    if (dc) try { dc.close(); } catch {}
    if (pc) try { pc.close(); } catch {}
    dc = pc = null;
    sid = null;
    pendingCandidates = [];
    ui.video.srcObject = null;
    ui.stats.textContent = '';
    if (closeWs && ws) { const w = ws; ws = null; try { w.close(); } catch {} }
  }

  // ---------------- Thong ke ----------------
  let lastBytes = 0, lastTs = 0;
  async function updateStats() {
    if (!pc) return;
    const rep = await pc.getStats();
    let fps = 0, w = 0, h = 0, kbps = 0, route = '';
    const pairs = {};
    rep.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') {
        fps = r.framesPerSecond || 0; w = r.frameWidth || 0; h = r.frameHeight || 0;
        if (lastTs) kbps = Math.round(((r.bytesReceived - lastBytes) * 8) / (r.timestamp - lastTs));
        lastBytes = r.bytesReceived; lastTs = r.timestamp;
      }
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pairs.sel = r;
      if (r.type === 'local-candidate') pairs[r.id] = r;
    });
    if (pairs.sel && pairs[pairs.sel.localCandidateId]) {
      route = pairs[pairs.sel.localCandidateId].candidateType === 'relay' ? 'TURN' : 'P2P';
    }
    ui.stats.textContent = w ? `${w}×${h} · ${Math.round(fps)}fps · ${kbps}kb/s · ${route}` : '';
  }

  // ---------------- Toa do ----------------
  // Doi toa do man hinh sang toa do 0..1 tren hinh (video dung object-fit: contain)
  function mapPoint(clientX, clientY) {
    const v = ui.video;
    const r = v.getBoundingClientRect();
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(r.width / vw, r.height / vh);
    const cw = vw * scale, ch = vh * scale;
    const left = r.left + (r.width - cw) / 2, top = r.top + (r.height - ch) / 2;
    const x = (clientX - left) / cw, y = (clientY - top) / ch;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
  }

  // Gom cac lenh di chuyen, chi gui 1 lan moi khung hinh
  let pendingMove = null, moveRaf = 0;
  function queueMove(p) {
    pendingMove = p;
    if (!moveRaf) moveRaf = requestAnimationFrame(() => {
      moveRaf = 0;
      if (pendingMove) sendCtl({ t: 'pm', x: pendingMove.x, y: pendingMove.y });
      pendingMove = null;
    });
  }
  function flushMove() {
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    if (pendingMove) sendCtl({ t: 'pm', x: pendingMove.x, y: pendingMove.y });
    pendingMove = null;
  }

  // ---------------- Chuot ----------------
  const stage = ui.stage;
  stage.addEventListener('contextmenu', (e) => e.preventDefault());

  let mouseDown = false;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return onTouchDown(e);
    const p = mapPoint(e.clientX, e.clientY);
    if (!p || !p.inside) return;
    e.preventDefault();
    focusKbd();
    stage.setPointerCapture(e.pointerId);
    if (platform === 'android' && e.button === 2) return sendCtl({ t: 'nav', a: 'back' });
    if (platform === 'android' && e.button !== 0) return;
    mouseDown = true;
    flushMove();
    sendCtl({ t: 'pd', x: p.x, y: p.y, b: e.button });
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return onTouchMove(e);
    if (platform === 'android' && !mouseDown) return;
    const p = mapPoint(e.clientX, e.clientY);
    if (p) queueMove(p);
  });
  const mouseUp = (e) => {
    if (e.pointerType !== 'mouse') return onTouchUp(e);
    if (platform === 'android' && !mouseDown) return;
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;
    flushMove();
    if (platform === 'android' && e.button === 2) return;
    mouseDown = false;
    sendCtl({ t: 'pu', x: p.x, y: p.y, b: e.button });
  };
  stage.addEventListener('pointerup', mouseUp);
  stage.addEventListener('pointercancel', mouseUp);

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    sendCtl({ t: 'wheel', x: p.x, y: p.y, dx: e.deltaX * k, dy: e.deltaY * k });
  }, { passive: false });

  // ---------------- Cham (dien thoai) ----------------
  // Dieu khien Android: cham truc tiep.
  // Dieu khien Windows: cham = click, keo = keo chuot, giu lau = chuot phai,
  //                     2 ngon vuot = cuon.
  const touches = new Map();
  let t1 = null;            // { id, start, last, pressed, timer }
  let scrollY = null;
  let rightNext = false;
  const TAP_SLOP = 10;

  function onTouchDown(e) {
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;

    if (touches.size === 1) {
      t1 = { id: e.pointerId, sx: e.clientX, sy: e.clientY, p, pressed: false, done: false, timer: 0 };
      if (platform === 'android') {
        t1.pressed = true;
        sendCtl({ t: 'pd', x: p.x, y: p.y, b: 0 });
      } else {
        sendCtl({ t: 'pm', x: p.x, y: p.y });
        t1.timer = setTimeout(() => {
          if (t1 && !t1.pressed && !t1.done) {
            t1.done = true;
            click(t1.p, 2);
            if (navigator.vibrate) navigator.vibrate(20);
          }
        }, 600);
      }
    } else if (touches.size === 2) {
      // Chuyen sang che do cuon
      if (t1) {
        clearTimeout(t1.timer);
        if (t1.pressed) sendCtl({ t: 'pu', x: t1.p.x, y: t1.p.y, b: 0 });
        t1.done = true;
      }
      scrollY = avgY();
    }
  }

  function onTouchMove(e) {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size >= 2 && scrollY !== null) {
      const y = avgY();
      const dy = (scrollY - y) * 3;
      if (Math.abs(dy) >= 6) {
        const c = t1 ? t1.p : { x: 0.5, y: 0.5 };
        if (platform === 'android') sendCtl({ t: 'wheel', x: c.x, y: c.y, dx: 0, dy });
        else sendCtl({ t: 'wheel', x: c.x, y: c.y, dx: 0, dy });
        scrollY = y;
      }
      return;
    }
    if (!t1 || t1.id !== e.pointerId || t1.done) return;
    const p = mapPoint(e.clientX, e.clientY);
    if (!p) return;
    t1.p = p;
    if (platform === 'windows' && !t1.pressed) {
      if (Math.hypot(e.clientX - t1.sx, e.clientY - t1.sy) > TAP_SLOP) {
        clearTimeout(t1.timer);
        t1.pressed = true;
        sendCtl({ t: 'pd', x: p.x, y: p.y, b: 0 });
      } else return;
    }
    queueMove(p);
  }

  function onTouchUp(e) {
    touches.delete(e.pointerId);
    if (touches.size < 2) scrollY = null;
    if (!t1 || t1.id !== e.pointerId) return;
    clearTimeout(t1.timer);
    const p = mapPoint(e.clientX, e.clientY) || t1.p;
    flushMove();
    if (!t1.done) {
      if (t1.pressed) sendCtl({ t: 'pu', x: p.x, y: p.y, b: 0 });
      else click(p, rightNext ? 2 : 0);
    }
    if (rightNext && platform === 'windows') setRightNext(false);
    t1 = null;
  }

  function avgY() {
    let s = 0;
    for (const t of touches.values()) s += t.y;
    return s / touches.size;
  }
  function click(p, b) {
    sendCtl({ t: 'pd', x: p.x, y: p.y, b });
    sendCtl({ t: 'pu', x: p.x, y: p.y, b });
  }
  function setRightNext(v) {
    rightNext = v;
    document.querySelector('[data-act="rclick"]').classList.toggle('on', v);
  }

  // ---------------- Ban phim ----------------
  const pressed = new Set();
  function keyDown(code, key) { pressed.add(code); sendCtl({ t: 'key', code, key, down: true }); }
  function keyUp(code, key) { pressed.delete(code); sendCtl({ t: 'key', code, key, down: false }); }
  function tapKey(code, key) { keyDown(code, key); keyUp(code, key); }
  function sendText(text) { if (text) sendCtl({ t: 'text', text }); }
  function releaseAllKeys() { for (const c of [...pressed]) keyUp(c, ''); }

  const isRemote = () => !ui.remoteView.classList.contains('hidden');

  // Moi thao tac go deu di qua o nhap an (ui.kbd):
  //  - phim chuc nang / to hop phim (Ctrl+C, mui ten, F5...) -> gui ma phim
  //  - chu thuong, chu co dau (Unikey, bo go Telex cua Windows/Mac, ban phim dien thoai),
  //    dan chu -> de trinh duyet dua vao o nhap, roi so sanh noi dung truoc/sau de gui.
  const SENTINEL = '        ';
  let prevVal = SENTINEL, composing = false;
  function resetKbd() {
    ui.kbd.value = SENTINEL;
    prevVal = SENTINEL;
    ui.kbd.setSelectionRange(SENTINEL.length, SENTINEL.length);
  }
  resetKbd();
  function focusKbd() { if (document.activeElement !== ui.kbd) { resetKbd(); ui.kbd.focus({ preventScroll: true }); } }

  const DIRECT_KEYS = new Set(['Backspace', 'Enter', 'Tab', 'Escape', 'Delete', 'Insert', 'Home', 'End',
    'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ContextMenu', 'PrintScreen',
    'Pause', 'CapsLock', 'NumLock', 'ScrollLock']);
  const MODIFIERS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS']);

  ui.kbd.addEventListener('keydown', (e) => {
    if (!isRemote()) return;
    if (e.isComposing || e.keyCode === 229 || e.key === 'Process' || e.key === 'Unidentified') return; // bo go dang xu ly
    const combo = e.ctrlKey || e.altKey || e.metaKey;
    const special = DIRECT_KEYS.has(e.key) || /^F\d{1,2}$/.test(e.key);
    if (platform === 'android') {
      if (MODIFIERS.has(e.key) || (!special && !combo)) return; // chu thuong -> qua o nhap
      e.preventDefault();
      if (e.key === 'Escape') return sendCtl({ t: 'nav', a: 'back' });
      if (special) sendCtl({ t: 'key', code: e.code, key: e.key, down: true });
      return;
    }
    // Windows: Shift giu nguyen de bo go van nhan chu hoa; Ctrl/Alt/Win gui ngay
    if (MODIFIERS.has(e.key)) {
      if (e.key !== 'Shift' && e.code) { e.preventDefault(); keyDown(e.code, e.key); }
      else if (e.key === 'Shift' && e.code) keyDown(e.code, e.key);
      return;
    }
    if (special || combo) {
      e.preventDefault();
      if (e.code) keyDown(e.code, e.key);
    }
  });
  ui.kbd.addEventListener('keyup', (e) => {
    if (platform === 'windows' && pressed.has(e.code)) keyUp(e.code, e.key);
  });
  // Phim bam khi o nhap chua co focus (vd vua click ra ngoai) -> chuyen focus vao
  document.addEventListener('keydown', (e) => {
    if (isRemote() && e.target !== ui.kbd && !e.target.closest('input')) focusKbd();
  }, true);
  window.addEventListener('blur', releaseAllKeys);

  ui.kbd.addEventListener('compositionstart', () => (composing = true));
  ui.kbd.addEventListener('compositionend', () => { composing = false; syncKbd(); });
  ui.kbd.addEventListener('input', syncKbd);
  function syncKbd() {
    const cur = ui.kbd.value;
    let i = 0;
    while (i < prevVal.length && i < cur.length && prevVal[i] === cur[i]) i++;
    const del = prevVal.length - i;
    for (let k = 0; k < del; k++) tapKey('Backspace', 'Backspace');
    const parts = cur.slice(i).split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) tapKey('Enter', 'Enter');
      sendText(part);
    });
    prevVal = cur;
    if (!composing && (cur.length < SENTINEL.length || cur.length > 80 || cur.includes('\n'))) resetKbd();
  }

  // ---------------- Thanh cong cu ----------------
  $('tbToggle').addEventListener('click', () => ui.toolbar.classList.toggle('collapsed'));
  ui.toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    switch (act) {
      case 'keyboard':
        if (document.activeElement === ui.kbd) ui.kbd.blur();
        else focusKbd();
        break;
      case 'back': case 'home': case 'recents': case 'notifications':
        sendCtl({ t: 'nav', a: act });
        break;
      case 'win': tapKey('MetaLeft', 'Meta'); break;
      case 'esc': tapKey('Escape', 'Escape'); break;
      case 'alttab':
        keyDown('AltLeft', 'Alt'); tapKey('Tab', 'Tab'); keyUp('AltLeft', 'Alt');
        break;
      case 'rclick': setRightNext(!rightNext); break;
      case 'fullscreen':
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else document.documentElement.requestFullscreen().catch(() => {});
        break;
      case 'hangup': endSession('Bạn đã ngắt kết nối'); break;
    }
  });
  // Khong de nut tren thanh cong cu lay focus cua o ban phim
  ui.toolbar.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });

  // ---------------- Tu ket noi tu URL (?id=...&pw=...) ----------------
  if (params.get('id')) {
    ui.id.value = params.get('id');
    ui.id.dispatchEvent(new Event('input'));
    if (params.get('name')) ui.name.value = params.get('name');
    if (params.get('pw')) {
      ui.pw.value = params.get('pw');
      history.replaceState(null, '', location.pathname); // khong luu mat khau tren thanh dia chi
      connect(ui.id.value.replace(/\D/g, ''), ui.pw.value, ui.name.value);
    }
  }

  window.__rv = { sendCtl, get platform() { return platform; } }; // de kiem thu
})();
