package com.sia.companion

import android.content.Context
import android.content.pm.PackageManager
import okhttp3.*
import okio.ByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * COMPANION CONNECTION
 * ---------------------
 * Mirrors server/deviceControl/mobileBridge.js on the phone side: opens
 * (and keeps alive, with auto-reconnect) a WebSocket to the Sia server,
 * receives one JSON command at a time, executes it via the Accessibility
 * Service, and sends the result back keyed by command id.
 *
 * Reconnects with backoff so this survives the phone locking, WiFi drops,
 * or the server restarting — it stays connected while the companion runs.
 */
class CompanionConnection(
    private val context: Context,
    private val serverUrl: String,
    private val token: String,
    private val sessionId: String,
    private val onConnectionState: (connected: Boolean, detail: String) -> Unit = { _, _ -> }
) {

    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()
    private var ws: WebSocket? = null
    private var reconnectAttempt = 0
    private var stopped = false
    private var reconnectPending = false
    private var reconnectRunnable: Runnable? = null
    private val reconnectHandler = android.os.Handler(context.mainLooper)

    @Synchronized
    fun connect() {
        if (stopped || ws != null) return
        val request = try {
            require(sessionId.matches(Regex("[a-zA-Z0-9_-]{1,128}")) && token.isNotBlank())
            // OkHttp normalizes wss to https internally.
            val base = Request.Builder().url(serverUrl).build().url
            require(base.isHttps && base.username.isEmpty() && base.password.isEmpty()
                && base.query == null && base.fragment == null)
            val url = base.newBuilder().encodedPath(base.encodedPath.trimEnd('/') + "/ws/mobile")
                .addQueryParameter("sessionId", sessionId).build()
            Request.Builder().url(url).header("Authorization", "Bearer $token").build()
        } catch (_: IllegalArgumentException) {
            onConnectionState(false, "Check the secure SIA URL, pairing token and session ID, then reconnect.")
            return
        }
        ws = client.newWebSocket(request, listener)
    }

    private val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (!isCurrent(webSocket)) {
                webSocket.close(1000, "stale connection")
                return
            }
            reconnectAttempt = 0
            android.util.Log.i("SiaCompanion", "Connected to Sia server")
            onConnectionState(true, "Connected to SIA. Phone actions are available.")
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (!isCurrent(webSocket)) return
            try {
                handleCommand(webSocket, JSONObject(text))
            } catch (_: org.json.JSONException) {
                android.util.Log.w("SiaCompanion", "Invalid SIA command")
                onConnectionState(true, "SIA sent an invalid command. Check the task before retrying.")
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (!clearCurrent(webSocket)) return
            if (response?.code == 401 || response?.code == 403) {
                onConnectionState(false, "Pairing rejected. Check the token and session ID, then tap Save & Connect.")
                return
            }
            android.util.Log.w("SiaCompanion", "Connection lost, retrying")
            onConnectionState(false, "Connection failed. Retrying automatically…")
            scheduleReconnect()
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (!clearCurrent(webSocket)) return
            onConnectionState(false, "Disconnected. Reconnecting automatically…")
            scheduleReconnect()
        }
    }

    private fun scheduleReconnect() {
        synchronized(this) {
            if (stopped || reconnectPending) return
            reconnectPending = true
        }
        reconnectAttempt++
        val delayMs = minOf(30_000L, 1000L * reconnectAttempt)
        val retry = Runnable {
            synchronized(this) {
                reconnectPending = false
                reconnectRunnable = null
            }
            connect()
        }
        synchronized(this) { reconnectRunnable = retry }
        reconnectHandler.postDelayed(retry, delayMs)
    }

    private fun isCurrent(webSocket: WebSocket): Boolean = synchronized(this) {
        !stopped && ws === webSocket
    }

    private fun clearCurrent(webSocket: WebSocket): Boolean = synchronized(this) {
        if (stopped || ws !== webSocket) return@synchronized false
        ws = null
        true
    }

    private fun respond(webSocket: WebSocket, id: String, ok: Boolean, result: Any? = null, error: String? = null) {
        val payload = JSONObject().apply {
            put("id", id)
            put("ok", ok)
            if (result != null) put("result", if (result is JSONObject) result else JSONObject().put("value", result))
            if (error != null) put("error", error)
        }
        webSocket.send(payload.toString())
    }

    private fun handleCommand(webSocket: WebSocket, msg: JSONObject) {
        val id = msg.getString("id")
        val type = msg.getString("type")
        val params = msg.optJSONObject("params") ?: JSONObject()
        val svc = SiaAccessibilityService.instance

        if (svc == null) {
            respond(webSocket, id, false, error = "Accessibility permission not granted yet. Open Settings > Accessibility > Sia Companion and turn it on.")
            return
        }

        when (type) {
            "tap" -> svc.tap(params.getDouble("x").toFloat(), params.getDouble("y").toFloat()) { success ->
                if (success) respond(webSocket, id, true, JSONObject().put("tapped", true))
                else respond(webSocket, id, false, error = "Tap gesture was cancelled")
            }
            "swipe" -> svc.swipe(
                params.getDouble("x1").toFloat(), params.getDouble("y1").toFloat(),
                params.getDouble("x2").toFloat(), params.getDouble("y2").toFloat(),
                params.optLong("durationMs", 300)
            ) { success ->
                if (success) respond(webSocket, id, true, JSONObject().put("swiped", true))
                else respond(webSocket, id, false, error = "Swipe gesture was cancelled")
            }
            "type" -> {
                val ok = svc.typeText(params.getString("text"))
                if (ok) respond(webSocket, id, true, JSONObject().put("typed", true))
                else respond(webSocket, id, false, error = "No focused text field found on screen")
            }
            "press_key" -> {
                val ok = svc.pressKey(params.getString("key"))
                if (ok) respond(webSocket, id, true, JSONObject().put("pressed", params.getString("key")))
                else respond(webSocket, id, false, error = "Unknown key: ${params.optString("key")}")
            }
            "read_screen" -> respond(webSocket, id, true, JSONObject().put("screen", svc.readScreen()))
            "open_app" -> {
                val ok = openAppByName(params.getString("app"))
                if (ok) respond(webSocket, id, true, JSONObject().put("opened", params.getString("app")))
                else respond(webSocket, id, false, error = "App \"${params.optString("app")}\" not found on this phone")
            }
            "notify" -> {
                svc.speak(params.getString("text"))
                respond(webSocket, id, true, JSONObject().put("spoken", true))
            }
            "open_url" -> {
                val ok = svc.openUrl(params.getString("url"))
                if (ok) respond(webSocket, id, true, JSONObject().put("opened", params.getString("url")))
                else respond(webSocket, id, false, error = "Couldn't open that URL/deep link")
            }
            else -> respond(webSocket, id, false, error = "Unknown command type: $type")
        }
    }

    private fun openAppByName(name: String): Boolean {
        val pm = context.packageManager
        val apps = pm.getInstalledApplications(PackageManager.GET_META_DATA)
        val match = apps.firstOrNull { pm.getApplicationLabel(it).toString().equals(name, ignoreCase = true) }
            ?: apps.firstOrNull { pm.getApplicationLabel(it).toString().contains(name, ignoreCase = true) }
            ?: return false
        val intent = pm.getLaunchIntentForPackage(match.packageName) ?: return false
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        return true
    }

    @Synchronized
    fun disconnect() {
        stopped = true
        reconnectRunnable?.let(reconnectHandler::removeCallbacks)
        reconnectRunnable = null
        reconnectPending = false
        val active = ws
        ws = null
        active?.close(1000, "service stopping")
        client.dispatcher.cancelAll()
    }
}
