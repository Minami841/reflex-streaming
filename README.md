# Reflex

简体中文说明：[README.zh-CN.md](README.zh-CN.md)。

Reflex provides account-backed Web and Android receivers, Windows/Linux desktop clients, a dual-stack signaling service, and graphical server setup for local networks or VPS deployment. The browser negotiates receive-only WebRTC audio/video and opens input channels after the selected host accepts the connection.

## Local Docker test

Use Docker Engine 28 or newer with Compose v2 and IPv6 support. The local profile publishes HTTP only on the Docker host's IPv4 and IPv6 loopback addresses.

1. Copy `.env.example` to `.env` and change `REFLEX_ADMIN_PASSWORD` to a private value with at least 12 characters.
2. Start the local service in PowerShell.

```powershell
.\scripts\start-reflex-local.ps1
```

3. Open `http://localhost:4173` and sign in as `REFLEX_ADMIN_USERNAME` from `.env`.
4. Local account registration is enabled in this Compose file so additional test accounts can be created from the login page.
5. Run the test host below to exercise device registration and connection approval.

The script starts Docker only for this test and keeps the WSL session open while you use Reflex. Press Ctrl+C in that window to stop the Compose project, Docker Engine, containerd, and WSL VM. It persists users and the device directory in a named volume. Open `http://127.0.0.1:4173` and `http://[::1]:4173` to test the two paths. Sign in separately on each address.

## Run directly on Windows or Linux

Requirements are Node.js 20 or newer and pnpm.

```powershell
pnpm install
$env:REFLEX_ADMIN_USERNAME = 'reflex-admin'
$env:REFLEX_ADMIN_PASSWORD = 'replace-with-a-private-password-of-at-least-12-characters'
$env:REFLEX_ALLOW_REGISTRATION = 'true'
pnpm start
```

By default the service listens for IPv4 and IPv6 when the operating system supports both. Set `REFLEX_BIND_HOST=127.0.0.1` for an IPv4 loopback-only service.

### Linux in Hyper-V

Run the same project in a Linux VM with Node.js 20 or newer. Use the VM's assigned addresses from the Windows host. For access from other LAN devices, attach the VM to an external virtual switch on a network that assigns it both address families. Allow TCP 4173 on the isolated test network and use test accounts.

```sh
npm install
export REFLEX_ADMIN_USERNAME=reflex-admin
read -rs REFLEX_ADMIN_PASSWORD
export REFLEX_ADMIN_PASSWORD
export REFLEX_ALLOW_REGISTRATION=true
npm start
```

Use `http://192.168.1.10:4173` or `http://[fd00::10]:4173` with the VM's actual addresses. When running Compose inside a VM, the local profile's loopback ports are reachable only inside that VM.

## Test device selection

In a second PowerShell 7 terminal, run the test host from the project directory. Use the account you created on the test service.

```powershell
pnpm install
$env:REFLEX_TEST_USERNAME = 'reflex-admin'
$env:REFLEX_TEST_PASSWORD = Read-Host 'Test account password' -MaskInput
pnpm test-host 'http://127.0.0.1:4173'
```

Replace the URL with `http://[::1]:4173` or your VM's address to test that path. Sign in from the browser and choose **Reflex test host**. Enter `accept <viewer-id>` at the host prompt. The terminal confirms receipt of the browser's WebRTC offer. This helper exercises authentication, presence, and signaling through the offer. It has no media sender, so the web page waits for media and eventually times out. Enter `quit` to take it offline.

## Windows Host desktop streaming

The Windows desktop host is in `host/`. It captures the selected display or window, requests Chromium WebRTC hardware encoding when available, and starts an in-memory PowerShell input helper for display sharing. The login cookie is kept in memory. The device ID and connection preferences are saved locally, and the password is encrypted using the OS credential store.

1. Keep the local Reflex server running with `scripts/start-reflex-local.ps1`, or start another server with the account you plan to use.
2. Start the Windows host in another PowerShell window.

```powershell
cd host
pnpm install
pnpm start
```

3. Enter the server address, account and password. The host registers in the shared device directory. The left sidebar shows registered devices and their online status.
4. Sign in to Reflex on a second Windows or Linux computer. Click **连接** beside the first computer in the sidebar to open its remote desktop. The second computer stays online as a host while you watch. The web and Android receivers can also select the first computer.
5. Connections on the same account start directly. For a different account, choose **允许** on the publishing computer. Click the video to focus keyboard and mouse controls.

