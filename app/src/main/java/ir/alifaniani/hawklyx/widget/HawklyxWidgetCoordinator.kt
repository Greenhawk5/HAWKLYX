package ir.alifaniani.hawklyx.widget

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.util.Log
import ir.alifaniani.hawklyx.R
import ir.alifaniani.hawklyx.data.local.HawklyxPreferences
import ir.alifaniani.hawklyx.data.model.DataFreshnessStatus
import ir.alifaniani.hawklyx.data.repository.HawklyxRepository
import ir.alifaniani.hawklyx.util.HawklyxLocaleManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Unified coordinator for all HAWKLYX home-screen widgets.
 *
 * Guarantees:
 * - Synchronizes display updates across both Market Snapshot and Market Intelligence widgets
 *   from the single persisted cache written by automatic background sync.
 * - Widget manual refresh retrieves ONLY the backend's cached observation via HawklyxRepository
 *   (never calls upstream providers directly, never passes force flags, never touches WorkManager).
 * - Provides bounded, RemoteViews-compatible clockwise icon rotation via partiallyUpdateAppWidget,
 *   a brief emerald checkmark on success, and immediate idle restoration on failure.
 * - Deduplicates rapid taps with an in-flight mutex and a local-only widget cooldown.
 */
object HawklyxWidgetCoordinator {

    private const val TAG = "HawklyxWidgetCoord"
    const val WIDGET_REFRESH_COOLDOWN_MS = 15_000L
    internal const val ANIMATION_FRAME_INTERVAL_MS = 90L
    internal const val MAX_ANIMATION_DURATION_MS = 7_500L
    internal const val SUCCESS_CHECKMARK_DURATION_MS = 1_200L
    private const val BROADCAST_FINISH_SAFETY_MS = 8_000L

    /**
     * 8-frame clockwise rotation (45° increments, full 360° in ~720ms) rendered as static
     * vector drawables for reliable RemoteViews compatibility across API 26–36 launchers.
     */
    internal val REFRESH_SPIN_FRAMES: IntArray = intArrayOf(
        R.drawable.ic_refresh_spin_000,
        R.drawable.ic_refresh_spin_045,
        R.drawable.ic_refresh_spin_090,
        R.drawable.ic_refresh_spin_135,
        R.drawable.ic_refresh_spin_180,
        R.drawable.ic_refresh_spin_225,
        R.drawable.ic_refresh_spin_270,
        R.drawable.ic_refresh_spin_315
    )

    internal enum class RefreshOutcome {
        SUCCESS_CHECK,
        FAILURE_IDLE,
        NEUTRAL_IDLE
    }

    private val refreshMutex = Mutex()
    private val animationGeneration = AtomicInteger(0)
    @Volatile
    private var isManualRefreshInFlight: Boolean = false
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /**
     * Pure helper for local-only widget tap cooldown.
     * Guards against negative elapsed values if the device clock moves backwards.
     */
    internal fun calculateCooldownRemainingSeconds(
        nowMs: Long,
        lastManualRefreshMs: Long,
        cooldownMs: Long = WIDGET_REFRESH_COOLDOWN_MS
    ): Int {
        if (lastManualRefreshMs <= 0L) return 0
        val elapsed = nowMs - lastManualRefreshMs
        if (elapsed < 0L || elapsed >= cooldownMs) return 0
        val remainingMs = cooldownMs - elapsed
        return ((remainingMs + 999L) / 1000L).toInt().coerceAtLeast(1)
    }

    /**
     * Pure helper mapping a cache-sync result to widget completion feedback.
     */
    internal fun resolveRefreshOutcome(
        status: DataFreshnessStatus,
        hasObservation: Boolean,
        lastSyncSuccess: Boolean
    ): RefreshOutcome {
        return when {
            status == DataFreshnessStatus.PROVIDER_UNAVAILABLE -> RefreshOutcome.FAILURE_IDLE
            status == DataFreshnessStatus.NO_DATA && !lastSyncSuccess -> RefreshOutcome.FAILURE_IDLE
            lastSyncSuccess && hasObservation -> RefreshOutcome.SUCCESS_CHECK
            else -> RefreshOutcome.NEUTRAL_IDLE
        }
    }

