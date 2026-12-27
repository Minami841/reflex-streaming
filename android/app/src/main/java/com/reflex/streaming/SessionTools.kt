package com.reflex.streaming

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.webrtc.DataChannel
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

data class StreamQuality(val height: Int = 0, val fps: Int = 0, val mbps: Int = 0) {
    override fun toString() = "$height,$fps,$mbps"

    companion object {
        fun parse(value: String?): StreamQuality {
            val parts = value?.split(',')?.mapNotNull(String::toIntOrNull).orEmpty()
            return if (parts.size == 3) StreamQuality(parts[0], parts[1], parts[2]) else StreamQuality()
        }
    }
}

data class CaptureSource(val id: String, val name: String)

class SessionTools(private val context: Context, private val scope: CoroutineScope) {
    private companion object {
        const val FILE_LIMIT = 16 * 1024 * 1024
        const val CHUNK_SIZE = 16 * 1024
    }

    private data class Incoming(val name: String, val size: Int, val bytes: ByteArrayOutputStream = ByteArrayOutputStream())
    private var incoming: Incoming? = null
    private var received: Incoming? = null
    private var channel: DataChannel? = null
    private var transfer: Job? = null
    private var ackTimeout: Job? = null
    var clipboardEnabled by mutableStateOf(false)
        private set
    var filesEnabled by mutableStateOf(false)
        private set
    var sending by mutableStateOf(false)
        private set
    var status by mutableStateOf("")
        private set
    var clipboardText by mutableStateOf("")
    var sources by mutableStateOf(emptyList<CaptureSource>())
        private set
    var selectedSource by mutableStateOf("")
        private set
    var receivedName by mutableStateOf<String?>(null)
        private set

    fun bind(connection: DataChannel) {
        channel = connection
        connection.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) = Unit
            override fun onStateChange() {
                scope.launch {
                    if (channel !== connection) return@launch
                    when (connection.state()) {
                        DataChannel.State.OPEN -> requestOptions()
                        DataChannel.State.CLOSED -> close()
                        else -> Unit
                    }
                }
            }

