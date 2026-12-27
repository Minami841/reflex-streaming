import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { randomUUID, randomBytes, createHash, createHmac, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const scrypt = promisify(scryptCallback);
const root = fileURLToPath(new URL('.', import.meta.url));
const publicRoot = resolve(root, 'public');
const port = Number(process.env.PORT ?? 4173);
const tlsCertificate = process.env.REFLEX_TLS_CERT;
const tlsPrivateKey = process.env.REFLEX_TLS_KEY;
const stateFile = resolve(process.env.STATE_FILE ?? resolve(root, 'data', 'reflex-state.json'));
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
const users = new Map();
const deviceCatalog = new Map();
const sessions = new Map();
const hosts = new Map();
const devices = new Map();
const peers = new Map();
const joinAttempts = new Map();
const loginAttempts = new Map();
let stateWrite = Promise.resolve();
let ready = false;

if (Boolean(tlsCertificate) !== Boolean(tlsPrivateKey)) {
  throw new Error('Set both REFLEX_TLS_CERT and REFLEX_TLS_KEY to enable HTTPS.');
}
const tlsOptions = tlsCertificate && {
  cert: await readFile(tlsCertificate),
  key: await readFile(tlsPrivateKey)
};
const server = tlsOptions ? createHttpsServer(tlsOptions, handleRequest) : createServer(handleRequest);

async function handleRequest(request, response) {
  if (!ready) {
    replyText(response, 503, 'Reflex is starting');
    return;
  }
  const rawPath = request.url.split('?', 1)[0];
  if (rawPath.length > 2048 || !rawPath.startsWith('/') || rawPath.startsWith('//')) {
    replyText(response, 400, 'Invalid request URL');
    return;
  }
  let url;
  try {
    url = new URL(request.url, 'http://localhost');
  } catch {
    replyText(response, 400, 'Invalid request URL');
    return;
  }

  if (url.pathname === '/healthz') {
    reply(response, 200, { status: 'ok', service: 'reflex-signaling' });
    return;
  }

  if (url.pathname.startsWith('/api/auth/') && request.method === 'POST' && !isAllowedOrigin(request.headers.origin, request)) {
    reply(response, 403, { error: 'invalid_origin', message: 'This request must come from the Reflex site.' });
    return;
  }

  if (url.pathname === '/api/auth/login' && request.method === 'POST') {
    await login(request, response);
    return;
  }
  if (url.pathname === '/api/auth/register' && request.method === 'POST') {
    await register(request, response);
    return;
  }
  if (url.pathname === '/api/public-config' && request.method === 'GET') {
    reply(response, 200, { registrationEnabled: process.env.REFLEX_ALLOW_REGISTRATION === 'true' });
    return;
  }

  const username = getSessionUsername(request);
  if (url.pathname.startsWith('/api/') && !username) {
    reply(response, 401, { error: 'authentication_required', message: 'Sign in to continue.' });
    return;
  }

  if (url.pathname === '/api/auth/me' && request.method === 'GET') {
    reply(response, 200, { username });
    return;
  }

  if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
    logout(request, response);
    return;
  }

  if (url.pathname === '/api/devices' && request.method === 'GET') {
    const allDevices = [...deviceCatalog.values()]
      .map((device) => ({
        id: device.id,
        name: device.name,
        platform: device.platform,
        owner: device.owner,
        lastSeen: device.lastSeen,
        onlineSince: devices.get(device.id)?.onlineSince ?? null,
        status: devices.has(device.id) ? 'online' : 'offline'
      }))
      .sort((first, second) => first.name.localeCompare(second.name));
    reply(response, 200, { devices: allDevices });
    return;
  }

  if (url.pathname === '/api/config' && request.method === 'GET') {
    reply(response, 200, { iceServers: getIceServers(process.env) });
    return;
  }

  const requestedPath = url.pathname === '/' ? '/index.html' : url.pathname;
  const normalizedPath = normalize(requestedPath).replace(/^([.][.][/\\])+/, '');
  const filePath = resolve(publicRoot, `.${normalizedPath}`);

  if (!filePath.startsWith(`${publicRoot}${sep}`) && filePath !== publicRoot) {
    replyText(response, 403, 'Forbidden');
    return;
  }

  try {
    const fileStats = await stat(filePath);
    if (!fileStats.isFile()) throw new Error('Not a file');
    response.writeHead(200, secureHeaders({
      'content-type': contentType(extname(filePath)),
      'cache-control': 'no-cache'
    }));
    await pipeline(createReadStream(filePath), response);
  } catch {
    if (!response.headersSent && !response.destroyed) replyText(response, 404, 'Not found');
  }
}

