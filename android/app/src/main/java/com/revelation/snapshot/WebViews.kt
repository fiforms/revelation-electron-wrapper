// WebViews: what every WebView in the app shares. Settings (JS, DOM storage, autoplay, no file
// access), which URLs belong to the app's own server, links to other hosts opened in the browser,
// the list page always loaded in its app form (?tap=open: one tap opens, no side pane; the pages'
// own links to it, such as the media library's "Back to Presentations", leave that off),
// and system-bar handling (padding for normal screens, hidden bars for a full-screen presentation).
// Used by MainActivity (the presentation list) and PresentationActivity (show on device / presenter).
package com.revelation.snapshot

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

object WebViews {
    /** Origin of the local server, for origin-restricted scripts and message listeners. */
    val serverOrigin: String get() = "http://${NodeRuntime.HOST}:${NodeRuntime.PORT}"

    fun isLocal(uri: Uri): Boolean =
        uri.scheme == "http" && uri.host == NodeRuntime.HOST && uri.port == NodeRuntime.PORT

    /** A deck URL: /presentations_<key>/<slug>/[index.html] or /presentation.html. Not handouts. */
    fun isPresentation(uri: Uri): Boolean {
        if (!isLocal(uri)) return false
        val segments = uri.pathSegments
        if (segments.size == 1 && segments[0] == "presentation.html") return true
        if (segments.isEmpty() || !segments[0].startsWith("presentations_")) return false
        return segments.size == 2 || (segments.size == 3 && segments[2] == "index.html")
    }

    /** [uri] as the app loads it: the list page gets tap=open if it lacks it, anything else is unchanged. */
    fun appUrl(uri: Uri): Uri {
        if (!isLocal(uri) || uri.path != "/presentations.html" || uri.getQueryParameter("tap") == "open") return uri
        val builder = uri.buildUpon().clearQuery()
        for (name in uri.queryParameterNames) {
            if (name != "tap") uri.getQueryParameters(name).forEach { builder.appendQueryParameter(name, it) }
        }
        return builder.appendQueryParameter("tap", "open").build()
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun configure(webView: WebView, activity: Activity) {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (isLocal(request.url)) {
                    val wanted = appUrl(request.url)
                    if (wanted == request.url) return false
                    view.loadUrl(wanted.toString())
                    return true
                }
                openExternal(activity, request.url)
                return true
            }
        }
    }

    fun openExternal(activity: Activity, uri: Uri) {
        runCatching { activity.startActivity(Intent(Intent.ACTION_VIEW, uri)) }
    }

    /** Keeps [view]'s content clear of the status and navigation bars (apps are edge-to-edge since Android 15). */
    fun padForSystemBars(view: View) {
        view.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        view.requestApplyInsets()
    }

    /** Hides the system bars; a swipe from the edge shows them for a moment. */
    fun enterImmersive(activity: Activity) {
        if (Build.VERSION.SDK_INT >= 30) {
            activity.window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            activity.window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE)
        }
    }
}