            override fun onMessage(buffer: DataChannel.Buffer) {
                val size = buffer.data.remaining()
                if (size > if (buffer.binary) CHUNK_SIZE else 100_000) {
                    scope.launch { if (channel === connection) close() }
                    return
                }
                val bytes = ByteArray(size).also { buffer.data.get(it) }
                val binary = buffer.binary
                scope.launch {
                    if (channel !== connection) return@launch
                    if (binary) appendChunk(bytes)
                    else runCatching { JSONObject(bytes.toString(Charsets.UTF_8)) }.getOrNull()?.let(::handleMessage)
                }
            }
        })
    }

    private fun appendChunk(bytes: ByteArray) {
        val current = incoming
        if (!filesEnabled || current == null || bytes.isEmpty() || current.bytes.size() + bytes.size > current.size) {
            close()
            return
        }
        current.bytes.write(bytes)
    }

    private fun handleMessage(message: JSONObject) {
        when (message.optString("type")) {
            "tools:ready" -> {
                clipboardEnabled = message.optBoolean("clipboard")
                filesEnabled = message.optBoolean("files")
                if (!clipboardEnabled) clipboardText = ""
            }
            "tools:status" -> status = message.optString("text")
            "clipboard:text" -> if (clipboardEnabled) {
                clipboardText = message.optString("text").take(16_000)
                status = "已读取主机剪贴板。"
            }
            "capture:list" -> {
                val list = message.optJSONArray("sources")
                sources = List(minOf(list?.length() ?: 0, 64)) { index -> list?.optJSONObject(index) }
                    .filterNotNull().map { CaptureSource(it.optString("id"), it.optString("name")) }
                selectedSource = message.optString("selected")
                if (message.has("controllable") && !message.optBoolean("controllable")) status = "当前采集来源仅观看。"
            }
            "file:start" -> {
                val name = message.optString("name")
                val size = message.optInt("size", -1)
                if (!filesEnabled || incoming != null || name.isEmpty() || name.length > 200 || size !in 0..FILE_LIMIT) {
                    close()
                    return
                }
                val safeName = name.map { if (it in "\\/:*?\"<>|" || it.isISOControl()) '_' else it }
                    .joinToString("").trimEnd('.', ' ').ifEmpty { "reflex-file" }
                incoming = Incoming(safeName, size)
            }
            "file:end" -> {
                val file = incoming
                incoming = null
                if (!filesEnabled || file == null || file.size != file.bytes.size() || received != null) {
                    sendResult(false)
                    return
                }
                received = file
                receivedName = file.name
                status = "收到文件，请选择保存位置。"
            }
            "file:result" -> {
                if (ackTimeout == null) return
                ackTimeout?.cancel()
                ackTimeout = null
                sending = false
                status = if (message.optBoolean("accepted")) "对端已接收文件。" else "对端未保存文件。"
            }
        }
    }

    fun requestOptions() {
        send(JSONObject().put("type", "tools:get"))
    }

    fun requestClipboard() { if (clipboardEnabled) send(JSONObject().put("type", "clipboard:get")) }

    fun sendClipboard() {
        if (clipboardEnabled) send(JSONObject().put("type", "clipboard:set").put("text", clipboardText.take(16_000)))
    }

    fun setSource(id: String) {
        if (sources.any { it.id == id }) send(JSONObject().put("type", "capture:set").put("sourceId", id))
    }

    fun sendFile(uri: Uri) {
        val connection = channel ?: return
        if (!filesEnabled || sending) return
        sending = true
        transfer = scope.launch {
            var started = false
            try {
                val (name, bytes) = withContext(Dispatchers.IO) {
                    val resolver = context.contentResolver
                    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                        ?.use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null } ?: "reflex-file"
                    val bytes = resolver.openInputStream(uri)?.use { input ->
                        val output = ByteArrayOutputStream()
                        val chunk = ByteArray(CHUNK_SIZE)
                        while (true) {
                            val count = input.read(chunk)
                            if (count < 0) break
                            check(output.size() + count <= FILE_LIMIT)
                            output.write(chunk, 0, count)
                        }
                        output.toByteArray()
                    } ?: error("File unavailable")
                    name to bytes
                }
                if (channel !== connection || !filesEnabled) return@launch
                check(name.isNotEmpty() && name.length <= 200)
                started = send(JSONObject().put("type", "file:start").put("name", name).put("size", bytes.size))
                check(started)
                for (offset in bytes.indices step CHUNK_SIZE) {
                    while (connection.bufferedAmount() > 256 * 1024 && channel === connection) delay(20)
                    check(channel === connection && filesEnabled)
                    val size = minOf(CHUNK_SIZE, bytes.size - offset)
                    check(connection.send(DataChannel.Buffer(ByteBuffer.wrap(bytes.copyOfRange(offset, offset + size)), true)))
                }
                check(send(JSONObject().put("type", "file:end")))
                status = "文件已发送，等待对端确认。"
                ackTimeout = scope.launch {
                    delay(120_000)
                    close()
                    status = "未收到文件接收确认。"
                }
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
                if (channel === connection) {
                    if (started) close()
                    status = if (started) "文件传输中断。" else "无法读取文件，文件大小上限为 16 MiB。"
                }
            } finally {
                if (ackTimeout == null) sending = false
                transfer = null
            }
        }
    }

    fun saveFile(uri: Uri?) {
        val file = received ?: return
        val connection = channel ?: return
        receivedName = null
        scope.launch {
            val success = uri != null && filesEnabled && runCatching {
                withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri, "w")?.use(file.bytes::writeTo)
                        ?: error("File unavailable")
                }
            }.isSuccess
            if (channel === connection) {
                received = null
                status = if (success) "文件已保存。" else "文件未保存。"
                sendResult(success)
            }
        }
    }

    private fun sendResult(accepted: Boolean) {
        send(JSONObject().put("type", "file:result").put("accepted", accepted))
    }

    private fun send(message: JSONObject): Boolean {
        val connection = channel ?: return false
        if (connection.state() != DataChannel.State.OPEN) return false
        return connection.send(DataChannel.Buffer(ByteBuffer.wrap(message.toString().toByteArray()), false))
    }

    fun close() {
        val previous = channel
        channel = null
        previous?.unregisterObserver()
        previous?.close()
        previous?.dispose()
        transfer?.cancel()
        ackTimeout?.cancel()
        transfer = null
        ackTimeout = null
        incoming = null
        received = null
        clipboardEnabled = false
        filesEnabled = false
        sending = false
        clipboardText = ""
        receivedName = null
        sources = emptyList()
        selectedSource = ""
        status = ""
    }
}
