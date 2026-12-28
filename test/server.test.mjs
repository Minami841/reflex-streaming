import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import inputRouter from '../host/gamepad.cjs';
import windowLifecycle from '../host/window-lifecycle.cjs';

let serverProcess;
let baseUrl;
let ipv6Url;
let webSocketUrl;
let stateFile;
let adminCookie;
let guestCookie;

before(async () => {
  const port = await reservePort();
  const basePort = Number(process.env.PORT ?? 0);
  if (basePort && basePort !== port) {
    for (const address of ['http://127.0.0.1:' + basePort, 'http://[::1]:' + basePort]) {
      try {
        const existingServer = await fetch(address + '/api/devices', { signal: AbortSignal.timeout(500) });
        if (existingServer.status === 200) throw new Error('Tests cannot run while a Reflex server is using the configured PORT.');
      } catch (error) {
        if (error.message === 'Tests cannot run while a Reflex server is using the configured PORT.') throw error;
      }
    }
  }
  ipv6Url = 'http://[::1]:' + port;
  baseUrl = `http://127.0.0.1:${port}`;
  webSocketUrl = `ws://127.0.0.1:${port}/ws`;
  stateFile = join(tmpdir(), `reflex-test-${randomUUID()}.json`);
  serverProcess = spawn(process.execPath, ['server.mjs'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      PORT: String(port),
      REFLEX_BIND_HOST: '',
      STATE_FILE: stateFile,
      REFLEX_ADMIN_USERNAME: 'reflex-admin',
      REFLEX_ADMIN_PASSWORD: 'test-password-for-admin',
      REFLEX_ALLOW_REGISTRATION: 'true',
      TURN_URL: 'turn:turn.reflex.test:3478?transport=udp',
      TURN_SECRET: 'test-only-secret'
    },
    stdio: 'ignore'
  });

  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (serverProcess.exitCode !== null) throw new Error('Reflex server exited during startup.');
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) break;
    } catch {}
    if (attempt === 79) throw new Error('Reflex server did not become ready.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const adminResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'reflex-admin', password: 'test-password-for-admin' })
  });
  assert.equal(adminResponse.status, 200);
  adminCookie = getCookie(adminResponse);

  const guestResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'guest-user', password: 'test-password-for-guest' })
  });
  assert.equal(guestResponse.status, 200);
  guestCookie = getCookie(guestResponse);
});

after(async () => {
  if (serverProcess?.pid && serverProcess.exitCode === null && serverProcess.signalCode === null) {
    const exited = once(serverProcess, 'exit');
    serverProcess.kill();
    await exited;
  }
  if (stateFile) await rm(stateFile, { force: true });
});

test('serves the receiver and protects private APIs behind account login', async () => {
  const [page, health, publicConfig, privateConfig] = await Promise.all([
    fetch(baseUrl),
    fetch(`${baseUrl}/healthz`),
    fetch(`${baseUrl}/api/public-config`),
    fetch(`${baseUrl}/api/config`)
  ]);

  assert.equal(page.status, 200);
  assert.match(await page.text(), /设备列表/);
  assert.deepEqual(await health.json(), { status: 'ok', service: 'reflex-signaling' });
  assert.deepEqual(await publicConfig.json(), { registrationEnabled: true });
  assert.equal(privateConfig.status, 401);

  const signedInConfig = await fetch(`${baseUrl}/api/config`, { headers: { cookie: adminCookie } });
  const iceServers = (await signedInConfig.json()).iceServers;
  assert.ok(iceServers.some((server) => String(server.urls).includes('stun:')));
  const turnServer = iceServers.find((server) => String(server.urls).includes('turn:'));
  assert.ok(turnServer);
  assert.match(turnServer.username, /^\d+:reflex$/);
  assert.ok(turnServer.credential);
});

test('serves the local app over IPv6 loopback', async () => {
  const port = new URL(baseUrl).port;
  const response = await fetch(`http://[::1]:${port}/healthz`);
  assert.equal(response.status, 200);
});

