package com.reflex.streaming

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RTCStatsReport
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

data class ReflexDevice(
    val id: String,
    val name: String,
    val platform: String,
    val owner: String,
    val status: String
)

class ReflexViewModel(application: Application) : AndroidViewModel(application) {
    private val preferences = EncryptedSharedPreferences.create(
        application,
        "reflex-session",
        MasterKey.Builder(application).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )
    private val cookieJar = SessionCookieJar()
    private val httpClient = OkHttpClient.Builder()
        .cookieJar(cookieJar)
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .build()
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val devicesById = LinkedHashMap<String, ReflexDevice>()
    private var socket: WebSocket? = null
    private var peerConnection: PeerConnection? = null
    private var motionChannel: DataChannel? = null
    private var actionChannel: DataChannel? = null
    private var selectedDeviceId: String? = null
    private var hostPeerId: String? = null
    private val pendingCandidates = mutableListOf<IceCandidate>()
    private val localCandidates = mutableListOf<IceCandidate>()
    private var localOfferSent = false
    private var refreshJob: Job? = null
    private var mediaTimeoutJob: Job? = null
    private var reconnectJob: Job? = null
    private var reconnectAttempts = 0
    private var rejoinAllowed = false
    private var streamGeneration = 0
    private val eglBase = EglBase.create()
    private val peerFactory: PeerConnectionFactory by lazy { createPeerConnectionFactory() }
    val eglContext get() = eglBase.eglBaseContext

    val devices = mutableStateListOf<ReflexDevice>()
    var serverUrl by mutableStateOf(preferences.getString("server-url", "http://10.0.2.2:4173") ?: "http://10.0.2.2:4173")
    var username by mutableStateOf(preferences.getString("username", "") ?: "")
    var password by mutableStateOf(preferences.getString("saved-password", "") ?: "")
    var accountName by mutableStateOf(preferences.getString("account-name", "") ?: "")
    var isAuthenticated by mutableStateOf(false)
    var busy by mutableStateOf(false)
    var errorMessage by mutableStateOf("")
    var localServers by mutableStateOf(emptyList<LocalServer>())
        private set
    var discoveryStatus by mutableStateOf("")
        private set
    var discovering by mutableStateOf(false)
        private set
    var wakeStatus by mutableStateOf("")
        private set
    var connectionState by mutableStateOf("待连接")
    var streamMessage by mutableStateOf("从在线设备中选择一台主机开始连接。")
    var activeDevice by mutableStateOf<ReflexDevice?>(null)
    var remoteVideoTrack by mutableStateOf<VideoTrack?>(null)
    var remoteVideoWidth by mutableStateOf(0)
        private set
    var remoteVideoHeight by mutableStateOf(0)
        private set
    val tools = SessionTools(application, viewModelScope)
    private var qualityChannel: DataChannel? = null
    private var qualityRequestId = 0
    var quality by mutableStateOf(StreamQuality())
        private set
    var qualityStatus by mutableStateOf("")
        private set

