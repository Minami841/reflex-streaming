package com.reflex.streaming

import android.content.pm.ActivityInfo
import android.content.ClipData
import android.content.ClipboardManager
import android.hardware.input.InputManager
import android.os.Bundle
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.AlertDialog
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
import androidx.compose.material3.TextButton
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

class MainActivity : ComponentActivity(), InputManager.InputDeviceListener {
    private val model by viewModels<ReflexViewModel>()
    private val axes = FloatArray(4)
    private val buttons = FloatArray(17)
    private val hat = FloatArray(4)
    private val triggers = FloatArray(2)
    private var controllerId = -1

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        getSystemService(InputManager::class.java).registerInputDeviceListener(this, null)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        setContent { ReflexTheme { ReflexApplication(model, this) } }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val button = gamepadButton(event.keyCode)
        if (model.activeDevice != null && button != null &&
            (event.isFromSource(InputDevice.SOURCE_GAMEPAD) || event.isFromSource(InputDevice.SOURCE_DPAD))) {
            selectController(event.deviceId)
            buttons[button] = if (event.action == KeyEvent.ACTION_DOWN) 1f else 0f
            if (event.repeatCount == 0) sendController()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (model.activeDevice != null && event.action == MotionEvent.ACTION_MOVE && event.isFromSource(InputDevice.SOURCE_JOYSTICK)) {
            selectController(event.deviceId)
            fun stick(axis: Int): Float {
                val value = event.getAxisValue(axis)
                val flat = event.device?.getMotionRange(axis, event.source)?.flat ?: .1f
                return if (kotlin.math.abs(value) <= flat) 0f else value.coerceIn(-1f, 1f)
            }
            axes[0] = stick(MotionEvent.AXIS_X)
            axes[1] = stick(MotionEvent.AXIS_Y)
            axes[2] = stick(if (event.device?.getMotionRange(MotionEvent.AXIS_Z, event.source) != null) MotionEvent.AXIS_Z else MotionEvent.AXIS_RX)
            axes[3] = stick(if (event.device?.getMotionRange(MotionEvent.AXIS_RZ, event.source) != null) MotionEvent.AXIS_RZ else MotionEvent.AXIS_RY)
            val hatX = stick(MotionEvent.AXIS_HAT_X)
            val hatY = stick(MotionEvent.AXIS_HAT_Y)
            hat[0] = if (hatY < -.5f) 1f else 0f
            hat[1] = if (hatY > .5f) 1f else 0f
            hat[2] = if (hatX < -.5f) 1f else 0f
            hat[3] = if (hatX > .5f) 1f else 0f
            triggers[0] = maxOf(event.getAxisValue(MotionEvent.AXIS_LTRIGGER), event.getAxisValue(MotionEvent.AXIS_BRAKE)).coerceIn(0f, 1f)
            triggers[1] = maxOf(event.getAxisValue(MotionEvent.AXIS_RTRIGGER), event.getAxisValue(MotionEvent.AXIS_GAS)).coerceIn(0f, 1f)
            sendController()
            return true
        }
        return super.dispatchGenericMotionEvent(event)
    }

    private fun sendController() {
        val report = buttons.copyOf()
        hat.forEachIndexed { index, value -> report[index + 12] = maxOf(report[index + 12], value) }
        triggers.forEachIndexed { index, value -> report[index + 6] = maxOf(report[index + 6], value) }
        model.sendGamepad(axes, report)
    }

    private fun selectController(id: Int) {
        if (id == controllerId) return
        releaseController()
        controllerId = id
    }

