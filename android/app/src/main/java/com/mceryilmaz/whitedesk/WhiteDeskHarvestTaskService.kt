package com.mceryilmaz.whitedesk

import android.content.Context
import android.content.Intent
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Data harvest and late tickets (response time) while the app is closed: runs the JS task `WhiteDeskHarvest` (index.js) without a screen.
 * When Android does not allow the start, the stored authority flag makes the app do the work at its next start.
 */
class WhiteDeskHarvestTaskService : HeadlessJsTaskService() {

    override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
        HeadlessJsTaskConfig(TASK_NAME, Arguments.createMap(), TIMEOUT_MS, true)

    companion object {
        private const val TAG = "WhiteDeskHarvest"
        private const val TASK_NAME = "WhiteDeskHarvest"
        private const val TIMEOUT_MS = 10 * 60 * 1000L

        fun start(context: Context) {
            try {
                if (context.startService(Intent(context, WhiteDeskHarvestTaskService::class.java)) != null) {
                    acquireWakeLockNow(context)
                }
            } catch (e: IllegalStateException) {
                Log.i(TAG, "Background start not allowed now; continues at the next app start")
            }
        }
    }
}
