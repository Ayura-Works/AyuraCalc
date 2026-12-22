package com.darkempire78.opencalculator.stealth

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

class StealthPollWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    companion object {
        const val WORK_NAME = "ayuracalc_stealth_poll"
        const val PREFS_NAME = "ayuracalc_vault_prefs"
        const val KEY_JWT = "vault_jwt"
        const val KEY_IN_VAULT = "is_in_03404_mode"
        const val BACKEND_BASE_URL = "https://ayuracalc-vault-backend.ayura.workers.dev"

        fun schedule(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val request = PeriodicWorkRequestBuilder<StealthPollWorker>(
                15,
                TimeUnit.MINUTES
            )
                .setConstraints(constraints)
                .build()

            WorkManager.getInstance(context.applicationContext)
                .enqueueUniquePeriodicWork(
                    WORK_NAME,
                    ExistingPeriodicWorkPolicy.KEEP,
                    request
                )
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context.applicationContext)
                .cancelUniqueWork(WORK_NAME)
        }
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val isInVault = prefs.getBoolean(KEY_IN_VAULT, false)
        val jwt = prefs.getString(KEY_JWT, null)

        if (isInVault || jwt.isNullOrBlank()) {
            return@withContext Result.success()
        }

        var connection: HttpURLConnection? = null
        try {
            val endpoint = URL("${BACKEND_BASE_URL.trimEnd('/')}/api/messages/unread-check")
            connection = (endpoint.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 10_000
                useCaches = false
                setRequestProperty("Authorization", "Bearer $jwt")
                setRequestProperty("Accept", "application/json")
            }

            if (connection.responseCode == HttpURLConnection.HTTP_OK) {
                val responseBody = connection.inputStream.bufferedReader().use { it.readText() }
                val json = JSONObject(responseBody)
                if (json.optBoolean("hasUnread", false)) {
                    StealthNotificationManager.showDisguisedNotification(applicationContext)
                }
            }
        } catch (_: Exception) {
            // Never fail or crash background stealth polling.
        } finally {
            connection?.disconnect()
        }

        Result.success()
    }
}
