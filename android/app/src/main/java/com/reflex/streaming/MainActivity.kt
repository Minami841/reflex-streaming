package com.reflex.streaming

import android.content.pm.ActivityInfo
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import org.webrtc.RendererCommon
import org.webrtc.VideoTrack
import kotlin.math.roundToInt

private val ReflexBackground = Color(0xFF0B0D12)
private val ReflexSurface = Color(0xFF141720)
private val ReflexRaised = Color(0xFF1A1D27)
private val ReflexLine = Color(0x24FFFFFF)
private val ReflexPurple = Color(0xFFA78BFA)
private val ReflexPurpleDark = Color(0xFF8064E8)
private val ReflexText = Color(0xFFF1F2F6)
private val ReflexMuted = Color(0xFF9298A7)
private val ReflexGreen = Color(0xFF56D7A0)
private val ReflexRed = Color(0xFFFF929A)

class MainActivity : ComponentActivity() {
    private val model by viewModels<ReflexViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        setContent { ReflexTheme { ReflexApplication(model, this) } }
    }

    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent?): Boolean {
        val code = androidCodeForKey(keyCode)
        if (model.activeDevice != null && code != null && event?.repeatCount == 0) {
            model.sendVirtualKey(code, true)
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: android.view.KeyEvent?): Boolean {
        val code = androidCodeForKey(keyCode)
        if (model.activeDevice != null && code != null) {
            model.sendVirtualKey(code, false)
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (model.activeDevice != null && event.isFromSource(android.view.InputDevice.SOURCE_JOYSTICK)) {
            val axisX = event.getAxisValue(android.view.MotionEvent.AXIS_X)
            val axisY = event.getAxisValue(android.view.MotionEvent.AXIS_Y)
            val hatX = event.getAxisValue(android.view.MotionEvent.AXIS_HAT_X)
            val hatY = event.getAxisValue(android.view.MotionEvent.AXIS_HAT_Y)
            sendAnalogMovement(axisX + hatX, axisY + hatY)
            return true
        }
        return super.dispatchGenericMotionEvent(event)
    }

    private fun sendAnalogMovement(x: Float, y: Float) {
        if (kotlin.math.abs(x) > 0.12f || kotlin.math.abs(y) > 0.12f) {
            model.sendAnalogStick(x.coerceIn(-1f, 1f), y.coerceIn(-1f, 1f))
        } else {
            model.sendAnalogStick(0f, 0f)
        }
    }

    private fun androidCodeForKey(keyCode: Int): String? = when (keyCode) {
        android.view.KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp"
        android.view.KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown"
        android.view.KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft"
        android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight"
        android.view.KeyEvent.KEYCODE_BUTTON_A -> "KeyJ"
        android.view.KeyEvent.KEYCODE_BUTTON_B -> "KeyK"
        android.view.KeyEvent.KEYCODE_BUTTON_X -> "KeyU"
        android.view.KeyEvent.KEYCODE_BUTTON_Y -> "KeyI"
        android.view.KeyEvent.KEYCODE_BUTTON_L1 -> "KeyQ"
        android.view.KeyEvent.KEYCODE_BUTTON_R1 -> "KeyE"
        android.view.KeyEvent.KEYCODE_BUTTON_START -> "Enter"
        android.view.KeyEvent.KEYCODE_BUTTON_SELECT -> "Escape"
        else -> null
    }
}

@Composable
private fun ReflexTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = MaterialTheme.colorScheme.copy(
        background = ReflexBackground,
        surface = ReflexSurface,
        primary = ReflexPurple,
        onPrimary = Color.White,
        onBackground = ReflexText,
        onSurface = ReflexText,
        error = ReflexRed
    ), content = content)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReflexApplication(model: ReflexViewModel, activity: MainActivity) {
    if (!model.isAuthenticated) {
        LoginScreen(model)
    } else if (model.activeDevice != null) {
        ActiveStream(model, activity)
    } else {
        HomeScreen(model)
    }
}

