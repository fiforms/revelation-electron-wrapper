// ControlChannel: the app's end of the Node control channel (android/node/main.js), a Unix socket at
// filesDir/control.sock that only this app can open. JSON messages, one per line, both ways.
// Used for imports and deletes (LibraryActions, android/node/import.js) and peer master mode
// (Peering, android/node/peer.js + revelation/server/peer-server.js).
// connect() blocks, so call it off the main thread (or use post()); incoming messages are delivered
// on the main thread to every listener. Writes go through one background thread, in order.
package com.revelation.snapshot

import android.content.Context
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

object ControlChannel {
    private const val TAG = "RevelationControl"
    private val main = Handler(Looper.getMainLooper())
    private val writer = Executors.newSingleThreadExecutor()
    @Volatile private var socket: LocalSocket? = null

    private val listeners = java.util.concurrent.CopyOnWriteArrayList<(JSONObject) -> Unit>()

    /** [l] receives every message from Node, on the main thread. */
    fun addListener(l: (JSONObject) -> Unit) { listeners += l }
    fun removeListener(l: (JSONObject) -> Unit) { listeners -= l }

    val connected: Boolean get() = socket?.isConnected == true

    /** Connects (blocking) if not connected yet. Returns whether the channel is open. */
    @Synchronized
    fun connect(context: Context): Boolean {
        if (connected) return true
        val path = File(context.filesDir, "control.sock").absolutePath
        return try {
            val s = LocalSocket()
            s.connect(LocalSocketAddress(path, LocalSocketAddress.Namespace.FILESYSTEM))
            socket = s
            Thread({ readLoop(s) }, "control-read").start()
            true
        } catch (e: Exception) {
            Log.w(TAG, "Could not connect to the control channel: ${e.message}")
            false
        }
    }

    private fun readLoop(s: LocalSocket) {
        try {
            s.inputStream.bufferedReader().forEachLine { line ->
                val message = runCatching { JSONObject(line) }.getOrNull() ?: return@forEachLine
                main.post { listeners.forEach { it(message) } }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Control channel closed: ${e.message}")
        } finally {
            if (socket === s) socket = null
        }
    }

    fun send(message: JSONObject) {
        val line = message.toString() + "\n"
        writer.execute {
            try {
                socket?.outputStream?.apply { write(line.toByteArray()); flush() }
                    ?: Log.w(TAG, "Dropped message, channel not connected: ${message.optString("type")}")
            } catch (e: Exception) {
                Log.w(TAG, "Send failed: ${e.message}")
            }
        }
    }

    /**
     * Connects if needed (off the main thread), then sends a request. [onSent] gets its requestId, or
     * null when the channel could not be opened; both on the main thread.
     */
    fun post(context: Context, type: String, fields: Map<String, Any?> = emptyMap(), onSent: (String?) -> Unit = {}) {
        val app = context.applicationContext
        Thread {
            val ok = connect(app)
            main.post { onSent(if (ok) request(type, fields) else null) }
        }.start()
    }

    /** Sends a request with a fresh requestId and returns that id. */
    fun request(type: String, fields: Map<String, Any?> = emptyMap()): String {
        val id = UUID.randomUUID().toString()
        val message = JSONObject().put("type", type).put("requestId", id)
        for ((k, v) in fields) message.put(k, v)
        send(message)
        return id
    }
}
