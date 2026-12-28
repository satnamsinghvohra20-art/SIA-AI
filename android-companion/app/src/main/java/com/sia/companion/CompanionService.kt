package com.sia.companion

import android.app.*
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Runs as a foreground service so Android doesn't kill the WebSocket
 * connection when the app isn't on screen — this is what makes "always
 * listening / always controllable" actually true rather than only
 * working while the app is open.
 */
class CompanionService : Service() {

    private var connection: CompanionConnection? = null
    @Volatile
    private var destroyed = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val prefs = getSharedPreferences("sia_companion", MODE_PRIVATE)
        val serverUrl = prefs.getString("server_url", null)
        val token = prefs.getString("pair_token", null)
        val sessionId = prefs.getString("session_id", "voice-loop")

        destroyed = false
        startForeground(1, buildNotification("Connecting to SIA…"))

        connection?.disconnect()
        if (!serverUrl.isNullOrBlank() && !token.isNullOrBlank()) {
            connection = CompanionConnection(this, serverUrl, token, sessionId ?: "voice-loop") { connected, detail ->
                if (!destroyed) updateConnectionNotification(detail)
            }
            connection?.connect()
        } else {
            updateConnectionNotification("Pair this phone in SIA Companion to connect.")
        }
        return START_STICKY
    }

    private fun updateConnectionNotification(detail: String) {
        getSystemService(NotificationManager::class.java).notify(1, buildNotification(detail))
    }

    private fun buildNotification(detail: String): Notification {
        val channelId = "sia_companion_channel"
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(channelId, "Sia Companion", NotificationManager.IMPORTANCE_LOW)
        )
        return NotificationCompat.Builder(this, channelId)
            .setContentTitle("Sia Companion active")
            .setContentText(detail)
            .setSmallIcon(android.R.drawable.ic_menu_send)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        destroyed = true
        connection?.disconnect()
        connection = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