@Composable
private fun LoginScreen(model: ReflexViewModel) {
    Surface(color = ReflexBackground) {
        Column(
            modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()
                .padding(horizontal = 22.dp).padding(top = 34.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.Center
        ) {
            Column(modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(ReflexSurface)
                .border(1.dp, ReflexLine, RoundedCornerShape(20.dp)).padding(22.dp)) {
                BrandHeader()
                Spacer(Modifier.height(27.dp))
                Eyebrow("REMOTE PLAY · ANDROID RECEIVER")
                Spacer(Modifier.height(7.dp))
                Text("登录 Reflex", fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(5.dp))
                Text("选择一台在线主机，接收桌面并远程控制。", color = ReflexMuted, fontSize = 12.sp)
                Spacer(Modifier.height(18.dp))
                ReflexField(value = model.serverUrl, onValueChange = { model.serverUrl = it; model.password = "" }, label = "服务器地址", keyboardType = KeyboardType.Uri)
                Spacer(Modifier.height(8.dp))
                ReflexField(value = model.username, onValueChange = { model.username = it; model.password = "" }, label = "账号", keyboardType = KeyboardType.Text)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = model.password,
                    onValueChange = { model.password = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("密码") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    colors = fieldColors()
                )
                if (model.errorMessage.isNotBlank()) {
                    Spacer(Modifier.height(8.dp))
                    Text(model.errorMessage, color = ReflexRed, fontSize = 11.sp)
                }
                Spacer(Modifier.height(17.dp))
                PrimaryButton(text = if (model.busy) "正在登录…" else "登录", enabled = !model.busy) {
                    model.signIn()
                }
                Spacer(Modifier.height(17.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StatusDot(ReflexGreen)
                    Text("Android 仅接收音视频并发送控制输入", color = ReflexMuted, fontSize = 10.sp)
                }
            }
        }
    }
}

@Composable
private fun HomeScreen(model: ReflexViewModel) {
    Surface(color = ReflexBackground) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 16.dp)) {
            TopBar(model)
            DeviceDirectory(model)
        }
    }
}

@Composable
private fun TopBar(model: ReflexViewModel) {
    Row(modifier = Modifier.fillMaxWidth().padding(top = 13.dp, bottom = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        BrandHeader(modifier = Modifier.weight(1f))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatusDot(if (model.connectionState == "已连接") ReflexGreen else ReflexPurple)
            Text(model.accountName, color = ReflexMuted, fontSize = 11.sp, maxLines = 1)
            IconButton(onClick = model::signOut, modifier = Modifier.size(38.dp).clip(CircleShape).background(ReflexRaised)) {
                Text("↪", color = ReflexPurple, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun DeviceDirectory(model: ReflexViewModel) {
    Column(modifier = Modifier.fillMaxSize()) {
        Eyebrow("REMOTE PLAY · ANYWHERE")
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("串流空间", modifier = Modifier.weight(1f), fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
            FilledTonalButton(onClick = model::refreshDevices, colors = ButtonDefaults.filledTonalButtonColors(containerColor = ReflexRaised, contentColor = ReflexPurple)) {
                Text("刷新", fontSize = 11.sp)
            }
        }
        Text("选择在线 Windows 或 Linux 主机", color = ReflexMuted, fontSize = 12.sp)
        Spacer(Modifier.height(20.dp))
        SectionTitle("在线设备", "${model.devices.count { it.status == "online" }} 台")
        Spacer(Modifier.height(9.dp))
        if (model.errorMessage.isNotBlank()) {
            Text(model.errorMessage, color = ReflexRed, fontSize = 11.sp)
            Spacer(Modifier.height(7.dp))
        }
        if (model.devices.isEmpty()) {
            EmptyCard(title = "还没有已登记设备", message = "在 Windows 或 Linux 主机启动 Reflex Host 后，设备会显示在这里。")
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 18.dp)) {
                items(model.devices, key = ReflexDevice::id) { device -> DeviceCard(device, model) }
            }
        }
    }
}

@Composable
private fun DeviceCard(device: ReflexDevice, model: ReflexViewModel) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = ReflexSurface),
        shape = RoundedCornerShape(12.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, ReflexLine)
    ) {
        Row(modifier = Modifier.fillMaxWidth().padding(13.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
            Box(modifier = Modifier.size(40.dp).clip(RoundedCornerShape(11.dp)).background(Color(0xFF291F45)), contentAlignment = Alignment.Center) {
                Text("▣", color = ReflexPurple, fontSize = 20.sp)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(device.name, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                Spacer(Modifier.height(3.dp))
                Text("${device.platform} · ${if (device.status == "online") "在线" else "离线"} · ${device.owner}", color = ReflexMuted, fontSize = 10.sp, maxLines = 1)
            }
            PrimaryButton(text = if (model.busy) "连接中" else "连接", enabled = !model.busy && device.status == "online", compact = true) {
                model.connectTo(device)
            }
        }
    }
}

@Composable
private fun ActiveStream(model: ReflexViewModel, activity: MainActivity) {
    var showControls by remember { mutableStateOf(false) }
    var showStats by rememberSaveable(model.activeDevice?.id) { mutableStateOf(false) }
    val window = activity.window
    DisposableEffect(activity) {
        val previousOrientation = activity.requestedOrientation
        val insets = WindowCompat.getInsetsController(window, window.decorView)
        val previousBehavior = insets.systemBarsBehavior
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        insets.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        insets.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            insets.systemBarsBehavior = previousBehavior
            insets.show(WindowInsetsCompat.Type.systemBars())
            activity.requestedOrientation = previousOrientation
        }
    }
    val videoWidth = model.remoteVideoWidth
    val videoHeight = model.remoteVideoHeight
    SideEffect {
        if (videoWidth > 0 && videoHeight > 0) {
            val orientation = if (videoWidth >= videoHeight) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            if (activity.requestedOrientation != orientation) activity.requestedOrientation = orientation
        }
    }
    BackHandler { model.endSession("") }
    val track = model.remoteVideoTrack
    Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
        if (track != null) key(track) { RemoteVideo(model, track) }
        if (videoWidth <= 0) {
            Text(model.streamMessage, modifier = Modifier.align(Alignment.Center).padding(24.dp), color = ReflexMuted, textAlign = TextAlign.Center)
        }
        Box(Modifier.fillMaxSize().displayCutoutPadding()) {
            Column(
                modifier = Modifier.align(Alignment.TopEnd).padding(8.dp),
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(model.connectionState, modifier = Modifier.background(ReflexBackground.copy(alpha = .8f), CircleShape).padding(horizontal = 7.dp, vertical = 5.dp), color = ReflexText, fontSize = 11.sp)
                    FilledTonalButton(
                        onClick = { showStats = !showStats },
                        modifier = Modifier.semantics { selected = showStats },
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 9.dp)
                    ) { Text("统计", fontSize = 12.sp) }
                    FilledTonalButton(
                        onClick = { showControls = !showControls },
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 9.dp)
                    ) { Text(if (showControls) "隐藏按键" else "按键", fontSize = 12.sp) }
                    FilledTonalButton(
                        onClick = { model.endSession("") },
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 9.dp)
                    ) { Text("断开", color = ReflexRed, fontSize = 12.sp) }
                }
                if (showStats) StreamStatsOverlay(model, activity)
            }
            if (showControls) Box(Modifier.align(Alignment.BottomCenter).padding(12.dp)) { VirtualControls(model) }
        }
    }
}

