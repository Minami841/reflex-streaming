const gamepadButtons = [
  'KeyJ', 'KeyK', 'KeyU', 'KeyI',
  'KeyQ', 'KeyE', 'ShiftLeft', 'Space',
  'Escape', 'Enter', 'ControlLeft', 'KeyF',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'
];

function createInputRouter(write) {
  const keyboardKeys = new Set();
  let controllerKeys = new Set();

  return (input) => {
    if (input.type === 'gamepad-state') {
      const nextKeys = keysForGamepad(input);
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
      if (buttons[index] === 1 || buttons[index] === true) keys.add(code);
    });
  }
  return keys;
}

module.exports = { createInputRouter };