Closing the Host application disconnects the device. The input helper supports keyboard, pointer buttons, relative pointer movement and wheel input. Web, desktop, and Android viewers can send standard gamepad reports including dual sticks and analog triggers. The host can expose a virtual Xbox 360 controller through ViGEmBus on Windows or uinput on Linux. Keyboard mapping is used when the virtual controller is unavailable. [Windows and Linux setup](README.zh-CN.md#低延迟与手柄)

Select **开机自动运行并后台登录** on the desktop login form to start the client when the Windows user or Linux desktop session signs in. Reflex saves the login password with the operating system credential store, signs in automatically, and stays available from the system tray. Left-click the tray icon to show or hide the window. Right-click it to disable startup or quit.

The server configuration dialog in the desktop client can start a dual-stack Reflex server. Use LAN HTTP for local access, or select public HTTPS and supply a domain, a trusted PEM certificate chain, and its private key. Open or forward the configured TCP port. Configure an external TURN server and shared secret if peers need a relay. The local server runs while the desktop client is open.

The public VPS tab uses OpenSSH to run the bundled installer on the VPS, where it downloads the deployment files from GitHub Releases. It supports a custom SSH port, a selected private key or an SSH agent, and a verified host key in known_hosts. The VPS needs Docker Compose v2 and a root SSH account or non-interactive sudo. See the VPS deployment section for DNS and firewall setup.

## Linux Host desktop streaming

The same Electron Host project runs on Linux. Install Node.js 22 or newer, pnpm, and `xdotool` in an X11 desktop session. Electron uses the PipeWire desktop capture path when available. Keyboard, mouse, wheel, and analog-stick input are injected through the X11 session.

```sh
sudo apt install xdotool
cd host
pnpm install
pnpm start
```

Enter the Reflex server address and account in the Host window. The Linux device appears in the shared directory and can connect to another device from the sidebar. Wayland screen capture depends on the desktop's PipeWire portal. Input injection currently targets X11 and XWayland applications.

Password storage uses the desktop environment's keyring when available. In WSL, the host can also use Windows user encryption. Without either provider, the host leaves the password unsaved. The web receiver uses the browser password manager and its save settings.

## Stream tuning

Open **串流画质** in the web receiver to set resolution, frame-rate, and video bitrate limits. Select **应用** to apply them during the active stream. The selected limits are constrained by the host settings and available bandwidth. Update both the server and the streaming desktop client for receiver quality controls.

On Windows and Linux hosts, open **串流质量** to choose **帧率优先** (default) or **分辨率优先**. The setting tells WebRTC what to preserve when it needs to reduce video quality. Leave **视频码率上限** on **自动** to let WebRTC select its rate, or set a ceiling between 3 and 25 Mbps. Both settings can be changed during a stream. Changing the capture resolution and frame-rate preset requires reconnecting.

The viewers save quality per device and provide low latency, balanced, and bandwidth-saving presets. Open **串流工具** in a web or desktop viewer, or **统计** on Android, for path, protocol, RTT, jitter, loss, and decode statistics. Sessions retry up to four times after a connection interruption.

Remote pointer feedback follows the viewer's local mouse and sends absolute display coordinates. Windows hides the streaming host cursor. Linux X11/XWayland hides it through XFixes so pointer feedback does not wait for an encoded video frame.

The host can switch capture sources during a stream. Window capture is view-only. The host can enable remote monitor selection, clipboard exchange, and file transfers of up to 16 MiB. Desktop and Android clients can look for advertised Reflex LAN servers and send Wake-on-LAN packets to configured devices. [Session tools and Wake-on-LAN](README.zh-CN.md#串流工具与网络唤醒)

## Accounts and device directory

The initial account is created from `REFLEX_ADMIN_USERNAME` and `REFLEX_ADMIN_PASSWORD` the first time the state file is created. Passwords are stored as salted scrypt hashes. Sign-in uses an HTTP-only, same-site cookie, and native host clients can use a bearer session token.

Set `REFLEX_ALLOW_REGISTRATION=true` to show account creation on the login page. Keep it `false` in a public deployment if account creation should be restricted. Every authenticated account can see the full registered device directory. Hosts retain their device records while offline and register as online over the authenticated WebSocket.

The desktop host auto-accepts viewers on its own account. Viewers on other accounts still need host approval before media negotiation starts. Hosts should persist the `device.id` returned from their first `host:ready` response and send it on later `host:register` calls.

## Android receiver

The Android app is a native Kotlin and Jetpack Compose receiver. It saves the password in encrypted storage, lists registered devices, and receives audio and video over WebRTC. Streams open fullscreen and fit the entire desktop to the display. Orientation follows the video dimensions. Pinch to zoom and drag with two fingers to pan. A single finger controls the remote pointer. Use **按键** to show virtual controls or **断开** to return to the device list.

Build a debug APK with JDK 17 and Android SDK Platform 35, Build Tools 35.0.0, and Platform Tools installed:

```powershell
cd android
.\gradlew.bat assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. For an Android emulator, the default server address `http://10.0.2.2:4173` reaches a Reflex server running on the development machine. On a physical device, enter a reachable IPv4 or IPv6 server address in the login screen. Debug builds allow HTTP for local testing, while release builds require HTTPS.

Create an Android 15 x86_64 emulator and install the app with:

```powershell
sdkmanager "emulator" "system-images;android-35;google_apis;x86_64"
avdmanager create avd --name Reflex_API35 --package "system-images;android-35;google_apis;x86_64" --device pixel_6
emulator -avd Reflex_API35
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## IPv4/IPv6 VPS deployment

Create DNS A records for `REFLEX_DOMAIN` and `TURN_DOMAIN`. For a VPS with routed public IPv6, also create AAAA records and set `REFLEX_DOCKER_IPV6=true`. Set the public host names, a long random `TURN_SECRET`, and a private initial account password in `.env`. Then run:

For an automated install from the latest GitHub release, use the server installer. It requires `curl`, Docker Engine with Compose v2, and OpenSSL. On the first install it writes `/opt/reflex/.env`, generates and prints an administrator password, downloads the deployment files from the selected GitHub release, and starts the services. Re-running it keeps the existing `.env` and Reflex data volume. Set `REFLEX_VERSION=v0.1.1` to install a specific release.

```sh
sudo env REFLEX_DOMAIN=reflex.example.com TURN_DOMAIN=turn.example.com REFLEX_DOCKER_IPV6=true bash -c 'curl -fsSL https://raw.githubusercontent.com/Minami841/reflex-streaming/main/scripts/install-server.sh | bash'
```

The installer source is [scripts/install-server.sh](scripts/install-server.sh). Use `REFLEX_DOCKER_IPV6=false` when Docker IPv6 is not configured.

```sh
docker compose up -d --build
```

Caddy provides HTTPS/WSS and proxies the page and signaling service. Coturn uses Linux host networking and discovers IPv4/IPv6 interface addresses. Allow TCP 80, 443, 3478 and UDP 443, 3478, 49160–49200 for each enabled IP family. Reflex issues fresh one-hour TURN credentials to both peers when each stream starts.

The supplied coturn configuration expects public addresses to be assigned to the VPS interfaces. For a NAT-backed address, set `TURN_EXTERNAL_IP=PUBLIC_IP/PRIVATE_IP` in `.env` and forward the corresponding ports. Use `REFLEX_TURN_URLS` to advertise a comma-separated list of custom TURN endpoints. An IPv4-only VPS can serve IPv4-capable clients while WebRTC peers with a working IPv6 route between them can still connect directly over IPv6. IPv6-only clients need a reachable IPv6 service address or a separate translation path.

## Host signaling contract

Host clients sign in through `POST /api/auth/login`, then connect to `/ws` with the session cookie or `Authorization: Bearer <session-token>`. Session tokens are opaque and valid for 30 days. Register a Windows or Linux host as follows.

```json
{"type":"host:register","deviceId":"gaming-pc-001","name":"Gaming PC","platform":"windows","autoAccept":true}
```

The first registration can omit `deviceId`. The host must persist the returned id and use it on future starts. The `host:ready` message contains the device record and ICE server configuration.

A receiver selects a device with `{"type":"device:join","deviceId":"gaming-pc-001"}`. With `autoAccept` enabled, the server accepts the owner's connections automatically. For other requests, the host receives `viewer:join_requested` and sends `viewer:accept` or `viewer:reject`. After acceptance, the receiver creates receive-only video/audio transceivers and sends an offer to the host with `signal`.

Signal payloads use these shapes.

```json
{"kind":"offer","sdp":{"type":"offer","sdp":"..."}}
{"kind":"answer","sdp":{"type":"answer","sdp":"..."}}
{"kind":"candidate","candidate":{"candidate":"...","sdpMid":"0","sdpMLineIndex":0}}
```

The browser opens `reflex-input-motion` as an unordered, zero-retransmit DataChannel and `reflex-input-actions` as a reliable ordered DataChannel. Motion messages cover pointer movement and gamepad state. Action messages cover key and pointer-button down/up events. A host must validate and clamp input before injecting it into the operating system.

## Build release packages

Run `pnpm install --frozen-lockfile` inside `host/`, then run `pnpm dist:win` on Windows for an x64 installer or `pnpm dist:linux` on Debian or Ubuntu with `dpkg-deb` available for an amd64 package. Artifacts go to `release/`. Published builds are listed on [GitHub Releases](https://github.com/Minami841/reflex-streaming/releases). This source repository excludes generated build artifacts. The Linux package declares `xdotool` as a dependency. Windows builds from this workspace are unsigned.

To build a signed Android APK, set `REFLEX_ANDROID_KEYSTORE`, `REFLEX_ANDROID_STORE_PASSWORD`, `REFLEX_ANDROID_KEY_ALIAS`, and `REFLEX_ANDROID_KEY_PASSWORD` in the build environment. Run `gradlew :app:assembleRelease` from `android/`. Reuse the release key for updates. An APK signed with another key, including the debug key, requires a separate install. The release app uses HTTPS for its server connection. The debug APK supports local HTTP testing.

Run `pnpm test` to verify account setup, access control, IPv4/IPv6 loopback, device discovery, signaling, TURN credentials, and gamepad key routing. Run `gradlew :app:lintDebug :app:assembleDebugAndroidTest` from `android/` to check the Android build and prepare the UI Automator suite.

## License

Reflex is licensed under the MIT License. See [LICENSE](LICENSE).
