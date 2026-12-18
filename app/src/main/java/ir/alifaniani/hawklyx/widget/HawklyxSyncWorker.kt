package ir.alifaniani.hawklyx.widget

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ir.alifaniani.hawklyx.data.local.HawklyxPreferences
import ir.alifaniani.hawklyx.data.repository.HawklyxRepository
import kotlinx.coroutines.CancellationException
import java.util.concurrent.TimeUnit

/**
 * Background WorkManager synchronization chain for the shared backend Brent Crude cache.
 *
 * Uses a single self-rescheduling OneTimeWorkRequest with a 5-minute delay because
 * PeriodicWorkRequest enforces a hard 15-minute OS minimum interval.
 *
 * Android OS background limitation:
 * Doze mode, App Standby Buckets, and OEM battery optimization may still defer execution
 * beyond the requested 5-minute delay when the screen is off.
 */
class HawklyxSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result {
        val startedMs = System.currentTimeMillis()
        try {
            val repository = HawklyxRepository.getInstance(applicationContext)
            val state = repository.refreshPrice()
            val durationMs = System.currentTimeMillis() - startedMs
            Log.d(
                TAG,
                "Sync completed in ${durationMs}ms status=${state.status} price=${state.observation?.price} asOf=${state.observation?.asOf} success=${state.lastSyncSuccess}"
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "Sync attempt encountered ${e.javaClass.simpleName}; preserving last stored price")
        } finally {
            if (!isStopped) {
                enqueueNext(applicationContext)
            }
        }
        return Result.success()
    }

    companion object {
        private const val TAG = "HawklyxSyncWorker"
        const val UNIQUE_WORK_NAME = "hawklyx_auto_price_sync"
        const val SYNC_INTERVAL_MINUTES = 5L

        /**
         * Ensures the single 5-minute background sync chain is scheduled without creating duplicates.
         * Triggers immediately when no cached observation has been fetched yet.
         */
        fun scheduleSync(context: Context) {
            val prefs = HawklyxPreferences(context)
            val initialDelayMinutes = if (prefs.getLastFetchTimeMs() == 0L) 0L else SYNC_INTERVAL_MINUTES
            val request = buildRequest(initialDelayMinutes)
            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_WORK_NAME,
                ExistingWorkPolicy.KEEP,
                request
            )
            Log.d(TAG, "Ensured sync chain scheduled (initialDelay=${initialDelayMinutes}m)")
        }

        private fun enqueueNext(context: Context) {
            val request = buildRequest(SYNC_INTERVAL_MINUTES)
            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_WORK_NAME,
                ExistingWorkPolicy.APPEND_OR_REPLACE,
                request
            )
        }

        private fun buildRequest(delayMinutes: Long) =
            OneTimeWorkRequestBuilder<HawklyxSyncWorker>()
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setInitialDelay(delayMinutes, TimeUnit.MINUTES)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build()
    }
}
