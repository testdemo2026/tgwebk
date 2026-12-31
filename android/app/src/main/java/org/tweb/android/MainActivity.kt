package org.tweb.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.MimeTypeMap
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var rendererGone = false
    private lateinit var assetLoader: WebViewAssetLoader
    private lateinit var crypto: AndroidKeystoreCrypto
    private lateinit var db: DriveStorageDb
    private lateinit var proxyHttp: ProxyHttpClient
    private lateinit var mediaServer: LocalMediaServer
    private lateinit var guangyaEngine: GuangyaEngine
    private lateinit var ytDlpEngine: YtDlpEngine
    private lateinit var bridge: WebBridge

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingFolderCallbackId: String? = null
    private var pendingFolderKind: String = "destination"

    private var customView: View? = null
    private var customViewContainer: FrameLayout? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var keepScreenOnForPlayback = false
    private var isDarkTheme = false
    private var pendingClearAssetCache = false

    private var lastInsetLeft = -1
    private var lastInsetTop = -1
    private var lastInsetRight = -1
    private var lastInsetBottom = -1

    private val appOrigin = "https://localhost"

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = filePathCallback
        filePathCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode != RESULT_OK || result.data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val data = result.data!!
        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip ->
            for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
        }
        if (uris.isEmpty()) data.data?.let { uris.add(it) }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    private val folderPickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { uri ->
        val cbId = pendingFolderCallbackId
        val kind = pendingFolderKind
        pendingFolderCallbackId = null
        pendingFolderKind = "destination"
        if (cbId == null) return@registerForActivityResult
        if (uri != null) {
            runCatching {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
            val uriStr = uri.toString()
            if (kind == "cache") {
                db.setCacheDirSetting(uriStr)
            }
            bridge.resolve(cbId, true, JSONObject.quote(uriStr))
        } else {
            bridge.resolve(cbId, true, "null")
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* Transfer service still works gracefully even if denied */ }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_main)

        requestNotificationPermissionIfNeeded()

        crypto = AndroidKeystoreCrypto(this)
        db = DriveStorageDb(this)
        proxyHttp = ProxyHttpClient(crypto, db.loginDir)
        mediaServer = LocalMediaServer(this, proxyHttp, db).also { it.start() }
        guangyaEngine = GuangyaEngine(this, crypto, proxyHttp, mediaServer, db)
        ytDlpEngine = YtDlpEngine(this, db)

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        webView = findViewById(R.id.webview)
        assetLoader = WebViewAssetLoader.Builder()
            .setDomain("localhost")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        configureServiceWorker()

        bridge = WebBridge(
            webView = webView,
            guangyaEngine = guangyaEngine,
            ytDlpEngine = ytDlpEngine,
            mediaServer = mediaServer,
            db = db,
            onPickFolder = { cbId, _, currentDir, _ ->
                runOnUiThread {
                    pendingFolderCallbackId?.let { bridge.resolve(it, true, "null") }
                    pendingFolderCallbackId = cbId
                    pendingFolderKind = "destination"
                    val initial = if (currentDir.startsWith("content://")) runCatching { Uri.parse(currentDir) }.getOrNull() else null
                    folderPickerLauncher.launch(initial)
                }
            },
            onPickCacheFolder = { cbId, currentDir ->
                runOnUiThread {
                    pendingFolderCallbackId?.let { bridge.resolve(it, true, "null") }
                    pendingFolderCallbackId = cbId
                    pendingFolderKind = "cache"
                    val initial = if (currentDir.startsWith("content://")) runCatching { Uri.parse(currentDir) }.getOrNull() else null
                    folderPickerLauncher.launch(initial)
                }
            },
            onOpenFile = { name, _, dir, _ -> openSavedFile(name, dir) },
            onOpenPath = { pathOrUri, displayName -> openPathOrUri(pathOrUri, displayName) },
            onFileExists = { name, size, dir -> checkFileExists(name, size, dir) },
            onSetTitleBarTheme = { dark -> runOnUiThread { applySystemBarTheme(dark) } },
            onSwitchToMain = { runOnUiThread { webView.evaluateJavascript("window.focus();", null) } },
            onSetKeepScreenOn = { keep ->
                runOnUiThread {
                    keepScreenOnForPlayback = keep
                    applyKeepScreenOn()
                }
            },
            onSetFullscreenOrientation = { mode ->
                runOnUiThread { applyFullscreenOrientation(mode) }
            },
            onLoginYtDlpSite = { cbId, siteId ->
                runOnUiThread {
                    val pair = ytDlpEngine.getSiteForLogin(siteId)
                    if (pair == null) {
                        bridge.resolve(cbId, true, JSONObject().put("error", "Unknown site").toString())
                        return@runOnUiThread
                    }
                    val (siteObj, savedCookies) = pair
                    webView.evaluateJavascript(
                        "(function(){return document.documentElement.classList.contains('night');})()"
                    ) { darkResult ->
                        val darkNow = if (darkResult == "true") true else if (darkResult == "false") false else isDarkTheme
                        isDarkTheme = darkNow
                        SiteLoginDialog.show(
                            activity = this@MainActivity,
                            site = siteObj,
                            savedCookies = savedCookies,
                            alreadyLoggedIn = siteObj.optBoolean("loggedIn", false),
                            dark = darkNow
                        ) { cookies, hasAuth, saved, faviconDataUrl ->
                            val res = ytDlpEngine.saveSiteLoginCookies(siteId, cookies, hasAuth, saved, faviconDataUrl)
                            bridge.resolve(cbId, true, res.toString())
                        }
                    }
                }
            }
        )

        configureWebView()
        setupInsets()
        setupBackNavigation()

        refreshWebBundleCacheIfUpgraded()
        val initialUrl = "$appOrigin/web/index.html"
        webView.loadUrl(initialUrl)
        handleIncomingIntent(intent)
    }

    private fun readWebBundleStamp(): String = runCatching {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        assets.open("web/index.html").use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }.getOrDefault("")

    private fun refreshWebBundleCacheIfUpgraded() {
        val stamp = readWebBundleStamp()
        if (stamp.isEmpty()) return
        val prefs = getSharedPreferences("tweb_web_bundle", MODE_PRIVATE)
        val prev = prefs.getString("index_stamp", "") ?: ""
        if (prev != stamp) {
            // Clear only HTTP disk cache so updated APK web assets load immediately without losing login data.
            runCatching { webView.clearCache(true) }
            prefs.edit().putString("index_stamp", stamp).apply()
            pendingClearAssetCache = true
        }
    }

    private fun withNoStoreHeaders(resp: WebResourceResponse?): WebResourceResponse? {
        if (resp == null) return null
        val headers = LinkedHashMap<String, String>()
        resp.responseHeaders?.let { headers.putAll(it) }
        headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        resp.responseHeaders = headers
        return resp
    }

    private fun interceptLocalAsset(uri: Uri): WebResourceResponse? {
        if (uri.scheme == "https" && uri.host == "localhost") {
            val path = uri.path ?: "/"
            if (path == "/" || path == "/index.html") {
                val remapped = uri.buildUpon().path("/web/index.html").build()
                return withNoStoreHeaders(assetLoader.shouldInterceptRequest(remapped))
            }
            val resp = assetLoader.shouldInterceptRequest(uri)
            if (resp != null) return withNoStoreHeaders(resp)
            val fallback = uri.buildUpon().path("/web$path").build()
            return withNoStoreHeaders(assetLoader.shouldInterceptRequest(fallback))
        }
        return null
    }

    /**
     * Route ServiceWorker fetches (sw.js & imported chunks) through WebViewAssetLoader so
     * Telegram's ServiceWorker registers on https://localhost/web/ — enabling Range streaming
     * for large Telegram videos (stream/<docId>) and streaming downloads (d/<id>).
     */
    private fun configureServiceWorker() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) return
        runCatching {
            val controller = ServiceWorkerControllerCompat.getInstance()
            if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
                controller.setServiceWorkerClient(object : ServiceWorkerClientCompat() {
                    override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
                        return interceptLocalAsset(request.url)
                    }
                })
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = false
        settings.textZoom = 100
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.userAgentString = "${settings.userAgentString} tgwebk-android/${BuildConfig.VERSION_NAME}"

        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        }

        webView.addJavascriptInterface(bridge, WebBridge.JS_NAME)

        val deviceForm = detectDeviceForm()
        var bootstrapJs = WebBridge.bootstrapScript(deviceForm, mediaServer.port, mediaServer.authToken)
        // Only the debug APK can return a one-use local acknowledgement to adb run-as.
        val probe = intent.getStringExtra("verify_upgrade")
        if (BuildConfig.DEBUG && probe != null && probe.matches(Regex("[a-f0-9]{32}")) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            var reported = false
            WebViewCompat.addWebMessageListener(webView, "upgradeResult", setOf(appOrigin)) { _, message, _, mainFrame, _ ->
                if (mainFrame && !reported) {
                    reported = true
                    if (message.data == "ready") {
                        runCatching { java.io.File(cacheDir, ".upgrade-receipt").writeText(probe) }
                    }
                }
            }
            bootstrapJs += "\nif (window.upgradeResult) window.reportPortableLogin = function(ok) {" +
                "window.upgradeResult.postMessage(ok === true ? 'ready' : 'failed'); };"
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(webView, bootstrapJs, setOf(appOrigin))
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                interceptLocalAsset(request.url)?.let { return it }
                return super.shouldInterceptRequest(view, request)
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                view.evaluateJavascript(bootstrapJs, null)
                if (pendingClearAssetCache) {
                    pendingClearAssetCache = false
                    view.evaluateJavascript(
                        "(function(){try{if(window.caches){window.caches.delete('cachedAssets');}}catch(e){}})();",
                        null
                    )
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                view.evaluateJavascript(bootstrapJs, null)
                pushDeviceForm()
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val uri = request.url
                if (uri.host == "localhost" || uri.host == "127.0.0.1") return false
                if (uri.scheme == "http" || uri.scheme == "https") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                    return true
                }
                return false
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                android.util.Log.e(
                    "TwebWebView",
                    "Render process gone (didCrash=${detail.didCrash()}, priority=${detail.rendererPriorityAtExit()}); recreating"
                )
                if (rendererGone) return true
                rendererGone = true
                bridge.shutdown()
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                if (!isFinishing && !isDestroyed) recreate()
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage): Boolean {
                android.util.Log.d(
                    "TwebWebView",
                    "[${consoleMessage.messageLevel()}] ${consoleMessage.sourceId()}:${consoleMessage.lineNumber()} ${consoleMessage.message()}"
                )
                return super.onConsoleMessage(consoleMessage)
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) return
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                val container = FrameLayout(this@MainActivity).apply {
                    setBackgroundColor(Color.BLACK)
                    keepScreenOn = true
                    addView(
                        view,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    )
                }
                customViewContainer = container
                (window.decorView as ViewGroup).addView(
                    container,
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                val insetsController = WindowInsetsControllerCompat(window, window.decorView)
                insetsController.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                insetsController.hide(WindowInsetsCompat.Type.systemBars())
            }

            override fun onHideCustomView() {
                hideCustomFullscreenView()
            }

            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                val intent = params.createIntent()
                if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                if (intent.type.isNullOrBlank()) {
                    intent.type = "*/*"
                }
                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    filePathCallback = null
                    false
                }
            }
        }
    }

    private fun hideCustomFullscreenView() {
        val container = customViewContainer
        val cb = customViewCallback
        customView = null
        customViewContainer = null
        customViewCallback = null
        if (container != null) {
            (window.decorView as? ViewGroup)?.removeView(container)
        }
        val insetsController = WindowInsetsControllerCompat(window, window.decorView)
        insetsController.show(WindowInsetsCompat.Type.systemBars())
        applyFullscreenOrientation("auto")
        runCatching { cb?.onCustomViewHidden() }
    }

    private fun applyKeepScreenOn() {
        if (keepScreenOnForPlayback) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun applyFullscreenOrientation(mode: String) {
        if (resources.configuration.smallestScreenWidthDp >= 600) return
        requestedOrientation = when (mode) {
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
            else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    private fun setupInsets() {
        val root = findViewById<View>(R.id.root_container)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val sys = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottom = maxOf(sys.bottom, ime.bottom)
            if (sys.left != lastInsetLeft || sys.top != lastInsetTop || sys.right != lastInsetRight || bottom != lastInsetBottom) {
                lastInsetLeft = sys.left
                lastInsetTop = sys.top
                lastInsetRight = sys.right
                lastInsetBottom = bottom
                v.setPadding(sys.left, sys.top, sys.right, bottom)
                webView.post {
                    webView.evaluateJavascript("window.dispatchEvent(new Event('resize'));", null)
                }
            }
            WindowInsetsCompat.CONSUMED
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    hideCustomFullscreenView()
                    return
                }
                val script = """
                    (function() {
                      var backEv = new CustomEvent('tweb-android-back', {cancelable: true});
                      if (!document.dispatchEvent(backEv)) return 'handled';
                      var openDialog = document.querySelector('dialog[open]');
                      if (openDialog && typeof openDialog.close === 'function') {
                        openDialog.close();
                        return 'handled';
                      }
                      var hadOverlay = !!document.querySelector('.popup.active, .media-viewer-whole.active, [data-android-guangya-page], [data-android-ytdlp-page]');
                      var ev = new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true, cancelable: true});
                      var handled = !document.dispatchEvent(ev);
                      if (handled) return 'handled';
                      if (hadOverlay) {
                        var backBtn = document.querySelector('[data-android-ytdlp-page] [data-mobile-back], [data-android-guangya-page] [data-mobile-back], .popup.active .popup-close, .media-viewer-whole.active .media-viewer-close, .media-viewer-whole.active .mobile-close, .media-viewer-whole.active .btn-icon');
                        if (backBtn) {
                          backBtn.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true, button: 0}));
                          backBtn.dispatchEvent(new MouseEvent('mouseup', {bubbles: true, cancelable: true, button: 0}));
                          if (typeof backBtn.click === 'function') backBtn.click();
                          return 'handled';
                        }
                      }
                      if (window.history && window.history.length > 1 && window.location.hash) {
                        window.history.back();
                        return 'handled';
                      }
                      return 'exit';
                    })();
                """.trimIndent()
                webView.evaluateJavascript(script) { result ->
                    when (result?.trim('"')) {
                        "handled" -> Unit
                        else -> moveTaskToBack(true)
                    }
                }
            }
        })
    }

    private fun detectDeviceForm(): String {
        val swDp = resources.configuration.smallestScreenWidthDp
        val widthDp = resources.configuration.screenWidthDp
        return when {
            swDp >= 600 && widthDp >= 925 -> "tablet-landscape"
            swDp >= 600 -> "tablet-portrait"
            else -> "phone"
        }
    }

    private fun pushDeviceForm() {
        val form = detectDeviceForm()
        webView.evaluateJavascript(
            "window.__twebDeviceForm='$form'; document.documentElement.dataset.deviceForm='$form'; window.dispatchEvent(new CustomEvent('tweb-device-form-change', {detail: '$form'}));",
            null
        )
    }

    private fun applySystemBarTheme(dark: Boolean) {
        isDarkTheme = dark
        val root = findViewById<View>(R.id.root_container)
        root.setBackgroundColor(if (dark) 0xFF212121.toInt() else 0xFFFFFFFF.toInt())
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
    }

    private fun findSafDocument(treeUriStr: String, name: String): Pair<Uri, Long>? {
        return runCatching {
            val treeUri = Uri.parse(treeUriStr)
            val parentId = DocumentsContract.getTreeDocumentId(treeUri)
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentId)
            val proj = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_SIZE
            )
            contentResolver.query(childrenUri, proj, null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    if (c.getString(1) == name) {
                        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, c.getString(0))
                        return@runCatching docUri to c.getLong(2)
                    }
                }
            }
            null
        }.getOrNull()
    }

    private fun openPathOrUri(pathOrUri: String, displayName: String): Boolean {
        if (pathOrUri.startsWith("content://")) {
            return runCatching {
                val uri = Uri.parse(pathOrUri)
                val ext = displayName.substringAfterLast('.', "").lowercase()
                val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
                val intent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, mime)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                startActivity(Intent.createChooser(intent, displayName))
                true
            }.getOrDefault(false)
        }
        val file = File(pathOrUri)
        if (!file.exists()) return false
        return try {
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            val ext = file.extension.lowercase()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(intent, displayName))
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun openSavedFile(name: String, dir: String): Boolean {
        if (dir.startsWith("content://")) {
            val found = findSafDocument(dir, name) ?: return false
            return runCatching {
                val ext = name.substringAfterLast('.', "").lowercase()
                val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
                val intent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(found.first, mime)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                startActivity(Intent.createChooser(intent, name))
                true
            }.getOrDefault(false)
        }
        val base = if (dir.isNotEmpty()) File(dir) else db.downloadsDir
        val file = File(base, name)
        if (!file.exists()) return false
        return try {
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            val ext = file.extension.lowercase()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(intent, name))
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun checkFileExists(name: String, size: Long, dir: String?): Boolean {
        if (!dir.isNullOrEmpty() && dir.startsWith("content://")) {
            val found = findSafDocument(dir, name) ?: return false
            return size <= 0L || found.second == size
        }
        val base = if (!dir.isNullOrEmpty()) File(dir) else db.downloadsDir
        val file = File(base, name)
        return file.exists() && (size <= 0L || file.length() == size)
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "tg") {
            val url = JSONObject.quote(data.toString())
            webView.postDelayed({
                webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('tg-deep-link', {detail: $url}));", null)
            }, 500)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        pushDeviceForm()
        webView.evaluateJavascript("window.dispatchEvent(new Event('resize'));", null)
    }

    override fun onPause() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        applyKeepScreenOn()
    }

    override fun onDestroy() {
        keepScreenOnForPlayback = false
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideCustomFullscreenView()
        bridge.shutdown()
        ytDlpEngine.shutdown()
        guangyaEngine.close()
        mediaServer.stop()
        super.onDestroy()
    }
}
