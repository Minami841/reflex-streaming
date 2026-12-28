# Reflex 中文说明

Reflex 是一个低延迟远程桌面串流项目。Windows 和 Linux 主机都可以发布本机桌面，也可以在左侧设备列表中连接并控制另一台主机。Android 和网页端负责接收画面及发送控制输入。

同一个账号名下的设备可以直接连接。其他账号发起连接时，发布端会显示允许或拒绝请求。

## 下载

Windows、Linux 和 Android 安装包可从 [GitHub Releases](https://github.com/Minami841/reflex-streaming/releases) 下载。源码仓库不包含构建产物，发行包的 SHA-256 校验值随版本一同发布。

## 快速启动

### Windows

安装并打开 Reflex。在服务器地址中填写运行 Reflex 服务端的地址，填写账号密码，并给本机设置一个容易辨认的名称。登录后，设备会出现在左侧列表中。

登录时勾选 **开机自动运行并后台登录**，Reflex 会保存加密凭据并在 Windows 登录时自动启动；Linux 会添加当前桌面用户的 XDG 自动启动项。客户端启动后自动登录并保持设备在线。左键点击托盘图标可显示或隐藏窗口，右键菜单可关闭自动启动或退出 Reflex。系统密钥环不可用时会提示无法启用自动登录。

### Linux

安装 Debian 或 Ubuntu 包：

```sh
sudo apt install ./Reflex-0.1.5-linux-amd64.deb
```

启动应用菜单中的 Reflex，或运行 `reflex`。需要使用 X11/XWayland 输入注入时，安装包会安装 `xdotool`。Wayland 桌面采集依赖桌面提供 PipeWire 门户。

### Android

安装已签名 APK，填写服务端地址和账号密码。登录后选择在线的 Windows 或 Linux 设备。

- Android 模拟器访问同一台开发机上的服务端时，地址填 `http://10.0.2.2:4173`。
- Windows 上运行的 Reflex Host 和服务端在同一台机器时，地址填 `http://127.0.0.1:4173`。
- 手机需要使用手机可以访问的电脑局域网 IPv4/IPv6 地址。
- 正式 APK 只允许 HTTPS 服务。Debug APK 可连接本地 HTTP 测试服务。

串流画面会全屏显示，横竖方向随远程桌面调整。视频默认完整适配屏幕。双指缩放和平移画面，单指操作远程鼠标。右上角的 **统计** 按钮显示分辨率、帧率、实际接收码率、RTT 和网络路径。**按键** 会显示虚拟按键，**断开** 会结束观看并回到设备列表。

### Windows 和 Linux 双向串流

先在两台电脑分别打开并登录 Reflex。两边都在设备目录登记后，点击左侧对端设备旁的 **连接**。新开出的远程窗口负责观看和控制，本机 Host 继续在线，仍能接收来自 Android、网页或其他电脑的连接。

### 桌面端配置服务器

Windows 和 Linux 客户端的登录页和侧栏都可以打开 **服务器配置**。在 **本机服务器** 页面选择 **局域网 HTTP**，设置端口，首次启动时创建管理员账号。其他桌面客户端可以使用界面列出的 IPv4 或 IPv6 地址连接。Android 正式版需要 HTTPS，局域网 HTTP 测试可以使用 Debug APK。

要从公网访问这台电脑，在同一页面选择 **公网 HTTPS**，填写可解析到本机的域名，选择受客户端信任的 PEM 证书链和私钥。放行所选 TCP 端口，经过路由器时配置端口转发。非 443 端口会显示在访问地址中。跨网设备无法直连时，可填写外部 coturn 的 TURN 地址与共享密钥。本机服务随 Reflex 桌面程序启动和停止，账号数据保存在本机。启用了 TURN 时，每次启动需重新填写共享密钥。

选择 **公网 VPS**，填写 VPS 地址、SSH 端口与账号、Web 和 TURN 域名。可选择 SSH 私钥，也可使用 OpenSSH 的默认密钥或 ssh-agent。首次连接需要通过可信渠道核对 SSH 主机指纹，再将其加入本机的 known_hosts。VPS 需要 Docker Compose v2，SSH 账号需为 root 或能免交互使用 sudo。安装脚本从 GitHub Release 拉取部署文件，启动 Caddy、coturn 和 Reflex。首次部署留空时会生成初始密码并显示在输出中。再次部署会保留现有账号、密钥和数据卷，更新界面中的域名和 IPv6 设置。

## 本地测试服务

项目根目录的 `scripts/start-reflex-local.ps1` 会按需启动 Ubuntu WSL 中的 Docker Engine 和 Reflex 本地 Docker Compose 服务。运行它之前，在根目录 `.env` 中设置本地管理员账号和密码。服务仅在 Windows 的 IPv4/IPv6 回环地址提供 HTTP 访问。

启动：

```powershell
.\scripts\start-reflex-local.ps1
```

服务就绪后，浏览器或 Windows Host 使用 `http://127.0.0.1:4173`，Android 模拟器使用 `http://10.0.2.2:4173`。按提示结束服务或使用 `scripts/stop-reflex-local.ps1`，会停止本地 Compose、Docker 和 WSL。

也可以直接使用 Node.js 运行服务端：

```powershell
$env:REFLEX_ADMIN_USERNAME = 'reflex-admin'
$env:REFLEX_ADMIN_PASSWORD = 'your-private-password'
$env:REFLEX_ALLOW_REGISTRATION = 'true'
pnpm install
pnpm start
```

服务端用 `STATE_FILE` 指定账号和设备目录的数据文件。不要把包含正式账号的 `data/reflex-state.json` 用作临时测试状态。

## IPv4/IPv6 VPS 部署

先为 `REFLEX_DOMAIN` 和 `TURN_DOMAIN` 配置 DNS A 记录。具备公网路由 IPv6 时，再添加 AAAA 记录并设置 `REFLEX_DOCKER_IPV6=true`。复制根目录的 `.env.example` 为 `.env`，配置域名、长随机 `TURN_SECRET`、初始管理员账号和安全密码。

也可以运行服务端安装脚本。它需要 `curl`、已运行的 Docker Engine 和 Compose v2，以及 OpenSSL。首次安装会在 `/opt/reflex/.env` 写入配置、生成并显示管理员密码，从 GitHub 最新 Release 下载部署文件并启动服务。再次运行会保留现有 `.env` 和 Reflex 数据卷。设置 `REFLEX_VERSION=v0.1.1` 可以固定安装版本。

```sh
sudo env REFLEX_DOMAIN=reflex.example.com TURN_DOMAIN=turn.example.com REFLEX_DOCKER_IPV6=true bash -c 'curl -fsSL https://raw.githubusercontent.com/Minami841/reflex-streaming/main/scripts/install-server.sh | bash'
```

安装脚本源码在 [scripts/install-server.sh](scripts/install-server.sh)。Docker 未配置 IPv6 时将 `REFLEX_DOCKER_IPV6` 设为 `false`。

```sh
docker compose up -d --build
```

生产 Compose 包含三个服务。Reflex 提供页面和信令，Caddy 提供 HTTPS/WSS，coturn 为 WebRTC 无法直连的连接提供 TURN 中继。系统网络防火墙需要允许下列端口：

| 协议 | 端口 | 用途 |
| --- | --- | --- |
| TCP | 80, 443 | HTTP 入口与 HTTPS/WSS |
| UDP | 443 | HTTP/3 |
| TCP、UDP | 3478 | TURN 信令 |
| UDP | 49160–49200 | TURN 媒体中继端口 |

默认 TURN 地址会包含 3478 UDP 和 TCP。如果 VPS 在 NAT 后面，设置 `TURN_EXTERNAL_IP=公网IPv4/主机内网IPv4`，并为 TCP/UDP 3478 与 UDP 49160–49200 转发对应端口。需要发布自定义 TURN 地址时，在 `.env` 中设置 `REFLEX_TURN_URLS`，逗号分隔多个 `turn:` 地址。

IPv4-only VPS 可供有 IPv4 的客户端连接。如果两个 WebRTC 对端有可用的 IPv6 路由，媒体也可以直接走 IPv6。只支持 IPv6 的客户端仍需要可达的 IPv6 服务地址或 IPv4/IPv6 转换服务。

## 低延迟与手柄

在 Web 或桌面观看窗口打开 **串流画质**，可以手动设置分辨率、帧率和视频码率上限。Android 在全屏 **工具** 里提供相同的画质预设。低延迟为 720p / 60 FPS / 6 Mbps，均衡为 1080p / 30 FPS / 10 Mbps，省流量为 480p / 24 FPS / 3 Mbps。观看端按设备记住画质，实际接收值受主机上限和网络状态影响。

桌面 Host 的 **串流质量** 页面可以设置画质帧率上限、桌面声音以及视频编码策略。

- **帧率优先** 是默认策略。网络拥塞时优先保持画面更新速度。
- **分辨率优先** 在网络支持时尽量保持清晰度。
- 码率上限可选自动、3、6、10、16 或 25 Mbps，可在串流过程中调整。分辨率和帧率预设需要重新连接后生效。

Web、Windows、Linux 和 Android 可以传递一个标准手柄的双摇杆、模拟扳机与按键。主机可将这些输入送入虚拟 Xbox 360 手柄：

- **Windows** 安装 ViGEmBus，并下载 NuGet 包 `Nefarius.ViGEm.Client` 1.21.256。将包内 `lib/netstandard2.0/Nefarius.ViGEm.Client.dll` 放在 `%APPDATA%\reflex-desktop-host`，或在启动 Reflex 前通过环境变量 `REFLEX_VIGEM_CLIENT_DLL` 指定 DLL 的完整路径。驱动和 DLL 由用户安装。[ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) · [NuGet](https://www.nuget.org/packages/Nefarius.ViGEm.Client/1.21.256)
- **Linux** 安装发行版的 `python3-evdev`，启用 `uinput`，并给运行 Reflex 的用户授予 `/dev/uinput` 的访问权限。
- 缺少虚拟手柄运行条件时，主机使用键盘映射。左摇杆映射到 WASD，面键映射到 J/K/U/I。

## 串流工具与网络唤醒

- 已获准的串流遇到网络中断时会自动重连，最多尝试四次。手动断开和主机主动结束会回到设备列表。来自其他账号的连接仍按主机的审批设置处理。
- 远程鼠标使用观看端本地指针即时显示并发送屏幕坐标。Windows 会隐藏推流主机指针；Linux X11/XWayland 使用 XFixes 隐藏捕获画面里的主机指针。这样鼠标跟手不会等待编码视频帧。
- Web 和桌面观看窗口在 **串流工具** 查看连接诊断，Android 在 **统计** 查看。包含 WebRTC 直连或 TURN 中继、协议、RTT、丢包、抖动和解码耗时。
- 在 Windows 或 Linux **采集来源** 中选择显示器或窗口，串流中可以更换来源。窗口共享为仅观看模式。主机勾选 **允许观看者切换显示器** 后，观看端可切换显示器。
- 主机分别打开剪贴板和文件开关后，观看端可手动交换文本和文件。每个文件最多 16 MiB，接收方选择保存位置。Web 和桌面观看窗口使用下载按钮，Android 使用系统文件选择器。接收工具与画质控制需要同时更新 Web 服务和桌面推流主机。
- 在桌面端 **服务器配置** 勾选 **在局域网广播此服务器** 后，桌面端和 Android 可从登录页发现服务。HTTPS 发现使用配置的域名和证书。Android 发布版要求 HTTPS，调试版也能连接局域网 HTTP。
- 桌面端设备列表的 **设置** 和 Android 的 **唤醒设置** 用于填写目标设备的有线网卡 MAC 地址。目标离线后可在同一广播网段点 **唤醒**。目标主机的 BIOS/UEFI 和网卡需要启用 Wake-on-LAN。网页端通过浏览器提供的网络能力接入，局域网发现和 WoL 由原生客户端执行。

## 密码与账号

- 桌面登录成功后会尝试使用操作系统密钥存储加密记住密码。Linux 使用桌面密钥环，WSL 可使用 Windows 用户级 DPAPI 加密。系统没有可用密钥存储时会提示密码未保存。
- Android 使用加密偏好存储凭据。
- 网页端依赖浏览器密码管理器及其保存提示设置。
- 服务端密码使用加盐 scrypt 哈希。登录会话通过 HTTP-only、SameSite Cookie 传递。
- 初始管理员账号由 `REFLEX_ADMIN_USERNAME` 和 `REFLEX_ADMIN_PASSWORD` 建立。公网上部署时，只有需要注册新账号才设置 `REFLEX_ALLOW_REGISTRATION=true`。

## 从源码构建

### Windows 和 Linux 桌面 Host

需要 Node.js 22 或更新版本。在项目 `host/` 目录执行：

```sh
pnpm install --frozen-lockfile
pnpm start
```

构建安装包：

```powershell
pnpm dist:win
pnpm dist:linux
```

`dist:win` 在 Windows x64 构建 NSIS 安装程序。`dist:linux` 在 Debian 或 Ubuntu amd64 上构建 DEB 文件。两个命令都把构建结果写到根目录 `release/`。Linux 还需要 `dpkg-deb`。

### Android

需要 JDK 17、Android SDK Platform 35、Build Tools 35.0.0 和 Platform Tools。在 `android/` 目录构建和检查：

```powershell
.\gradlew.bat lintDebug assembleDebug assembleDebugAndroidTest
.\gradlew.bat assembleRelease
```

Release 构建需要设置 `REFLEX_ANDROID_KEYSTORE`、`REFLEX_ANDROID_STORE_PASSWORD`、`REFLEX_ANDROID_KEY_ALIAS` 和 `REFLEX_ANDROID_KEY_PASSWORD`。签名密钥需要安全备份，并在后续版本继续使用同一密钥。当前工作区生成的 Release APK 使用本机构建密钥，不是面向商店发布的公共签名。

测试已通过 UI Automator 实际操作 Android 登录、设备选择、连接和统计面板。使用公开接收端时，仪器测试会要求主机账号自动接受连接。

### 服务端和 Compose 配置检查

```sh
pnpm test
```

测试覆盖账号与权限、设备目录、连接批准和同账号直连、信令隔离、IPv4/IPv6 回环与控制按键映射。容器配置可使用 `docker compose config` 检查；完整 VPS 验收还需要公网 DNS、VPS 防火墙以及外网客户端。

## 文件校验

```powershell
Get-FileHash .\release\Reflex-0.1.1-win-x64.exe -Algorithm SHA256
```

Windows 安装程序未进行代码签名。Android Release 包只连接 HTTPS 服务，本地 HTTP 测试请使用 Debug 包。

## 许可证

Reflex 使用 MIT 许可证，详见 [LICENSE](LICENSE)。