    private fun releaseController() {
        if (controllerId < 0) return
        controllerId = -1
        axes.fill(0f)
        buttons.fill(0f)
        hat.fill(0f)
        triggers.fill(0f)
        sendController()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) releaseController()
    }

    override fun onInputDeviceAdded(deviceId: Int) = Unit
    override fun onInputDeviceChanged(deviceId: Int) = Unit
    override fun onInputDeviceRemoved(deviceId: Int) {
        if (controllerId == deviceId) releaseController()
    }

    override fun onDestroy() {
        getSystemService(InputManager::class.java).unregisterInputDeviceListener(this)
        super.onDestroy()
    }

    private fun gamepadButton(keyCode: Int): Int? = when (keyCode) {
        KeyEvent.KEYCODE_BUTTON_A -> 0
        KeyEvent.KEYCODE_BUTTON_B -> 1
        KeyEvent.KEYCODE_BUTTON_X -> 2
        KeyEvent.KEYCODE_BUTTON_Y -> 3
        KeyEvent.KEYCODE_BUTTON_L1 -> 4
        KeyEvent.KEYCODE_BUTTON_R1 -> 5
        KeyEvent.KEYCODE_BUTTON_L2 -> 6
        KeyEvent.KEYCODE_BUTTON_R2 -> 7
        KeyEvent.KEYCODE_BUTTON_SELECT -> 8
        KeyEvent.KEYCODE_BUTTON_START -> 9
        KeyEvent.KEYCODE_BUTTON_THUMBL -> 10
        KeyEvent.KEYCODE_BUTTON_THUMBR -> 11
        KeyEvent.KEYCODE_DPAD_UP -> 12
        KeyEvent.KEYCODE_DPAD_DOWN -> 13
        KeyEvent.KEYCODE_DPAD_LEFT -> 14
        KeyEvent.KEYCODE_DPAD_RIGHT -> 15
        KeyEvent.KEYCODE_BUTTON_MODE -> 16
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
    var showDiscovery by rememberSaveable { mutableStateOf(false) }
    if (showDiscovery) {
        AlertDialog(
            onDismissRequest = { showDiscovery = false },
            title = { Text("局域网服务器") },
            confirmButton = { TextButton(onClick = { showDiscovery = false }) { Text("关闭") } },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(model.discoveryStatus)
                    model.localServers.forEach { server ->
                        TextButton(onClick = {
                            model.serverUrl = server.url
                            model.password = ""
                            showDiscovery = false
                        }) { Text("${server.name}\n${server.url}") }
                    }
                }
            }
        )
    }
    Surface(color = ReflexBackground) {
        Column(
            modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()
                .verticalScroll(rememberScrollState()).padding(horizontal = 22.dp).padding(top = 20.dp, bottom = 20.dp),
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
                TextButton(onClick = { showDiscovery = true; model.discoverServers() }, enabled = !model.busy) { Text("搜索局域网服务器") }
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
        if (model.wakeStatus.isNotBlank()) {
            Text(model.wakeStatus, color = ReflexMuted, fontSize = 11.sp)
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
    var configureWake by remember { mutableStateOf(false) }
    var wakeAddress by remember { mutableStateOf("") }
    var wakeError by remember { mutableStateOf(false) }
    var hasWakeAddress by remember { mutableStateOf(model.wakeAddress(device.id).isNotEmpty()) }
    if (configureWake) {
        AlertDialog(
            onDismissRequest = { configureWake = false },
            title = { Text("网络唤醒") },
            text = {
                OutlinedTextField(value = wakeAddress, onValueChange = { wakeAddress = it; wakeError = false },
                    label = { Text("设备 MAC 地址") }, singleLine = true, isError = wakeError,
                    supportingText = { Text(if (wakeError) "请输入有效的 MAC 地址。" else "清空 MAC 地址可移除唤醒配置。") })
            },
            confirmButton = {
                TextButton(onClick = {
                    if (model.configureWake(device.id, wakeAddress)) {
                        hasWakeAddress = wakeAddress.isNotBlank()
                        configureWake = false
                    } else wakeError = true
                }) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { configureWake = false }) { Text("取消") } }
        )
    }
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
            Column(horizontalAlignment = Alignment.End) {
                if (device.status == "online") {
                    PrimaryButton(text = if (model.busy) "连接中" else "连接", enabled = !model.busy, compact = true) {
                        model.connectTo(device)
                    }
                } else if (hasWakeAddress) {
                    PrimaryButton(text = "唤醒", compact = true) { model.wakeDevice(device.id) }
                }
                TextButton(onClick = {
                    wakeAddress = model.wakeAddress(device.id)
                    wakeError = false
                    configureWake = true
                }) { Text("唤醒设置", fontSize = 11.sp) }
            }
        }
    }
}

