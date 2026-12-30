package org.tweb.android

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.CopyOnWriteArraySet

/**
 * In-app WebView dialog for signing into websites used by yt-dlp on Android.
 * Captures persistent cookies via Chromium's native CookieManager (including HttpOnly cookies)
 * and persists them into Login/YtDlp/Cookies/sites/<siteId>.txt/.json.
 */
object SiteLoginDialog {
    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

    private fun cleanMobileUserAgent(defaultUa: String): String {
        return defaultUa
            .replace("; wv)", ")")
            .replace(Regex("\\s*Version/[0-9.]+"), "")
            .replace(Regex("\\s*tgwebk-android/[^\\s]+"), "")
            .trim()
    }

    private fun dp(activity: Activity, value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            activity.resources.displayMetrics
        ).toInt()
    }

    fun hydrateCookies(savedCookies: JSONArray?) {
        if (savedCookies == null || savedCookies.length() == 0) return
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        val nowSec = System.currentTimeMillis() / 1000L
        for (i in 0 until savedCookies.length()) {
            val c = savedCookies.optJSONObject(i) ?: continue
            val name = c.optString("name", "").trim()
            val value = c.optString("value", "")
            val domain = c.optString("domain", "").trim()
            if (name.isEmpty() || domain.isEmpty()) continue
            val exp = c.optLong("expirationDate", 0L)
            if (exp > 0L && exp < nowSec) continue
            val host = domain.trimStart('.')
            val scheme = if (c.optBoolean("secure", true)) "https" else "http"
            val path = c.optString("path", "/").ifEmpty { "/" }
            val sb = StringBuilder("$name=$value; Path=$path")
            if (domain.startsWith(".") && !name.startsWith("__Host-")) {
                sb.append("; Domain=$domain")
            }
            if (c.optBoolean("secure", true)) sb.append("; Secure")
            runCatching { cm.setCookie("$scheme://$host$path", sb.toString()) }
        }
        runCatching { cm.flush() }
    }

    fun clearSiteWebCookies(domains: List<String>) {
        val cm = CookieManager.getInstance()
        val probes = LinkedHashSet<String>()
        for (raw in domains) {
            val d = raw.trim().lowercase().trimStart('.')
            if (d.isEmpty() || d == "localhost" || d == "127.0.0.1") continue
            probes.add("https://$d/")
            probes.add("https://www.$d/")
            probes.add("https://m.$d/")
            probes.add("http://$d/")
        }
        for (url in probes) {
            val header = runCatching { cm.getCookie(url) }.getOrNull().orEmpty()
            if (header.isEmpty()) continue
            val host = runCatching { Uri.parse(url).host }.getOrNull().orEmpty()
            for (pair in header.split(";")) {
                val eq = pair.indexOf('=')
                if (eq <= 0) continue
                val name = pair.substring(0, eq).trim()
                if (name.isEmpty()) continue
                runCatching {
                    cm.setCookie(url, "$name=; Path=/; Max-Age=0")
                    if (host.isNotEmpty()) {
                        cm.setCookie(url, "$name=; Domain=.$host; Path=/; Max-Age=0")
                    }
                }
            }
        }
        runCatching { cm.flush() }
    }

    private fun extractSiteCookies(
        siteId: String,
        domains: List<String>,
        visitedUrls: Set<String>,
        authCookieNames: List<String>
    ): Pair<JSONArray, Boolean> {
        val cm = CookieManager.getInstance()
        runCatching { cm.flush() }

        val probes = LinkedHashMap<String, String>() // probeUrl -> netscapeDomain
        for (raw in domains) {
            val d = raw.trim().lowercase().trimStart('.')
            if (d.isEmpty()) continue
            probes["https://$d/"] = ".$d"
            probes["https://www.$d/"] = ".$d"
            probes["https://m.$d/"] = ".$d"
        }
        for (rawUrl in visitedUrls) {
            val uri = runCatching { Uri.parse(rawUrl) }.getOrNull() ?: continue
            val host = uri.host?.lowercase()?.trim() ?: continue
            if (host.isEmpty() || host == "localhost" || host == "127.0.0.1") continue
            val root = YtDlpEngine.extractRootDomain(host)
            val cookieDomain = if (root.isNotEmpty()) ".$root" else ".$host"
            probes["https://$host/"] = cookieDomain
            probes[rawUrl] = cookieDomain
        }

        val seen = LinkedHashMap<String, JSONObject>()
        val expirySec = (System.currentTimeMillis() / 1000L) + 180L * 24L * 3600L

        for ((probeUrl, cookieDomain) in probes) {
            val rawCookie = runCatching { cm.getCookie(probeUrl) }.getOrNull().orEmpty()
            if (rawCookie.isEmpty()) continue
            for (part in rawCookie.split(";")) {
                val idx = part.indexOf('=')
                if (idx <= 0) continue
                val name = part.substring(0, idx).trim()
                val value = part.substring(idx + 1).trim()
                if (name.isEmpty()) continue
                val key = "$cookieDomain|$name"
                val obj = JSONObject().apply {
                    put("name", name)
                    put("value", value)
                    put("domain", cookieDomain)
                    put("hostOnly", false)
                    put("path", "/")
                    put("secure", probeUrl.startsWith("https://"))
                    put("httpOnly", false)
                    put("expirationDate", expirySec)
                }
                seen[key] = obj
            }
        }

        val arr = JSONArray()
        for (v in seen.values) arr.put(v)
        val hasAuth = YtDlpEngine.hasSiteAuthCookie(siteId, domains, authCookieNames, arr)
        return arr to hasAuth
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun show(
        activity: Activity,
        site: JSONObject,
        savedCookies: JSONArray?,
        alreadyLoggedIn: Boolean,
        dark: Boolean = false,
        onComplete: (cookies: JSONArray, hasAuthCookie: Boolean, saved: Boolean, faviconDataUrl: String?) -> Unit
    ) {
        val siteId = site.optString("id", "")
        val siteName = site.optString("name", "Website")
        val isCustom = site.optBoolean("custom", false)
        val loginUrl = site.optString("loginUrl", "")
        val homeUrl = site.optString("homeUrl", loginUrl)
        val domainsArr = site.optJSONArray("domains")
        val domains = mutableListOf<String>()
        if (domainsArr != null) {
            for (i in 0 until domainsArr.length()) {
                domainsArr.optString(i).takeIf { it.isNotBlank() }?.let { domains.add(it) }
            }
        }
        val authArr = site.optJSONArray("authCookies")
        val authCookies = mutableListOf<String>()
        if (authArr != null) {
            for (i in 0 until authArr.length()) {
                authArr.optString(i).takeIf { it.isNotBlank() }?.let { authCookies.add(it) }
            }
        }

        hydrateCookies(savedCookies)

        val themeRes = if (dark) {
            android.R.style.Theme_DeviceDefault_NoActionBar_Fullscreen
        } else {
            android.R.style.Theme_DeviceDefault_Light_NoActionBar_Fullscreen
        }
        val dialog = Dialog(activity, themeRes)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setCancelable(true)

        val surfaceColor = if (dark) 0xFF212121.toInt() else 0xFFFFFFFF.toInt()
        val dividerColor = if (dark) 0xFF2F2F2F.toInt() else 0xFFDFE1E5.toInt()
        val textColor = if (dark) 0xFFFFFFFF.toInt() else 0xFF000000.toInt()
        val mutedColor = if (dark) 0xFFAAAAAA.toInt() else 0xFF707579.toInt()
        val accentColor = if (dark) 0xFF8774E1.toInt() else 0xFF3390EC.toInt()
        val softColor = if (dark) 0xFF2F2F2F.toInt() else 0xFFF2F3F5.toInt()
        val greenColor = if (dark) 0xFF60C659.toInt() else 0xFF4FAE4E.toInt()
        val warnColor = 0xFFE59A24.toInt()

        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(surfaceColor)
        }

        val padH = dp(activity, 12)
        val padV = dp(activity, 10)
        val toolbar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(surfaceColor)
            setPadding(padH, padV, padH, padV)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        val divider = View(activity).apply {
            setBackgroundColor(dividerColor)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                maxOf(1, dp(activity, 1))
            )
        }

        fun makeActionBtn(label: String, primary: Boolean = false): Button {
            return Button(activity).apply {
                text = label
                isAllCaps = false
                setTypeface(typeface, Typeface.BOLD)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                setTextColor(if (primary) Color.WHITE else textColor)
                val bg = GradientDrawable().apply {
                    cornerRadius = dp(activity, 10).toFloat()
                    setColor(if (primary) accentColor else softColor)
                }
                background = bg
                stateListAnimator = null
                minWidth = 0
                minimumWidth = 0
                minHeight = dp(activity, 36)
                minimumHeight = dp(activity, 36)
                setPadding(dp(activity, 12), dp(activity, 4), dp(activity, 12), dp(activity, 4))
            }
        }

        val backBtn = makeActionBtn("取消")
        val uaBtn = makeActionBtn("桌面版")
        val saveBtn = makeActionBtn("保存并关闭", primary = isCustom)

        fun styleSaveButton(ready: Boolean) {
            saveBtn.setTextColor(if (ready) Color.WHITE else mutedColor)
            saveBtn.background = GradientDrawable().apply {
                cornerRadius = dp(activity, 10).toFloat()
                setColor(if (ready) accentColor else softColor)
            }
        }
        styleSaveButton(false)

        val titleCol = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(activity, 10)
                marginEnd = dp(activity, 8)
            }
        }
        val titleView = TextView(activity).apply {
            text = siteName
            setTextColor(textColor)
            setTypeface(typeface, Typeface.BOLD)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        val statusView = TextView(activity).apply {
            text = "未登录 · 请在下方完成登录"
            setTextColor(mutedColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        titleCol.addView(titleView)
        titleCol.addView(statusView)

        toolbar.addView(backBtn)
        toolbar.addView(titleCol)
        toolbar.addView(uaBtn, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { marginEnd = dp(activity, 6) })
        toolbar.addView(saveBtn)

        val loginWebView = WebView(activity).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        val mobileUa = cleanMobileUserAgent(loginWebView.settings.userAgentString)
        var desktopMode = false

        loginWebView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = mobileUa
        }
        val cm = CookieManager.getInstance()
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(loginWebView, true)

        val visitedUrls = CopyOnWriteArraySet<String>()
        val handler = Handler(Looper.getMainLooper())
        var finished = false
        var explicitSave = false
        var explicitCancel = false
        var capturedFaviconDataUrl: String? = null

        fun refreshStatusUi(warning: String = "") {
            if (finished) return
            val (cookies, hasAuth) = extractSiteCookies(siteId, domains, visitedUrls, authCookies)
            val count = cookies.length()
            if (warning.isNotEmpty()) {
                statusView.text = warning
                statusView.setTextColor(warnColor)
                return
            }
            if (!isCustom) {
                if (hasAuth) {
                    statusView.text = "已检测到登录 ($count Cookies)"
                    statusView.setTextColor(greenColor)
                    styleSaveButton(true)
                } else {
                    statusView.text = "未登录 · 请在下方完成登录"
                    statusView.setTextColor(mutedColor)
                    styleSaveButton(false)
                }
            } else {
                if (count > 0) {
                    statusView.text = "请登录后点“保存并关闭” ($count Cookies)"
                    statusView.setTextColor(mutedColor)
                    styleSaveButton(true)
                } else {
                    statusView.text = "未登录 · 请在下方完成登录"
                    statusView.setTextColor(mutedColor)
                    styleSaveButton(false)
                }
            }
        }

        val poller = object : Runnable {
            override fun run() {
                if (finished) return
                refreshStatusUi()
                handler.postDelayed(this, 1500L)
            }
        }

        fun finishAndReport() {
            if (finished) return
            finished = true
            handler.removeCallbacks(poller)
            val (cookies, hasAuth) = if (explicitCancel) {
                JSONArray() to false
            } else {
                extractSiteCookies(siteId, domains, visitedUrls, authCookies)
            }
            val shouldSave = !explicitCancel && if (isCustom) {
                explicitSave && cookies.length() > 0
            } else {
                hasAuth
            }
            runCatching {
                loginWebView.stopLoading()
                (loginWebView.parent as? ViewGroup)?.removeView(loginWebView)
                loginWebView.destroy()
            }
            onComplete(if (shouldSave) cookies else JSONArray(), hasAuth, shouldSave, capturedFaviconDataUrl)
        }

        loginWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url?.toString() ?: return false
                if (url.startsWith("http://", ignoreCase = true) || url.startsWith("https://", ignoreCase = true)) {
                    visitedUrls.add(url)
                    return false
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (!url.isNullOrBlank()) visitedUrls.add(url)
                refreshStatusUi()
            }
        }
        loginWebView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedIcon(view: WebView?, icon: Bitmap?) {
                super.onReceivedIcon(view, icon)
                if (!isCustom || icon == null || icon.isRecycled || icon.width <= 0 || icon.height <= 0) return
                runCatching {
                    val maxDim = maxOf(icon.width, icon.height)
                    val target = if (maxDim > 96) {
                        val scale = 96f / maxDim.toFloat()
                        Bitmap.createScaledBitmap(
                            icon,
                            maxOf(1, (icon.width * scale).toInt()),
                            maxOf(1, (icon.height * scale).toInt()),
                            true
                        )
                    } else icon
                    val baos = ByteArrayOutputStream()
                    target.compress(Bitmap.CompressFormat.PNG, 100, baos)
                    if (target !== icon) target.recycle()
                    val bytes = baos.toByteArray()
                    if (bytes.isNotEmpty() && bytes.size <= 128 * 1024) {
                        capturedFaviconDataUrl = "data:image/png;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
                    }
                }
            }
        }

        backBtn.setOnClickListener {
            explicitCancel = true
            dialog.dismiss()
        }
        uaBtn.setOnClickListener {
            desktopMode = !desktopMode
            uaBtn.text = if (desktopMode) "移动版" else "桌面版"
            loginWebView.settings.userAgentString = if (desktopMode) DESKTOP_UA else mobileUa
            loginWebView.reload()
        }
        saveBtn.setOnClickListener {
            val (cookies, hasAuth) = extractSiteCookies(siteId, domains, visitedUrls, authCookies)
            if (!isCustom && !hasAuth) {
                refreshStatusUi("尚未检测到登录状态，请先完成登录")
                return@setOnClickListener
            }
            if (isCustom && cookies.length() == 0) {
                refreshStatusUi("尚未获取到登录 Cookie，请先完成登录")
                return@setOnClickListener
            }
            explicitSave = true
            dialog.dismiss()
        }
        dialog.setOnDismissListener {
            finishAndReport()
        }

        root.addView(toolbar)
        root.addView(divider)
        root.addView(loginWebView)
        dialog.setContentView(root)
        dialog.window?.let { win ->
            win.setLayout(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT
            )
            WindowCompat.setDecorFitsSystemWindows(win, false)
            val controller = WindowInsetsControllerCompat(win, win.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val sys = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(sys.left, sys.top, sys.right, maxOf(sys.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        val startUrl = if (alreadyLoggedIn && homeUrl.isNotBlank()) homeUrl else loginUrl.ifBlank { homeUrl }
        if (startUrl.isNotBlank()) {
            visitedUrls.add(startUrl)
            loginWebView.loadUrl(startUrl)
        }
        dialog.show()
        handler.postDelayed(poller, 1500L)
    }
}
