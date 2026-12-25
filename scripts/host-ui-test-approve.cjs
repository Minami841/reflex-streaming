const WebSocket = require('ws');

async function main() {
  const port = process.env.REFLEX_HOST_DEVTOOLS_PORT || '9222';
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page' && target.url.includes('host/index.html'));
  if (!page) throw new Error('Reflex Host page was not exposed by DevTools.');

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });

  let nextId = 0;
  const pending = new Map();
  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    request.resolve(message);
  });
  const evaluate = (expression) => new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, { resolve });
    socket.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true }
    }));
  });

  let accepted = false;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const result = await evaluate(`(() => { const button = document.querySelector('#request-list .approve-button'); if (!button) return false; button.click(); return true; })()`);
    if (result.result.result.value === true) {
      accepted = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  socket.close();
  if (!accepted) throw new Error('No Linux Host approval request arrived.');
  process.stdout.write('Linux Host approved the Android UI Automator request.\n');
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
