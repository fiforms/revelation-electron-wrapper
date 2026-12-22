// MediaBridge: "in use" marks and Delete Media Item for the media library page in MainActivity's WebView.
// The page has no electronAPI on Android (the list runs in browser mode), so a document-start script
// gives media-library.html a window.RevelationMediaLibraryHost { getUsedMedia, deleteMediaItem }
// (js/media-core.js uses it in place of electronAPI). Calls travel as messages on the origin-restricted
// `RevelationAndroid` listener, are forwarded to Node over ControlChannel (media-used / media-delete,
// android/node/import.js) and answered through the listener's reply proxy, matched by the page's id.
// Only requests from the top frame of /media-library.html are served. Needs a WebView with
// DOCUMENT_START_SCRIPT and WEB_MESSAGE_LISTENER; without them the page simply offers no Delete.
package com.revelation.snapshot

import android.app.Activity
import android.net.Uri
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MediaBridge(private val activity: Activity, private val webView: WebView) {
    companion object {
        private const val PAGE = "/media-library.html"
        private val TYPES = setOf("media-used", "media-delete")

        // A call that gets no answer (Node gone) must not leave the page waiting forever: the library
        // waits for getUsedMedia before it shows anything.
        private val SCRIPT = """
            (() => {
              if (window.top !== window || location.pathname !== '$PAGE' || window.electronAPI) return;
              const pending = new Map();
              let next = 0;
              RevelationAndroid.onmessage = (event) => {
                let m; try { m = JSON.parse(event.data); } catch (e) { return; }
                const done = pending.get(m.id);
                if (done) { pending.delete(m.id); done(m); }
              };
              const call = (type, fields, ms) => new Promise((resolve) => {
                const id = String(++next);
                pending.set(id, resolve);
                setTimeout(() => {
                  if (pending.delete(id)) resolve({ success: false, error: 'The app did not answer.' });
                }, ms);
                RevelationAndroid.postMessage(JSON.stringify(Object.assign({ id, type }, fields)));
              });
              window.RevelationMediaLibraryHost = Object.freeze({
                getUsedMedia: () => call('media-used', {}, 15000).then((m) => (m.success && Array.isArray(m.used) ? m.used : [])),
                deleteMediaItem: (filename) => call('media-delete', { filename: String(filename) }, 30000)
                  .then((m) => ({ success: !!m.success, error: m.error || '' }))
              });
            })();
        """.trimIndent()
    }

    private val waiting = mutableMapOf<String, Pair<JavaScriptReplyProxy, String>>()
    private val listener: (JSONObject) -> Unit = ::onNodeMessage

    /** Installs the script and listener; call before the WebView's first load. */
    fun install() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        val origins = setOf(WebViews.serverOrigin)
        WebViewCompat.addWebMessageListener(webView, "RevelationAndroid", origins) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) onPageMessage(message.data, reply)
        }
        WebViewCompat.addDocumentStartJavaScript(webView, SCRIPT, origins)
        ControlChannel.addListener(listener)
    }

    fun close() {
        ControlChannel.removeListener(listener)
        waiting.clear()
    }

    private fun onPageMessage(data: String?, reply: JavaScriptReplyProxy) {
        val message = runCatching { JSONObject(data ?: return) }.getOrNull() ?: return
        val id = message.optString("id")
        val type = message.optString("type")
        if (id.isEmpty() || type !in TYPES) return
        // The listener is per origin; serve only the media library page itself.
        val page = webView.url?.let(Uri::parse)
        if (page == null || !WebViews.isLocal(page) || page.path != PAGE) return
        val fields = if (type == "media-delete") mapOf("filename" to message.optString("filename")) else emptyMap()
        ControlChannel.post(activity, type, fields) { requestId ->
            if (requestId == null) answer(reply, id, JSONObject().put("success", false)
                .put("error", activity.getString(R.string.server_unavailable)))
            else waiting[requestId] = reply to id
        }
    }

    private fun onNodeMessage(message: JSONObject) {
        if (message.optString("type") != "import-result") return
        val (reply, id) = waiting.remove(message.optString("requestId")) ?: return
        val answer = JSONObject().put("success", message.optBoolean("success"))
        message.optString("error").takeIf { it.isNotBlank() }?.let { answer.put("error", it) }
        message.optJSONArray("used")?.let { answer.put("used", it) }
        answer(reply, id, answer)
    }

    private fun answer(reply: JavaScriptReplyProxy, id: String, body: JSONObject) {
        runCatching { reply.postMessage(body.put("id", id).toString()) }
    }
}
