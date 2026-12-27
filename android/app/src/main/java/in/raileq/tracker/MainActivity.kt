package `in`.raileq.tracker

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var pendingSharedText: String? = null
    private var pageReady = false
    private var activePnrDialog: PnrCheckerDialog? = null
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var backgroundedAtMs: Long = 0L
    private var suppressNextRelock = false
    private var pendingApkToInstall: File? = null

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = fileUploadCallback
            fileUploadCallback = null
            if (cb == null) return@registerForActivityResult
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            cb.onReceiveValue(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        handleIncomingShareIntent(intent)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.setSupportZoom(false)
            overScrollMode = WebView.OVER_SCROLL_NEVER
        }

        webView.addJavascriptInterface(NativeBridge(), "RailEQNative")

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                return try {
                    suppressNextRelock = true
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    }
                    filePickerLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    suppressNextRelock = false
                    fileUploadCallback = null
                    false
                }
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (url.startsWith("https://appassets.androidplatform.net/")) {
                    return false
                }
                openExternalIntent(url)
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                pageReady = true
                deliverPendingSharedText()
            }
        }

        setContentView(webView)
        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("window.onNativeBackPressed ? window.onNativeBackPressed() : false") { res ->
                    if (res != "true") {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })
    }

    override fun onStop() {
        super.onStop()
        backgroundedAtMs = SystemClock.elapsedRealtime()
    }

    override fun onResume() {
        super.onResume()
        // If returning after granting "Install unknown apps" permission, resume APK install immediately
        val apkPending = pendingApkToInstall
        if (apkPending != null && apkPending.exists()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
                pendingApkToInstall = null
                launchApkInstaller(apkPending)
            }
        }

        if (pageReady && backgroundedAtMs > 0L) {
            val awayMs = SystemClock.elapsedRealtime() - backgroundedAtMs
            backgroundedAtMs = 0L
            if (suppressNextRelock) {
                suppressNextRelock = false
            } else if (awayMs >= 10_000L) {
                webView.post {
                    webView.evaluateJavascript("window.onNativeAppResumed && window.onNativeAppResumed();", null)
                }
            }
        }
    }

    override fun onDestroy() {
        activePnrDialog?.dismissQuietly()
        activePnrDialog = null
        try {
            webView.stopLoading()
            webView.destroy()
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingShareIntent(intent)
        if (pageReady) deliverPendingSharedText()
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val shared = intent.getStringExtra(Intent.EXTRA_TEXT)
            if (!shared.isNullOrBlank()) {
                pendingSharedText = shared
            }
        }
    }

    private fun deliverPendingSharedText() {
        val text = pendingSharedText ?: return
        pendingSharedText = null
        val quoted = JSONObject.quote(text)
        webView.post {
            webView.evaluateJavascript("window.onNativeSharedText && window.onNativeSharedText($quoted);", null)
        }
    }

    private fun openExternalIntent(url: String) {
        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            startActivity(intent)
        } catch (_: Exception) {
            Toast.makeText(this, "No app available to open link", Toast.LENGTH_SHORT).show()
        }
    }

    private fun postUpdateProgress(percent: Int, message: String, done: Boolean = false, error: Boolean = false) {
        val payload = JSONObject().apply {
            put("percent", percent)
            put("message", message)
            put("done", done)
            put("error", error)
        }
        val quoted = JSONObject.quote(payload.toString())
        webView.post {
            webView.evaluateJavascript("window.onNativeUpdateProgress && window.onNativeUpdateProgress($quoted);", null)
        }
    }

    private fun downloadFromUrl(startUrl: String, versionName: String, outFile: File) {
        var currentUrl = startUrl
        var conn: HttpURLConnection? = null
        var hops = 0
        while (hops < 6) {
            val c = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 25_000
                readTimeout = 45_000
                setRequestProperty("User-Agent", "RailEQ-Android/$versionName")
            }
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                if (loc.isNullOrBlank()) throw Exception("Redirect missing Location")
                currentUrl = URL(URL(currentUrl), loc).toString()
                hops++
                continue
            }
            if (code !in 200..299) {
                c.disconnect()
                throw Exception("HTTP $code downloading update")
            }
            conn = c
            break
        }

        val activeConn = conn ?: throw Exception("Too many redirects")
        val totalLen = activeConn.contentLengthLong

        activeConn.inputStream.use { input ->
            FileOutputStream(outFile).use { output ->
                val buf = ByteArray(16 * 1024)
                var downloaded = 0L
                var lastPct = -1
                while (true) {
                    val read = input.read(buf)
                    if (read == -1) break
                    output.write(buf, 0, read)
                    downloaded += read
                    if (totalLen > 0) {
                        val pct = ((downloaded * 100) / totalLen).toInt().coerceIn(5, 99)
                        if (pct != lastPct && (pct % 4 == 0 || pct >= 98)) {
                            lastPct = pct
                            postUpdateProgress(pct, "Downloading RailEQ v$versionName… $pct%")
                        }
                    }
                }
            }
        }
        activeConn.disconnect()
    }

    private fun downloadAndInstallApk(apkUrl: String, versionName: String, fallbackUrl: String = "") {
        Thread {
            val exportDir = File(cacheDir, "exports").apply { mkdirs() }
            val outFile = File(exportDir, "RailEQ-update.apk")
            val candidates = listOf(apkUrl, fallbackUrl).filter { it.isNotBlank() }.distinct()

            var lastError: Exception? = null
            for ((idx, url) in candidates.withIndex()) {
                try {
                    val label = if (idx == 0) "Connecting to update server…" else "Primary timed out — trying backup mirror…"
                    postUpdateProgress(5, label)
                    downloadFromUrl(url, versionName, outFile)
                    lastError = null
                    break
                } catch (e: Exception) {
                    lastError = e
                }
            }

            if (lastError == null && outFile.exists() && outFile.length() > 100_000L) {
                postUpdateProgress(100, "Download complete — opening installer…", done = true)
                runOnUiThread {
                    launchApkInstaller(outFile)
                }
            } else {
                val msg = lastError?.message ?: "Incomplete APK download"
                postUpdateProgress(0, "Update failed: $msg", done = true, error = true)
            }
        }.start()
    }

    private fun launchApkInstaller(apkFile: File) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                pendingApkToInstall = apkFile
                suppressNextRelock = true
                Toast.makeText(
                    this,
                    "Enable 'Allow from this source' for RailEQ to install the update",
                    Toast.LENGTH_LONG
                ).show()
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:$packageName")
                )
                startActivity(permIntent)
                return
            }

            val apkUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apkFile)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            suppressNextRelock = true
            startActivity(installIntent)
        } catch (e: Exception) {
            suppressNextRelock = false
            Toast.makeText(this, "Could not launch installer: ${e.message}", Toast.LENGTH_LONG).show()
        }
    }

    private fun saveAndShareFile(filename: String, mimeType: String, base64Data: String) {
        try {
            val bytes = Base64.decode(base64Data, Base64.DEFAULT)
            var savedToDownloads = false

            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, filename)
                        put(MediaStore.Downloads.MIME_TYPE, mimeType)
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    if (uri != null) {
                        contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                        savedToDownloads = true
                    }
                } else {
                    val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                    dir.mkdirs()
                    File(dir, filename).writeBytes(bytes)
                    savedToDownloads = true
                }
            } catch (_: Exception) {
                savedToDownloads = false
            }

            val exportDir = File(cacheDir, "exports").apply { mkdirs() }
            val tempFile = File(exportDir, filename)
            tempFile.writeBytes(bytes)
            val contentUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", tempFile)

            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType
                putExtra(Intent.EXTRA_STREAM, contentUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val msg = if (savedToDownloads) "Saved to Downloads/$filename" else "Ready to save or share $filename"
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
            suppressNextRelock = true
            startActivity(Intent.createChooser(shareIntent, "Share or Save $filename"))
        } catch (e: Exception) {
            suppressNextRelock = false
            Toast.makeText(this, "Export failed: ${e.message}", Toast.LENGTH_LONG).show()
        }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getAppVersion(): String {
            return try {
                val pInfo = packageManager.getPackageInfo(packageName, 0)
                val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    pInfo.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    pInfo.versionCode.toLong()
                }
                JSONObject().apply {
                    put("versionCode", code)
                    put("versionName", pInfo.versionName ?: "2.3.0")
                }.toString()
            } catch (_: Exception) {
                JSONObject().apply {
                    put("versionCode", 5)
                    put("versionName", "2.3.0")
                }.toString()
            }
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(apkUrl: String, versionName: String) {
            downloadAndInstallApk(apkUrl, versionName, "")
        }

        @JavascriptInterface
        fun downloadAndInstallUpdateWithFallback(apkUrl: String, fallbackUrl: String, versionName: String) {
            downloadAndInstallApk(apkUrl, versionName, fallbackUrl)
        }

        @JavascriptInterface
        fun checkPnr(pnr: String, eqId: String, mode: String) {
            runOnUiThread {
                activePnrDialog?.dismissQuietly()
                val dlg = PnrCheckerDialog(
                    context = this@MainActivity,
                    pnr = pnr,
                    eqId = eqId
                ) { resultJson ->
                    val encoded = JSONObject.quote(resultJson.toString())
                    webView.post {
                        webView.evaluateJavascript(
                            "window.onNativePnrResult && window.onNativePnrResult($encoded);",
                            null
                        )
                    }
                }
                activePnrDialog = dlg
                dlg.show()
            }
        }

        @JavascriptInterface
        fun cancelPnrCheck() {
            runOnUiThread {
                activePnrDialog?.cancel()
                activePnrDialog = null
            }
        }

        @JavascriptInterface
        fun updatePnrDialogStatus(summaryText: String) {
            runOnUiThread {
                activePnrDialog?.updateCapturedBanner(summaryText)
            }
        }

        @JavascriptInterface
        fun resumePnrPolling() {
            runOnUiThread {
                activePnrDialog?.resumePolling()
            }
        }

        @JavascriptInterface
        fun openExternal(url: String) {
            runOnUiThread { openExternalIntent(url) }
        }

        @JavascriptInterface
        fun saveBase64File(filename: String, mimeType: String, base64Data: String) {
            runOnUiThread { saveAndShareFile(filename, mimeType, base64Data) }
        }
    }
}
