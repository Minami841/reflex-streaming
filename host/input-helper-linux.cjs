const { spawnSync } = require('node:child_process');
const readline = require('node:readline');

const pressedKeys = new Set();
const pressedButtons = new Set();

const geometry = runXdotool(['getdisplaygeometry']);
const [screenWidth, screenHeight] = geometry.trim().split(/\s+/).map(Number);
if (!Number.isFinite(screenWidth) || !Number.isFinite(screenHeight) || screenWidth < 1 || screenHeight < 1) {
  throw new Error('Could not read the X11 desktop size.');
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  try {
    const message = JSON.parse(line);
    if (message.type === 'key') handleKey(message);
    else if (message.type === 'pointer') handlePointer(message);
    else if (message.type === 'pointer-motion') handlePointerMotion(message);
    else if (message.type === 'wheel') handleWheel(message);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
  }
});

input.on('close', releaseInputs);
process.on('SIGTERM', () => {
  releaseInputs();
  process.exit(0);
});

function handleKey(message) {
  if (message.phase !== 'down' && message.phase !== 'up') return;
  const key = keyName(message.code, message.key);
  if (!key) return;
  const command = message.phase === 'down' ? 'keydown' : 'keyup';
  if (message.phase === 'down') pressedKeys.add(key);
  else pressedKeys.delete(key);
  runXdotool([command, key]);
}

function handlePointer(message) {
  const args = [];
  args.push(...pointerPosition(message));
  if (![0, 1, 2].includes(message.button) || (message.phase !== 'down' && message.phase !== 'up')) {
    if (args.length) runXdotool(args);
    return;
  }
  const button = String(message.button + 1);
  args.push(message.phase === 'down' ? 'mousedown' : 'mouseup', button);
  if (message.phase === 'down') pressedButtons.add(button);
  else pressedButtons.delete(button);
  runXdotool(args);
}

function handlePointerMotion(message) {
  if (isFiniteNumber(message.dx) && isFiniteNumber(message.dy)) {
    runXdotool([
      'mousemove_relative',
      '--',
      String(Math.round(clamp(message.dx, -32768, 32767))),
      String(Math.round(clamp(message.dy, -32768, 32767)))
    ]);
  } else {
    const position = pointerPosition(message);
    if (position.length) runXdotool(position);
  }
}

function pointerPosition(message) {
  if (Number.isInteger(message.absoluteX) && Number.isInteger(message.absoluteY)) {
    return ['mousemove', String(message.absoluteX), String(message.absoluteY)];
  }
  if (isFiniteNumber(message.x) && isFiniteNumber(message.y)) {
    return ['mousemove', absoluteCoordinate(message.x, screenWidth), absoluteCoordinate(message.y, screenHeight)];
  }
  return [];
}

function handleWheel(message) {
  if (!isFiniteNumber(message.deltaY) || message.deltaY === 0) return;
  const button = message.deltaY > 0 ? '5' : '4';
  const count = Math.min(10, Math.max(1, Math.round(Math.abs(message.deltaY) / 120)));
  runXdotool(['click', '--repeat', String(count), '--delay', '0', button]);
}

function releaseInputs() {
  const args = [];
  for (const key of pressedKeys) args.push('keyup', key);
  for (const button of pressedButtons) args.push('mouseup', button);
  if (args.length) runXdotool(args);
  pressedKeys.clear();
  pressedButtons.clear();
}

function keyName(code, key) {
  const aliases = {
    Space: 'space',
    Enter: 'Return',
    Escape: 'Escape',
    Tab: 'Tab',
    Backspace: 'BackSpace',
    ArrowLeft: 'Left',
    ArrowUp: 'Up',
    ArrowRight: 'Right',
    ArrowDown: 'Down',
    ShiftLeft: 'Shift_L',
    ShiftRight: 'Shift_R',
    ControlLeft: 'Control_L',
    ControlRight: 'Control_R',
    AltLeft: 'Alt_L',
    AltRight: 'Alt_R',
    CapsLock: 'Caps_Lock',
    Insert: 'Insert',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'Page_Up',
    PageDown: 'Page_Down',
    EnterNumpad: 'KP_Enter'
  };
  if (aliases[code]) return aliases[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `KP_${code.slice(6)}`;
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return code;
  if (typeof key === 'string' && key.length === 1 && /[a-zA-Z0-9]/.test(key)) return key.toLowerCase();
  return null;
}

function absoluteCoordinate(value, size) {
  return String(Math.round(clamp(value, 0, 1) * (size - 1)));
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function runXdotool(args) {
  const result = spawnSync('xdotool', args, { encoding: 'utf8' });
  if (result.error) throw new Error(`xdotool is unavailable. Install it with your Linux package manager. ${result.error.message}`);
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'xdotool could not inject desktop input.');
  return result.stdout;
}
