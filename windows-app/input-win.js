// Gia lap chuot va ban phim tren Windows bang ham SendInput cua user32.dll
// (dung koffi, khong can bien dich native module).
'use strict';

let api = null;

function load() {
  if (api) return api;
  if (process.platform !== 'win32') {
    api = { available: false };
    return api;
  }
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');

  const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
    dx: 'int32', dy: 'int32', mouseData: 'int32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
  });
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
    wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
  });
  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
  const INPUT_UNION = koffi.union('INPUT_UNION', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
  const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_UNION });

  const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, _In_ INPUT *pInputs, int cbSize)');
  const MapVirtualKeyW = user32.func('uint32 __stdcall MapVirtualKeyW(uint32 uCode, uint32 uMapType)');

  api = { available: true, koffi, INPUT, SendInput, MapVirtualKeyW, size: koffi.sizeof(INPUT) };
  return api;
}

const INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
const MOUSEEVENTF = {
  MOVE: 0x0001, LEFTDOWN: 0x0002, LEFTUP: 0x0004, RIGHTDOWN: 0x0008, RIGHTUP: 0x0010,
  MIDDLEDOWN: 0x0020, MIDDLEUP: 0x0040, WHEEL: 0x0800, HWHEEL: 0x1000, ABSOLUTE: 0x8000,
};
const KEYEVENTF = { EXTENDEDKEY: 0x0001, KEYUP: 0x0002, UNICODE: 0x0004, SCANCODE: 0x0008 };

// KeyboardEvent.code -> ma phim ao (VK) cua Windows
const VK = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, NumpadEnter: 0x0d, ShiftLeft: 0xa0, ShiftRight: 0xa1,
  ControlLeft: 0xa2, ControlRight: 0xa3, AltLeft: 0xa4, AltRight: 0xa5, Pause: 0x13, CapsLock: 0x14,
  Escape: 0x1b, Space: 0x20, PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, PrintScreen: 0x2c,
  Insert: 0x2d, Delete: 0x2e, MetaLeft: 0x5b, MetaRight: 0x5c, OSLeft: 0x5b, OSRight: 0x5c,
  ContextMenu: 0x5d, NumpadMultiply: 0x6a, NumpadAdd: 0x6b, NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e, NumpadDivide: 0x6f, NumLock: 0x90, ScrollLock: 0x91,
  Semicolon: 0xba, Equal: 0xbb, Comma: 0xbc, Minus: 0xbd, Period: 0xbe, Slash: 0xbf,
  Backquote: 0xc0, BracketLeft: 0xdb, Backslash: 0xdc, BracketRight: 0xdd, Quote: 0xde,
  IntlBackslash: 0xe2,
};
for (let i = 0; i < 26; i++) VK['Key' + String.fromCharCode(65 + i)] = 0x41 + i;
for (let i = 0; i < 10; i++) { VK['Digit' + i] = 0x30 + i; VK['Numpad' + i] = 0x60 + i; }
for (let i = 1; i <= 24; i++) VK['F' + i] = 0x6f + i;

const EXTENDED = new Set([
  'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Insert', 'Delete', 'Home', 'End', 'PageUp',
  'PageDown', 'ControlRight', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'ContextMenu',
  'NumpadEnter', 'NumpadDivide', 'PrintScreen', 'NumLock',
]);

const BUTTONS = [
  [MOUSEEVENTF.LEFTDOWN, MOUSEEVENTF.LEFTUP],
  [MOUSEEVENTF.MIDDLEDOWN, MOUSEEVENTF.MIDDLEUP],
  [MOUSEEVENTF.RIGHTDOWN, MOUSEEVENTF.RIGHTUP],
];

const heldKeys = new Set();
const heldButtons = new Set();
let wheelAccY = 0, wheelAccX = 0;

function sendMouse(flags, x, y, data = 0) {
  const a = load();
  if (!a.available) return;
  a.SendInput(1, {
    type: INPUT_MOUSE,
    u: { mi: { dx: x, dy: y, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
  }, a.size);
}

function sendKey(vk, scan, flags) {
  const a = load();
  if (!a.available) return;
  a.SendInput(1, {
    type: INPUT_KEYBOARD,
    u: { ki: { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
  }, a.size);
}

const abs = (v) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 65535);

function moveTo(x, y) {
  sendMouse(MOUSEEVENTF.MOVE | MOUSEEVENTF.ABSOLUTE, abs(x), abs(y));
}

function keyByCode(code, down) {
  const vk = VK[code];
  if (!vk) return;
  const a = load();
  const scan = a.available ? a.MapVirtualKeyW(vk, 0) : 0;
  let flags = down ? 0 : KEYEVENTF.KEYUP;
  if (EXTENDED.has(code)) flags |= KEYEVENTF.EXTENDEDKEY;
  sendKey(vk, scan, flags);
  if (down) heldKeys.add(code); else heldKeys.delete(code);
}

function typeText(text) {
  for (const ch of String(text)) {
    if (ch === '\n' || ch === '\r') { keyByCode('Enter', true); keyByCode('Enter', false); continue; }
    if (ch === '\t') { keyByCode('Tab', true); keyByCode('Tab', false); continue; }
    // ky tu ngoai BMP (emoji) gom 2 don vi UTF-16, gui tung don vi
    for (let i = 0; i < ch.length; i++) {
      const unit = ch.charCodeAt(i);
      sendKey(0, unit, KEYEVENTF.UNICODE);
      sendKey(0, unit, KEYEVENTF.UNICODE | KEYEVENTF.KEYUP);
    }
  }
}

/** Xu ly 1 lenh tu kenh dieu khien. Toa do x,y trong khoang 0..1 cua man hinh chinh. */
function handle(msg) {
  if (!msg || typeof msg.t !== 'string') return;
  switch (msg.t) {
    case 'pm':
      moveTo(msg.x, msg.y);
      break;
    case 'pd':
    case 'pu': {
      const b = BUTTONS[msg.b] ? msg.b : 0;
      const down = msg.t === 'pd';
      sendMouse(MOUSEEVENTF.MOVE | MOUSEEVENTF.ABSOLUTE | BUTTONS[b][down ? 0 : 1], abs(msg.x), abs(msg.y));
      if (down) heldButtons.add(b); else heldButtons.delete(b);
      break;
    }
    case 'wheel': {
      if (msg.x !== undefined) moveTo(msg.x, msg.y);
      // trinh duyet ~100px moi nac, Windows 120 don vi moi nac
      wheelAccY += -(Number(msg.dy) || 0) * 1.2;
      wheelAccX += (Number(msg.dx) || 0) * 1.2;
      const wy = Math.trunc(wheelAccY), wx = Math.trunc(wheelAccX);
      if (wy) { sendMouse(MOUSEEVENTF.WHEEL, 0, 0, wy); wheelAccY -= wy; }
      if (wx) { sendMouse(MOUSEEVENTF.HWHEEL, 0, 0, wx); wheelAccX -= wx; }
      break;
    }
    case 'key':
      keyByCode(String(msg.code || ''), !!msg.down);
      break;
    case 'text':
      typeText(String(msg.text || '').slice(0, 2000));
      break;
  }
}

/** Nha moi phim/nut dang giu (khi ngat ket noi) de khong bi ket phim Ctrl, Alt... */
function releaseAll() {
  for (const code of [...heldKeys]) keyByCode(code, false);
  for (const b of [...heldButtons]) {
    sendMouse(BUTTONS[b][1], 0, 0);
    heldButtons.delete(b);
  }
}

module.exports = { handle, releaseAll, isAvailable: () => load().available, VK };