const webSockets = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 64 * 1024,
  verifyClient: ({ origin, req }, callback) => {
    if (!ready) {
      callback(false, 503);
      return;
    }
    if (!isAllowedOrigin(origin, req)) {
      callback(false, 403);
      return;
    }
    const username = getSessionUsername(req);
    callback(Boolean(username), username ? undefined : 401);
  }
});
webSockets.on('error', (error) => console.error('Reflex WebSocket server error:', error.code || error.message));

const heartbeat = setInterval(() => {
  for (const { socket, peer } of peers.values()) {
    if (!peer.alive || !getSession(peer.sessionId)) {
      socket.terminate();
      continue;
    }
    if (socket.readyState === WebSocket.OPEN) {
      peer.alive = false;
      socket.ping();
    }
  }
}, 30_000);
heartbeat.unref();

webSockets.on('connection', (socket, request) => {
  const peer = { id: randomUUID(), username: getSessionUsername(request), sessionId: getSessionId(request), role: null, deviceId: null, code: null, pending: false, alive: true };
  peers.set(peer.id, { socket, peer });
  socket.on('pong', () => { peer.alive = true; });

  socket.on('message', (buffer) => {
    if (!getSession(peer.sessionId)) {
      removePeer(peer);
      socket.close(1008, 'Session expired');
      return;
    }
    let message;
    try {
      message = JSON.parse(buffer.toString());
    } catch {
      send(socket, { type: 'session:error', code: 'invalid_message', message: 'Invalid message format.' });
      return;
    }
    handleMessage(socket, peer, message);
  });

  socket.on('close', () => removePeer(peer));
  socket.on('error', () => removePeer(peer));
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen({ port, host: process.env.REFLEX_BIND_HOST || undefined, ipv6Only: false }, resolve);
});
try {
  await initializeUsers();
  ready = true;
} catch (error) {
  server.close();
  throw error;
}
console.log(`Reflex is listening on port ${server.address().port}.`);

async function initializeUsers() {
  await mkdir(resolve(stateFile, '..'), { recursive: true });
  try {
    const savedState = JSON.parse(await readFile(stateFile, 'utf8'));
    for (const user of savedState.users ?? []) users.set(user.username, user);
    for (const device of savedState.devices ?? []) deviceCatalog.set(device.id, device);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const bootstrapUsername = process.env.REFLEX_ADMIN_USERNAME?.trim();
  const bootstrapPassword = process.env.REFLEX_ADMIN_PASSWORD;
  if (bootstrapUsername && bootstrapPassword && !users.has(bootstrapUsername)) {
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(bootstrapUsername)) throw new Error('REFLEX_ADMIN_USERNAME must use 3–32 letters, numbers, dots, underscores, or hyphens.');
    if (bootstrapPassword.length < 12) throw new Error('REFLEX_ADMIN_PASSWORD must contain at least 12 characters.');
    const salt = randomBytes(16).toString('hex');
    const passwordHash = await scrypt(bootstrapPassword, salt, 64);
    users.set(bootstrapUsername, { username: bootstrapUsername, salt, passwordHash: passwordHash.toString('hex') });
    await saveState();
  }

  if (users.size === 0) throw new Error('Set REFLEX_ADMIN_USERNAME and REFLEX_ADMIN_PASSWORD before the first start.');
}

