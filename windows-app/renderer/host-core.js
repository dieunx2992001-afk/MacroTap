// Phan loi cua "may duoc dieu khien": dang ky ID, nhan yeu cau, gui man hinh qua WebRTC,
// nhan lenh dieu khien qua DataChannel. Khong phu thuoc Electron de de kiem thu.
'use strict';

/* exported RemoteHost */
class RemoteHost {
  /**
   * @param {object} o
   * @param {string} o.server      vd http://192.168.1.10:8080
   * @param {string} o.platform    'windows'
   * @param {string} o.name
   * @param {() => Promise<MediaStream>} o.getStream
   * @param {(info) => Promise<boolean>} o.confirm
   * @param {(msg) => void} o.onInput
   * @param {(state) => void} o.onState
   */
  constructor(o) {
    this.o = o;
    this.ws = null;
    this.id = o.id || null;
    this.password = o.password || RemoteHost.randomPassword();
    this.pc = null;
    this.dc = null;
    this.sid = null;
    this.peerName = '';
    this.stream = null;
    this.retry = 0;
    this.stopped = false;
    this.pending = [];
  }

  static randomPassword() {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const a = new Uint32Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, (n) => chars[n % chars.length]).join('');
  }

  wsUrl() {
    const u = new URL(this.o.server);
    return (u.protocol === 'https:' ? 'wss://' : 'ws://') + u.host + '/ws';
  }

  state(extra = {}) {
    this.o.onState && this.o.onState({
      online: !!(this.ws && this.ws.readyState === 1 && this.id),
      id: this.id,
      password: this.password,
      inSession: !!this.sid,
      peerName: this.peerName,
      ...extra,
    });
  }

  start() {
    this.stopped = false;
    let ws;
    try {
      ws = this.ws = new WebSocket(this.wsUrl());
    } catch (e) {
      this.state({ error: 'Địa chỉ máy chủ không hợp lệ' });
      return;
    }
    ws.onopen = () => {
      this.retry = 0;
      // Gui tin nhan dinh ky: giu ket noi qua router/4G va giu may chu mien phi (Render) khong "ngu"
      clearInterval(this.keepAlive);
      this.keepAlive = setInterval(() => this.send({ type: 'ping' }), 4 * 60 * 1000);
      this.send({ type: 'register', platform: this.o.platform, id: this.id, password: this.password, name: this.o.name });
    };
    ws.onmessage = (ev) => this.onMessage(JSON.parse(ev.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      clearInterval(this.keepAlive);
      this.endSession(false);
      this.state({ error: this.stopped ? '' : 'Mất kết nối máy chủ, đang thử lại…' });
      if (!this.stopped) {
        const delay = Math.min(30000, 1000 * 2 ** this.retry++);
        this.reconnectTimer = setTimeout(() => this.start(), delay);
      }
    };
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.keepAlive);
    this.endSession(true);
    if (this.ws) { const w = this.ws; this.ws = null; w.close(); }
    this.state();
  }

  send(msg) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg)); }

  setPassword(pw) {
    this.password = pw;
    this.send({ type: 'set_password', password: pw });
    this.state();
  }

  async onMessage(msg) {
    switch (msg.type) {
      case 'registered':
        this.id = msg.id;
        this.state({ error: '' });
        break;
      case 'error':
        this.state({ error: msg.message });
        break;
      case 'request': {
        const ok = await this.o.confirm({ from: msg.from, ip: msg.ip });
        this.send({ type: ok ? 'accept' : 'reject', sid: msg.sid });
        if (ok) { this.sid = msg.sid; this.peerName = msg.from; this.state(); }
        break;
      }
      case 'start':
        if (msg.sid === this.sid) await this.startPeer(msg.iceServers);
        break;
      case 'signal':
        if (msg.sid === this.sid) await this.onSignal(msg.data);
        break;
      case 'hangup':
        if (msg.sid === this.sid) this.endSession(false);
        break;
    }
  }

  async startPeer(iceServers) {
    if (!this.stream || !this.stream.active) this.stream = await this.o.getStream();
    const pc = this.pc = new RTCPeerConnection({ iceServers });
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ type: 'signal', sid: this.sid, data: { candidate: e.candidate } });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.hangup();
    };

    const track = this.stream.getVideoTracks()[0];
    try { track.contentHint = 'detail'; } catch {} // uu tien chu ro net hon la muot
    const sender = pc.addTrack(track, this.stream);

    const dc = this.dc = pc.createDataChannel('control', { ordered: true });
    dc.onopen = () => dc.send(JSON.stringify({ t: 'hello', platform: this.o.platform }));
    dc.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      this.o.onInput(m);
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.send({ type: 'signal', sid: this.sid, data: { sdp: pc.localDescription } });

    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = 6_000_000;
      p.encodings[0].maxFramerate = 30;
      p.degradationPreference = 'maintain-resolution';
      await sender.setParameters(p);
    } catch {}
  }

  async onSignal(data) {
    if (!this.pc) return;
    if (data.sdp) {
      await this.pc.setRemoteDescription(data.sdp);
      for (const c of this.pending) await this.pc.addIceCandidate(c).catch(() => {});
      this.pending = [];
    } else if (data.candidate) {
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(data.candidate).catch(() => {});
      else this.pending.push(data.candidate);
    }
  }

  hangup() {
    if (this.sid) this.send({ type: 'hangup', sid: this.sid });
    this.endSession(true);
  }

  endSession(notify) {
    const had = !!this.sid;
    if (this.dc) try { this.dc.close(); } catch {}
    if (this.pc) try { this.pc.close(); } catch {}
    this.dc = this.pc = null;
    this.sid = null;
    this.peerName = '';
    this.pending = [];
    if (this.stream && this.o.releaseStream !== false) {
      this.stream.getTracks().forEach((t) => t.stop()); // tat quay man hinh khi khong co ai xem
      this.stream = null;
    }
    if (had) {
      this.o.onSessionEnd && this.o.onSessionEnd();
      if (notify !== undefined) this.state();
    }
  }
}

if (typeof module !== 'undefined') module.exports = { RemoteHost };