    /**
     * Determines whether any Market Intelligence widgets are currently active on the home screen.
     */
    fun hasIntelligenceWidgets(context: Context): Boolean {
        return try {
            val appWidgetManager = AppWidgetManager.getInstance(context)
            val component = ComponentName(context, HawklyxIntelligenceWidgetProvider::class.java)
            appWidgetManager.getAppWidgetIds(component).isNotEmpty()
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Notifies all active HAWKLYX widgets to re-bind from local storage.
     * Avoids flickering back to the idle icon when repository notifications fire mid-flight.
     */
    fun notifyAllWidgets(
        context: Context,
        statusMessageOverride: String? = null,
        refreshIconRes: Int = R.drawable.ic_refresh
    ) {
        if (isManualRefreshInFlight && statusMessageOverride == null && refreshIconRes == R.drawable.ic_refresh) {
            return
        }
        HawklyxWidgetProvider.notifyDataChanged(context, statusMessageOverride, refreshIconRes)
        HawklyxIntelligenceWidgetProvider.notifyDataChanged(context, statusMessageOverride, refreshIconRes)
    }

    /**
     * Updates the transient syncing indicator across all active HAWKLYX widgets while keeping
     * the last valid price visible.
     */
    fun updateRefreshingState(
        context: Context,
        isRefreshing: Boolean,
        refreshIconRes: Int = if (isRefreshing) REFRESH_SPIN_FRAMES[0] else R.drawable.ic_refresh
    ) {
        HawklyxWidgetProvider.updateRefreshingState(context, isRefreshing, refreshIconRes)
        HawklyxIntelligenceWidgetProvider.updateRefreshingState(context, isRefreshing, refreshIconRes)
    }

    private fun updateRefreshIcon(context: Context, iconRes: Int, enabled: Boolean? = null) {
        HawklyxWidgetProvider.updateRefreshIcon(context, iconRes, enabled)
        HawklyxIntelligenceWidgetProvider.updateRefreshIcon(context, iconRes, enabled)
    }

    /**
     * Handles ACTION_REFRESH from either widget provider.
     * Strictly fetches cached backend data via HawklyxRepository without touching upstream APIs
     * or altering the automatic 5-minute WorkManager sync chain.
     */
    fun handleRefreshAction(context: Context, pendingResult: BroadcastReceiver.PendingResult? = null) {
        val appContext = context.applicationContext
        val prefs = HawklyxPreferences(appContext)
        val now = System.currentTimeMillis()
        val remainingSec = calculateCooldownRemainingSeconds(
            nowMs = now,
            lastManualRefreshMs = prefs.getLastWidgetManualRefreshTimeMs()
        )

        if (remainingSec > 0) {
            Log.d(TAG, "Widget manual cache refresh throttled locally (${remainingSec}s remaining)")
            animationGeneration.incrementAndGet()
            val cooldownMsg = HawklyxLocaleManager.getString(
                appContext,
                R.string.msg_wait_to_refresh,
                remainingSec.toString()
            )
            HawklyxWidgetProvider.showCooldown(appContext, cooldownMsg)
            HawklyxIntelligenceWidgetProvider.showCooldown(appContext, cooldownMsg)
            pendingResult?.finish()
            return
        }

        if (!refreshMutex.tryLock()) {
            Log.d(TAG, "Ignored duplicate widget manual cache refresh while in flight")
            pendingResult?.finish()
            return
        }

        val myToken = animationGeneration.incrementAndGet()
        isManualRefreshInFlight = true
        prefs.saveLastWidgetManualRefreshTimeMs(now)
        updateRefreshingState(appContext, isRefreshing = true, refreshIconRes = REFRESH_SPIN_FRAMES[0])

        val finished = AtomicBoolean(false)
        fun finishPendingResult() {
            if (finished.compareAndSet(false, true)) {
                pendingResult?.finish()
            }
        }

        val guardJob = scope.launch {
            delay(BROADCAST_FINISH_SAFETY_MS)
            finishPendingResult()
        }

        scope.launch {
            val startedMs = System.currentTimeMillis()
            val spinJob = scope.launch {
                var frameIndex = 1
                while (isActive &&
                    animationGeneration.get() == myToken &&
                    (System.currentTimeMillis() - startedMs) < MAX_ANIMATION_DURATION_MS
                ) {
                    delay(ANIMATION_FRAME_INTERVAL_MS)
                    if (!isActive || animationGeneration.get() != myToken) break
                    updateRefreshIcon(appContext, REFRESH_SPIN_FRAMES[frameIndex % REFRESH_SPIN_FRAMES.size])
                    frameIndex++
                }
            }

            var statusMessageOverride: String? = null
            var outcome = RefreshOutcome.FAILURE_IDLE
            try {
                Log.d(TAG, "Starting widget-triggered cache-only sync")
                val repository = HawklyxRepository.getInstance(appContext)
                val state = repository.refreshPrice(minSpacingMs = WIDGET_REFRESH_COOLDOWN_MS)
                Log.d(
                    TAG,
                    "Widget cache-only sync completed status=${state.status} price=${state.observation?.price} asOf=${state.observation?.asOf} success=${state.lastSyncSuccess}"
                )
                outcome = resolveRefreshOutcome(
                    status = state.status,
                    hasObservation = state.observation != null,
                    lastSyncSuccess = state.lastSyncSuccess
                )
                statusMessageOverride = when {
                    state.status == DataFreshnessStatus.PROVIDER_UNAVAILABLE ->
                        HawklyxLocaleManager.getString(appContext, R.string.msg_offline_preserving)
                    state.status == DataFreshnessStatus.NO_DATA && !state.lastSyncSuccess ->
                        HawklyxLocaleManager.getString(appContext, R.string.msg_network_failed_no_cache)
                    else -> null
                }
            } catch (e: Exception) {
                Log.w(TAG, "Widget cache-only sync failed: ${e.javaClass.simpleName}")
                outcome = RefreshOutcome.FAILURE_IDLE
                statusMessageOverride = HawklyxLocaleManager.getString(appContext, R.string.msg_offline_preserving)
            } finally {
                spinJob.cancelAndJoin()
                isManualRefreshInFlight = false
                if (outcome == RefreshOutcome.SUCCESS_CHECK) {
                    notifyAllWidgets(appContext, refreshIconRes = R.drawable.ic_check)
                    refreshMutex.unlock()
                    val elapsedMs = System.currentTimeMillis() - startedMs
                    val remainingBudgetMs = (BROADCAST_FINISH_SAFETY_MS - 300L - elapsedMs).coerceAtLeast(0L)
                    val checkmarkDelayMs = minOf(SUCCESS_CHECKMARK_DURATION_MS, remainingBudgetMs)
                    if (checkmarkDelayMs > 0L) {
                        delay(checkmarkDelayMs)
                    }
                    if (animationGeneration.get() == myToken) {
                        updateRefreshIcon(appContext, R.drawable.ic_refresh, enabled = true)
                    }
                } else {
                    notifyAllWidgets(
                        appContext,
                        statusMessageOverride = statusMessageOverride,
                        refreshIconRes = R.drawable.ic_refresh
                    )
                    refreshMutex.unlock()
                }
                guardJob.cancel()
                finishPendingResult()
            }
        }
    }
}