async function saveState() {
  stateWrite = stateWrite.catch(() => {}).then(async () => {
    const temporaryFile = `${stateFile}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, JSON.stringify({ users: [...users.values()], devices: [...deviceCatalog.values()] }, null, 2), { mode: 0o600 });
    await rename(temporaryFile, stateFile);
  });
  return stateWrite;
}

async function login(request, response) {
  let payload;
  try {
    payload = await readJson(request);
  } catch {
    reply(response, 400, { error: 'invalid_request', message: 'Enter a username and password.' });
    return;
  }

  const username = typeof payload.username === 'string' ? payload.username.trim() : '';
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!allowLoginAttempt(username)) {
    reply(response, 429, { error: 'login_rate_limited', message: 'Too many sign-in attempts. Try again in a minute.' });
    return;
  }

  const user = users.get(username);
  const salt = user?.salt ?? 'reflex-invalid-user-salt';
  const expectedHash = user?.passwordHash ?? '0'.repeat(128);
  const suppliedHash = await scrypt(password, salt, 64);
  const isValid = timingSafeEqual(suppliedHash, Buffer.from(expectedHash, 'hex'));
  if (!user || !isValid) {
    reply(response, 401, { error: 'invalid_credentials', message: 'Username or password is incorrect.' });
    return;
  }

  issueSession(request, response, username);
}

async function register(request, response) {
  if (process.env.REFLEX_ALLOW_REGISTRATION !== 'true') {
    reply(response, 403, { error: 'registration_disabled', message: 'Account registration is disabled.' });
    return;
  }

  let payload;
  try {
    payload = await readJson(request);
  } catch {
    reply(response, 400, { error: 'invalid_request', message: 'Enter a username and password.' });
    return;
  }

  const username = typeof payload.username === 'string' ? payload.username.trim() : '';
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    reply(response, 400, { error: 'invalid_username', message: 'Use 3–32 letters, numbers, dots, underscores, or hyphens.' });
    return;
  }
  if (password.length < 12) {
    reply(response, 400, { error: 'weak_password', message: 'Use a password with at least 12 characters.' });
    return;
  }
  if (!allowLoginAttempt(username)) {
    reply(response, 429, { error: 'login_rate_limited', message: 'Too many account attempts. Try again in a minute.' });
    return;
  }
  if (users.has(username)) {
    reply(response, 409, { error: 'username_in_use', message: 'That username is already in use.' });
    return;
  }

  const salt = randomBytes(16).toString('hex');
  const passwordHash = await scrypt(password, salt, 64);
  if (users.has(username)) {
    reply(response, 409, { error: 'username_in_use', message: 'That username is already in use.' });
    return;
  }
  users.set(username, { username, salt, passwordHash: passwordHash.toString('hex') });
  try {
    await saveState();
  } catch (error) {
    users.delete(username);
    console.error('Unable to save account:', error);
    reply(response, 500, { error: 'server_error', message: 'The account could not be saved.' });
    return;
  }
  issueSession(request, response, username);
}

function issueSession(request, response, username) {

  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  sessions.set(tokenHash, { username, expiresAt: Date.now() + sessionLifetime });
  const secure = request.socket.encrypted || request.headers['x-forwarded-proto'] === 'https';
  const cookie = `reflex_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetime / 1000}${secure ? '; Secure' : ''}`;
  reply(response, 200, { username }, { 'set-cookie': cookie });
}

function logout(request, response) {
  const sessionId = getSessionId(request);
  sessions.delete(sessionId);
  for (const { socket, peer } of peers.values()) {
    if (peer.sessionId === sessionId) {
      removePeer(peer);
      socket.close(1008, 'Signed out');
    }
  }
  reply(response, 200, { status: 'signed_out' }, {
    'set-cookie': 'reflex_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
  });
}

function getSessionToken(request) {
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) return authorization.slice(7);
  const cookieHeader = request.headers.cookie ?? '';
  const tokenPair = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith('reflex_session='));
  const token = tokenPair?.slice('reflex_session='.length);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

function getSessionId(request) {
  const token = getSessionToken(request);
  return token ? createHash('sha256').update(token).digest('hex') : null;
}

function getSessionUsername(request) {
  return getSession(getSessionId(request))?.username ?? null;
}

function getSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session || session.expiresAt <= Date.now() || !users.has(session.username)) {
    sessions.delete(sessionId);
    return null;
  }
  return session;
}

function allowLoginAttempt(username) {
  const normalizedUsername = username.toLowerCase();
  return allowAttempt(loginAttempts, normalizedUsername, 8);
}

function allowJoinAttempt(username) {
  return allowAttempt(joinAttempts, username, 5);
}

function allowAttempt(attempts, key, limit) {
  const now = Date.now();
  const recentAttempts = (attempts.get(key) ?? []).filter((timestamp) => now - timestamp < 60_000);
  if (recentAttempts.length >= limit) {
    attempts.set(key, recentAttempts);
    return false;
  }
  recentAttempts.push(now);
  attempts.set(key, recentAttempts);
  return true;
}

function handleMessage(socket, peer, message) {
  if (message?.type === 'host:register') {
    if (peer.role !== null) {
      send(socket, { type: 'session:error', code: 'already_joined', message: 'This connection already belongs to a session.' });
      return;
    }
    const deviceName = normalizeDeviceName(message.name);
    const platform = normalizePlatform(message.platform);
    if (!deviceName || !platform) {
      send(socket, { type: 'session:error', code: 'invalid_device', message: 'Host registration needs a device name and Windows or Linux platform.' });
      return;
    }
    const code = message.code === undefined ? null : normalizeCode(message.code);
    if (message.code !== undefined && !code) {
      send(socket, { type: 'session:error', code: 'invalid_code', message: 'Session code must use 4–8 letters or numbers.' });
      return;
    }
    if (code && hosts.has(code)) {
      send(socket, { type: 'session:error', code: 'code_in_use', message: 'That session code is already in use.' });
      return;
    }

    const id = typeof message.deviceId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(message.deviceId)
      ? message.deviceId
      : randomUUID();
    const existingDevice = devices.get(id);
    if (existingDevice) {
      send(socket, { type: 'session:error', code: 'device_in_use', message: 'That device is already online.' });
      return;
    }
    const catalogEntry = deviceCatalog.get(id);
    if (catalogEntry && catalogEntry.owner !== peer.username) {
      send(socket, { type: 'session:error', code: 'device_owned_elsewhere', message: 'That device belongs to another account.' });
      return;
    }

    peer.role = 'host';
    peer.code = code;
    peer.deviceId = id;
    if (code) hosts.set(code, peer.id);
    const device = {
      id, name: deviceName, platform, owner: peer.username, onlineSince: new Date().toISOString(),
      peerId: peer.id, autoAccept: message.autoAccept === true, viewerId: null
    };
    devices.set(id, device);
    deviceCatalog.set(id, { id, name: deviceName, platform, owner: peer.username, lastSeen: device.onlineSince });
    void saveState().catch((error) => console.error('Unable to save Reflex state:', error));
    send(socket, { type: 'host:ready', code, device: publicDevice(device), iceServers: getIceServers(process.env) });
    broadcastDevicesChanged(peer.id);
    return;
  }

  if (message?.type === 'viewer:join' || message?.type === 'device:join') {
    if (peer.role !== null) {
      send(socket, { type: 'session:error', code: 'already_joined', message: 'This connection already belongs to a session.' });
      return;
    }
    const targetDevice = message.type === 'device:join'
      ? devices.get(message.deviceId)
      : findDeviceByCode(message.code);
    if (!allowJoinAttempt(peer.username)) {
      send(socket, { type: 'session:error', code: 'join_rate_limited', message: 'Too many connection attempts. Wait a minute and try again.' });
      return;
    }
    const host = targetDevice ? peers.get(targetDevice.peerId) : undefined;
    if (!targetDevice || !host || host.socket.readyState !== WebSocket.OPEN) {
      send(socket, { type: 'session:error', code: 'host_offline', message: 'This device is no longer online.' });
      return;
    }
    if (targetDevice.viewerId) {
      send(socket, { type: 'session:error', code: 'host_busy', message: 'This device is already handling another connection.' });
      return;
    }

    peer.role = 'viewer';
    peer.deviceId = targetDevice.id;
    targetDevice.viewerId = peer.id;
    if (targetDevice.autoAccept && targetDevice.owner === peer.username) {
      acceptViewer(targetDevice, { peer, socket }, host.socket);
      return;
    }
    peer.pending = true;
    send(socket, { type: 'viewer:pending', device: publicDevice(targetDevice) });
    send(host.socket, { type: 'viewer:join_requested', viewerId: peer.id, viewerName: peer.username, device: publicDevice(targetDevice) });
    return;
  }

  if (message?.type === 'viewer:accept' || message?.type === 'viewer:reject') {
    const device = devices.get(peer.deviceId);
    const target = peers.get(message.viewerId);
    if (peer.role !== 'host' || device?.viewerId !== message.viewerId || !target?.peer.pending) {
      send(socket, { type: 'session:error', code: 'viewer_unavailable', message: 'That viewer request is no longer available.' });
      return;
    }
    if (message.type === 'viewer:accept') {
      acceptViewer(device, target, socket);
    } else {
      device.viewerId = null;
      send(target.socket, { type: 'session:error', code: 'viewer_rejected', message: 'The host declined this connection.' });
      target.peer.role = null;
      target.peer.code = null;
      target.peer.deviceId = null;
      target.peer.pending = false;
    }
    return;
  }

  if (message?.type === 'viewer:end') {
    const device = devices.get(peer.deviceId);
    const target = peers.get(message.viewerId);
    if (peer.role !== 'host' || device?.viewerId !== message.viewerId || !target || target.peer.pending) {
      send(socket, { type: 'session:error', code: 'viewer_unavailable', message: 'That viewer is no longer connected.' });
      return;
    }
    send(target.socket, { type: 'session:ended', reason: message.interrupted === true ? 'host_disconnected' : 'host_ended' });
    send(socket, { type: 'viewer:left', viewerId: target.peer.id });
    device.viewerId = null;
    target.peer.role = null;
    target.peer.deviceId = null;
    target.peer.code = null;
    return;
  }

  if (message?.type === 'signal') {
    const target = peers.get(message.target);
    if (!target || target.peer.deviceId !== peer.deviceId || !target.socket || peer.role === null || target.peer.role === peer.role || peer.pending || target.peer.pending) {
      send(socket, { type: 'session:error', code: 'peer_unavailable', message: 'The other device is no longer connected.' });
      return;
    }
    send(target.socket, { type: 'signal', from: peer.id, payload: message.payload });
    return;
  }

  if (message?.type === 'session:leave') {
    removePeer(peer);
    send(socket, { type: 'session:left' });
    socket.close();
    return;
  }

  send(socket, { type: 'session:error', code: 'unknown_message', message: 'Unsupported signaling message.' });
}

function acceptViewer(device, viewer, hostSocket) {
  viewer.peer.pending = false;
  const iceServers = getIceServers(process.env);
  send(viewer.socket, {
    type: 'viewer:accepted', hostId: device.peerId, device: publicDevice(device), iceServers
  });
  send(hostSocket, { type: 'viewer:joined', viewerId: viewer.peer.id, iceServers });
}

function removePeer(peer) {
  if (!peers.has(peer.id)) return;
  peers.delete(peer.id);
  if (peer.role === 'host') {
    const device = devices.get(peer.deviceId);
    if (device?.peerId === peer.id) {
      devices.delete(peer.deviceId);
      deviceCatalog.get(peer.deviceId).lastSeen = new Date().toISOString();
      void saveState().catch((error) => console.error('Unable to save Reflex state:', error));
      if (peer.code && hosts.get(peer.code) === peer.id) hosts.delete(peer.code);
      for (const { socket, peer: viewer } of peers.values()) {
        if (viewer.role === 'viewer' && viewer.deviceId === peer.deviceId) {
          send(socket, { type: 'session:ended', reason: 'host_disconnected' });
          viewer.role = null;
          viewer.deviceId = null;
          viewer.code = null;
          viewer.pending = false;
        }
      }
      broadcastDevicesChanged();
    }
    return;
  }

  if (peer.role === 'viewer') {
    const device = devices.get(peer.deviceId);
    if (device?.viewerId !== peer.id) return;
    device.viewerId = null;
    const host = peers.get(device.peerId);
    if (host) send(host.socket, { type: 'viewer:left', viewerId: peer.id });
  }
}

function broadcastDevicesChanged(exceptPeerId) {
  for (const { socket, peer } of peers.values()) {
    if (peer.id !== exceptPeerId && peer.role !== 'viewer') send(socket, { type: 'devices:changed' });
  }
}

function findDeviceByCode(codeValue) {
  const code = normalizeCode(codeValue);
  if (!code) return null;
  const hostId = hosts.get(code);
  const host = hostId ? peers.get(hostId) : undefined;
  return host ? devices.get(host.peer.deviceId) : null;
}

function publicDevice(device) {
  if (!device) return null;
  const { id, name, platform, owner, onlineSince } = device;
  return { id, name, platform, owner, onlineSince, status: 'online' };
}

function normalizeCode(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z0-9]{4,8}$/.test(code) ? code : null;
}

function normalizeDeviceName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/[\u0000-\u001f]/g, '').slice(0, 48);
  return name.length >= 1 ? name : null;
}

function normalizePlatform(value) {
  if (typeof value !== 'string') return null;
  const platform = value.trim().toLowerCase();
  return ['windows', 'linux'].includes(platform) ? platform : null;
}

function isAllowedOrigin(origin, request) {
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    return ['http:', 'https:'].includes(parsedOrigin.protocol) && parsedOrigin.host === request.headers.host;
  } catch {
    return false;
  }
}

function getIceServers(environment) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (environment.TURN_URL && environment.TURN_SECRET) {
    const expiration = Math.floor(Date.now() / 1000) + 60 * 60;
    const username = `${expiration}:reflex`;
    const credential = createHmac('sha1', environment.TURN_SECRET).update(username).digest('base64');
    const urls = environment.TURN_URL.split(',').map((url) => url.trim()).filter(Boolean);
    if (urls.length > 0) servers.push({ urls, username, credential });
  }
  return servers;
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16 * 1024) throw new Error('Request body too large.');
    chunks.push(chunk);
  }
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Expected a JSON object.');
  return payload;
}

function reply(response, status, payload, additionalHeaders = {}) {
  response.writeHead(status, secureHeaders({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...additionalHeaders
  }));
  response.end(JSON.stringify(payload));
}

function replyText(response, status, message) {
  response.writeHead(status, secureHeaders({ 'content-type': 'text/plain; charset=utf-8' }));
  response.end(message);
}

function secureHeaders(additionalHeaders = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), fullscreen=(self), gamepad=(self), pointer-lock=(self)',
    'content-security-policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self' ws: wss:; media-src 'self' blob:; form-action 'self'",
    ...additionalHeaders
  };
}

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function contentType(extension) {
  return {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml'
  }[extension] ?? 'application/octet-stream';
}
