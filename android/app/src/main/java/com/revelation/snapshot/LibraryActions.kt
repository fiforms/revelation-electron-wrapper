// LibraryActions: adding and removing presentations, for MainActivity (phase 2 of android/PLAN.md).
//   showMenu()            Import file… / Import from URL… / Import from QR code… / Delete a presentation… /
//                         Peering… (Peering.showDialog)
//   importUri(uri)        a .revel/.zip from the file picker, "Open with" or Share: copied into
//                         cacheDir/imports/ (Node only reads files, and deletes that copy afterwards)
//   importUrl(url)        a hosted presentation (its manifest.json), typed in or scanned: the QR code a
//                         presentation shows on the desktop with "A" (share) is its own address
//   scanQr()              Google's code scanner (Play services): its own camera screen, so the app
//                         needs no camera permission; the module downloads on first use
//   handleIntent(intent)  ACTION_VIEW / ACTION_SEND (a file, or text containing a link)
// The work runs in Node (android/node/import.js, the desktop's lib/importCore.js), reached through
// ControlChannel. While it runs, Node may ask a question ({type:'confirm'}, with an optional third
// button `alt`, e.g. Update / Keep both / Cancel when the presentation is already on the phone),
// answered with a dialog, and reports {type:'import-progress'}, shown as "file X of Y" and a bar in
// the busy dialog.
// The list page refreshes by itself: Node rebuilds the index and the server tells open pages.
package com.revelation.snapshot

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

class LibraryActions(private val activity: Activity) {
    companion object {
        const val REQUEST_PICK_FILE = 4101
        private val URL_IN_TEXT = Regex("""https?://\S+""")
    }

    private var busy: AlertDialog? = null
    private var busyText: TextView? = null
    private var busyBar: ProgressBar? = null
    private val pending = mutableSetOf<String>()

    private val listener: (JSONObject) -> Unit = ::onMessage

    init {
        ControlChannel.addListener(listener)
    }

    /** The channel outlives the activity: a destroyed activity must stop hearing it, or a late
     *  question from Node would try to show a dialog on a dead window (BadTokenException). */
    fun close() {
        ControlChannel.removeListener(listener)
        busy?.dismiss()
        busy = null
        busyText = null
        busyBar = null
    }

    private fun alive() = !activity.isFinishing && !activity.isDestroyed

    fun showMenu() {
        AlertDialog.Builder(activity)
            .setItems(arrayOf(
                activity.getString(R.string.import_file),
                activity.getString(R.string.import_url),
                activity.getString(R.string.scan_qr),
                activity.getString(R.string.delete_presentation),
                activity.getString(R.string.peering_menu)
            )) { _, which ->
                when (which) {
                    0 -> pickFile()
                    1 -> askForUrl()
                    2 -> scanQr()
                    3 -> chooseToDelete()
                    4 -> Peering.showDialog(activity)
                }
            }
            .show()
    }