@Composable
private fun StreamStatsOverlay(model: ReflexViewModel, activity: MainActivity) {
    var stats by remember(model.connectionState) { mutableStateOf<StreamStats?>(null) }
    LaunchedEffect(model.connectionState, activity) {
        if (model.connectionState == "已连接") {
            activity.repeatOnLifecycle(Lifecycle.State.STARTED) {
                stats = null
                model.sampleStreamStats { stats = it }
            }
        }
    }

    val width = stats?.width ?: model.remoteVideoWidth
    val height = stats?.height ?: model.remoteVideoHeight
    val resolution = if (width > 0 && height > 0) "${width}×${height}" else "—"
    val fps = stats?.framesPerSecond?.roundToInt()?.toString() ?: "—"
    val bitrate = stats?.videoMbps?.let { "%.1f".format(java.util.Locale.getDefault(), it) } ?: "—"
    val rtt = stats?.roundTripMs?.roundToInt()?.toString() ?: "—"
    val route = when (stats?.route) {
        StreamRoute.DIRECT -> "直连"
        StreamRoute.RELAY -> "TURN 中继"
        null -> "路径未知"
    }
    Column(
        Modifier.background(ReflexBackground.copy(alpha = .88f), RoundedCornerShape(8.dp))
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp)
    ) {
        Text("$resolution  ·  $fps FPS  ·  $bitrate Mbps", color = ReflexText, fontSize = 11.sp)
        Text("$route  ·  $rtt ms RTT", color = ReflexText, fontSize = 11.sp)
    }
}

