package com.reflex.streaming

import org.webrtc.RTCStats
import org.webrtc.RTCStatsReport

internal data class StreamStats(
    val width: Int?,
    val height: Int?,
    val framesPerSecond: Double?,
    val videoMbps: Double?,
    val roundTripMs: Double?,
    val route: StreamRoute?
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

        return StreamStats(
            width = video?.number("frameWidth")?.toInt()?.takeIf { it > 0 },
            height = video?.number("frameHeight")?.toInt()?.takeIf { it > 0 },
            framesPerSecond = video?.number("framesPerSecond") ?: rate("framesDecoded", 1_000_000.0),
            videoMbps = rate("bytesReceived", 8.0),
            roundTripMs = pair?.number("currentRoundTripTime")?.times(1000),
            route = route
        )
    }

    private fun RTCStats.number(key: String): Double? =
        (members[key] as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0 }
}
