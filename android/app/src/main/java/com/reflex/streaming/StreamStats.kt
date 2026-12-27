package com.reflex.streaming

import org.webrtc.RTCStats
import org.webrtc.RTCStatsReport

internal data class StreamStats(
    val width: Int?,
    val height: Int?,
    val framesPerSecond: Double?,
    val videoMbps: Double?,
    val roundTripMs: Double?,
    val route: StreamRoute?,
    val protocol: String?,
    val jitterMs: Double?,
    val packetLossPercent: Double?,
    val decodeMs: Double?
)

internal enum class StreamRoute { DIRECT, RELAY }

internal class StreamStatsSampler {
    private var previousVideo: RTCStats? = null

    fun sample(report: RTCStatsReport): StreamStats {
        val stats = report.statsMap
        val video = stats.values.firstOrNull {
            it.type == "inbound-rtp" && (it.members["kind"] ?: it.members["mediaType"]) == "video"
        }
        val previous = previousVideo?.takeIf { it.id == video?.id }
        previousVideo = video

        fun rate(counter: String, unitsPerMicrosecond: Double): Double? {
            if (video == null || previous == null) return null
            val elapsedMicros = video.timestampUs - previous.timestampUs
            val before = previous.number(counter) ?: return null
            val after = video.number(counter) ?: return null
            if (elapsedMicros <= 0 || after < before) return null
            return (after - before) * unitsPerMicrosecond / elapsedMicros
        }

        val transport = (video?.members?.get("transportId") as? String)?.let(stats::get)
            ?: stats.values.firstOrNull { it.type == "transport" && it.members["selectedCandidatePairId"] != null }
        val pair = (transport?.members?.get("selectedCandidatePairId") as? String)?.let(stats::get)
        val local = (pair?.members?.get("localCandidateId") as? String)?.let(stats::get)
        val remote = (pair?.members?.get("remoteCandidateId") as? String)?.let(stats::get)
        val localType = local?.members?.get("candidateType") as? String
        val remoteType = remote?.members?.get("candidateType") as? String
        val route = when {
            localType == "relay" || remoteType == "relay" -> StreamRoute.RELAY
            localType != null && remoteType != null -> StreamRoute.DIRECT
            else -> null
        }
        val lost = rate("packetsLost", 1.0)
        val received = rate("packetsReceived", 1.0)
        val frames = rate("framesDecoded", 1.0)

        return StreamStats(
            width = video?.number("frameWidth")?.toInt()?.takeIf { it > 0 },
            height = video?.number("frameHeight")?.toInt()?.takeIf { it > 0 },
            framesPerSecond = video?.number("framesPerSecond") ?: rate("framesDecoded", 1_000_000.0),
            videoMbps = rate("bytesReceived", 8.0),
            roundTripMs = pair?.number("currentRoundTripTime")?.times(1000),
            route = route,
            protocol = local?.members?.get("protocol") as? String,
            jitterMs = video?.number("jitter")?.times(1000),
            packetLossPercent = if (lost != null && received != null && lost + received > 0) 100 * lost / (lost + received) else null,
            decodeMs = if (frames != null && frames > 0) rate("totalDecodeTime", 1000.0)?.div(frames) else null
        )
    }

    private fun RTCStats.number(key: String): Double? =
        (members[key] as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0 }
}
