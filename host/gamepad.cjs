const gamepadButtons = [
  'KeyJ', 'KeyK', 'KeyU', 'KeyI',
  'KeyQ', 'KeyE', 'ShiftLeft', 'Space',
  'Escape', 'Enter', 'ControlLeft', 'KeyF',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'
];

function createInputRouter(write, writeGamepad = () => false) {
  const keyboardKeys = new Set();
  let controllerKeys = new Set();
  let lastPointerSequence = 0;
  let latestPointerMotion;

  return (input) => {
    if ((input.type === 'pointer' || input.type === 'pointer-motion') && Number.isSafeInteger(input.sequence)) {
      if (input.type === 'pointer-motion') {
        if (input.sequence <= lastPointerSequence) return;
        lastPointerSequence = input.sequence;
        latestPointerMotion = input;
        write(input);
        return;
      }
      lastPointerSequence = Math.max(lastPointerSequence, input.sequence);
      write(input);
      if (latestPointerMotion && latestPointerMotion.sequence > input.sequence) write(latestPointerMotion);
      return;
    }
    if (input.type === 'gamepad-state') {
      const nextKeys = writeGamepad(normalizeGamepad(input)) ? new Set() : keysForGamepad(input);
      for (const code of controllerKeys) {
        if (!nextKeys.has(code) && !keyboardKeys.has(code)) write({ type: 'key', phase: 'up', code });
      }
      for (const code of nextKeys) {
        if (!controllerKeys.has(code) && !keyboardKeys.has(code)) write({ type: 'key', phase: 'down', code });
      }
      controllerKeys = nextKeys;
      return;
    }
    if (input.type === 'key') {
      if (typeof input.code !== 'string' || !['down', 'up'].includes(input.phase)) return;
      if (input.phase === 'down') keyboardKeys.add(input.code);
      else keyboardKeys.delete(input.code);
      if (controllerKeys.has(input.code)) return;
    }
    write(input);
  };
}

function keysForGamepad({ axes, buttons }) {
  const keys = new Set();
  const [horizontal, vertical] = Array.isArray(axes) ? axes : [];
  if (Number.isFinite(horizontal)) {
    if (horizontal < -.25) keys.add('KeyA');
    if (horizontal > .25) keys.add('KeyD');
  }
  if (Number.isFinite(vertical)) {
    if (vertical < -.25) keys.add('KeyW');
    if (vertical > .25) keys.add('KeyS');
  }
  if (Array.isArray(buttons)) {
    gamepadButtons.forEach((code, index) => {
      if (buttons[index] === true || (typeof buttons[index] === 'number' && buttons[index] >= 0.5)) keys.add(code);
    });
  }
  return keys;
}

function normalizeGamepad({ axes, buttons }) {
  const bounded = (value, min) => typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(1, value))
    : Number(value === true);
  return {
    type: 'gamepad-state',
    axes: Array.from({ length: 4 }, (_, index) => bounded(axes?.[index], -1)),
    buttons: Array.from({ length: 17 }, (_, index) => bounded(buttons?.[index], 0))
  };
}

module.exports = { createInputRouter };
