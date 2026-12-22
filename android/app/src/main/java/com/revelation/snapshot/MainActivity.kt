// MainActivity: the main screen, a WebView on the local server's presentation list
// (http://127.0.0.1:8000/presentations.html?key=...). Starts the server (NodeRuntime), waits until
// it answers, then loads the list. Back goes back in the WebView, then closes the app.
// The list runs in its browser (standalone) mode: no electronAPI here. It opens presentations,
// handouts and "open in browser" links with window.open(), which arrives in onCreateWindow:
//   a presentation URL -> a choice of Show on device / Presenter mode (PresentationActivity)
//   another page of the local server (handout...) -> loaded in this WebView (Back returns)
//   any other host -> the browser
// The media library page gets "in use" marks and Delete Media Item from MediaBridge.
// The + button opens LibraryActions (import a file or URL, delete). Files and links shared to the
// app or opened with it ("Open with") are imported once the server is ready. Once it is, Peering
// learns the master-mode state from Node (and starts PeerService if it is on).
package com.revelation.snapshot

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.view.View
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private lateinit var status: TextView
    private lateinit var addButton: View
    private lateinit var library: LibraryActions
    private lateinit var mediaBridge: MediaBridge
    private var serverReady = false
    private var pendingIntent: Intent? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContentView(R.layout.activity_main)
        webView = findViewById(R.id.webview)
        status = findViewById(R.id.status)
        addButton = findViewById(R.id.add_button)
        library = LibraryActions(this)
        addButton.setOnClickListener { library.showMenu() }
        pendingIntent = intent

        WebViews.configure(webView, this)
        mediaBridge = MediaBridge(this, webView).also { it.install() }
        WebViews.padForSystemBars(findViewById(R.id.root))
        webView.settings.setSupportMultipleWindows(true)
        webView.settings.javaScriptCanOpenWindowsAutomatically = true
        webView.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                catchNewWindow(resultMsg)
                return true
            }
        }

        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        }

        // Rotation does not recreate the activity (configChanges in the manifest). After the process
        // was killed the server must start again anyway, so there is no WebView state to restore.
        NodeRuntime.start(this)
        waitForServerThenLoad()
    }

    private fun waitForServerThenLoad() {
        status.text = getString(R.string.starting)
        Thread {
            val url = NodeRuntime.listUrl
            val deadline = System.currentTimeMillis() + 60_000
            var ready = false
            while (!ready && System.currentTimeMillis() < deadline) {
                ready = runCatching {
                    val conn = URL(url).openConnection() as HttpURLConnection
                    conn.connectTimeout = 1000
                    conn.readTimeout = 2000
                    try { conn.responseCode == 200 } finally { conn.disconnect() }
                }.getOrDefault(false)
                if (!ready) Thread.sleep(250)
            }
            runOnUiThread {
                if (ready) {
                    serverReady = true
                    webView.loadUrl(url)
                    showWebView()
                    Peering.start(this)
                    pendingIntent?.let(library::handleIntent)
                    pendingIntent = null
                } else {
                    status.text = getString(R.string.start_failed)
                }
            }
        }.start()
    }

    // window.open() hands us a WebView to load the new page into; give it a throwaway one that
    // reports the URL instead of loading it.
    private fun catchNewWindow(resultMsg: Message) {
        val catcher = WebView(this)
        var handled = false
        fun take(uri: Uri?) {
            if (handled || uri == null || uri.toString() == "about:blank") return
            handled = true
            catcher.stopLoading()
            catcher.post { catcher.destroy() }
            openRequested(uri)
        }
        catcher.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                take(request.url)
                return true
            }
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                take(url?.let(Uri::parse))
            }
        }
        (resultMsg.obj as WebView.WebViewTransport).webView = catcher
        resultMsg.sendToTarget()
    }

    private fun openRequested(uri: Uri) {
        when {
            WebViews.isPresentation(uri) -> chooseMode(uri.toString())
            WebViews.isLocal(uri) -> webView.loadUrl(WebViews.appUrl(uri).toString())
            else -> WebViews.openExternal(this, uri)
        }
    }

    private fun chooseMode(url: String) {
        val modes = arrayOf(PresentationActivity.MODE_SHOW, PresentationActivity.MODE_PRESENTER)
        AlertDialog.Builder(this)
            .setTitle(R.string.open_presentation)
            .setItems(arrayOf(getString(R.string.mode_show), getString(R.string.mode_presenter))) { _, which ->
                PresentationActivity.start(this, url, modes[which])
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showWebView() {
        status.visibility = View.GONE
        webView.visibility = View.VISIBLE
        addButton.visibility = View.VISIBLE
    }

    override fun onDestroy() {
        // ControlChannel is process-wide; a stale LibraryActions would answer Node's questions on a dead window.
        library.close()
        mediaBridge.close()
        super.onDestroy()
    }

    // launchMode singleTask: a file or link shared while the app is open arrives here.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (serverReady) library.handleIntent(intent) else pendingIntent = intent
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == LibraryActions.REQUEST_PICK_FILE && resultCode == RESULT_OK) library.onFilePicked(data)
    }

    // Android 12 and older (API < 33); newer versions use the callback registered in onCreate.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }
}
