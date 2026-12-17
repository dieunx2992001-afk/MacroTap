// Giao dien app Windows
'use strict';

(async () => {
  const $ = (id) => document.getElementById(id);
  const cfg = await window.rv.getConfig();
  const fmtId = (id) => (id ? id.replace(/(\d{3})(?=\d)/g, '$1 ') : '— — —');

  $('server').value = cfg.server || '';
  $('autostart').checked = !!cfg.openAtLogin;
  if (!cfg.inputAvailable) $('noInput').classList.remove('hidden');

  let autoAccept = !!cfg.autoAccept;
  $('autoAccept').checked = autoAccept;
  $('autoAccept').onchange = (e) => {
    autoAccept = e.target.checked;
    window.rv.setConfig({ autoAccept });
    if (autoAccept) toast('Vào thẳng: đang bật');
  };

  // ---------- thong bao nho ----------
  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  // ---------- quay man hinh ----------
  async function getStream() {
    const src = await window.rv.getScreenSource();
    if (!src.id) throw new Error('Không tìm thấy màn hình');
    const k = Math.min(1, 1920 / Math.max(src.width, src.height)); // toi da 1920px canh dai
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: src.id,
          maxWidth: Math.round(src.width * k),
          maxHeight: Math.round(src.height * k),
          maxFrameRate: 30,
        },
      },
    });
  }

  // ---------- che do cho phep dieu khien ----------
  let host = null;
  function setPill(cls, text) {
    const p = $('online');
    p.className = 'pill ' + cls;
    p.querySelector('span').textContent = text;
  }

  function startHost() {
    if (host) host.stop();
    const server = $('server').value.trim();
    if (!server) {
      setPill('off', 'Chưa nhập máy chủ');
      $('hostErr').textContent = 'Nhập địa chỉ máy chủ ở ô phía dưới rồi bấm Lưu.';
      return;
    }
    setPill('', 'Đang kết nối…');
    host = new RemoteHost({
      server,
      platform: 'windows',
      name: cfg.computerName,
      id: cfg.id,
      getStream,
      confirm: (info) => (autoAccept ? Promise.resolve(true) : window.rv.confirm(info)),
      onInput: (msg) => window.rv.input(msg),
      onSessionEnd: () => window.rv.setSessionActive(false),
      onState: (s) => {
        if (s.online) setPill('on', 'Sẵn sàng');
        else setPill(s.error ? 'off' : '', s.error ? 'Mất kết nối' : 'Đang kết nối…');
        $('myId').textContent = fmtId(s.id);
        $('myPw').textContent = s.password;
        $('hostErr').textContent = s.error || '';
        $('session').classList.toggle('hidden', !s.inSession);
        $('idle').classList.toggle('hidden', s.inSession);
        $('peerName').textContent = s.peerName || '';
        window.rv.setSessionActive(s.inSession);
        if (s.id && s.id !== cfg.id) { cfg.id = s.id; window.rv.setConfig({ id: s.id }); }
      },
    });
    host.start();
  }
  startHost();

  document.querySelectorAll('[data-copy]').forEach((b) => {
    b.addEventListener('click', async () => {
      const text = $(b.dataset.copy).textContent.replace(/\s/g, '');
      if (!text || text.includes('—')) return;
      await navigator.clipboard.writeText(text);
      b.classList.add('done');
      b.querySelector('use').setAttribute('href', '#i-check');
      toast('Đã sao chép');
      setTimeout(() => { b.classList.remove('done'); b.querySelector('use').setAttribute('href', '#i-copy'); }, 1500);
    });
  });

  $('newPw').onclick = () => { if (host) { host.setPassword(RemoteHost.randomPassword()); toast('Đã đổi mật khẩu'); } };
  $('kick').onclick = () => host && host.hangup();
  $('saveServer').onclick = async () => {
    await window.rv.setConfig({ server: $('server').value.trim() });
    toast('Đã lưu máy chủ');
    startHost();
  };
  $('autostart').onchange = async (e) => { e.target.checked = await window.rv.setOpenAtLogin(e.target.checked); };

  // ---------- dieu khien may khac ----------
  let recent = Array.isArray(cfg.recent) ? cfg.recent : [];
  function renderRecent() {
    $('recentBox').classList.toggle('hidden', recent.length === 0);
    $('recent').replaceChildren(...recent.map((id) => {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'chip';
      c.textContent = fmtId(id);
      c.onclick = () => { $('peerId').value = fmtId(id); $('peerPw').focus(); };
      return c;
    }));
  }
  renderRecent();

  $('peerId').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 9).replace(/(\d{3})(?=\d)/g, '$1 ');
  });
  $('viewForm').onsubmit = (e) => {
    e.preventDefault();
    const server = $('server').value.trim();
    const id = $('peerId').value.replace(/\D/g, '');
    if (!server) return toast('Chưa nhập địa chỉ máy chủ');
    if (id.length !== 9) return toast('ID phải gồm 9 chữ số');
    window.rv.openViewer({ server, id, pw: $('peerPw').value.trim(), name: cfg.computerName });
    recent = [id, ...recent.filter((x) => x !== id)].slice(0, 5);
    window.rv.setConfig({ recent });
    renderRecent();
  };
})();