    init {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(application)
                .setFieldTrials("WebRTC-H264HighProfile/Enabled/")
                .createInitializationOptions()
        )
        val savedCookie = preferences.getString("session-cookie", null)
        if (!savedCookie.isNullOrBlank()) {
            cookieJar.setCookie(savedCookie, serverUrl)
            viewModelScope.launch { restoreSession() }
        }
    }

    fun discoverServers() {
        if (discovering) return
        discovering = true
        discoveryStatus = "正在搜索…"
        localServers = emptyList()
        viewModelScope.launch {
            try {
                localServers = discoverLocalServers(getApplication<Application>())
                discoveryStatus = if (localServers.isEmpty()) "未发现可连接的局域网服务器。" else "请选择服务器。"
            } catch (_: SecurityException) {
                discoveryStatus = "系统未允许局域网发现。"
            } catch (_: IllegalStateException) {
                discoveryStatus = "无法启动局域网发现。"
            } finally {
                discovering = false
            }
        }
    }

    fun wakeAddress(deviceId: String): String = preferences.getString("wake-$deviceId", "").orEmpty()

    fun configureWake(deviceId: String, value: String): Boolean {
        if (value.isBlank()) {
            preferences.edit().remove("wake-$deviceId").apply()
            return true
        }
        val mac = normalizeMacAddress(value.trim()) ?: return false
        preferences.edit().putString("wake-$deviceId", mac).apply()
        return true
    }

    fun wakeDevice(deviceId: String) {
        val mac = normalizeMacAddress(wakeAddress(deviceId)) ?: return
        viewModelScope.launch {
            wakeStatus = try {
                sendWakePacket(mac)
                "已发送局域网唤醒包，等待设备上线。"
            } catch (_: java.io.IOException) {
                "未能发送局域网唤醒包。"
            }
        }
    }

    fun signIn() {
        if (busy) return
        val baseUrl = normalizeServerUrl(serverUrl)
        if (baseUrl == null) {
            errorMessage = "请输入有效的 HTTP 或 HTTPS 服务器地址。"
            return
        }
        if (username.isBlank() || password.isEmpty()) {
            errorMessage = "请输入账号和密码。"
            return
        }
        val loginUsername = username.trim()
        val loginPassword = password
        busy = true
        errorMessage = ""
        viewModelScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val body = JSONObject().put("username", loginUsername).put("password", loginPassword).toString()
                    val request = Request.Builder()
                        .url("$baseUrl/api/auth/login")
                        .post(body.toRequestBody(jsonMediaType))
                        .build()
                    httpClient.newCall(request).execute().use { response ->
                        val json = JSONObject(response.body?.string().orEmpty())
                        if (!response.isSuccessful) throw IllegalStateException(json.optString("message", "登录失败。"))
                        Pair(json.optString("username"), cookieJar.cookieHeader())
                    }
                }
                if (result.second.isNullOrBlank()) throw IllegalStateException("服务器没有返回登录凭据。")
                accountName = result.first
                username = loginUsername
                serverUrl = baseUrl
                password = ""
                isAuthenticated = true
                preferences.edit()
                    .putString("server-url", baseUrl)
                    .putString("username", loginUsername)
                    .putString("saved-password", loginPassword)
                    .putString("account-name", accountName)
                    .putString("session-cookie", result.second)
                    .apply()
                busy = false
                refreshDevices()
                startDeviceRefresh()
            } catch (exception: Exception) {
                errorMessage = exception.message ?: "无法连接 Reflex 服务器。"
            } finally {
                busy = false
            }
        }
    }

    private suspend fun restoreSession() {
        val baseUrl = normalizeServerUrl(serverUrl) ?: return
        try {
            val restoredUsername = withContext(Dispatchers.IO) {
                val request = Request.Builder().url("$baseUrl/api/auth/me").get().build()
                httpClient.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) null else JSONObject(response.body?.string().orEmpty()).optString("username")
                }
            }
            if (!restoredUsername.isNullOrBlank()) {
                accountName = restoredUsername
                username = restoredUsername
                isAuthenticated = true
                refreshDevices()
                startDeviceRefresh()
            } else {
                clearSession()
            }
        } catch (exception: Exception) {
            errorMessage = "服务器暂时无法连接，登录状态将在下次联网时恢复。"
        }
    }

    fun refreshDevices() {
        if (!isAuthenticated || busy) return
        viewModelScope.launch {
            try {
                val refreshed = withContext(Dispatchers.IO) {
                    val request = Request.Builder().url("${normalizeServerUrl(serverUrl)}/api/devices").get().build()
                    httpClient.newCall(request).execute().use { response ->
                        if (response.code == 401) throw SessionExpiredException()
                        if (!response.isSuccessful) throw IllegalStateException("设备列表暂时不可用。")
                        val entries = JSONObject(response.body?.string().orEmpty()).optJSONArray("devices") ?: JSONArray()
                        buildList {
                            for (index in 0 until entries.length()) {
                                val item = entries.optJSONObject(index) ?: continue
                                add(ReflexDevice(
                                    id = item.optString("id"),
                                    name = item.optString("name"),
                                    platform = item.optString("platform"),
                                    owner = item.optString("owner"),
                                    status = item.optString("status", "offline")
                                ))
                            }
                        }
                    }
                }
                devicesById.clear()
                refreshed.forEach { devicesById[it.id] = it }
                publishDevices()
                selectedDeviceId?.let { id ->
                    if (devicesById[id]?.status != "online") endSession("主机已离线。")
                }
            } catch (exception: SessionExpiredException) {
                signOut()
            } catch (exception: Exception) {
                if (devices.isEmpty()) errorMessage = exception.message ?: "设备列表暂时不可用。"
            }
        }
    }

    private fun startDeviceRefresh() {
        refreshJob?.cancel()
        refreshJob = viewModelScope.launch {
            while (isAuthenticated) {
                delay(12_000)
                refreshDevices()
            }
        }
    }

    fun connectTo(device: ReflexDevice) {
        if (busy || device.status != "online") return
        endSession("")
        quality = StreamQuality.parse(preferences.getString("quality-${device.id}", null))
        connectStream(device)
    }

    private fun connectStream(device: ReflexDevice) {
        selectedDeviceId = device.id
        activeDevice = device
        connectionState = "正在请求连接"
        streamMessage = "正在联系 ${device.name}。"
        errorMessage = ""
        val generation = streamGeneration
        val webSocketUrl = runCatching { normalizeServerUrl(serverUrl)?.replaceFirst("https://", "wss://")?.replaceFirst("http://", "ws://")?.trimEnd('/') + "/ws" }.getOrNull()
        if (webSocketUrl.isNullOrBlank()) {
            endSession("服务器地址无效。")
            return
        }
        val request = Request.Builder().url(webSocketUrl).build()
        mediaTimeoutJob = viewModelScope.launch {
            delay(30_000)
            if (generation == streamGeneration) retryStream("等待主机或媒体协商超时。")
        }
        socket = httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                onCurrentStream(generation) {
                    webSocket.send(JSONObject().put("type", "device:join").put("deviceId", device.id).toString())
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                onCurrentStream(generation) { handleSocketMessage(webSocket, text, generation) }
            }

            override fun onFailure(webSocket: WebSocket, throwable: Throwable, response: Response?) {
                onCurrentStream(generation) { retryStream("信令连接失败。") }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                onCurrentStream(generation) { retryStream("信令连接中断。") }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onCurrentStream(generation) { retryStream("信令连接中断。") }
            }
        })
    }

    private fun onCurrentStream(generation: Int, action: () -> Unit) {
        viewModelScope.launch {
            if (generation == streamGeneration) action()
        }
    }

    private fun handleSocketMessage(webSocket: WebSocket, text: String, generation: Int) {
        val message = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (message.optString("type")) {
            "viewer:pending" -> {
                connectionState = "等待主机确认"
                streamMessage = "请在 ${message.optJSONObject("device")?.optString("name").orEmpty()} 上接受连接请求。"
            }
            "viewer:accepted" -> {
                if (peerConnection != null) return
                rejoinAllowed = true
                hostPeerId = message.optString("hostId")
                connectionState = "建立媒体连接"
                streamMessage = "正在协商低延迟媒体链路。"
                mediaTimeoutJob?.cancel()
                mediaTimeoutJob = viewModelScope.launch {
                    delay(30_000)
                    if (generation != streamGeneration) return@launch
                    val message = if (peerConnection?.remoteDescription == null) {
                        "等待主机回复媒体协商超时，请重试。"
                    } else {
                        "媒体连接超时，请检查主机网络或 TURN 配置。"
                    }
                    retryStream(message)
                }
                val iceServers = message.optJSONArray("iceServers") ?: JSONArray()
                createReceiver(webSocket, iceServers, generation)
            }
            "signal" -> {
                if (message.optString("from") == hostPeerId) {
                    val payload = message.optJSONObject("payload") ?: return
                    handleSignal(payload, generation)
                }
            }
            "session:error" -> {
                val labels = mapOf(
                    "host_offline" to "主机已离线。",
                    "host_busy" to "主机正在处理另一个连接。",
                    "viewer_rejected" to "主机拒绝了连接请求。",
                    "join_rate_limited" to "连接请求过于频繁，请稍后重试。"
                )
                val code = message.optString("code")
                val text = labels[code] ?: message.optString("message", "连接失败。")
                if (code in setOf("host_offline", "host_busy") && reconnectAttempts > 0) retryStream(text)
                else endSession(text)
            }
            "session:ended" -> if (message.optString("reason") == "host_disconnected") retryStream("主机连接中断。")
                else endSession("串流由主机结束。")
        }
    }

    private fun createReceiver(webSocket: WebSocket, jsonIceServers: JSONArray, generation: Int) {
        val iceServers = buildList {
            for (index in 0 until jsonIceServers.length()) {
                val item = jsonIceServers.optJSONObject(index) ?: continue
                val urlsJson = item.opt("urls")
                val urls = when (urlsJson) {
                    is JSONArray -> (0 until urlsJson.length()).mapNotNull(urlsJson::optString)
                    is String -> listOf(urlsJson)
                    else -> emptyList()
                }
                if (urls.isEmpty()) continue
                add(PeerConnection.IceServer.builder(urls)
                    .setUsername(item.optString("username"))
                    .setPassword(item.optString("credential"))
                    .createIceServer())
            }
        }
        val configuration = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val connection = peerFactory.createPeerConnection(configuration, object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
            override fun onStandardizedIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
            override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
                onCurrentStream(generation) {
                    when (state) {
                        PeerConnection.PeerConnectionState.CONNECTED -> {
                            mediaTimeoutJob?.cancel()
                            mediaTimeoutJob = null
                            reconnectAttempts = 0
                            connectionState = "已连接"
                            streamMessage = "视频通过 WebRTC 接收。轻触画面点击，拖动移动鼠标。"
                        }
                        PeerConnection.PeerConnectionState.FAILED -> retryStream("媒体连接失败，请检查主机网络或 TURN 配置。")
                        PeerConnection.PeerConnectionState.DISCONNECTED -> {
                            mediaTimeoutJob?.cancel()
                            mediaTimeoutJob = viewModelScope.launch {
                                delay(5_000)
                                if (generation == streamGeneration) retryStream("媒体连接中断。")
                            }
                        }
                        else -> Unit
                    }
                }
            }
            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
            override fun onIceCandidate(candidate: IceCandidate) {
                onCurrentStream(generation) {
                    if (localOfferSent) sendCandidate(webSocket, candidate) else localCandidates.add(candidate)
                }
            }
            override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) = Unit
            override fun onAddStream(stream: org.webrtc.MediaStream) {
                stream.videoTracks.firstOrNull()?.let { track -> onCurrentStream(generation) { attachVideoTrack(track) } }
                stream.audioTracks.forEach { it.setEnabled(true) }
            }
            override fun onRemoveStream(stream: org.webrtc.MediaStream) = Unit
            override fun onDataChannel(channel: DataChannel) {
                channel.registerObserver(object : DataChannel.Observer {
                    override fun onBufferedAmountChange(previousAmount: Long) = Unit
                    override fun onStateChange() = Unit
                    override fun onMessage(buffer: DataChannel.Buffer) = Unit
                })
            }
            override fun onRenegotiationNeeded() = Unit
            override fun onAddTrack(receiver: RtpReceiver, streams: Array<org.webrtc.MediaStream>) {
                when (val track = receiver.track()) {
                    is VideoTrack -> onCurrentStream(generation) { attachVideoTrack(track) }
                    else -> track?.setEnabled(true)
                }
            }
            override fun onTrack(transceiver: RtpTransceiver) {
                when (val track = transceiver.receiver.track()) {
                    is VideoTrack -> onCurrentStream(generation) { attachVideoTrack(track) }
                    else -> track?.setEnabled(true)
                }
            }
        })
        if (connection == null) {
            endSession("无法初始化 Android WebRTC。")
            return
        }
        peerConnection = connection
        connection.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY))
        connection.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY))
        motionChannel = connection.createDataChannel("reflex-input-motion", DataChannel.Init().apply {
            ordered = false
            maxRetransmits = 0
        })
        actionChannel = connection.createDataChannel("reflex-input-actions", DataChannel.Init().apply { ordered = true })
        tools.bind(connection.createDataChannel("reflex-session-tools", DataChannel.Init()))
        qualityChannel = connection.createDataChannel("reflex-stream-quality", DataChannel.Init()).also { channel ->
            channel.registerObserver(object : DataChannel.Observer {
                override fun onBufferedAmountChange(previousAmount: Long) = Unit
                override fun onStateChange() = Unit
                override fun onMessage(buffer: DataChannel.Buffer) {
                    if (buffer.binary || buffer.data.remaining() > 256) return
                    val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
                    onCurrentStream(generation) {
                        val message = runCatching { JSONObject(bytes.toString(Charsets.UTF_8)) }.getOrNull() ?: return@onCurrentStream
                        when (message.optString("type")) {
                            "ready" -> sendQuality()
                            "result" -> if (message.optInt("id") == qualityRequestId) {
                                qualityStatus = if (message.optBoolean("ok")) "画质上限已应用。" else "主机无法应用所选画质。"
                            }
                        }
                    }
                }
            })
        }
        connection.createOffer(object : SdpObserver {
            override fun onCreateSuccess(description: SessionDescription) {
                onCurrentStream(generation) {
                    connection.setLocalDescription(object : SdpObserver {
                        override fun onSetSuccess() {
                            onCurrentStream(generation) {
                                sendSignal(webSocket, JSONObject().put("kind", "offer").put("sdp", JSONObject()
                                    .put("type", "offer")
                                    .put("sdp", description.description)))
                                localOfferSent = true
                                localCandidates.forEach { sendCandidate(webSocket, it) }
                                localCandidates.clear()
                            }
                        }
                        override fun onSetFailure(error: String) = onCurrentStream(generation) { endSession("无法设置 WebRTC 本地描述。") }
                        override fun onCreateSuccess(description: SessionDescription) = Unit
                        override fun onCreateFailure(error: String) = Unit
                    }, description)
                }
            }
            override fun onCreateFailure(error: String) = onCurrentStream(generation) { endSession("无法创建 WebRTC offer。") }
            override fun onSetSuccess() = Unit
            override fun onSetFailure(error: String) = Unit
        }, MediaConstraints())
    }

    private fun handleSignal(payload: JSONObject, generation: Int) {
        val connection = peerConnection ?: return
        val kind = payload.optString("kind")
        if (kind == "answer") {
            val descriptionJson = payload.optJSONObject("sdp") ?: return
            val description = SessionDescription(SessionDescription.Type.ANSWER, descriptionJson.optString("sdp"))
            connection.setRemoteDescription(object : SdpObserver {
                override fun onSetSuccess() {
                    onCurrentStream(generation) {
                        pendingCandidates.forEach(connection::addIceCandidate)
                        pendingCandidates.clear()
                    }
                }
                override fun onSetFailure(error: String) = onCurrentStream(generation) { endSession("无法设置远程 WebRTC 描述。") }
                override fun onCreateSuccess(description: SessionDescription) = Unit
                override fun onCreateFailure(error: String) = Unit
            }, description)
        } else if (kind == "candidate") {
            val candidateJson = payload.optJSONObject("candidate") ?: return
            val candidate = IceCandidate(candidateJson.optString("sdpMid"), candidateJson.optInt("sdpMLineIndex"), candidateJson.optString("candidate"))
            if (connection.remoteDescription != null) connection.addIceCandidate(candidate) else pendingCandidates.add(candidate)
        }
    }

    private fun attachVideoTrack(track: VideoTrack) {
        remoteVideoTrack = track
        track.setEnabled(true)
    }

    fun updateRemoteVideoResolution(width: Int, height: Int, rotation: Int) {
        if (rotation == 90 || rotation == 270) {
            remoteVideoWidth = height
            remoteVideoHeight = width
        } else {
            remoteVideoWidth = width
            remoteVideoHeight = height
        }
    }

    internal suspend fun sampleStreamStats(onSample: (StreamStats?) -> Unit) {
        val connection = peerConnection ?: return
        var sampler = StreamStatsSampler()
        while (peerConnection === connection) {
            if (connection.connectionState() == PeerConnection.PeerConnectionState.CONNECTED) {
                val report = withTimeoutOrNull(1500) {
                    suspendCancellableCoroutine<RTCStatsReport> { continuation ->
                        connection.getStats { continuation.resume(it) }
                    }
                }
                if (peerConnection !== connection) return
                onSample(report?.let(sampler::sample))
            } else {
                sampler = StreamStatsSampler()
                onSample(null)
            }
            delay(1200)
        }
    }

    fun sendPointer(phase: String, x: Float, y: Float, button: Int = 0) {
        sendAction(JSONObject().put("type", "pointer").put("phase", phase).put("x", x.toDouble()).put("y", y.toDouble()).put("button", button))
    }

    fun sendPointerMotion(dx: Float, dy: Float) {
        sendMotion(JSONObject().put("type", "pointer-motion").put("dx", dx.toDouble()).put("dy", dy.toDouble()))
    }

    fun sendAbsolutePointerMotion(x: Float, y: Float) {
        sendMotion(JSONObject().put("type", "pointer-motion").put("x", x.toDouble()).put("y", y.toDouble()))
    }

    fun sendGamepad(axes: FloatArray, buttons: FloatArray) {
        if (actionChannel?.bufferedAmount()?.let { it > 16 * 1024 } == true &&
            (axes.any { it != 0f } || buttons.any { it != 0f })) return
        sendAction(JSONObject().put("type", "gamepad-state")
            .put("axes", JSONArray(axes.toList())).put("buttons", JSONArray(buttons.toList())))
    }

    fun selectQuality(value: StreamQuality) {
        val device = activeDevice ?: return
        quality = value
        preferences.edit().putString("quality-${device.id}", value.toString()).apply()
        qualityStatus = "偏好已保存，等待主机应用。"
        sendQuality()
    }

    private fun sendQuality() {
        if (qualityChannel?.state() != DataChannel.State.OPEN) return
        qualityRequestId += 1
        sendChannel(qualityChannel, JSONObject().put("type", "set").put("id", qualityRequestId)
            .put("height", quality.height).put("fps", quality.fps).put("mbps", quality.mbps))
    }

    fun sendWheel(delta: Int) {
        sendMotion(JSONObject().put("type", "wheel").put("deltaY", delta))
    }

    fun sendVirtualKey(code: String, down: Boolean) {
        sendAction(JSONObject().put("type", "key").put("phase", if (down) "down" else "up").put("code", code).put("key", code))
    }

    private fun sendMotion(json: JSONObject) = sendChannel(motionChannel, json)
    private fun sendAction(json: JSONObject) = sendChannel(actionChannel, json)

    private fun sendChannel(channel: DataChannel?, json: JSONObject) {
        if (channel?.state() != DataChannel.State.OPEN) return
        if (channel === motionChannel && channel.bufferedAmount() > 16 * 1024) return
        val buffer = ByteBuffer.wrap(json.toString().toByteArray(Charsets.UTF_8))
        channel.send(DataChannel.Buffer(buffer, false))
    }

    fun signOut() {
        endSession("")
        refreshJob?.cancel()
        val currentSocket = socket
        socket = null
        currentSocket?.close(1000, "Signed out")
        clearSession()
    }

    fun endSession(message: String) {
        reconnectJob?.cancel()
        reconnectJob = null
        rejoinAllowed = false
        reconnectAttempts = 0
        closeStream()
        activeDevice = null
        connectionState = "待连接"
        streamMessage = "从在线设备中选择一台主机开始连接。"
        if (message.isNotBlank()) errorMessage = message
    }

    private fun retryStream(message: String) {
        val device = activeDevice
        if (!rejoinAllowed || device == null || reconnectAttempts >= 4) {
            endSession(message)
            return
        }
        closeStream()
        reconnectAttempts += 1
        connectionState = "正在重连"
        streamMessage = "$message 正在重试（$reconnectAttempts/4）。"
        reconnectJob?.cancel()
        reconnectJob = viewModelScope.launch {
            delay(1000L shl (reconnectAttempts - 1))
            connectStream(device)
        }
    }

    private fun closeStream() {
        streamGeneration += 1
        mediaTimeoutJob?.cancel()
        mediaTimeoutJob = null
        val currentSocket = socket
        socket = null
        currentSocket?.send(JSONObject().put("type", "session:leave").toString())
        currentSocket?.close(1000, "Session ended")
        peerConnection?.close()
        peerConnection = null
        motionChannel?.dispose()
        actionChannel?.dispose()
        tools.close()
        qualityChannel?.unregisterObserver()
        qualityChannel?.dispose()
        qualityChannel = null
        qualityStatus = ""
        motionChannel = null
        actionChannel = null
        hostPeerId = null
        selectedDeviceId = null
        pendingCandidates.clear()
        localCandidates.clear()
        localOfferSent = false
        remoteVideoTrack = null
        remoteVideoWidth = 0
        remoteVideoHeight = 0
    }

    private fun clearSession() {
        cookieJar.clear()
        preferences.edit().remove("session-cookie").remove("account-name").apply()
        isAuthenticated = false
        accountName = ""
        password = if (normalizeServerUrl(serverUrl) == preferences.getString("server-url", null) &&
            username.trim() == preferences.getString("username", null)) {
            preferences.getString("saved-password", "").orEmpty()
        } else ""
        devices.clear()
        devicesById.clear()
        errorMessage = ""
    }

    private fun publishDevices() {
        devices.clear()
        devices.addAll(devicesById.values.sortedWith(compareByDescending<ReflexDevice> { it.status == "online" }.thenBy { it.name }))
    }

    private fun createPeerConnectionFactory(): PeerConnectionFactory {
        val egl = eglBase.eglBaseContext
        return PeerConnectionFactory.builder()
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl))
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl, true, true))
            .createPeerConnectionFactory()
    }

    private fun sendSignal(webSocket: WebSocket, payload: JSONObject) {
        val target = hostPeerId ?: return
        webSocket.send(JSONObject().put("type", "signal").put("target", target).put("payload", payload).toString())
    }

    private fun sendCandidate(webSocket: WebSocket, candidate: IceCandidate) {
        sendSignal(webSocket, JSONObject().put("kind", "candidate").put("candidate", JSONObject()
            .put("candidate", candidate.sdp)
            .put("sdpMid", candidate.sdpMid)
            .put("sdpMLineIndex", candidate.sdpMLineIndex)))
    }

    private fun normalizeServerUrl(value: String): String? = runCatching {
        val uri = java.net.URI(value.trim().trimEnd('/'))
        if (uri.scheme !in listOf("http", "https") || uri.host.isNullOrBlank() || uri.userInfo != null || uri.query != null || uri.fragment != null) null
        else uri.toString()
    }.getOrNull()

    override fun onCleared() {
        endSession("")
        refreshJob?.cancel()
        httpClient.dispatcher.executorService.shutdown()
        httpClient.connectionPool.evictAll()
        peerFactory.dispose()
        eglBase.release()
        super.onCleared()
    }

    private class SessionCookieJar : CookieJar {
        @Volatile private var sessionCookie: Cookie? = null
        fun setCookie(value: String, serverUrl: String) {
            val parsed = value.split(';').firstOrNull()?.split('=', limit = 2) ?: return
            if (parsed.size != 2 || parsed.first() != "reflex_session") return
            val url = runCatching { serverUrl.toHttpUrl() }.getOrNull() ?: return
            sessionCookie = Cookie.Builder().name(parsed[0]).value(parsed[1]).hostOnlyDomain(url.host).path("/")
                .apply { if (url.isHttps) secure() }
                .build()
        }
        fun cookieHeader(): String? = sessionCookie?.let { "${it.name}=${it.value}" }
        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            cookies.firstOrNull { it.name == "reflex_session" }?.let { sessionCookie = it }
        }
        override fun loadForRequest(url: HttpUrl): List<Cookie> = sessionCookie?.takeIf { it.matches(url) }?.let(::listOf) ?: emptyList()
        fun clear() { sessionCookie = null }
    }

    private class SessionExpiredException : IllegalStateException("登录状态已失效，请重新登录。")
}
