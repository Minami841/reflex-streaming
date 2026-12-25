const WebSocket = require('ws');

async function main() {
  const port = process.env.REFLEX_HOST_DEVTOOLS_PORT || '9222';
  const serverUrl = process.env.REFLEX_TEST_SERVER_URL || 'http://127.0.0.1:4173';
  const deviceName = process.env.REFLEX_TEST_DEVICE_NAME || 'Reflex Host UI Test';
  const username = process.env.REFLEX_TEST_USERNAME || 'uiautomator';
  const password = process.env.REFLEX_TEST_PASSWORD || 'Reflex-Android-Ui-2026';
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

  const expression = `(() => {
    document.querySelector('#server-url').value = ${JSON.stringify(serverUrl)};
    document.querySelector('#device-name').value = ${JSON.stringify(deviceName)};
    document.querySelector('#username').value = ${JSON.stringify(username)};
    document.querySelector('#password').value = ${JSON.stringify(password)};
    document.querySelector('#login-button').click();
    return true;
  })()`;
  const result = await new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true }
    }));
  });

  socket.close();
  if (result.error || result.result.exceptionDetails) throw new Error('Linux Host login UI evaluation failed.');
  process.stdout.write('Linux Host login form submitted through its rendered UI.\n');
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
