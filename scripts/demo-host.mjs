import { once } from 'node:events';
import { hostname, platform } from 'node:os';
import { createInterface } from 'node:readline/promises';
import WebSocket from 'ws';

const server = new URL(process.argv[2] ?? 'http://127.0.0.1:4173');
if (!['http:', 'https:'].includes(server.protocol)) throw new Error('Use an HTTP or HTTPS Reflex URL.');
const username = process.env.REFLEX_TEST_USERNAME ?? process.env.REFLEX_ADMIN_USERNAME ?? 'reflex-admin';
const password = process.env.REFLEX_TEST_PASSWORD ?? process.env.REFLEX_ADMIN_PASSWORD;
if (!password) throw new Error('Set REFLEX_TEST_PASSWORD for the test account before starting the host.');

const response = await fetch(new URL('/api/auth/login', server), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username, password })
});
if (!response.ok) throw new Error('Test host sign-in failed. HTTP ' + response.status);
const cookie = response.headers.get('set-cookie').split(';')[0];
const socketUrl = new URL('/ws', server);
socketUrl.protocol = server.protocol === 'https:' ? 'wss:' : 'ws:';
const socket = new WebSocket(socketUrl, { headers: { cookie } });
await once(socket, 'open');

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const requests = new Map();
const send = (message) => socket.send(JSON.stringify(message));
socket.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
socket.on('close', () => prompt.close());
socket.on('message', (data) => {
  const message = JSON.parse(data.toString());
  if (message.type === 'host:ready') {
    console.log(message.device.name + ' is online. This host tests signaling and sends no media.');
  } else if (message.type === 'viewer:join_requested') {
    requests.set(message.viewerId, message.viewerName);
    console.log(message.viewerName + ' requested access. Enter accept ' + message.viewerId + ' or reject ' + message.viewerId);
  } else if (message.type === 'viewer:left') {
    requests.delete(message.viewerId);
    console.log('Viewer left.');
  } else if (message.type === 'signal' && message.payload?.kind === 'offer') {
    console.log('Received the browser WebRTC offer. Sign-in, selection, and approval succeeded.');
  } else if (message.type === 'session:error') {
    console.error(message.message);
    if (!message.code.startsWith('viewer_')) socket.close();
  }
});

send({
  type: 'host:register',
  deviceId: process.env.REFLEX_TEST_DEVICE_ID ?? 'reflex-test-' + hostname().replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60),
  name: process.env.REFLEX_TEST_DEVICE_NAME ?? 'Reflex test host',
  platform: platform() === 'win32' ? 'windows' : 'linux'
});

for await (const line of prompt) {
  const [action, viewerId] = line.trim().split(' ');
  if (action === 'quit') break;
  if (['accept', 'reject'].includes(action) && requests.delete(viewerId)) {
    send({ type: 'viewer:' + action, viewerId });
  } else {
    console.log('Enter accept <viewer-id>, reject <viewer-id>, or quit.');
  }
}
prompt.close();
socket.close();