@Composable
private fun RemoteVideo(model: ReflexViewModel, track: VideoTrack) {
    val context = LocalContext.current
    val viewport = remember {
        StreamViewport(context, model).apply {
            renderer.init(model.eglContext, object : RendererCommon.RendererEvents {
                override fun onFirstFrameRendered() = Unit
                override fun onFrameResolutionChanged(width: Int, height: Int, rotation: Int) {
                    post {
                        if (model.remoteVideoTrack === track) {
                            model.updateRemoteVideoResolution(width, height, rotation)
                            setVideoSize(model.remoteVideoWidth, model.remoteVideoHeight)
                        }
                    }
                }
            })
        }
    }
    DisposableEffect(track, viewport) {
        track.addSink(viewport.renderer)
        onDispose {
            track.removeSink(viewport.renderer)
            viewport.renderer.release()
        }
    }
    AndroidView(factory = { viewport }, modifier = Modifier.fillMaxSize())
}

@Composable
private fun VirtualControls(model: ReflexViewModel) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            ControlButton("↑") { model.sendVirtualKey("ArrowUp", it) }
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                ControlButton("←") { model.sendVirtualKey("ArrowLeft", it) }
                ControlButton("↓") { model.sendVirtualKey("ArrowDown", it) }
                ControlButton("→") { model.sendVirtualKey("ArrowRight", it) }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
            ControlButton("B") { model.sendVirtualKey("KeyK", it) }
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(7.dp)) {
                ControlButton("Y") { model.sendVirtualKey("KeyI", it) }
                ControlButton("A") { model.sendVirtualKey("KeyJ", it) }
            }
            ControlButton("X") { model.sendVirtualKey("KeyU", it) }
        }
    }
}

@Composable
private fun ControlButton(label: String, onPressed: (Boolean) -> Unit) {
    Box(
        modifier = Modifier.size(46.dp).clip(RoundedCornerShape(13.dp)).background(ReflexRaised)
            .border(1.dp, ReflexLine, RoundedCornerShape(13.dp))
            .pointerInput(label) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()
                    onPressed(true)
                try {
                    do {
                        val event = awaitPointerEvent()
                        event.changes.forEach { it.consume() }
                    } while (event.changes.any { it.pressed })
                } finally {
                    onPressed(false)
                }
                }
            },
        contentAlignment = Alignment.Center
    ) {
        Text(label, color = ReflexPurple, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    }
}

@Composable
private fun BrandHeader(modifier: Modifier = Modifier) {
    Row(modifier = modifier, horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.size(31.dp).clip(RoundedCornerShape(10.dp)).background(ReflexPurpleDark), contentAlignment = Alignment.Center) {
            Text("ϟ", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("reflex", fontSize = 19.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.7).sp)
            Text(".", color = ReflexPurple, fontSize = 19.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun SectionTitle(title: String, detail: String) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(title, modifier = Modifier.weight(1f), fontSize = 14.sp, fontWeight = FontWeight.Medium)
        Text(detail, color = ReflexPurple, fontSize = 10.sp)
    }
}

@Composable
private fun EmptyCard(title: String, message: String) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = ReflexSurface),
        shape = RoundedCornerShape(12.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, ReflexLine)
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp, horizontal = 20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("▣", color = ReflexPurple, fontSize = 28.sp)
            Text(title, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Text(message, color = ReflexMuted, fontSize = 10.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun Eyebrow(text: String) {
    Text(text, color = ReflexPurple, fontSize = 9.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.3.sp)
}

@Composable
private fun StatusDot(color: Color) {
    Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(color))
}

@Composable
private fun ReflexField(value: String, onValueChange: (String) -> Unit, label: String, keyboardType: KeyboardType) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = Modifier.fillMaxWidth(),
        label = { Text(label) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        colors = fieldColors()
    )
}

@Composable
private fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = ReflexPurple,
    unfocusedBorderColor = ReflexLine,
    focusedLabelColor = ReflexPurple,
    unfocusedLabelColor = ReflexMuted,
    cursorColor = ReflexPurple,
    focusedTextColor = ReflexText,
    unfocusedTextColor = ReflexText
)

@Composable
private fun PrimaryButton(text: String, enabled: Boolean = true, compact: Boolean = false, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = if (compact) Modifier.height(37.dp) else Modifier.fillMaxWidth().height(48.dp),
        shape = RoundedCornerShape(if (compact) 9.dp else 11.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ReflexPurpleDark, contentColor = Color.White, disabledContainerColor = ReflexRaised, disabledContentColor = ReflexMuted)
    ) {
        Text(text, fontSize = if (compact) 11.sp else 13.sp, fontWeight = FontWeight.SemiBold)
    }
}
