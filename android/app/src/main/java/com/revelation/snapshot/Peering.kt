// Peering: the phone as a peer master (phase 3 of android/PLAN.md). Desktop REVELation instances
// pair with the phone as followers (from their own peer list, with the phone's PIN); Peer Push /
// Peer Close in presenter mode then open or close the presentation on them.
//   start(context)       after the server is up: asks Node for the state, starts PeerService if on
//   showDialog(activity) the Peering screen: master mode switch, name, PIN (+ new PIN), this
//                        phone's address (for pairing by IP), paired computers (+ Forget)
//   sendCommand(...)     a Peer Push / Peer Close from the presenter-mode master page
//   isEnabled(context)   master mode as last reported (SharedPreferences, so PresentationActivity
//                        can decide on the electronAPI stand-in before any round trip)
// The protocol is revelation/server/peer-server.js in Node, unchanged; the identity, PIN and switch
// are android/node/peer.js; announcing and staying alive are PeerService.
package com.revelation.snapshot

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.ConnectivityManager
import android.os.Build
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.net.Inet4Address

object Peering {
    private const val PREFS = "revelation"
    private const val PREF_ENABLED = "peerEnabled"
    private const val REQUEST_NOTIFICATIONS = 4102

    private var app: Context? = null
    private var state: JSONObject? = null
    private val stateObservers = mutableListOf<(JSONObject) -> Unit>()
    private val commandIds = mutableSetOf<String>()
    private val countIds = mutableSetOf<String>()
    // What PeerService was last started with: it is started again only when that changes (follower
    // updates arrive while the app may be in the background, where starting a service is refused).
    private var applied: String? = null

    fun isEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(PREF_ENABLED, false)

    fun start(context: Context) {
        if (app == null) {
            app = context.applicationContext
            ControlChannel.addListener(::onMessage)
        }
        ControlChannel.post(context, "peer-get")
    }

    private fun onMessage(message: JSONObject) {
        when (message.optString("type")) {
            "peer-state" -> {
                state = message
                apply(message)
                stateObservers.toList().forEach { it(message) }
                if (countIds.remove(message.optString("requestId"))) {
                    val n = message.optJSONArray("connected")?.length() ?: 0
                    toast(if (n == 0) app!!.getString(R.string.peer_sent_none) else app!!.resources.getQuantityString(R.plurals.peer_sent, n, n))
                }
                message.optString("error").takeIf { it.isNotBlank() }?.let { toast(app!!.getString(R.string.peer_failed, it)) }
            }
            // peer-server reports pairings, connections and removals.
            "peer-followers-changed" -> app?.let { ControlChannel.post(it, "peer-get") }
            "peer-command-result" -> {
                if (!commandIds.remove(message.optString("requestId"))) return
                val error = message.optString("error")
                if (error.isNotBlank()) toast(app!!.getString(R.string.peer_failed, error))
                else app?.let { ctx -> ControlChannel.post(ctx, "peer-get") { id -> id?.let(countIds::add) } }
            }
        }
    }

