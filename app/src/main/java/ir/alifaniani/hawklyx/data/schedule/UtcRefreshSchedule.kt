package ir.alifaniani.hawklyx.data.schedule

import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.util.Locale

/**
 * Deterministic schedule calculations aligned to UTC 5-minute boundaries:
 * 00:00, 00:05, 00:10, ..., 00:55 UTC.
 *
 * Provides target epoch timestamps and countdown formatting independent of
 * local device time zones and daylight-saving shifts.
 */
object UtcRefreshSchedule {

    const val CADENCE_INTERVAL_MINUTES = 5

    /**
     * Calculates the exact epoch millisecond timestamp of the next UTC 5-minute boundary.
     * If the current time is exactly on a boundary, the next boundary 5 minutes ahead is returned.
     */
    fun calculateNextCadenceEpochMs(nowMs: Long): Long {
        val instant = Instant.ofEpochMilli(nowMs)
        val utcZoned = instant.atZone(ZoneOffset.UTC)
        val minute = utcZoned.minute
        val nextMinute = ((minute / CADENCE_INTERVAL_MINUTES) + 1) * CADENCE_INTERVAL_MINUTES

        return if (nextMinute >= 60) {
            val nextHour = utcZoned.plusHours(1)
            nextHour.withMinute(nextMinute - 60)
                .withSecond(0)
                .withNano(0)
                .toInstant()
                .toEpochMilli()
        } else {
            utcZoned.withMinute(nextMinute)
                .withSecond(0)
                .withNano(0)
                .toInstant()
                .toEpochMilli()
        }
    }

    /**
     * Returns the remaining whole seconds until the next UTC 5-minute cadence.
     */
    fun getRemainingSeconds(nowMs: Long): Int {
        val nextBoundaryMs = calculateNextCadenceEpochMs(nowMs)
        val diffSec = (nextBoundaryMs - nowMs) / 1000
        return diffSec.coerceAtLeast(0L).toInt()
    }

    /**
     * Formats seconds into a standardized mm:ss display (e.g. 04:59).
     */
    fun formatRemaining(totalSeconds: Int): String {
        val s = totalSeconds.coerceAtLeast(0)
        val m = s / 60
        val remainingSec = s % 60
        return String.format(Locale.US, "%02d:%02d", m, remainingSec)
    }
}