test('embedded server reports a port collision without creating account data', async (context) => {
  const isolatedState = join(tmpdir(), `reflex-collision-${randomUUID()}.json`);
  const worker = fork(fileURLToPath(new URL('../host/server-worker.cjs', import.meta.url)), [], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    execArgv: [],
    env: {
      ...process.env,
      PORT: new URL(baseUrl).port,
      REFLEX_BIND_HOST: '',
      STATE_FILE: isolatedState,
      REFLEX_ADMIN_USERNAME: 'collision-admin',
      REFLEX_ADMIN_PASSWORD: 'temporary-collision-password'
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  context.after(async () => {
    const closed = once(worker, 'close');
    worker.kill();
    await closed;
    await rm(isolatedState, { force: true });
  });
  const [message] = await once(worker, 'message', { signal: AbortSignal.timeout(5000) });
  assert.equal(message.startupError, 'EADDRINUSE');
  await assert.rejects(readFile(isolatedState), { code: 'ENOENT' });
});

test('keeps the web client receive-only and lists an empty device directory', async () => {
  const [page, client, devicesResponse] = await Promise.all([
    fetch(baseUrl),
    fetch(`${baseUrl}/app.js`),
    fetch(`${baseUrl}/api/devices`, { headers: { cookie: guestCookie } })
  ]);
  const pageMarkup = await page.text();
  const clientCode = await client.text();

  assert.match(pageMarkup, /id="remote-video" autoplay playsinline/);
  assert.match(clientCode, /addTransceiver\('video', \{ direction: 'recvonly' \}\)/);
  assert.match(clientCode, /addTransceiver\('audio', \{ direction: 'recvonly' \}\)/);
  assert.doesNotMatch(clientCode, /getDisplayMedia|getUserMedia|sendonly/);
  assert.deepEqual(await devicesResponse.json(), { devices: [] });
});

test('desktop hosts stream without rendering a duplicate local preview', async () => {
  const [hostPage, hostMain, hostRenderer, preload, windowsInputHelper, linuxInputHelper] = await Promise.all([
    readFile(new URL('../host/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../host/main.cjs', import.meta.url), 'utf8'),
    readFile(new URL('../host/renderer.js', import.meta.url), 'utf8'),
    readFile(new URL('../host/preload.cjs', import.meta.url), 'utf8'),
    readFile(new URL('../host/input-helper.ps1', import.meta.url), 'utf8'),
    readFile(new URL('../host/input-helper-linux.cjs', import.meta.url), 'utf8')
  ]);

  assert.match(hostMain, /type: response\.accept \? 'viewer:accept' : 'viewer:reject'/);
  assert.match(hostMain, /type: 'host:register'[\s\S]*platform: getHostPlatform\(\)/);
  assert.match(hostMain, /if \(process\.platform === 'win32'\) return 'windows';[\s\S]*if \(process\.platform === 'linux'\) return 'linux';/);
  assert.match(hostMain, /input\?\.viewerId !== activeViewerId/);
  assert.doesNotMatch(hostPage, /id="host-preview"/);
  assert.doesNotMatch(hostRenderer, /hostPreview|connection\.getStats\(/);
  assert.match(hostRenderer, /previewStatus\.textContent = '已连接'/);
  assert.match(hostRenderer, /previewTitle\.textContent = controllable \? '正在被控制' : '正在被观看'/);
  assert.match(preload, /sendSignal: \(viewerId, signal\)/);
  assert.match(hostRenderer, /navigator\.mediaDevices\.getUserMedia\(constraints\)/);
  assert.match(hostRenderer, /chromeMediaSource: 'desktop'/);
  assert.match(hostRenderer, /connection\.addEventListener\('datachannel'/);
  assert.match(hostRenderer, /\['reflex-input-motion', 'reflex-input-actions'\]\.includes\(event\.channel\.label\)/);
  assert.match(hostRenderer, /payload\.kind === 'offer'[\s\S]*setRemoteDescription\(payload\.sdp\)[\s\S]*createAnswer\(\)[\s\S]*kind: 'answer'/);
  assert.doesNotMatch(hostRenderer, /connection\.createOffer\(/);
  assert.match(preload, /getDisplaySource: \(sourceId\) => ipcRenderer\.invoke\('host:get-display-source', sourceId\)/);
  assert.match(windowsInputHelper, /SendInput/);
  assert.match(windowsInputHelper, /MOUSEEVENTF_WHEEL/);
  assert.match(linuxInputHelper, /spawnSync\('xdotool'/);
  assert.match(hostMain, /createInputRouter/);
});

test('maps gamepad controls to keys and releases them without interrupting keyboard input', () => {
  const events = [];
  const route = inputRouter.createInputRouter((event) => events.push(event));
  const buttons = Array(16).fill(0);
  buttons[0] = 1;
  route({ type: 'gamepad-state', axes: [-1, 0], buttons });
  route({ type: 'gamepad-state', axes: [-1, 0], buttons });
  route({ type: 'key', phase: 'down', code: 'KeyA' });
  route({ type: 'gamepad-state', axes: [0, 0] });
  route({ type: 'key', phase: 'up', code: 'KeyA' });
  assert.deepEqual(events.map(({ code, phase }) => [code, phase]), [
    ['KeyA', 'down'], ['KeyJ', 'down'], ['KeyJ', 'up'], ['KeyA', 'up']
  ]);
});

test('preserves analog gamepad values and releases mapped keys when native forwarding starts', () => {
  const events = [];
  const reports = [];
  let native = false;
  const route = inputRouter.createInputRouter((event) => events.push(event), (report) => {
    reports.push(report);
    return native;
  });
  const input = { type: 'gamepad-state', axes: [-.75, 0, .4, 2], buttons: [true, 0, 0, 0, 0, 0, .8] };
  route(input);
  native = true;
  route(input);
  assert.deepEqual(reports[1].axes, [-.75, 0, .4, 1]);
  assert.equal(reports[1].buttons[6], .8);
  assert.deepEqual(events.map(({ code, phase }) => [code, phase]), [
    ['KeyA', 'down'], ['KeyJ', 'down'], ['ShiftLeft', 'down'],
    ['KeyA', 'up'], ['KeyJ', 'up'], ['ShiftLeft', 'up']
  ]);
});

test('drops stale pointer motion without losing a newer position around a click', () => {
  const events = [];
  const route = inputRouter.createInputRouter((event) => events.push(event));

  route({ type: 'pointer-motion', x: 0.2, y: 0.3, sequence: 11 });
  route({ type: 'pointer-motion', x: 0.8, y: 0.9, sequence: 14 });
  route({ type: 'pointer-motion', x: 0.2, y: 0.3, sequence: 11 });
  route({ type: 'pointer', phase: 'down', x: 0.6, y: 0.7, button: 0, sequence: 12 });
  route({ type: 'pointer', phase: 'up', x: 0.8, y: 0.9, button: 0, sequence: 15 });

  assert.deepEqual(events, [
    { type: 'pointer-motion', x: 0.2, y: 0.3, sequence: 11 },
    { type: 'pointer-motion', x: 0.8, y: 0.9, sequence: 14 },
    { type: 'pointer', phase: 'down', x: 0.6, y: 0.7, button: 0, sequence: 12 },
    { type: 'pointer-motion', x: 0.8, y: 0.9, sequence: 14 },
    { type: 'pointer', phase: 'up', x: 0.8, y: 0.9, button: 0, sequence: 15 }
  ]);
});

test('closing Reflex hides it to the tray and quitting allows the window to close', () => {
  const calls = [];
  const window = { hide: () => calls.push('hide'), minimize: () => calls.push('minimize') };
  let prevented = false;
  const event = { preventDefault: () => { prevented = true; } };

  assert.equal(windowLifecycle.minimizeToTray(event, window, true, false), true);
  assert.equal(prevented, true);
  assert.deepEqual(calls, ['hide']);

  calls.length = 0;
  prevented = false;
  assert.equal(windowLifecycle.minimizeToTray(event, window, false, false), true);
  assert.equal(prevented, true);
  assert.deepEqual(calls, ['minimize']);

  calls.length = 0;
  prevented = false;
  assert.equal(windowLifecycle.minimizeToTray(event, window, true, true), false);
  assert.equal(prevented, false);
  assert.deepEqual(calls, []);
});

test('lists shared host devices and requires host approval before routing media signaling', async (context) => {
  const host = await openSocket(adminCookie);
  const viewer = await openSocket(guestCookie, { url: ipv6Url.replace('http:', 'ws:') + '/ws', origin: ipv6Url });
  const otherViewer = await openSocket(guestCookie);
  context.after(() => {
    host.close();
    viewer.close();
    otherViewer.close();
  });

  host.send(JSON.stringify({ type: 'host:register', deviceId: 'gaming-pc-001', name: 'Gaming PC', platform: 'windows' }));
  const hostReady = await receive(host);
  assert.equal(hostReady.type, 'host:ready');
  assert.equal(hostReady.device.name, 'Gaming PC');
  assert.ok(hostReady.iceServers.some((server) => String(server.urls).includes('turn:')));

  const directory = await fetch(`${baseUrl}/api/devices`, { headers: { cookie: guestCookie } });
  const device = (await directory.json()).devices[0];
  assert.equal(device.id, 'gaming-pc-001');
  assert.equal(device.owner, 'reflex-admin');
  assert.equal(device.status, 'online');

  viewer.send(JSON.stringify({ type: 'device:join', deviceId: device.id }));
  const pending = await receive(viewer);
  const hostRequest = await receive(host);
  assert.equal(pending.type, 'viewer:pending');
  assert.equal(hostRequest.type, 'viewer:join_requested');

  const offer = { kind: 'offer', sdp: { type: 'offer', sdp: 'test-sdp' } };
  host.send(JSON.stringify({ type: 'signal', target: hostRequest.viewerId, payload: offer }));
  assert.equal((await receive(host)).code, 'peer_unavailable');

  host.send(JSON.stringify({ type: 'viewer:accept', viewerId: hostRequest.viewerId }));
  const [accepted, viewerJoined] = await Promise.all([receive(viewer), receive(host)]);
  assert.equal(accepted.type, 'viewer:accepted');
  assert.equal(viewerJoined.type, 'viewer:joined');
  assert.deepEqual(viewerJoined.iceServers, accepted.iceServers);
  viewer.send(JSON.stringify({ type: 'signal', target: accepted.hostId, payload: offer }));
  assert.deepEqual(await receive(host), { type: 'signal', from: hostRequest.viewerId, payload: offer });

  const answer = { kind: 'answer', sdp: { type: 'answer', sdp: 'test-answer' } };
  host.send(JSON.stringify({ type: 'signal', target: hostRequest.viewerId, payload: answer }));
  assert.deepEqual(await receive(viewer), { type: 'signal', from: accepted.hostId, payload: answer });

  host.send(JSON.stringify({ type: 'viewer:end', viewerId: hostRequest.viewerId }));
  const [ended, left] = await Promise.all([receive(viewer), receive(host)]);
  assert.deepEqual(ended, { type: 'session:ended', reason: 'host_ended' });
  assert.deepEqual(left, { type: 'viewer:left', viewerId: hostRequest.viewerId });
  const stillOnline = await fetch(`${baseUrl}/api/devices`, { headers: { cookie: guestCookie } });
  assert.equal((await stillOnline.json()).devices.find((entry) => entry.id === device.id).status, 'online');

  otherViewer.send(JSON.stringify({ type: 'device:join', deviceId: device.id }));
  const otherPending = await receive(otherViewer);
  const otherRequest = await receive(host);
  assert.equal(otherPending.type, 'viewer:pending');
  otherViewer.send(JSON.stringify({ type: 'signal', target: hostRequest.viewerId, payload: offer }));
  assert.equal((await receive(otherViewer)).code, 'peer_unavailable');
  host.send(JSON.stringify({ type: 'viewer:reject', viewerId: otherRequest.viewerId }));
  assert.equal((await receive(otherViewer)).code, 'viewer_rejected');
  host.close();
  assert.equal(await waitForDeviceStatus(device.id, 'offline'), 'offline');
});

test('rejects unauthenticated and cross-origin WebSocket requests', async () => {
  const unauthenticated = new WebSocket(webSocketUrl);
  await assert.rejects(once(unauthenticated, 'open'), /Unexpected server response: 401/);

  const crossOrigin = new WebSocket(webSocketUrl, {
    origin: 'https://attacker.example',
    headers: { cookie: adminCookie }
  });
  await assert.rejects(once(crossOrigin, 'open'), /Unexpected server response: 403/);
});

test('auto-connects the device owner and notifies other hosts of presence changes', async (context) => {
  const ownerResponse = await fetch(
    baseUrl + '/api/auth/register',
    { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'direct-owner', password: 'test-password-for-direct-owner' }) }
  );
  assert.equal(ownerResponse.status, 200);
  const ownerCookie = getCookie(ownerResponse);
  const [host, desktop, viewer, otherViewer] = await Promise.all([
    openSocket(ownerCookie), openSocket(ownerCookie), openSocket(ownerCookie), openSocket(guestCookie)
  ]);
  context.after(() => {
    for (const socket of [host, desktop, viewer, otherViewer]) socket.close();
  });

  desktop.send(JSON.stringify({ type: 'host:register', deviceId: 'second-pc-001', name: 'Second PC', platform: 'windows' }));
  assert.equal((await receive(desktop)).type, 'host:ready');

  const presenceChanged = receive(desktop, 'devices:changed');
  host.send(JSON.stringify({ type: 'host:register', deviceId: 'direct-pc-001', name: 'Direct PC', platform: 'linux', autoAccept: true }));
  const { device } = await receive(host);
  assert.equal((await presenceChanged).type, 'devices:changed');

  const hostJoined = receive(host);
  viewer.send(JSON.stringify({ type: 'device:join', deviceId: device.id }));
  const accepted = await receive(viewer);
  assert.equal(accepted.type, 'viewer:accepted');
  const joined = await hostJoined;
  assert.equal(joined.type, 'viewer:joined');

  otherViewer.send(JSON.stringify({ type: 'device:join', deviceId: device.id }));
  assert.equal((await receive(otherViewer)).code, 'host_busy');

  const hostLeft = receive(host);
  viewer.close();
  assert.deepEqual(await hostLeft, { type: 'viewer:left', viewerId: joined.viewerId });

  const hostRequest = receive(host);
  otherViewer.send(JSON.stringify({ type: 'device:join', deviceId: device.id }));
  assert.equal((await receive(otherViewer)).type, 'viewer:pending');
  assert.equal((await hostRequest).type, 'viewer:join_requested');

  const offlineChanged = receive(desktop, 'devices:changed');
  host.close();
  assert.equal((await offlineChanged).type, 'devices:changed');
  assert.equal(await waitForDeviceStatus(device.id, 'offline'), 'offline');
});

test('limits repeated device connection attempts per account', async (context) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const viewer = await openSocket(adminCookie);
    context.after(() => viewer.close());
    viewer.send(JSON.stringify({ type: 'device:join', deviceId: 'offline-pc-001' }));
    const result = await receive(viewer);
    assert.equal(result.code, 'host_offline');
  }

  const blockedViewer = await openSocket(adminCookie);
  context.after(() => blockedViewer.close());
  blockedViewer.send(JSON.stringify({ type: 'device:join', deviceId: 'offline-pc-001' }));
  assert.equal((await receive(blockedViewer)).code, 'join_rate_limited');
});

function openSocket(cookie, options = {}) {
  const socket = new WebSocket(options.url ?? webSocketUrl, {
    headers: { cookie },
    ...(options.origin ? { origin: options.origin } : {})
  });
  return once(socket, 'open').then(() => socket);
}

function receive(socket, type) {
  return new Promise((resolve, reject) => {
    const cleanUp = () => {
      clearTimeout(timeout);
      socket.off('message', onMessage);
      socket.off('error', onError);
    };
    const onMessage = (data) => {
      const message = JSON.parse(data.toString());
      if (type ? message.type !== type : message.type === 'devices:changed') return;
      cleanUp();
      resolve(message);
    };
    const onError = (error) => {
      cleanUp();
      reject(error);
    };
    const timeout = setTimeout(() => onError(new Error('Timed out waiting for a WebSocket message.')), 2000);
    socket.on('message', onMessage);
    socket.on('error', onError);
  });
}

function getCookie(response) {
  return response.headers.get('set-cookie').split(';')[0];
}

async function waitForDeviceStatus(deviceId, expectedStatus) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await fetch(ipv6Url + '/api/devices', { headers: { cookie: guestCookie } });
    const device = (await response.json()).devices.find((entry) => entry.id === deviceId);
    if (device?.status === expectedStatus) return device.status;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const { port } = listener.address();
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}
