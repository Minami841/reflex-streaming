package com.reflex.streaming

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.security.NetworkSecurityPolicy
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

data class LocalServer(val name: String, val url: String)

@Suppress("DEPRECATION")
internal suspend fun discoverLocalServers(context: Context): List<LocalServer> {
    val manager = context.getSystemService(NsdManager::class.java)
    val found = ConcurrentHashMap<String, NsdServiceInfo>()
    val listener = object : NsdManager.DiscoveryListener {
        override fun onDiscoveryStarted(serviceType: String) = Unit
        override fun onDiscoveryStopped(serviceType: String) = Unit
        override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
        override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
        override fun onServiceFound(service: NsdServiceInfo) { found[service.serviceName] = service }
        override fun onServiceLost(service: NsdServiceInfo) { found.remove(service.serviceName) }
    }
    manager.discoverServices("_reflex._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
    try { delay(2200) } finally { runCatching { manager.stopServiceDiscovery(listener) } }
    val servers = mutableListOf<LocalServer>()
    for (service in found.values.take(8)) {
        val resolved = withTimeoutOrNull(1200) {
            suspendCancellableCoroutine<NsdServiceInfo?> { continuation ->
                val resolution = object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
                        if (continuation.isActive) continuation.resume(null)
                    }
                    override fun onServiceResolved(info: NsdServiceInfo) {
                        if (continuation.isActive) continuation.resume(info)
                    }
                }
                manager.resolveService(service, resolution)
            }
        } ?: continue
        val secure = resolved.attributes["secure"]?.toString(Charsets.UTF_8) == "true"
        val domain = resolved.attributes["domain"]?.toString(Charsets.UTF_8)
        val host = if (secure) domain?.takeIf { it.matches(Regex("[A-Za-z0-9.-]+")) && '.' in it }
            else resolved.host?.takeUnless { it.isLinkLocalAddress }?.hostAddress
        if (host == null || resolved.port !in 1..65535) continue
        if (!secure && !NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(host)) continue
        val address = if (':' in host) "[$host]" else host
        servers.add(LocalServer(resolved.serviceName, "${if (secure) "https" else "http"}://$address:${resolved.port}"))
    }
    return servers.distinctBy(LocalServer::url)
}

internal fun normalizeMacAddress(address: String): String? =
    address.replace(":", "").replace("-", "").uppercase().takeIf { it.matches(Regex("[0-9A-F]{12}")) }

internal suspend fun sendWakePacket(mac: String) = withContext(Dispatchers.IO) {
    val address = mac.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    val packet = ByteArray(102) { index -> if (index < 6) 0xff.toByte() else address[(index - 6) % 6] }
    DatagramSocket().use { socket ->
        socket.broadcast = true
        socket.send(DatagramPacket(packet, packet.size, InetAddress.getByAddress(byteArrayOf(-1, -1, -1, -1)), 9))
    }
}