    /** Starts, updates or stops PeerService to match [s], and remembers the switch. */
    private fun apply(s: JSONObject) {
        val ctx = app ?: return
        val enabled = s.optBoolean("enabled")
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PREF_ENABLED, enabled).apply()
        val intent = Intent(ctx, PeerService::class.java)
        val signature = if (!enabled) "off" else
            listOf("name", "pin", "instanceId", "hostname", "fingerprint").joinToString("\u0000") { s.optString(it) }
        if (signature == applied) return
        applied = signature
        if (!enabled) {
            ctx.stopService(intent)
            return
        }
        intent.putExtra(PeerService.EXTRA_NAME, s.optString("name"))
            .putExtra(PeerService.EXTRA_PIN, s.optString("pin"))
            .putExtra(PeerService.EXTRA_INSTANCE_ID, s.optString("instanceId"))
            .putExtra(PeerService.EXTRA_HOSTNAME, s.optString("hostname"))
            .putExtra(PeerService.EXTRA_FINGERPRINT, s.optString("fingerprint"))
        runCatching { ctx.startForegroundService(intent) }
            .onFailure { applied = null; toast(ctx.getString(R.string.peer_failed, it.message ?: "")) }
    }

    /** Peer Push / Peer Close from the master page. Only those two, and only this server's own pages. */
    fun sendCommand(context: Context, command: JSONObject) {
        val type = command.optString("type")
        if (type == "open-presentation") {
            val url = command.optJSONObject("payload")?.optString("url").orEmpty()
            if (!WebViews.isLocal(android.net.Uri.parse(url))) return
        } else if (type != "close-presentation") {
            return
        }
        start(context)
        ControlChannel.post(context, "peer-command", mapOf("command" to command)) { id ->
            if (id == null) toast(context.getString(R.string.server_unavailable)) else commandIds += id
        }
    }

    private fun toast(text: String) {
        app?.let { Toast.makeText(it, text, Toast.LENGTH_LONG).show() }
    }

    // --- the Peering screen ----------------------------------------------------------------------

    fun showDialog(activity: Activity) {
        start(activity)
        val dp = { v: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), activity.resources.displayMetrics).toInt() }
        val column = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(8), dp(24), dp(8))
        }
        fun text(size: Float = 14f, bold: Boolean = false) = TextView(activity).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setPadding(0, dp(6), 0, dp(6))
        }

        val toggle = Switch(activity).apply {
            text = activity.getString(R.string.peer_master_mode)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
        }
        val explain = text().apply { text = activity.getString(R.string.peer_explain) }
        val details = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        val name = text()
        val rename = Button(activity).apply { text = activity.getString(R.string.peer_rename) }
        val pinLabel = text(bold = true).apply { text = activity.getString(R.string.peer_pin) }
        val pin = text(size = 34f, bold = true).apply {
            gravity = Gravity.CENTER
            letterSpacing = 0.15f
            setTextIsSelectable(true)
        }
        val newPin = Button(activity).apply { text = activity.getString(R.string.peer_new_pin) }
        val address = text().apply { setTextIsSelectable(true) }
        val followersLabel = text(bold = true).apply { text = activity.getString(R.string.peer_followers) }
        val followers = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        listOf(name, rename, pinLabel, pin, newPin, address, followersLabel, followers).forEach(details::addView)
        listOf(toggle, explain, details).forEach(column::addView)

        var busy = false
        fun render(s: JSONObject) {
            busy = false
            toggle.isEnabled = true
            toggle.setOnCheckedChangeListener(null)
            toggle.isChecked = s.optBoolean("enabled")
            toggle.setOnCheckedChangeListener { _, on -> setEnabled(activity, on) { busy = true; toggle.isEnabled = false } }
            details.visibility = if (s.optBoolean("enabled")) View.VISIBLE else View.GONE
            name.text = activity.getString(R.string.peer_name, s.optString("name"))
            pin.text = s.optString("pin")
            address.text = activity.getString(R.string.peer_address, localAddresses(activity).joinToString(", ") { "$it:${NodeRuntime.PORT}" }.ifEmpty { "—" })
            followers.removeAllViews()
            val connected = s.optJSONArray("connected")?.let { a -> (0 until a.length()).map { a.optString(it) }.toSet() } ?: emptySet()
            val list = s.optJSONArray("followers")
            if (list == null || list.length() == 0) {
                followers.addView(text().apply { text = activity.getString(R.string.peer_no_followers) })
            }
            for (i in 0 until (list?.length() ?: 0)) {
                val f = list!!.getJSONObject(i)
                val id = f.optString("instanceId")
                val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
                val label = text().apply {
                    text = activity.getString(
                        if (id in connected) R.string.peer_follower_connected else R.string.peer_follower_offline,
                        f.optString("name").ifBlank { id }
                    )
                }
                row.addView(label, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
                row.addView(Button(activity).apply {
                    text = activity.getString(R.string.peer_forget)
                    setOnClickListener { confirmForget(activity, id, f.optString("name").ifBlank { id }) }
                })
                followers.addView(row)
            }
        }

        rename.setOnClickListener { askName(activity, state?.optString("name").orEmpty()) }
        newPin.setOnClickListener {
            AlertDialog.Builder(activity)
                .setMessage(R.string.peer_new_pin_confirm)
                .setPositiveButton(R.string.peer_new_pin) { _, _ -> ControlChannel.post(activity, "peer-new-pin") }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
        }

        val observer: (JSONObject) -> Unit = ::render
        stateObservers += observer
        state?.let(::render) ?: run { toggle.isEnabled = false; details.visibility = View.GONE }
        AlertDialog.Builder(activity)
            .setTitle(R.string.peering)
            .setView(ScrollView(activity).apply { addView(column) })
            .setPositiveButton(R.string.close, null)
            .setOnDismissListener { stateObservers -= observer }
            .show()
    }

    private fun setEnabled(activity: Activity, on: Boolean, onBusy: () -> Unit) {
        if (on && Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            // Without it the service still runs; only its notification (with the PIN) is hidden.
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
        onBusy()
        ControlChannel.post(activity, "peer-set", mapOf("enabled" to on)) { id ->
            if (id == null) toast(activity.getString(R.string.server_unavailable))
        }
    }

    private fun askName(activity: Activity, current: String) {
        val input = EditText(activity).apply {
            setText(current)
            setSingleLine()
            setSelection(text.length)
        }
        AlertDialog.Builder(activity)
            .setTitle(R.string.peer_rename)
            .setView(input)
            .setPositiveButton(android.R.string.ok) { _, _ ->
                val name = input.text.toString().trim()
                if (name.isNotEmpty()) ControlChannel.post(activity, "peer-set", mapOf("name" to name))
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun confirmForget(activity: Activity, instanceId: String, name: String) {
        AlertDialog.Builder(activity)
            .setMessage(activity.getString(R.string.peer_forget_confirm, name))
            .setPositiveButton(R.string.peer_forget) { _, _ ->
                // peer-server forgets it, drops its connection and answers with peer-followers-changed.
                ControlChannel.post(activity, "peer-forget-follower", mapOf("instanceId" to instanceId))
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /** This phone's IPv4 addresses on the current network, for pairing by address. */
    private fun localAddresses(context: Context): List<String> {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return emptyList()
        val props = cm.getLinkProperties(cm.activeNetwork) ?: return emptyList()
        return props.linkAddresses.map { it.address }.filterIsInstance<Inet4Address>()
            .filter { !it.isLoopbackAddress }.mapNotNull { it.hostAddress }
    }
}