@Composable
private fun ActiveStream(model: ReflexViewModel, activity: MainActivity) {
    var showControls by remember { mutableStateOf(false) }
    var showStats by rememberSaveable(model.activeDevice?.id) { mutableStateOf(false) }
    var showTools by rememberSaveable(model.activeDevice?.id) { mutableStateOf(false) }
    if (showTools) SessionToolsDialog(model) { showTools = false }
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
                        onClick = { showTools = true },
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 9.dp)
                    ) { Text("工具", fontSize = 12.sp) }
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
private fun SessionToolsDialog(model: ReflexViewModel, dismiss: () -> Unit) {
    val tools = model.tools
    LaunchedEffect(tools) { tools.requestOptions() }
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    val chooseFile = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let(tools::sendFile) }
    val saveFile = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream"), tools::saveFile)
    val presets = listOf(
        "跟随主机" to StreamQuality(),
        "低延迟" to StreamQuality(720, 60, 6),
        "均衡" to StreamQuality(1080, 30, 10),
        "省流量" to StreamQuality(480, 24, 3)
    )
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("串流工具") },
        confirmButton = { TextButton(onClick = dismiss) { Text("完成") } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("画质预设", fontWeight = FontWeight.Bold)
                presets.chunked(2).forEach { row ->
                    Row {
                        row.forEach { (name, quality) ->
                            TextButton(onClick = { model.selectQuality(quality) }) {
                                Text(if (model.quality == quality) "✓ $name" else name)
                            }
                        }
                    }
                }
                if (model.qualityStatus.isNotBlank()) Text(model.qualityStatus)
                if (tools.status.isNotBlank()) Text(tools.status)
                if (tools.clipboardEnabled) {
                    Text("文本剪贴板", fontWeight = FontWeight.Bold)
                    OutlinedTextField(value = tools.clipboardText, onValueChange = { tools.clipboardText = it.take(16_000) },
                        modifier = Modifier.fillMaxWidth(), maxLines = 3, label = { Text("剪贴板文本") })
                    Row {
                        TextButton(onClick = tools::requestClipboard) { Text("读取主机") }
                        TextButton(onClick = tools::sendClipboard) { Text("发给主机") }
                    }
                    TextButton(onClick = { clipboard.setPrimaryClip(ClipData.newPlainText("Reflex", tools.clipboardText)) },
                        enabled = tools.clipboardText.isNotEmpty()) { Text("复制到本机") }
                }
                if (tools.sources.isNotEmpty()) {
                    Text("采集来源", fontWeight = FontWeight.Bold)
                    for (source in tools.sources) {
                        TextButton(onClick = { tools.setSource(source.id) }, enabled = source.id != tools.selectedSource) {
                            Text(source.name)
                        }
                    }
                }
                if (tools.filesEnabled) {
                    Text("文件传输 · 16 MiB", fontWeight = FontWeight.Bold)
                    TextButton(onClick = { chooseFile.launch(arrayOf("*/*")) }, enabled = !tools.sending) { Text("选择文件") }
                    tools.receivedName?.let { name ->
                        TextButton(onClick = { saveFile.launch(name) }) { Text("保存 $name") }
                        TextButton(onClick = { tools.saveFile(null) }) { Text("拒绝文件") }
                    }
                }
                if (!tools.clipboardEnabled && !tools.filesEnabled) Text("剪贴板和文件需在推流主机上启用。")
            }
        }
    )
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
    val jitter = stats?.jitterMs?.roundToInt()?.toString() ?: "—"
    val lost = stats?.packetLossPercent?.let { "%.1f".format(it) } ?: "—"
    val decode = stats?.decodeMs?.let { "%.1f".format(it) } ?: "—"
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
        Text("$route ${stats?.protocol?.uppercase().orEmpty()}  ·  $rtt ms RTT", color = ReflexText, fontSize = 11.sp)
        Text("丢包 $lost%  ·  抖动 $jitter ms  ·  解码 $decode ms", color = ReflexText, fontSize = 11.sp)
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
