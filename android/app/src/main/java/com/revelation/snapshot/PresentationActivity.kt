// PresentationActivity: runs one presentation, in one of two modes (android/PLAN.md "App UI"):
//   MODE_SHOW       the presentation full screen on the phone (landscape, system bars hidden).
//   MODE_PRESENTER  the presentation runs in a WebView kept *behind* the visible one (the "hidden
//                   master": Reveal Remote commands go to it, it sends notes/state to the remote and
//                   slide state to followers), and the visible WebView shows the Reveal Remote UI
//                   (/_remote/ui/?<remoteId>), as if the remote's QR code had been scanned. The
//                   master's media is muted, so slide videos do not play sound from the phone.
//                   The master is laid out at a fixed landscape size (MASTER_WIDTH_DP x
//                   MASTER_HEIGHT_DP), larger than the screen and clipped: at phone width
//                   (portrait, about 412 CSS px) reveal.js switches to its scroll view (at
//                   scrollActivationWidth, 435), where left/right become previous/next and
//                   up/down do nothing, which the remote's arrows would then drive.
// How the remote id is found: a document-start script in the master (origin-restricted to the local
// server) wraps localStorage.setItem. reveal.js-remote writes `presentations` with this deck's
// {remoteId, multiplexId, hash} when the broker's `init` arrives, and the script posts the id through
// the `RevelationAndroid` message listener (also origin-restricted). Reading localStorage from
// outside instead could return a stale id from an earlier server run.
// Peer Push / Peer Close (master mode on, see Peering): a third document-start script gives the master
// a minimal window.electronAPI (getAppConfig, sendPeerCommand -> posted to the app), which is
// what makes js/presentations.js add those buttons to the remote. The app forwards the command to
// peer-server's fan-out in Node (Peering.sendCommand); followers rewrite the pushed 127.0.0.1 URL to
// the address they reach the phone at. Not in show-on-device mode, and not when master mode is off.
// With an electronAPI present, plugins/credit_ccli stops reading its browser-mode licence numbers
// (set from the list's "Set Browser CCLI License", kept in localStorage), so getAppConfig hands them
// over as pluginConfigs.credit_ccli, where it looks in the desktop app.
// Back: closes the presentation (presenter mode asks first, since that ends it for the remote and
// any followers).
package com.revelation.snapshot

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class PresentationActivity : Activity() {
    companion object {
        const val EXTRA_URL = "url"
        const val EXTRA_MODE = "mode"
        const val MODE_SHOW = "show"
        const val MODE_PRESENTER = "presenter"

        private val REMOTE_ID = Regex("^[0-9A-Fa-f-]{8,64}$")
        private const val MASTER_WIDTH_DP = 1280
        private const val MASTER_HEIGHT_DP = 720

        fun start(context: Context, url: String, mode: String) {
            context.startActivity(
                Intent(context, PresentationActivity::class.java)
                    .putExtra(EXTRA_URL, url)
                    .putExtra(EXTRA_MODE, mode)
            )
        }

        // Runs in the master before the page's scripts. See the header comment.
        private val REMOTE_ID_SCRIPT = """
            (() => {
              if (window.top !== window) return;
              const KEY = 'presentations';
              const setItem = Storage.prototype.setItem;
              Storage.prototype.setItem = function (k, v) {
                const watched = this === window.localStorage && k === KEY;
                const before = watched ? this.getItem(k) : null;
                setItem.call(this, k, v);
                if (!watched) return;
                try {
                  const old = JSON.parse(before || '{}');
                  const now = JSON.parse(v || '{}');
                  const changed = Object.keys(now).find((key) => JSON.stringify(now[key]) !== JSON.stringify(old[key]));
                  const entry = (changed && now[changed]) || now[location.href.replace(/#.*/, '')];
                  if (entry && entry.remoteId) {
                    RevelationAndroid.postMessage(JSON.stringify({ type: 'remote-ready', remoteId: String(entry.remoteId) }));
                  }
                } catch (e) { /* not ours to break */ }
              };
            })();
        """.trimIndent()

        // See the header comment. Only the two calls the presentation page makes outside Electron.
        private val PEER_SCRIPT = """
            (() => {
              if (window.top !== window || window.electronAPI) return;
              window.electronAPI = Object.freeze({
                getAppConfig: () => {
                  const read = (key) => { try { return localStorage.getItem(key) || ''; } catch (e) { return ''; } };
                  return Promise.resolve({ pluginConfigs: { credit_ccli: {
                    licenseNumber: read('revelation.credit_ccli.browserLicenseNumber'),
                    streamingLicenseNumber: read('revelation.credit_ccli.browserStreamingLicenseNumber')
                  } } });
                },
                sendPeerCommand: (command) => {
                  RevelationAndroid.postMessage(JSON.stringify({ type: 'peer-command', command }));
                  return Promise.resolve({ success: true });
                }
              });
            })();
        """.trimIndent()

        // Media events do not bubble, but a capturing listener on the document sees them.
        private val MUTE_SCRIPT = """
            (() => {
              if (window.top !== window) return;
              const mute = (e) => { if (e.target instanceof HTMLMediaElement) e.target.muted = true; };
              document.addEventListener('play', mute, true);
              document.addEventListener('loadedmetadata', mute, true);
            })();
        """.trimIndent()
    }

    private lateinit var mode: String
    private lateinit var master: WebView
    private var remote: WebView? = null
    private var remoteId: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent.getStringExtra(EXTRA_URL)
        mode = intent.getStringExtra(EXTRA_MODE) ?: MODE_SHOW
        if (url == null || !WebViews.isLocal(Uri.parse(url))) {
            finish()
            return
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        master = WebView(this)
        WebViews.configure(master, this)
        val masterSize = if (mode == MODE_PRESENTER) {
            val density = resources.displayMetrics.density
            FrameLayout.LayoutParams((MASTER_WIDTH_DP * density).toInt(), (MASTER_HEIGHT_DP * density).toInt())
        } else {
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        root.addView(master, masterSize)

        if (mode == MODE_PRESENTER) {
            installMasterScripts()
            val remoteView = WebView(this).also { remote = it }
            WebViews.configure(remoteView, this)
            remoteView.setBackgroundColor(Color.BLACK)
            remoteView.loadData(getString(R.string.connecting_remote_html), "text/html", "utf-8")
            // On top of the master, which stays VISIBLE underneath: a hidden or detached WebView
            // would be throttled by Chromium.
            root.addView(remoteView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            WebViews.padForSystemBars(root)
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
        setContentView(root)
        if (mode == MODE_SHOW) WebViews.enterImmersive(this)

        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { onBack() }
        }
        master.loadUrl(url)
    }

    private fun installMasterScripts() {
        val origins = setOf(WebViews.serverOrigin)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            AlertDialog.Builder(this)
                .setMessage(R.string.webview_too_old)
                .setPositiveButton(android.R.string.ok) { _, _ -> finish() }
                .setCancelable(false)
                .show()
            return
        }
        WebViewCompat.addWebMessageListener(master, "RevelationAndroid", origins) { _, message, _, isMainFrame, _ ->
            if (isMainFrame) onMasterMessage(message.data)
        }
        WebViewCompat.addDocumentStartJavaScript(master, REMOTE_ID_SCRIPT, origins)
        WebViewCompat.addDocumentStartJavaScript(master, MUTE_SCRIPT, origins)
        if (Peering.isEnabled(this)) WebViewCompat.addDocumentStartJavaScript(master, PEER_SCRIPT, origins)
    }

    private fun onMasterMessage(data: String?) {
        val message = runCatching { JSONObject(data ?: return) }.getOrNull() ?: return
        if (message.optString("type") == "peer-command") {
            message.optJSONObject("command")?.let { Peering.sendCommand(this, it) }
            return
        }
        if (message.optString("type") != "remote-ready") return
        val id = message.optString("remoteId")
        if (!REMOTE_ID.matches(id) || id == remoteId) return
        remoteId = id
        remote?.loadUrl("${NodeRuntime.baseUrl}/_remote/ui/?$id")
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && mode == MODE_SHOW) WebViews.enterImmersive(this)
    }

    private fun onBack() {
        if (mode != MODE_PRESENTER) {
            finish()
            return
        }
        AlertDialog.Builder(this)
            .setMessage(R.string.end_presentation)
            .setPositiveButton(R.string.end) { _, _ -> finish() }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    // Android 12 and older (API < 33); newer versions use the callback registered in onCreate.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        onBack()
    }

    override fun onDestroy() {
        remote?.destroy()
        if (::master.isInitialized) master.destroy()
        super.onDestroy()
    }
}
