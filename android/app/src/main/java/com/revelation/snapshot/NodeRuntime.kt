// NodeRuntime: starts the embedded REVELation server once per process.
//  1. Unpacks assets/nodejs-project.zip into filesDir/nodejs-project when its SHA-256
//     (assets/nodejs-project.zip.sha256, written by android/scripts/prepare-node-project.js) differs
//     from the one recorded at the last unpack, i.e. after an app update.
//  2. Writes filesDir/node-config.json (read by android/node/main.js: port, host, folders, cache dir,
//     key, control socket path, sample deck, app version, device name: the default peer name).
//  3. Runs Node on its own thread via the JNI bridge (src/main/cpp/native-lib.cpp).
// Library layout under filesDir: presentations/ (the presentations), userData/ (index cache, peer
// config), plugins/, nodejs-project/ (the unpacked bundle), control.sock (see main.js).
// Gotchas: nodejs-mobile cannot restart Node in the same process, hence the `started` guard. The
// access key is generated once and kept in SharedPreferences; it is the `presentations_<key>`
// URL secret, as in the desktop app.
package com.revelation.snapshot

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom
import java.util.zip.ZipInputStream

object NodeRuntime {
    private const val TAG = "RevelationNode"
    const val PORT = 8000
    const val HOST = "127.0.0.1"

    init {
        System.loadLibrary("node")
        System.loadLibrary("native-lib")
    }

    @JvmStatic
    private external fun startNodeWithArguments(arguments: Array<String>): Int

    @Volatile
    var started = false
        private set

    lateinit var key: String
        private set

    val baseUrl: String get() = "http://$HOST:$PORT"
    // tap=open: a tap on a card opens the presentation (js/presentationlist.js); long-press gives the menu.
    val listUrl: String get() = "$baseUrl/presentations.html?key=$key&tap=open"

    @Synchronized
    fun start(context: Context) {
        if (started) return
        started = true
        val app = context.applicationContext
        key = loadOrCreateKey(app)
        Thread({
            try {
                val projectDir = unpackBundle(app)
                val configFile = writeConfig(app, projectDir)
                val code = startNodeWithArguments(
                    arrayOf("node", File(projectDir, "main.js").absolutePath, configFile.absolutePath)
                )
                Log.e(TAG, "Node exited with code $code")
            } catch (e: Throwable) {
                Log.e(TAG, "Node failed to start", e)
            }
        }, "node").start()
    }

    /** The name the user gave the phone (Settings > About phone), else its model. */
    private fun deviceName(context: Context): String =
        android.provider.Settings.Global.getString(context.contentResolver, android.provider.Settings.Global.DEVICE_NAME)
            ?.takeIf { it.isNotBlank() } ?: android.os.Build.MODEL

    private fun loadOrCreateKey(context: Context): String {
        val prefs = context.getSharedPreferences("revelation", Context.MODE_PRIVATE)
        prefs.getString("key", null)?.let { return it }
        val bytes = ByteArray(8).also { SecureRandom().nextBytes(it) }
        val created = bytes.joinToString("") { "%02x".format(it) }
        prefs.edit().putString("key", created).apply()
        return created
    }

    private fun unpackBundle(context: Context): File {
        val projectDir = File(context.filesDir, "nodejs-project")
        val stamp = File(context.filesDir, "nodejs-project.sha256")
        val wanted = context.assets.open("nodejs-project.zip.sha256").bufferedReader().use { it.readText().trim() }
        if (projectDir.isDirectory && stamp.isFile && stamp.readText().trim() == wanted) return projectDir

        Log.i(TAG, "Unpacking nodejs-project ($wanted)")
        projectDir.deleteRecursively()
        projectDir.mkdirs()
        val root = projectDir.canonicalPath + File.separator
        ZipInputStream(context.assets.open("nodejs-project.zip").buffered()).use { zip ->
            while (true) {
                val entry = zip.nextEntry ?: break
                val target = File(projectDir, entry.name)
                if (!target.canonicalPath.startsWith(root)) throw SecurityException("Bad zip entry: ${entry.name}")
                if (entry.isDirectory) {
                    target.mkdirs()
                } else {
                    target.parentFile?.mkdirs()
                    target.outputStream().use { zip.copyTo(it) }
                }
            }
        }
        stamp.writeText(wanted)
        return projectDir
    }

    private fun writeConfig(context: Context, projectDir: File): File {
        val files = context.filesDir
        val config = JSONObject()
            .put("port", PORT)
            .put("host", HOST)
            .put("presentationsDir", File(files, "presentations").absolutePath)
            .put("userDataDir", File(files, "userData").absolutePath)
            .put("pluginsDir", File(files, "plugins").absolutePath)
            .put("key", key)
            .put("controlSocket", File(files, "control.sock").absolutePath)
            .put("sampleDir", File(projectDir, "sample").absolutePath)
            .put("cacheDir", context.cacheDir.absolutePath)
            .put("appVersion", BuildConfig.VERSION_NAME)
            .put("deviceName", deviceName(context))
        return File(files, "node-config.json").apply { writeText(config.toString(2)) }
    }
}