    private fun pickFile() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            // .revel files often arrive as application/octet-stream; Node checks the extension.
            .setType("*/*")
        @Suppress("DEPRECATION")
        activity.startActivityForResult(intent, REQUEST_PICK_FILE)
    }

    /** From MainActivity.onActivityResult. */
    fun onFilePicked(data: Intent?) {
        data?.data?.let(::importUri)
    }

    /** ACTION_VIEW / ACTION_SEND from another app. Returns whether the intent was an import. */
    fun handleIntent(intent: Intent?): Boolean {
        when (intent?.action) {
            Intent.ACTION_VIEW -> intent.data?.let { importUri(it); return true }
            Intent.ACTION_SEND -> {
                @Suppress("DEPRECATION")
                val stream = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                if (stream != null) { importUri(stream); return true }
                val link = intent.getStringExtra(Intent.EXTRA_TEXT)?.let { URL_IN_TEXT.find(it)?.value }
                if (link != null) { confirmUrl(link); return true }
            }
        }
        return false
    }

    fun importUri(uri: Uri) {
        showBusy(R.string.importing)
        Thread {
            val copy = runCatching { copyToCache(uri) }
            activity.runOnUiThread {
                copy.fold(
                    onSuccess = { file -> send("import-zip", mapOf("path" to file.absolutePath)) },
                    onFailure = { finish(false, null, activity.getString(R.string.read_failed, it.message ?: "")) }
                )
            }
        }.start()
    }

    private fun copyToCache(uri: Uri): File {
        val resolver = activity.contentResolver
        var name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: uri.lastPathSegment ?: "presentation.revel"
        // A plain file name; Node derives the presentation's folder name from it.
        name = name.substringAfterLast('/').replace(Regex("""[^\p{L}\p{N} ._()-]"""), "_").take(120)
        if (!name.lowercase().endsWith(".revel") && !name.lowercase().endsWith(".zip")) {
            val type = resolver.getType(uri) ?: ""
            if ("zip" in type) name += ".zip"
        }
        val dir = File(activity.cacheDir, "imports/${System.nanoTime()}").apply { mkdirs() }
        val target = File(dir, name)
        resolver.openInputStream(uri)?.use { input -> target.outputStream().use { input.copyTo(it) } }
            ?: throw IllegalStateException("cannot open $uri")
        return target
    }

    private fun askForUrl() {
        val input = EditText(activity).apply {
            hint = "https://…"
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
        }
        AlertDialog.Builder(activity)
            .setTitle(R.string.import_url)
            .setMessage(R.string.import_url_help)
            .setView(input)
            .setPositiveButton(R.string.import_action) { _, _ -> importUrl(input.text.toString().trim()) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun scanQr() {
        val options = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .enableAutoZoom()
            .build()
        GmsBarcodeScanning.getClient(activity, options).startScan()
            .addOnSuccessListener { code -> onScanned(code.rawValue?.trim().orEmpty()) }
            .addOnFailureListener { e -> finish(false, null, activity.getString(R.string.scan_failed, e.message ?: "")) }
    }

    private fun onScanned(text: String) {
        val uri = runCatching { Uri.parse(text) }.getOrNull()
        when {
            uri == null || uri.scheme !in setOf("http", "https") ->
                finish(false, null, activity.getString(R.string.scan_not_a_link, text.take(200)))
            // "R" on the desktop shows the remote control's code, not the presentation's.
            uri.path.orEmpty().startsWith("/_remote/") ->
                finish(false, null, activity.getString(R.string.scan_remote_code))
            else -> importUrl(text)
        }
    }

    private fun confirmUrl(url: String) {
        AlertDialog.Builder(activity)
            .setTitle(R.string.import_url)
            .setMessage(url)
            .setPositiveButton(R.string.import_action) { _, _ -> importUrl(url) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    fun importUrl(url: String) {
        if (url.isEmpty()) return
        showBusy(R.string.downloading)
        send("import-url", mapOf("url" to url))
    }

    private fun chooseToDelete() {
        Thread {
            val entries = runCatching { loadPresentations() }.getOrDefault(emptyList())
            activity.runOnUiThread {
                if (entries.isEmpty()) {
                    Toast.makeText(activity, R.string.no_presentations, Toast.LENGTH_SHORT).show()
                    return@runOnUiThread
                }
                AlertDialog.Builder(activity)
                    .setTitle(R.string.delete_presentation)
                    .setItems(entries.map { it.second }.toTypedArray()) { _, which -> confirmDelete(entries[which]) }
                    .setNegativeButton(android.R.string.cancel, null)
                    .show()
            }
        }.start()
    }

    private fun confirmDelete(entry: Pair<String, String>) {
        AlertDialog.Builder(activity)
            .setMessage(activity.getString(R.string.delete_confirm, entry.second))
            .setPositiveButton(R.string.delete) { _, _ ->
                showBusy(R.string.deleting)
                send("delete-presentation", mapOf("slug" to entry.first))
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /** (slug, title) of each presentation folder, from the server's index (one entry per .md file). */
    private fun loadPresentations(): List<Pair<String, String>> {
        val conn = URL("${NodeRuntime.baseUrl}/presentations_${NodeRuntime.key}/index.json").openConnection() as HttpURLConnection
        val text = try { conn.inputStream.bufferedReader().readText() } finally { conn.disconnect() }
        val array = JSONArray(text)
        val bySlug = linkedMapOf<String, String>()
        for (i in 0 until array.length()) {
            val e = array.getJSONObject(i)
            val slug = e.optString("slug")
            if (slug.isEmpty()) continue
            val title = e.optString("title").ifEmpty { slug }
            if (slug !in bySlug || e.optString("md") == "presentation.md") bySlug[slug] = title
        }
        return bySlug.entries.map { it.key to it.value }.sortedBy { it.second.lowercase() }
    }

    private fun send(type: String, fields: Map<String, Any?>) {
        Thread {
            val ok = ControlChannel.connect(activity)
            activity.runOnUiThread {
                if (ok) pending += ControlChannel.request(type, fields)
                else finish(false, null, activity.getString(R.string.server_unavailable))
            }
        }.start()
    }

    private fun onMessage(message: JSONObject) {
        when (message.optString("type")) {
            "confirm" -> answerConfirm(message)
            "import-progress" -> if (message.optString("requestId") in pending) showProgress(message)
            "import-result" -> {
                if (!pending.remove(message.optString("requestId"))) return
                if (message.optBoolean("canceled")) finish(true, null, null)
                else finish(message.optBoolean("success"), message.optString("message"), message.optString("error"))
            }
        }
    }

    private fun answerConfirm(message: JSONObject) {
        val confirmId = message.optString("confirmId")
        val reply = { choice: String ->
            ControlChannel.send(JSONObject().put("type", "confirm-reply").put("confirmId", confirmId)
                .put("ok", choice == "ok").put("choice", choice))
        }
        // No window to ask in: answer "no" so the import is cancelled rather than left waiting.
        if (!alive()) { reply("cancel"); return }
        val text = listOf(message.optString("message"), message.optString("detail")).filter { it.isNotBlank() }.joinToString("\n\n")
        val builder = AlertDialog.Builder(activity)
            .setTitle(message.optString("title"))
            .setMessage(text)
            .setPositiveButton(message.optString("ok", "OK")) { _, _ -> reply("ok") }
            .setNegativeButton(message.optString("cancel", "Cancel")) { _, _ -> reply("cancel") }
            .setCancelable(false)
        val alt = message.optString("alt")
        if (alt.isNotBlank()) builder.setNeutralButton(alt) { _, _ -> reply("alt") }
        builder.show()
    }

    /** A message, and a bar that is indeterminate until Node reports progress. Centered explicitly:
     *  the plain message dialog this replaced ran off the bottom of the screen on the owner's phone. */
    private fun showBusy(textRes: Int) {
        if (!alive()) return
        busy?.dismiss()
        val builder = AlertDialog.Builder(activity).setCancelable(false)
        val context = builder.context // the dialog's theme, so the text has the dialog's colours
        val pad = (24 * activity.resources.displayMetrics.density).toInt()
        val text = TextView(context).apply {
            setText(textRes)
            textSize = 16f
        }
        val bar = ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                .apply { topMargin = pad / 2 }
        }
        val layout = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(text)
            addView(bar)
        }
        busy = builder.setView(layout).create().apply {
            window?.setGravity(Gravity.CENTER)
            show()
        }
        busyText = text
        busyBar = bar
    }

    private fun showProgress(message: JSONObject) {
        val total = message.optInt("total")
        val done = message.optInt("done").coerceIn(0, total)
        if (total <= 0) return
        val res = if (message.optString("phase") == "media") R.string.progress_media else R.string.progress_files
        busyText?.text = activity.getString(res, minOf(done + 1, total), total)
        busyBar?.apply {
            isIndeterminate = false
            max = total
            progress = done
        }
    }

    private fun finish(success: Boolean, message: String?, error: String?) {
        busy?.dismiss()
        busy = null
        busyText = null
        busyBar = null
        val text = if (success) message else error
        if (text.isNullOrBlank() || !alive()) return
        if (success) {
            Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
        } else {
            AlertDialog.Builder(activity)
                .setTitle(R.string.failed)
                .setMessage(text)
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
    }
}
