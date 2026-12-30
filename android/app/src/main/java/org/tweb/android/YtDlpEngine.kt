package org.tweb.android

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Base64
import android.webkit.MimeTypeMap
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Self-contained Android yt-dlp engine backed by bundled youtubedl-android (Python + latest yt-dlp + FFmpeg + QuickJS).
 * Mirrors desktop/tools/ytdlp.cjs and desktop/tools/contract.cjs 1:1.
 * Default output directory is public Download/ytdlp (auto-created via MediaStore.Downloads on API 29+).
 * Never inherits host environment or external config files.
 */
class YtDlpEngine(
    private val context: Context,
    private val db: DriveStorageDb
) {
    companion object {
        private const val MAX_TASKS = 200
        private const val MAX_LOGS = 80
        private const val PROGRESS_PREFIX = "TWEB_PROG:"
        private const val FINAL_PREFIX = "TWEB_FINAL:"
        private const val SOURCE_PREFIX = "TWEB_SOURCE:"
        private val ACTIVE = setOf("queued", "fetching", "downloading", "processing", "uploading", "sending")
        private const val YTDLP_SUBFOLDER = "ytdlp"

        private val COMPOUND_TLDS = setOf(
            "co.uk", "org.uk", "ac.uk", "co.jp", "ne.jp", "or.jp", "ac.jp",
            "com.cn", "net.cn", "org.cn", "gov.cn", "com.tw", "com.hk",
            "com.au", "com.br", "co.kr", "co.in", "com.sg", "com.my"
        )

        fun extractRootDomain(hostname: String): String {
            val host = hostname.trim().lowercase().trim('.')
            if (host.isEmpty()) return ""
            if (Regex("^\\d+\\.\\d+\\.\\d+\\.\\d+$").matches(host) || host.contains(':')) return host
            val parts = host.split('.').filter { it.isNotEmpty() }
            if (parts.size <= 2) return parts.joinToString(".")
            val lastTwo = parts.takeLast(2).joinToString(".")
            return if (lastTwo in COMPOUND_TLDS && parts.size >= 3) {
                parts.takeLast(3).joinToString(".")
            } else lastTwo
        }

        private fun hostMatchesDomain(hostname: String, domain: String): Boolean {
            val h = hostname.trim().lowercase().trim('.')
            val d = domain.trim().lowercase().trim('.')
            if (h.isEmpty() || d.isEmpty()) return false
            return h == d || h.endsWith(".$d")
        }

        private data class SitePreset(
            val id: String,
            val name: String,
            val loginUrl: String,
            val homeUrl: String,
            val domains: List<String>,
            val authCookies: List<String>,
            val tier: String,
            val color: String
        )

        private val SITE_PRESETS = listOf(
            SitePreset(
                "youtube", "YouTube",
                "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
                "https://www.youtube.com/",
                listOf("youtube.com", "youtu.be", "music.youtube.com", "google.com", "googlevideo.com"),
                listOf("SAPISID", "__Secure-3PAPISID", "SSID", "HSID"),
                "primary", "#ff0033"
            ),
            SitePreset(
                "bilibili", "Bilibili",
                "https://passport.bilibili.com/login",
                "https://www.bilibili.com/",
                listOf("bilibili.com", "b23.tv", "bilivideo.com", "bilivideo.cn"),
                listOf("SESSDATA", "DedeUserID"),
                "primary", "#fb7299"
            ),
            SitePreset(
                "douyin", "Douyin",
                "https://www.douyin.com/",
                "https://www.douyin.com/",
                listOf("douyin.com", "iesdouyin.com"),
                listOf("sessionid", "sessionid_ss", "sid_guard", "uid_tt"),
                "primary", "#111827"
            ),
            SitePreset(
                "xiaohongshu", "Xiaohongshu",
                "https://www.xiaohongshu.com/",
                "https://www.xiaohongshu.com/",
                listOf("xiaohongshu.com", "xhslink.com"),
                listOf("id_token", "customer-sso-sid", "web_session"),
                "primary", "#ff2442"
            ),
            SitePreset(
                "instagram", "Instagram",
                "https://www.instagram.com/accounts/login/",
                "https://www.instagram.com/",
                listOf("instagram.com"),
                listOf("sessionid", "ds_user_id"),
                "primary", "#e1306c"
            ),
            SitePreset(
                "x", "X (Twitter)",
                "https://x.com/i/flow/login",
                "https://x.com/home",
                listOf("x.com", "twitter.com"),
                listOf("auth_token"),
                "primary", "#0f1419"
            ),
            SitePreset(
                "tiktok", "TikTok",
                "https://www.tiktok.com/login",
                "https://www.tiktok.com/",
                listOf("tiktok.com"),
                listOf("sessionid", "sessionid_ss", "sid_tt", "uid_tt"),
                "more", "#010101"
            ),
            SitePreset(
                "facebook", "Facebook",
                "https://www.facebook.com/login/",
                "https://www.facebook.com/",
                listOf("facebook.com", "fb.watch", "fb.com"),
                listOf("c_user", "xs"),
                "more", "#1877f2"
            ),
            SitePreset(
                "weibo", "Weibo",
                "https://passport.weibo.com/sso/signin?url=https%3A%2F%2Fweibo.com%2F",
                "https://weibo.com/",
                listOf("weibo.com", "weibo.cn"),
                listOf("SSOLoginState", "SCF", "ALF"),
                "more", "#e6162d"
            ),
            SitePreset(
                "twitch", "Twitch",
                "https://www.twitch.tv/login",
                "https://www.twitch.tv/",
                listOf("twitch.tv"),
                listOf("auth-token"),
                "more", "#9146ff"
            ),
            SitePreset(
                "niconico", "Niconico",
                "https://account.nicovideo.jp/login",
                "https://www.nicovideo.jp/",
                listOf("nicovideo.jp", "nico.ms"),
                listOf("user_session"),
                "more", "#252525"
            ),
            SitePreset(
                "reddit", "Reddit",
                "https://www.reddit.com/login/",
                "https://www.reddit.com/",
                listOf("reddit.com", "redd.it"),
                listOf("reddit_session"),
                "more", "#ff4500"
            ),
            SitePreset(
                "vimeo", "Vimeo",
                "https://vimeo.com/log_in",
                "https://vimeo.com/",
                listOf("vimeo.com"),
                listOf("vimeo"),
                "more", "#1ab7ea"
            )
        )

        fun hasSiteAuthCookie(
            siteId: String,
            domains: List<String>,
            authCookieNames: List<String>,
            cookies: JSONArray?
        ): Boolean {
            if (cookies == null || cookies.length() == 0) return false
            if (authCookieNames.isEmpty()) return cookies.length() > 0
            val authSet = authCookieNames.map { it.lowercase() }.toSet()
            val idLower = siteId.lowercase()
            val nowSec = System.currentTimeMillis() / 1000L
            for (i in 0 until cookies.length()) {
                val c = cookies.optJSONObject(i) ?: continue
                val name = c.optString("name", "").trim()
                val value = c.optString("value", "").trim()
                if (name.isEmpty() || value.isEmpty() || value == "deleted" || value == "\"\"" || value == "null" || value == "undefined") continue
                val exp = c.optLong("expirationDate", 0L)
                if (exp > 0L && exp < nowSec) continue
                if (!authSet.contains(name.lowercase())) continue
                val cDomain = c.optString("domain", "")
                if (domains.isNotEmpty() && cDomain.isNotEmpty() && domains.none { hostMatchesDomain(cDomain, it) }) continue
                if (idLower == "xiaohongshu" && name.equals("web_session", ignoreCase = true) && !value.startsWith("04")) {
                    continue
                }
                if (idLower == "niconico" && name.equals("user_session", ignoreCase = true) && value.length < 12) {
                    continue
                }
                return true
            }
            return false
        }
    }

    private val dataDir = File(db.dataDir, "Tools/YtDlp").apply { mkdirs() }
    private val cacheDir = db.cacheYtDlpDir.apply { mkdirs() }
    private val ytdlpCacheDir = File(cacheDir, "yt-dlp").apply { mkdirs() }
    private val stagingDir = File(cacheDir, "Staging").apply { mkdirs() }
    private val tempDir = File(cacheDir, "Temp").apply { mkdirs() }
    private val loginDir = File(db.loginDir, "YtDlp").apply { mkdirs() }
    private val cookiesRootDir = File(loginDir, "Cookies").apply { mkdirs() }
    private val siteCookiesDir = File(cookiesRootDir, "sites").apply { mkdirs() }
    private val manualCookiesFile = File(cookiesRootDir, "manual.txt")
    private val accountsFile = File(loginDir, "accounts.json")
    private val configFile = File(dataDir, "config.json")
    private val historyFile = File(dataDir, "tasks.json")

    private val publicDownloadsYtdlpDir: File = File(
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
        YTDLP_SUBFOLDER
    )
    private val fallbackPrivateYtdlpDir: File = File(db.downloadsDir, YTDLP_SUBFOLDER).apply { mkdirs() }
    private val defaultDownloadDirDisplay: String get() = publicDownloadsYtdlpDir.absolutePath

    private val initLock = Any()
    @Volatile private var initialized = false
    @Volatile private var initError: String? = null
    @Volatile private var ffmpegReady = false
    @Volatile private var quickJsPath: String? = null
    @Volatile private var cachedYtDlpVersion: String? = null
    @Volatile private var cachedFfmpegVersion: String? = null
    @Volatile private var cachedQuickJsVersion: String? = null

    private val stateLock = Any()
    private var config: JSONObject = loadConfig()
    private var accountsState: JSONObject = loadAccountsState()
    private val tasks = mutableListOf<JSONObject>()
    private val activeTasks = ConcurrentHashMap<String, Boolean>() // taskId -> cancelled
    private data class Prefix(val file: File, val size: Long, val name: String)
    private val prefixes = ConcurrentHashMap<String, Prefix>()
    private val workerPool = Executors.newCachedThreadPool()
    private val thumbClient = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    init {
        runCatching { publicDownloadsYtdlpDir.mkdirs() }
        loadTasks()
    }

    private fun defaultConfig(): JSONObject = JSONObject().apply {
        put("downloadDir", "")
        put("mode", "video")
        put("quality", "best")
        put("videoContainer", "mp4")
        put("audioFormat", "mp3")
        put("subtitles", "none")
        put("embedSubtitles", false)
        put("embedThumbnail", false)
        put("embedMetadata", true)
        put("maxConcurrent", 2)
        put("proxyMode", "none")
        put("proxyUrl", "")
        put("cookieSource", "auto")
        put("cookiesText", "")
        put("filenameTemplate", "")
    }

    private fun sanitizeConfig(raw: JSONObject?): JSONObject {
        val src = raw ?: JSONObject()
        val qualities = setOf("best", "2160", "1440", "1080", "720", "480", "360")
        val containers = setOf("mp4", "mkv", "webm", "auto")
        val audioFormats = setOf("mp3", "m4a", "opus", "flac", "wav", "best")
        val subtitleModes = setOf("none", "zh-en", "all")
        val cookieSources = setOf("auto", "sites", "manual", "none")
        val quality = src.optString("quality", "best").let { if (it in qualities) it else "best" }
        val container = src.optString("videoContainer", "mp4").let { if (it in containers) it else "mp4" }
        val audio = src.optString("audioFormat", "mp3").let { if (it in audioFormats) it else "mp3" }
        val subs = src.optString("subtitles", "none").let { if (it in subtitleModes) it else "none" }
        val cookieSource = src.optString("cookieSource", "auto").let { if (it in cookieSources) it else "auto" }
        val maxConcurrent = src.optInt("maxConcurrent", 2).coerceIn(1, 5)
        return JSONObject().apply {
            put("downloadDir", src.optString("downloadDir", "").trim())
            put("mode", if (src.optString("mode") == "audio") "audio" else "video")
            put("quality", quality)
            put("videoContainer", container)
            put("audioFormat", audio)
            put("subtitles", subs)
            put("embedSubtitles", src.optBoolean("embedSubtitles", false))
            put("embedThumbnail", src.optBoolean("embedThumbnail", false))
            put("embedMetadata", src.optBoolean("embedMetadata", true))
            put("maxConcurrent", maxConcurrent)
            put("proxyMode", if (src.optString("proxyMode") == "custom") "custom" else "none")
            put("proxyUrl", src.optString("proxyUrl", "").trim())
            put("cookieSource", cookieSource)
            put("cookiesText", src.optString("cookiesText", ""))
            put("filenameTemplate", src.optString("filenameTemplate", "").trim().take(180))
        }
    }

    private fun safeSiteKey(siteId: String): String {
        return siteId.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(64).ifEmpty { "site" }
    }

    private fun writeAtomicText(file: File, text: String) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, "${file.name}.${UUID.randomUUID().toString().take(8)}.tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) {
            file.writeText(text)
            tmp.delete()
        }
    }

    private fun readManualCookies(): String {
        return runCatching {
            if (manualCookiesFile.exists()) manualCookiesFile.readText() else ""
        }.getOrDefault("")
    }

    private fun writeManualCookies(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) {
            runCatching { manualCookiesFile.delete() }
        } else {
            runCatching { writeAtomicText(manualCookiesFile, "$trimmed\n") }
        }
    }

    private fun siteNetscapeFile(siteId: String): File = File(siteCookiesDir, "${safeSiteKey(siteId)}.txt")
    private fun siteJsonFile(siteId: String): File = File(siteCookiesDir, "${safeSiteKey(siteId)}.json")

    private fun loadAccountsState(): JSONObject {
        return runCatching {
            if (accountsFile.exists()) {
                val parsed = JSONObject(accountsFile.readText())
                if (!parsed.has("sites")) parsed.put("sites", JSONObject())
                if (!parsed.has("customSites")) parsed.put("customSites", JSONArray())
                parsed
            } else {
                JSONObject().put("sites", JSONObject()).put("customSites", JSONArray())
            }
        }.getOrElse {
            JSONObject().put("sites", JSONObject()).put("customSites", JSONArray())
        }
    }

    private fun saveAccountsStateLocked() {
        runCatching { writeAtomicText(accountsFile, accountsState.toString(2)) }
    }

    private fun formatNetscapeCookies(cookies: JSONArray): String {
        val sb = StringBuilder()
        sb.append("# Netscape HTTP Cookie File\n")
        sb.append("# Generated by tgwebk yt-dlp\n\n")
        val seen = HashSet<String>()
        for (i in 0 until cookies.length()) {
            val c = cookies.optJSONObject(i) ?: continue
            val rawDomain = c.optString("domain", "").trim().replace(Regex("[\\r\\n\\t]"), "")
            val name = c.optString("name", "").replace(Regex("[\\r\\n\\t]"), "")
            val value = c.optString("value", "").replace(Regex("[\\r\\n\\t]"), "")
            if (rawDomain.isEmpty() || name.isEmpty()) continue
            val includeSub = rawDomain.startsWith(".") || !c.optBoolean("hostOnly", true)
            val domain = if (includeSub) {
                if (rawDomain.startsWith(".")) rawDomain else ".$rawDomain"
            } else rawDomain
            val pathStr = c.optString("path", "/").replace(Regex("[\\r\\n\\t]"), "").ifEmpty { "/" }
            val secure = if (c.optBoolean("secure", false)) "TRUE" else "FALSE"
            val exp = c.optLong("expirationDate", 0L).let { if (it > 0L) it.toString() else "0" }
            val dedupeKey = "$domain\t$pathStr\t$name"
            if (!seen.add(dedupeKey)) continue
            sb.append("$domain\t${if (includeSub) "TRUE" else "FALSE"}\t$pathStr\t$secure\t$exp\t$name\t$value\n")
        }
        return sb.toString()
    }

    private fun buildSiteListLocked(): JSONArray {
        val sitesMap = accountsState.optJSONObject("sites") ?: JSONObject()
        val customArr = accountsState.optJSONArray("customSites") ?: JSONArray()
        val result = JSONArray()

        fun appendSite(
            id: String, name: String, loginUrl: String, homeUrl: String,
            domains: List<String>, authCookies: List<String>, tier: String, color: String, custom: Boolean,
            iconDataUrl: String? = null
        ) {
            val st = sitesMap.optJSONObject(id)
            val f = siteNetscapeFile(id)
            var loggedIn = f.exists() && f.length() > 0L
            var authValid = st?.optBoolean("hasAuthCookie", false) ?: false
            val manualImport = st?.optBoolean("manualImport", false) ?: false
            if (loggedIn && !custom && !manualImport) {
                val jf = siteJsonFile(id)
                val savedArr = runCatching { if (jf.exists()) JSONArray(jf.readText()) else null }.getOrNull()
                if (savedArr != null && savedArr.length() > 0) {
                    authValid = hasSiteAuthCookie(id, domains, authCookies, savedArr)
                    if (!authValid) loggedIn = false
                } else if (!authValid) {
                    loggedIn = false
                }
            }
            result.put(JSONObject().apply {
                put("id", id)
                put("name", name)
                put("loginUrl", loginUrl)
                put("homeUrl", homeUrl)
                put("domains", JSONArray(domains))
                put("authCookies", JSONArray(authCookies))
                put("tier", tier)
                put("color", color)
                if (!iconDataUrl.isNullOrBlank() && iconDataUrl.startsWith("data:image/")) {
                    put("iconDataUrl", iconDataUrl)
                }
                put("custom", custom)
                put("loggedIn", loggedIn)
                put("enabled", st?.optBoolean("enabled", true) ?: true)
                put("hasAuthCookie", if (loggedIn) authValid else false)
                put("cookieCount", if (loggedIn) (st?.optInt("cookieCount", 0) ?: 0) else 0)
                val updatedAt = st?.optLong("updatedAt", 0L) ?: 0L
                if (loggedIn && updatedAt > 0L) put("updatedAt", updatedAt)
            })
        }

        for (p in SITE_PRESETS) {
            appendSite(p.id, p.name, p.loginUrl, p.homeUrl, p.domains, p.authCookies, p.tier, p.color, false)
        }
        for (i in 0 until customArr.length()) {
            val c = customArr.optJSONObject(i) ?: continue
            val id = c.optString("id", "").trim()
            val loginUrl = c.optString("loginUrl", "").trim()
            val dArr = c.optJSONArray("domains") ?: continue
            val domains = mutableListOf<String>()
            for (j in 0 until dArr.length()) {
                dArr.optString(j).takeIf { it.isNotBlank() }?.let { domains.add(it) }
            }
            if (id.isEmpty() || loginUrl.isEmpty() || domains.isEmpty()) continue
            appendSite(
                id,
                c.optString("name", domains[0]).ifBlank { domains[0] },
                loginUrl,
                c.optString("homeUrl", loginUrl).ifBlank { loginUrl },
                domains,
                emptyList(),
                "custom",
                c.optString("color", "#3390ec").ifBlank { "#3390ec" },
                true,
                c.optString("iconDataUrl", "").takeIf { it.startsWith("data:image/") }
            )
        }
        return result
    }

    fun listSites(): JSONObject = synchronized(stateLock) {
        JSONObject().apply {
            put("sites", buildSiteListLocked())
            put("supportsInAppLogin", true)
            put("paths", JSONObject().apply {
                put("loginDir", loginDir.absolutePath)
                put("cookiesDir", cookiesRootDir.absolutePath)
                put("cacheDir", cacheDir.absolutePath)
            })
        }
    }

    fun getSiteForLogin(siteId: String): Pair<JSONObject, JSONArray>? = synchronized(stateLock) {
        val sites = buildSiteListLocked()
        var found: JSONObject? = null
        for (i in 0 until sites.length()) {
            val item = sites.optJSONObject(i)
            if (item?.optString("id") == siteId) {
                found = item
                break
            }
        }
        val site = found ?: return@synchronized null
        val savedJson = runCatching {
            val jf = siteJsonFile(siteId)
            if (jf.exists()) JSONArray(jf.readText()) else JSONArray()
        }.getOrElse { JSONArray() }
        JSONObject(site.toString()) to savedJson
    }

    fun saveSiteLoginCookies(
        siteId: String,
        cookies: JSONArray,
        hasAuthCookie: Boolean,
        saved: Boolean,
        faviconDataUrl: String? = null
    ): JSONObject {
        var domainsToClear: List<String> = emptyList()
        val res = synchronized(stateLock) {
            val existingList = buildSiteListLocked()
            var targetSite: JSONObject? = null
            for (i in 0 until existingList.length()) {
                val item = existingList.optJSONObject(i)
                if (item?.optString("id") == siteId) {
                    targetSite = item
                    break
                }
            }
            val isCustom = targetSite?.optBoolean("custom", false) ?: false
            val wasLoggedIn = targetSite?.optBoolean("loggedIn", false) ?: false
            if (isCustom && !faviconDataUrl.isNullOrBlank() && faviconDataUrl.startsWith("data:image/")) {
                val customArr = accountsState.optJSONArray("customSites")
                if (customArr != null) {
                    for (i in 0 until customArr.length()) {
                        val entry = customArr.optJSONObject(i)
                        if (entry?.optString("id") == siteId) {
                            entry.put("iconDataUrl", faviconDataUrl)
                            saveAccountsStateLocked()
                            break
                        }
                    }
                }
            }
            val domains = mutableListOf<String>()
            targetSite?.optJSONArray("domains")?.let { arr ->
                for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let { domains.add(it) }
            }
            val authNames = mutableListOf<String>()
            targetSite?.optJSONArray("authCookies")?.let { arr ->
                for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let { authNames.add(it) }
            }
            val authDetected = if (isCustom) cookies.length() > 0 else hasSiteAuthCookie(siteId, domains, authNames, cookies)
            val shouldSave = saved && cookies.length() > 0 && (isCustom || authDetected)
            if (shouldSave) {
                val netscape = formatNetscapeCookies(cookies)
                writeAtomicText(siteNetscapeFile(siteId), netscape)
                writeAtomicText(siteJsonFile(siteId), cookies.toString())
                val sitesMap = accountsState.optJSONObject("sites") ?: JSONObject().also { accountsState.put("sites", it) }
                sitesMap.put(siteId, JSONObject().apply {
                    put("enabled", true)
                    put("loggedIn", true)
                    put("hasAuthCookie", authDetected)
                    put("manualImport", false)
                    put("cookieCount", cookies.length())
                    put("updatedAt", System.currentTimeMillis())
                })
                saveAccountsStateLocked()
            } else if (!wasLoggedIn) {
                domainsToClear = domains
            }
            val sites = buildSiteListLocked()
            var updatedSite: JSONObject? = null
            for (i in 0 until sites.length()) {
                val item = sites.optJSONObject(i)
                if (item?.optString("id") == siteId) {
                    updatedSite = item
                    break
                }
            }
            JSONObject().apply {
                put("ok", true)
                put("saved", shouldSave)
                put("cancelled", !shouldSave)
                if (updatedSite != null) put("site", updatedSite)
                put("sites", sites)
            }
        }
        if (domainsToClear.isNotEmpty()) {
            runCatching { SiteLoginDialog.clearSiteWebCookies(domainsToClear) }
        }
        return res
    }

    private fun parseSiteCookiesInput(rawText: String, domains: List<String>): JSONArray {
        val text = rawText.trim()
        if (text.isEmpty()) return JSONArray()
        val defaultDomainRaw = domains.firstOrNull()?.trim()?.trimStart('.').orEmpty()
        val defaultDomain = if (defaultDomainRaw.isNotEmpty()) ".$defaultDomainRaw" else ""
        val defaultExp = (System.currentTimeMillis() / 1000L) + 180L * 24L * 3600L
        val deduped = LinkedHashMap<String, JSONObject>()

        fun pushCookie(
            rawName: String,
            rawValue: String,
            rawDomain: String,
            hostOnly: Boolean?,
            rawPath: String?,
            secure: Boolean?,
            httpOnly: Boolean,
            rawExp: Long?
        ) {
            val name = rawName.trim().replace(Regex("[\\r\\n\\t]"), "")
            val value = rawValue.trim().replace(Regex("[\\r\\n\\t]"), "")
            var domain = rawDomain.ifBlank { defaultDomain }.trim().replace(Regex("[\\r\\n\\t]"), "")
            if (name.isEmpty() || domain.isEmpty()) return
            val isHostOnly = hostOnly ?: !domain.startsWith(".")
            if (!isHostOnly && !domain.startsWith(".")) domain = ".$domain"
            val pathStr = rawPath?.trim()?.replace(Regex("[\\r\\n\\t]"), "")?.ifEmpty { "/" } ?: "/"
            val isSecure = secure ?: true
            val exp = when {
                rawExp != null && rawExp > 1_000_000_000_000L -> rawExp / 1000L
                rawExp != null && rawExp > 0L -> rawExp
                else -> defaultExp
            }
            val key = "${domain.lowercase()}|$pathStr|$name"
            deduped[key] = JSONObject().apply {
                put("name", name)
                put("value", value)
                put("domain", domain)
                put("hostOnly", isHostOnly)
                put("path", pathStr)
                put("secure", isSecure)
                put("httpOnly", httpOnly)
                put("expirationDate", exp)
            }
        }

        // 1. JSON array or {cookies: [...]}
        if (text.startsWith("[") || text.startsWith("{")) {
            runCatching {
                val arr = if (text.startsWith("[")) JSONArray(text) else JSONObject(text).optJSONArray("cookies")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val expVal = when {
                            obj.has("expirationDate") -> obj.optDouble("expirationDate", 0.0).toLong()
                            obj.has("expiry") -> obj.optDouble("expiry", 0.0).toLong()
                            obj.has("expires") -> obj.optDouble("expires", 0.0).toLong()
                            else -> 0L
                        }
                        pushCookie(
                            obj.optString("name", ""),
                            obj.optString("value", ""),
                            obj.optString("domain", ""),
                            if (obj.has("hostOnly")) obj.optBoolean("hostOnly") else null,
                            obj.optString("path", "/"),
                            if (obj.has("secure")) obj.optBoolean("secure") else null,
                            obj.optBoolean("httpOnly", false),
                            if (expVal > 0L) expVal else null
                        )
                    }
                }
            }
            if (deduped.isNotEmpty()) {
                return JSONArray().apply { deduped.values.forEach { put(it) } }
            }
        }

        // 2. Netscape cookies.txt (7 tab-separated columns, supporting #HttpOnly_ prefix)
        var foundNetscape = false
        for (rawLine in text.split(Regex("\\r?\\n"))) {
            var line = rawLine.trim()
            if (line.isEmpty()) continue
            var httpOnly = false
            if (line.startsWith("#HttpOnly_")) {
                httpOnly = true
                line = line.removePrefix("#HttpOnly_")
            } else if (line.startsWith("#")) {
                continue
            }
            val cols = line.split('\t')
            if (cols.size >= 7) {
                foundNetscape = true
                val dom = cols[0].trim()
                val includeSub = cols[1].trim().equals("TRUE", ignoreCase = true)
                val p = cols[2].trim().ifEmpty { "/" }
                val sec = cols[3].trim().equals("TRUE", ignoreCase = true)
                val exp = cols[4].trim().toLongOrNull()
                val name = cols[5].trim()
                val value = cols.drop(6).joinToString("\t").trim()
                pushCookie(
                    name,
                    value,
                    if (includeSub && !dom.startsWith(".")) ".$dom" else dom,
                    !includeSub,
                    p,
                    sec,
                    httpOnly,
                    exp
                )
            }
        }
        if (foundNetscape && deduped.isNotEmpty()) {
            return JSONArray().apply { deduped.values.forEach { put(it) } }
        }

        // 3. HTTP Cookie header / key=value pairs
        if (defaultDomain.isNotEmpty()) {
            val skipAttrs = setOf("path", "domain", "expires", "max-age", "samesite", "secure", "httponly", "priority", "partitioned")
            val cleaned = text
                .replace(Regex("^\\s*cookie\\s*:\\s*", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\r?\\n"), "; ")
            for (part in cleaned.split(';')) {
                val seg = part.trim()
                val eq = seg.indexOf('=')
                if (eq <= 0) continue
                val name = seg.substring(0, eq).trim()
                val value = seg.substring(eq + 1).trim()
                if (name.isEmpty() || name.any { it.isWhitespace() } || name.lowercase() in skipAttrs) continue
                pushCookie(name, value, defaultDomain, false, "/", true, false, defaultExp)
            }
        }

        return JSONArray().apply { deduped.values.forEach { put(it) } }
    }

    fun importSiteCookies(siteId: String, cookiesText: String): JSONObject {
        var domainsToClear: List<String> = emptyList()
        var cookiesToHydrate: JSONArray? = null
        val res = synchronized(stateLock) {
            val existingList = buildSiteListLocked()
            var targetSite: JSONObject? = null
            for (i in 0 until existingList.length()) {
                val item = existingList.optJSONObject(i)
                if (item?.optString("id") == siteId) {
                    targetSite = item
                    break
                }
            }
            if (targetSite == null) return JSONObject().put("error", "Unknown site")
            val domains = mutableListOf<String>()
            targetSite.optJSONArray("domains")?.let { arr ->
                for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let { domains.add(it) }
            }
            val authNames = mutableListOf<String>()
            targetSite.optJSONArray("authCookies")?.let { arr ->
                for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let { authNames.add(it) }
            }
            val cookies = parseSiteCookiesInput(cookiesText, domains)
            if (cookies.length() == 0) {
                return JSONObject().put("error", "No valid cookies found")
            }
            val authDetected = hasSiteAuthCookie(siteId, domains, authNames, cookies)
            val netscape = formatNetscapeCookies(cookies)
            writeAtomicText(siteNetscapeFile(siteId), netscape)
            writeAtomicText(siteJsonFile(siteId), cookies.toString())
            val sitesMap = accountsState.optJSONObject("sites") ?: JSONObject().also { accountsState.put("sites", it) }
            sitesMap.put(siteId, JSONObject().apply {
                put("enabled", true)
                put("loggedIn", true)
                put("hasAuthCookie", authDetected)
                put("manualImport", true)
                put("cookieCount", cookies.length())
                put("updatedAt", System.currentTimeMillis())
            })
            saveAccountsStateLocked()
            domainsToClear = domains
            cookiesToHydrate = cookies

            val sites = buildSiteListLocked()
            var updatedSite: JSONObject? = null
            for (i in 0 until sites.length()) {
                val item = sites.optJSONObject(i)
                if (item?.optString("id") == siteId) {
                    updatedSite = item
                    break
                }
            }
            JSONObject().apply {
                put("ok", true)
                put("saved", true)
                if (updatedSite != null) put("site", updatedSite)
                put("sites", sites)
            }
        }
        if (domainsToClear.isNotEmpty()) {
            runCatching { SiteLoginDialog.clearSiteWebCookies(domainsToClear) }
        }
        cookiesToHydrate?.let {
            runCatching { SiteLoginDialog.hydrateCookies(it) }
        }
        return res
    }

    fun logoutSite(siteId: String): JSONObject {
        val domainsToClear = mutableListOf<String>()
        val result = synchronized(stateLock) {
            val sites = buildSiteListLocked()
            var target: JSONObject? = null
            for (i in 0 until sites.length()) {
                val item = sites.optJSONObject(i)
                if (item?.optString("id") == siteId) {
                    target = item
                    break
                }
            }
            if (target == null) return JSONObject().put("error", "Unknown site")
            val dArr = target.optJSONArray("domains")
            if (dArr != null) {
                for (i in 0 until dArr.length()) {
                    dArr.optString(i).takeIf { it.isNotBlank() }?.let { domainsToClear.add(it) }
                }
            }
            runCatching { siteNetscapeFile(siteId).delete() }
            runCatching { siteJsonFile(siteId).delete() }
            val sitesMap = accountsState.optJSONObject("sites") ?: JSONObject().also { accountsState.put("sites", it) }
            val prevEnabled = sitesMap.optJSONObject(siteId)?.optBoolean("enabled", true) ?: true
            sitesMap.put(siteId, JSONObject().apply {
                put("enabled", prevEnabled)
                put("loggedIn", false)
                put("hasAuthCookie", false)
                put("cookieCount", 0)
                put("updatedAt", 0L)
            })
            saveAccountsStateLocked()
            JSONObject().apply {
                put("ok", true)
                put("sites", buildSiteListLocked())
            }
        }
        if (domainsToClear.isNotEmpty()) {
            runCatching { SiteLoginDialog.clearSiteWebCookies(domainsToClear) }
        }
        return result
    }

    fun setSiteEnabled(siteId: String, enabled: Boolean): JSONObject = synchronized(stateLock) {
        val sites = buildSiteListLocked()
        var found = false
        for (i in 0 until sites.length()) {
            if (sites.optJSONObject(i)?.optString("id") == siteId) {
                found = true
                break
            }
        }
        if (!found) return@synchronized JSONObject().put("error", "Unknown site")
        val sitesMap = accountsState.optJSONObject("sites") ?: JSONObject().also { accountsState.put("sites", it) }
        val entry = sitesMap.optJSONObject(siteId) ?: JSONObject().also { sitesMap.put(siteId, it) }
        entry.put("enabled", enabled)
        saveAccountsStateLocked()
        JSONObject().apply {
            put("ok", true)
            put("sites", buildSiteListLocked())
        }
    }

    fun addCustomSite(payload: JSONObject): JSONObject {
        var rawUrl = payload.optString("url", "").trim()
        if (rawUrl.isEmpty()) return JSONObject().put("error", "Invalid URL")
        if (!rawUrl.startsWith("http://", ignoreCase = true) && !rawUrl.startsWith("https://", ignoreCase = true)) {
            rawUrl = "https://$rawUrl"
        }
        val uri = runCatching { Uri.parse(rawUrl) }.getOrNull()
        val host = uri?.host?.lowercase()?.trim().orEmpty()
        if (!isValidHttpUrl(rawUrl) || host.isEmpty()) return JSONObject().put("error", "Invalid URL")
        val rootDomain = extractRootDomain(host)
        if (rootDomain.isEmpty()) return JSONObject().put("error", "Invalid URL")

        val scheme = uri?.scheme?.lowercase() ?: "https"
        val homeUrl = "$scheme://$host/"
        var effectiveProxy = ""
        val early = synchronized(stateLock) {
            val existingList = buildSiteListLocked()
            for (i in 0 until existingList.length()) {
                val item = existingList.optJSONObject(i) ?: continue
                val dArr = item.optJSONArray("domains") ?: continue
                for (j in 0 until dArr.length()) {
                    if (dArr.optString(j).equals(rootDomain, ignoreCase = true)) {
                        return@synchronized JSONObject().apply {
                            put("ok", true)
                            put("alreadyExists", true)
                            put("site", item)
                            put("sites", existingList)
                        }
                    }
                }
            }
            effectiveProxy = if (config.optString("proxyMode") == "custom") config.optString("proxyUrl", "").trim() else ""
            null
        }
        if (early != null) return early

        val iconDataUrl = fetchSiteFaviconDataUrl(homeUrl, rawUrl, effectiveProxy)

        return synchronized(stateLock) {
            val existingList = buildSiteListLocked()
            for (i in 0 until existingList.length()) {
                val item = existingList.optJSONObject(i) ?: continue
                val dArr = item.optJSONArray("domains") ?: continue
                for (j in 0 until dArr.length()) {
                    if (dArr.optString(j).equals(rootDomain, ignoreCase = true)) {
                        return@synchronized JSONObject().apply {
                            put("ok", true)
                            put("alreadyExists", true)
                            put("site", item)
                            put("sites", existingList)
                        }
                    }
                }
            }

            val slug = rootDomain.replace(Regex("[^a-z0-9-]"), "-").take(48)
            val id = "custom-$slug"
            val name = payload.optString("name", "").trim().take(48).ifEmpty { rootDomain }
            val domains = listOf(rootDomain, host).distinct()
            val customArr = accountsState.optJSONArray("customSites") ?: JSONArray().also { accountsState.put("customSites", it) }
            customArr.put(JSONObject().apply {
                put("id", id)
                put("name", name)
                put("loginUrl", rawUrl)
                put("homeUrl", homeUrl)
                put("domains", JSONArray(domains))
                put("color", "#3390ec")
                if (!iconDataUrl.isNullOrBlank() && iconDataUrl.startsWith("data:image/")) {
                    put("iconDataUrl", iconDataUrl)
                }
            })
            val sitesMap = accountsState.optJSONObject("sites") ?: JSONObject().also { accountsState.put("sites", it) }
            sitesMap.put(id, JSONObject().apply {
                put("enabled", true)
                put("loggedIn", false)
                put("hasAuthCookie", false)
                put("cookieCount", 0)
            })
            saveAccountsStateLocked()
            val sites = buildSiteListLocked()
            var created: JSONObject? = null
            for (i in 0 until sites.length()) {
                val item = sites.optJSONObject(i)
                if (item?.optString("id") == id) {
                    created = item
                    break
                }
            }
            JSONObject().apply {
                put("ok", true)
                if (created != null) put("site", created)
                put("sites", sites)
            }
        }
    }

    fun removeCustomSite(siteId: String): JSONObject {
        logoutSite(siteId)
        return synchronized(stateLock) {
            val customArr = accountsState.optJSONArray("customSites") ?: JSONArray()
            val nextArr = JSONArray()
            var removed = false
            for (i in 0 until customArr.length()) {
                val item = customArr.optJSONObject(i) ?: continue
                if (item.optString("id") == siteId) {
                    removed = true
                } else {
                    nextArr.put(item)
                }
            }
            if (!removed) return@synchronized JSONObject().put("error", "Custom site not found")
            accountsState.put("customSites", nextArr)
            accountsState.optJSONObject("sites")?.remove(siteId)
            saveAccountsStateLocked()
            JSONObject().apply {
                put("ok", true)
                put("sites", buildSiteListLocked())
            }
        }
    }

    fun clearCache(): JSONObject {
        val before = db.measureDirectory(cacheDir).first
        for (sub in listOf("yt-dlp", "Temp", "Cookies")) {
            val target = File(cacheDir, sub)
            if (target.exists()) runCatching { target.deleteRecursively() }
        }
        ytdlpCacheDir.mkdirs()
        tempDir.mkdirs()
        val after = db.measureDirectory(cacheDir).first
        return JSONObject().apply {
            put("ok", true)
            put("clearedBytes", maxOf(0L, before - after))
        }
    }

    private fun loadConfig(): JSONObject {
        return runCatching {
            if (configFile.exists()) {
                val parsed = JSONObject(configFile.readText())
                val sanitized = sanitizeConfig(parsed)
                val legacyCookies = sanitized.optString("cookiesText", "").trim()
                if (legacyCookies.isNotEmpty() && !manualCookiesFile.exists()) {
                    writeManualCookies(legacyCookies)
                }
                sanitized.put("cookiesText", "")
                if (parsed.optString("cookiesText", "").isNotBlank()) {
                    runCatching { configFile.writeText(sanitized.toString(2)) }
                }
                sanitized
            } else defaultConfig()
        }.getOrElse { defaultConfig() }
    }

    private fun saveConfig() {
        runCatching {
            dataDir.mkdirs()
            configFile.writeText(config.toString(2))
        }
    }

    private fun loadTasks() {
        runCatching {
            if (!historyFile.exists()) return
            val arr = JSONArray(historyFile.readText())
            for (i in 0 until minOf(arr.length(), MAX_TASKS)) {
                val item = arr.optJSONObject(i) ?: continue
                val status = item.optString("status")
                if (status in ACTIVE) {
                    if (status == "sending") item.put("error", "Unconfirmed")
                    item.put("status", "cancelled")
                    item.put("speed", 0)
                    item.remove("eta")
                    item.put("stage", "")
                }
                tasks.add(item)
            }
        }
    }

    private fun saveTasksLocked() {
        runCatching {
            dataDir.mkdirs()
            val arr = JSONArray()
            for (i in 0 until minOf(tasks.size, MAX_TASKS)) {
                arr.put(tasks[i])
            }
            historyFile.writeText(arr.toString())
        }
    }

    private fun sha256(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    /**
     * Ensures the extracted yt-dlp binary inside no_backup/youtubedl-android/yt-dlp/yt-dlp
     * always matches our latest bundled R.raw.ytdlp even on in-place APK upgrades.
     */
    private fun syncBundledLatestYtDlp() {
        runCatching {
            val resId = context.resources.getIdentifier("ytdlp", "raw", context.packageName)
            if (resId == 0) return
            val bundledBytes = context.resources.openRawResource(resId).use { it.readBytes() }
            if (bundledBytes.size < 1024 * 1024) return
            val target = File(context.noBackupFilesDir, "youtubedl-android/yt-dlp/yt-dlp")
            target.parentFile?.mkdirs()
            val needsCopy = !target.exists() ||
                target.length() != bundledBytes.size.toLong() ||
                sha256(target.readBytes()) != sha256(bundledBytes)
            if (needsCopy) {
                val tmp = File(target.parentFile, "yt-dlp.tmp")
                tmp.writeBytes(bundledBytes)
                tmp.setExecutable(true, false)
                if (target.exists()) target.delete()
                if (!tmp.renameTo(target)) {
                    target.writeBytes(bundledBytes)
                    tmp.delete()
                }
                target.setExecutable(true, false)
            }
        }
    }

    private fun probeNativeBinaryVersion(binFile: File, args: List<String>, extraLibDirs: List<File> = emptyList(), expectedPrefix: String? = null): String? {
        if (!binFile.exists()) return null
        return runCatching {
            val pb = ProcessBuilder(listOf(binFile.absolutePath) + args)
            pb.redirectErrorStream(true)
            val libPaths = (extraLibDirs.map { it.absolutePath } + context.applicationInfo.nativeLibraryDir)
                .filter { it.isNotBlank() }
                .distinct()
                .joinToString(":")
            pb.environment()["LD_LIBRARY_PATH"] = libPaths
            val proc = pb.start()
            val out = proc.inputStream.bufferedReader().use { it.readText() }
            val finished = proc.waitFor(5, TimeUnit.SECONDS)
            val exitCode = if (finished) proc.exitValue() else -1
            proc.destroy()
            val line = out.lines().firstOrNull {
                val t = it.trim()
                t.isNotEmpty() && !t.startsWith("CANNOT LINK", ignoreCase = true) && !t.startsWith("WARNING:", ignoreCase = true) &&
                    (expectedPrefix == null || t.contains(expectedPrefix, ignoreCase = true))
            }?.trim()?.take(120)
            if (expectedPrefix != null) line else if (exitCode == 0) line else null
        }.getOrNull()
    }

    private fun ensureInitialized(): Boolean {
        if (initialized) return true
        synchronized(initLock) {
            if (initialized) return true
            return try {
                YoutubeDL.getInstance().init(context)
                syncBundledLatestYtDlp()
                ffmpegReady = runCatching {
                    FFmpeg.getInstance().init(context)
                    true
                }.getOrDefault(false)
                quickJsPath = detectBundledQuickJs()
                cachedYtDlpVersion = runCatching {
                    val vReq = YoutubeDLRequest(emptyList()).apply { addOption("--version") }
                    YoutubeDL.getInstance().execute(vReq).out.trim().lines().firstOrNull { it.isNotBlank() }
                }.getOrNull() ?: runCatching { YoutubeDL.getInstance().version(context) }.getOrNull()

                val nativeDir = File(context.applicationInfo.nativeLibraryDir)
                val ffmpegLibDir = File(context.noBackupFilesDir, "youtubedl-android/packages/ffmpeg/usr/lib")
                val pythonLibDir = File(context.noBackupFilesDir, "youtubedl-android/packages/python/usr/lib")
                cachedFfmpegVersion = probeNativeBinaryVersion(
                    File(nativeDir, "libffmpeg.so"),
                    listOf("-version"),
                    listOf(ffmpegLibDir, pythonLibDir),
                    "ffmpeg version"
                )?.let { Regex("ffmpeg\\s+version\\s+([^\\s]+)", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1) ?: it }
                cachedQuickJsVersion = quickJsPath?.let { qjs ->
                    probeNativeBinaryVersion(File(qjs), listOf("-h"), listOf(pythonLibDir), "QuickJS")
                        ?.let { Regex("quickjs\\s+version\\s+([^\\s]+)", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1) ?: it }
                }

                initError = null
                initialized = true
                true
            } catch (e: Throwable) {
                initError = e.message ?: "Failed to initialize bundled yt-dlp"
                false
            }
        }
    }

    private fun detectBundledQuickJs(): String? {
        val nativeDir = File(context.applicationInfo.nativeLibraryDir)
        val candidates = listOf(
            File(nativeDir, "libqjs.so"),
            File(nativeDir, "libquickjs.so"),
            File(context.noBackupFilesDir, "youtubedl-android/packages/quickjs/usr/bin/qjs"),
            File(context.filesDir, "youtubedl-android/packages/quickjs/usr/bin/qjs")
        )
        return candidates.firstOrNull { it.exists() && it.canExecute() }?.absolutePath
            ?: candidates.firstOrNull { it.exists() }?.absolutePath
    }

    private fun isValidHttpUrl(input: String): Boolean {
        val trimmed = input.trim()
        return trimmed.startsWith("http://", ignoreCase = true) ||
            trimmed.startsWith("https://", ignoreCase = true)
    }

    private fun sanitizeFilenameTemplate(raw: String?): String {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty()) return "%(title).120B [%(id)s].%(ext)s"
        val cleaned = value
            .replace('/', '_')
            .replace('\\', '_')
            .replace(Regex("\\.\\.+"), ".")
            .replace(Regex("[<>:\"|?*\\x00-\\x1f]"), "_")
            .replace(Regex("^[._\\s]+"), "")
            .trim()
        return cleaned.ifEmpty { "%(title).120B [%(id)s].%(ext)s" }
    }

    private fun writeTempCookies(text: String?): File? {
        val trimmed = text?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        tempDir.mkdirs()
        val f = File(tempDir, "cookies-${UUID.randomUUID()}.txt")
        f.writeText("$trimmed\n")
        return f
    }

    private fun resolveCookiesForUrl(url: String, explicitCookiesText: String?): File? {
        if (!explicitCookiesText.isNullOrBlank()) {
            return writeTempCookies(explicitCookiesText)
        }
        val source = synchronized(stateLock) { config.optString("cookieSource", "auto") }
        if (source == "none") return null

        if (source == "sites" || source == "auto") {
            val host = runCatching { Uri.parse(url).host?.lowercase()?.trim() }.getOrNull().orEmpty()
            if (host.isNotEmpty()) {
                val matchedId = synchronized(stateLock) {
                    val sites = buildSiteListLocked()
                    var bestId: String? = null
                    var bestLen = -1
                    for (i in 0 until sites.length()) {
                        val s = sites.optJSONObject(i) ?: continue
                        if (!s.optBoolean("loggedIn", false) || !s.optBoolean("enabled", true)) continue
                        val dArr = s.optJSONArray("domains") ?: continue
                        for (j in 0 until dArr.length()) {
                            val d = dArr.optString(j)
                            if (hostMatchesDomain(host, d) && d.length > bestLen) {
                                bestId = s.optString("id")
                                bestLen = d.length
                            }
                        }
                    }
                    bestId
                }
                if (matchedId != null) {
                    val content = runCatching { siteNetscapeFile(matchedId).readText().trim() }.getOrDefault("")
                    if (content.isNotEmpty()) return writeTempCookies(content)
                }
            }
            if (source == "sites") return null
        }

        if (source == "manual" || source == "auto") {
            val manual = readManualCookies().trim()
            if (manual.isNotEmpty()) return writeTempCookies(manual)
        }
        return null
    }

    private fun applyBaseOptions(req: YoutubeDLRequest, proxyOverride: String?, cookiesFile: File?) {
        req.addOption("--ignore-config")
        req.addOption("--no-config-locations")
        req.addOption("--cache-dir", File(cacheDir, "yt-dlp").apply { mkdirs() }.absolutePath)
        req.addOption("--no-color")
        req.addOption("--encoding", "utf-8")
        quickJsPath?.let { qjs ->
            req.addOption("--no-js-runtimes")
            req.addOption("--js-runtimes", "quickjs:$qjs")
        }
        val effectiveProxy = proxyOverride?.trim().takeIf { !it.isNullOrEmpty() }
            ?: synchronized(stateLock) {
                if (config.optString("proxyMode") == "custom") config.optString("proxyUrl").trim() else ""
            }
        // NOTE: YoutubeDLOptions.buildOptions() strips empty string arguments, so only pass --proxy when non-empty.
        if (effectiveProxy.isNotEmpty()) {
            req.addOption("--proxy", effectiveProxy)
        }
        if (cookiesFile != null) {
            req.addOption("--cookies", cookiesFile.absolutePath)
        }
    }

    private fun fetchJsonObject(url: String): JSONObject? {
        return runCatching {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36")
                .header("Referer", "https://www.bilibili.com/")
                .build()
            thumbClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@runCatching null
                val body = resp.body?.string().orEmpty()
                if (body.isBlank()) null else JSONObject(body)
            }
        }.getOrNull()
    }

    private fun enrichBilibiliPlaylist(
        webpageUrl: String,
        entries: JSONArray,
        out: JSONObject,
        effectiveProxy: String
    ) {
        if (effectiveProxy.isNotEmpty() || entries.length() == 0) return
        var needsTitles = false
        for (i in 0 until entries.length()) {
            val t = entries.optJSONObject(i)?.optString("title", "").orEmpty()
            if (t.isEmpty() || Regex("^Item #\\d+$").matches(t)) {
                needsTitles = true
                break
            }
        }
        if (!needsTitles) return

        // Check space.bilibili.com/<mid> FIRST before /video/BV... because space entries point to /video/BV... URLs
        val spaceMatch = Regex("space\\.bilibili\\.com/(\\d+)", RegexOption.IGNORE_CASE).find(webpageUrl)
        if (spaceMatch != null) {
            val mid = spaceMatch.groupValues[1]
            val neededIds = HashSet<String>()
            for (i in 0 until entries.length()) {
                val eid = entries.optJSONObject(i)?.optString("id", "").orEmpty()
                if (eid.isNotEmpty()) neededIds.add(eid)
            }
            val byBv = HashMap<String, JSONObject>()
            var upperName = ""
            var totalCount = 0
            var oid = ""
            val deadline = System.currentTimeMillis() + 4500L

            for (page in 0 until 10) {
                if (System.currentTimeMillis() >= deadline) break
                val apiUrl = if (oid.isNotEmpty()) {
                    "https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=$mid&ps=20&oid=$oid&otype=2"
                } else {
                    "https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=$mid&ps=20"
                }
                val json = fetchJsonObject(apiUrl) ?: break
                if (json.optInt("code", -1) != 0) break
                val data = json.optJSONObject("data") ?: break
                val list = data.optJSONArray("media_list") ?: break
                if (list.length() == 0) break
                if (totalCount == 0) totalCount = data.optInt("total_count", 0)
                for (i in 0 until list.length()) {
                    val item = list.optJSONObject(i) ?: continue
                    val uName = item.optJSONObject("upper")?.optString("name", "").orEmpty().trim()
                    if (upperName.isEmpty() && uName.isNotEmpty()) upperName = uName
                    val bv = item.optString("bv_id", "").trim()
                    if (bv.isNotEmpty()) {
                        byBv[bv] = item
                        neededIds.remove(bv)
                    }
                }
                val lastId = list.optJSONObject(list.length() - 1)?.optString("id", "").orEmpty()
                if (!data.optBoolean("has_more", false) || lastId.isEmpty() || neededIds.isEmpty()) break
                oid = lastId
            }

            for (i in 0 until entries.length()) {
                val entry = entries.optJSONObject(i) ?: continue
                val eid = entry.optString("id", "")
                val hit = if (eid.isNotEmpty()) byBv[eid] else null
                if (hit != null) {
                    val t = hit.optString("title", "").trim()
                    if (t.isNotEmpty()) entry.put("title", t)
                    val dur = hit.optDouble("duration", 0.0)
                    if (dur > 0.0) entry.put("duration", dur)
                    val u = hit.optJSONObject("upper")?.optString("name", "").orEmpty().trim()
                    if (u.isNotEmpty() && !entry.has("uploader")) entry.put("uploader", u)
                } else if (eid.isNotEmpty() && Regex("^Item #\\d+$").matches(entry.optString("title", ""))) {
                    entry.put("title", eid)
                }
            }
            if (upperName.isNotEmpty()) {
                if (!out.has("uploader")) out.put("uploader", upperName)
                val curTitle = out.optString("title", "")
                if (curTitle.isEmpty() || isValidHttpUrl(curTitle)) out.put("title", upperName)
            }
            if (totalCount > out.optInt("playlistCount", 0)) {
                out.put("playlistCount", totalCount)
            }
            return
        }

        val firstEntryUrl = entries.optJSONObject(0)?.optString("url", "").orEmpty()
        val bvRegex = Regex("/video/(BV[0-9A-Za-z]+)", RegexOption.IGNORE_CASE)
        val bvPRegex = Regex("/video/(BV[0-9A-Za-z]+)\\?p=", RegexOption.IGNORE_CASE)
        val avRegex = Regex("/video/av(\\d+)", RegexOption.IGNORE_CASE)
        val avPRegex = Regex("/video/av(\\d+)\\?p=", RegexOption.IGNORE_CASE)
        val bvMatch = bvRegex.find(webpageUrl) ?: bvPRegex.find(firstEntryUrl)
        val avMatch = if (bvMatch == null) (avRegex.find(webpageUrl) ?: avPRegex.find(firstEntryUrl)) else null

        if (bvMatch != null || avMatch != null) {
            val query = if (bvMatch != null) "bvid=${bvMatch.groupValues[1]}" else "aid=${avMatch!!.groupValues[1]}"
            val json = fetchJsonObject("https://api.bilibili.com/x/player/pagelist?$query")
            val pages = if (json?.optInt("code", -1) == 0) json.optJSONArray("data") else null
            if (pages != null && pages.length() > 0) {
                val byPage = HashMap<Int, JSONObject>()
                for (i in 0 until pages.length()) {
                    val p = pages.optJSONObject(i) ?: continue
                    val num = p.optInt("page", 0)
                    if (num > 0) byPage[num] = p
                }
                val pRegex = Regex("[?&]p=(\\d+)", RegexOption.IGNORE_CASE)
                for (i in 0 until entries.length()) {
                    val entry = entries.optJSONObject(i) ?: continue
                    val pMatch = pRegex.find(entry.optString("url", ""))
                    val pageNum = pMatch?.groupValues?.get(1)?.toIntOrNull() ?: entry.optInt("index", i + 1)
                    val pInfo = byPage[pageNum] ?: continue
                    val part = pInfo.optString("part", "").trim()
                    if (part.isNotEmpty()) entry.put("title", part)
                    val dur = pInfo.optDouble("duration", 0.0)
                    if (dur > 0.0) entry.put("duration", dur)
                }
                if (pages.length() > out.optInt("playlistCount", 0)) {
                    out.put("playlistCount", pages.length())
                }
            }
        }
    }

    private fun detectFaviconMime(bytes: ByteArray, rawContentType: String?): String {
        if (bytes.size < 16 || bytes.size > 128 * 1024) return ""
        val b0 = bytes[0].toInt() and 0xff
        val b1 = bytes[1].toInt() and 0xff
        val b2 = bytes[2].toInt() and 0xff
        val b3 = bytes[3].toInt() and 0xff
        if (b0 == 0x89 && b1 == 0x50 && b2 == 0x4e && b3 == 0x47) return "image/png"
        if (b0 == 0xff && b1 == 0xd8 && b2 == 0xff) return "image/jpeg"
        if (b0 == 0x47 && b1 == 0x49 && b2 == 0x46) return "image/gif"
        if (bytes.size >= 12 &&
            String(bytes, 0, 4, Charsets.US_ASCII) == "RIFF" &&
            String(bytes, 8, 4, Charsets.US_ASCII) == "WEBP"
        ) return "image/webp"
        if (b0 == 0x00 && b1 == 0x00 && (b2 == 0x01 || b2 == 0x02) && b3 == 0x00) return "image/x-icon"
        val ct = rawContentType?.substringBefore(';')?.trim()?.lowercase() ?: ""
        val head = String(bytes, 0, minOf(bytes.size, 256), Charsets.UTF_8).trimStart().lowercase()
        if ((ct == "image/svg+xml" || head.startsWith("<svg") || (head.startsWith("<?xml") && head.contains("<svg"))) &&
            !head.contains("<!doctype html") && !head.contains("<html")
        ) {
            return "image/svg+xml"
        }
        return ""
    }

    private fun fetchSiteFaviconDataUrl(homeUrl: String, loginUrl: String, proxyUrl: String): String? {
        if (proxyUrl.isNotEmpty()) return null
        val pageUrl = when {
            isValidHttpUrl(homeUrl) -> homeUrl
            isValidHttpUrl(loginUrl) -> loginUrl
            else -> return null
        }
        val ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
        val candidates = LinkedHashSet<String>()
        val deadline = System.currentTimeMillis() + 4500L

        runCatching {
            val req = Request.Builder().url(pageUrl).header("User-Agent", ua).header("Accept", "text/html,*/*").build()
            thumbClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use
                val finalUrl = resp.request.url
                val html = (resp.body?.string() ?: "").take(256 * 1024)
                val linkRe = Regex("<link\\b[^>]*>", RegexOption.IGNORE_CASE)
                val relRe = Regex("\\brel\\s*=\\s*(?:[\"']([^\"']+)[\"']|([^\\s>]+))", RegexOption.IGNORE_CASE)
                val hrefRe = Regex("\\bhref\\s*=\\s*(?:[\"']([^\"']+)[\"']|([^\\s>]+))", RegexOption.IGNORE_CASE)
                val sizesRe = Regex("\\bsizes\\s*=\\s*[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE)
                val scored = mutableListOf<Pair<Int, String>>()
                for (m in linkRe.findAll(html)) {
                    val tag = m.value
                    val relMatch = relRe.find(tag) ?: continue
                    val rel = relMatch.groupValues[1].ifEmpty { relMatch.groupValues[2] }
                    if (!Regex("\\b(icon|apple-touch-icon|shortcut)\\b", RegexOption.IGNORE_CASE).containsMatchIn(rel)) continue
                    val hrefMatch = hrefRe.find(tag) ?: continue
                    val href = hrefMatch.groupValues[1].ifEmpty { hrefMatch.groupValues[2] }
                    if (href.isEmpty() || href.startsWith("data:", ignoreCase = true)) continue
                    val resolved = finalUrl.resolve(href)?.toString() ?: continue
                    if (!isValidHttpUrl(resolved)) continue
                    var score = 0
                    if (rel.contains("apple-touch-icon", ignoreCase = true)) score += 30
                    if (Regex("\\.svg(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(resolved)) score += 35
                    if (Regex("\\.png(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(resolved)) score += 25
                    val sz = sizesRe.find(tag)?.groupValues?.get(1)?.takeWhile { it.isDigit() }?.toIntOrNull() ?: 0
                    if (sz in 64..256) score += 45 + minOf(sz, 192) / 10
                    else if (sz >= 32) score += 20
                    scored.add(score to resolved)
                }
                scored.sortedByDescending { it.first }.forEach { candidates.add(it.second) }
            }
        }

        runCatching {
            val u = Uri.parse(pageUrl)
            val origin = "${u.scheme}://${u.authority}"
            candidates.add("$origin/apple-touch-icon.png")
            candidates.add("$origin/favicon.ico")
        }

        for (candidate in candidates.take(6)) {
            if (System.currentTimeMillis() >= deadline) break
            val hit = runCatching {
                val req = Request.Builder().url(candidate).header("User-Agent", ua).header("Accept", "image/*,*/*").build()
                thumbClient.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val bytes = resp.body?.bytes() ?: return@use null
                    val mime = detectFaviconMime(bytes, resp.header("Content-Type"))
                    if (mime.isEmpty()) null else "data:$mime;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
                }
            }.getOrNull()
            if (!hit.isNullOrBlank()) return hit
        }
        return null
    }

    private fun fetchThumbnailDataUrl(url: String?, proxyUrl: String, referer: String? = null): String? {
        if (url.isNullOrBlank() || !isValidHttpUrl(url) || proxyUrl.isNotEmpty()) return null
        val safeUrl = if (url.startsWith("http://", ignoreCase = true)) {
            "https://" + url.substring(7)
        } else url
        return runCatching {
            val builder = Request.Builder()
                .url(safeUrl)
                .header("User-Agent", "Mozilla/5.0")
            if (!referer.isNullOrBlank()) builder.header("Referer", referer)
            val req = builder.build()
            thumbClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@runCatching null
                val ct = resp.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase() ?: ""
                if (!ct.startsWith("image/")) return@runCatching null
                val bytes = resp.body?.bytes() ?: return@runCatching null
                if (bytes.isEmpty() || bytes.size > 2 * 1024 * 1024) return@runCatching null
                "data:$ct;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
            }
        }.getOrNull()
    }

    fun getStatus(): JSONObject {
        val ok = ensureInitialized()
        val qjs = quickJsPath ?: detectBundledQuickJs()
        return JSONObject().apply {
            put("available", ok && ffmpegReady)
            put("platform", "android")
            put("bundled", true)
            put("defaultDownloadDir", defaultDownloadDirDisplay)
            put("ytdlp", JSONObject().apply {
                put("ready", ok)
                if (!cachedYtDlpVersion.isNullOrBlank()) put("version", cachedYtDlpVersion)
                if (!ok && initError != null) put("error", initError)
            })
            put("ffmpeg", JSONObject().apply {
                put("ready", ffmpegReady)
                put("version", cachedFfmpegVersion ?: if (ffmpegReady) "bundled (youtubedl-android)" else "")
            })
            put("jsRuntime", JSONObject().apply {
                put("name", "quickjs")
                put("ready", ok)
                put("version", cachedQuickJsVersion ?: if (qjs != null) "bundled QuickJS" else "bundled (youtubedl-android)")
            })
        }
    }

    fun inspect(options: JSONObject): JSONObject {
        val url = options.optString("url", "").trim()
        if (!isValidHttpUrl(url)) return JSONObject().put("error", "Invalid URL")
        if (!ensureInitialized()) return JSONObject().put("error", initError ?: "yt-dlp not ready")

        val explicitCookies = if (options.has("cookiesText")) options.optString("cookiesText") else null
        val cookiesFile = resolveCookiesForUrl(url, explicitCookies)
        val proxyOverride = options.optString("proxy", "").trim()
        val wantPlaylist = !options.has("playlist") || options.optBoolean("playlist", true)

        return try {
            val req = YoutubeDLRequest(url)
            applyBaseOptions(req, proxyOverride, cookiesFile)
            req.addOption("--dump-single-json")
            if (wantPlaylist) {
                req.addOption("--yes-playlist")
                req.addOption("--flat-playlist")
                req.addOption("--playlist-end", "200")
            } else {
                req.addOption("--no-playlist")
            }
            req.addOption("--skip-download")
            req.addOption("--no-warnings")

            val response = YoutubeDL.getInstance().execute(req)
            val rawOut = response.out.trim()
            if (rawOut.isEmpty()) {
                return JSONObject().put("error", response.err.trim().lines().lastOrNull() ?: "Inspect failed")
            }
            val info = JSONObject(rawOut)
            // Flatten nested channel tabs (e.g. youtube.com/@channel -> Videos/Shorts/Live sub-playlists)
            var entriesArr = info.optJSONArray("entries")
            if (entriesArr != null && entriesArr.length() > 0 &&
                entriesArr.optJSONObject(0)?.optString("_type") == "playlist" &&
                entriesArr.optJSONObject(0)?.optJSONArray("entries") != null
            ) {
                val flat = JSONArray()
                for (i in 0 until entriesArr.length()) {
                    val sub = entriesArr.optJSONObject(i)?.optJSONArray("entries") ?: continue
                    for (j in 0 until sub.length()) {
                        flat.put(sub.get(j))
                    }
                }
                entriesArr = flat
            }

            val isPlaylist = wantPlaylist && (info.optString("_type") == "playlist" || (entriesArr != null && entriesArr.length() > 0))
            val thumbUrl = info.optString("thumbnail").ifEmpty {
                val thumbs = info.optJSONArray("thumbnails")
                if (thumbs != null && thumbs.length() > 0) thumbs.optJSONObject(thumbs.length() - 1)?.optString("url") ?: "" else ""
            }
            val effectiveProxy = proxyOverride.ifEmpty {
                synchronized(stateLock) {
                    if (config.optString("proxyMode") == "custom") config.optString("proxyUrl").trim() else ""
                }
            }
            val webpageUrl = info.optString("webpage_url", url).ifEmpty { url }
            val thumbData = fetchThumbnailDataUrl(thumbUrl, effectiveProxy, webpageUrl)

            val out = JSONObject().apply {
                put("isPlaylist", isPlaylist)
                if (info.has("id")) put("id", info.optString("id"))
                put("title", info.optString("title", url).ifEmpty { url })
                val uploader = info.optString("uploader").ifEmpty { info.optString("channel") }
                if (uploader.isNotEmpty()) put("uploader", uploader)
                val extractor = info.optString("extractor_key").ifEmpty { info.optString("extractor") }
                if (extractor.isNotEmpty()) put("extractor", extractor)
                put("webpageUrl", webpageUrl)
                if (thumbUrl.isNotEmpty()) put("thumbnail", thumbUrl)
                if (thumbData != null) put("thumbnailDataUrl", thumbData)
            }

            if (isPlaylist && entriesArr != null) {
                val parentExtractor = (info.optString("extractor_key").ifEmpty { info.optString("extractor") }).lowercase()
                val entries = JSONArray()
                val limit = minOf(entriesArr.length(), 200)
                for (i in 0 until limit) {
                    val e = entriesArr.optJSONObject(i) ?: continue
                    val eid = e.optString("id", "")
                    val title = e.optString("title", "Item #${i + 1}").ifEmpty { "Item #${i + 1}" }
                    val ieKey = e.optString("ie_key", parentExtractor).lowercase()
                    var entryUrl = e.optString("webpage_url").ifEmpty { e.optString("url", "") }.trim()
                    if (!isValidHttpUrl(entryUrl)) {
                        entryUrl = if (eid.isNotEmpty() && ieKey.contains("youtube")) {
                            "https://www.youtube.com/watch?v=$eid"
                        } else {
                            webpageUrl
                        }
                    }
                    val unavailable = title == "[Deleted video]" || title == "[Private video]" || title == "[Unavailable video]"
                    entries.put(JSONObject().apply {
                        if (eid.isNotEmpty()) put("id", eid)
                        put("index", i + 1)
                        put("title", title)
                        put("url", entryUrl)
                        val eUploader = e.optString("uploader").ifEmpty { e.optString("channel") }
                        if (eUploader.isNotEmpty()) put("uploader", eUploader)
                        val dur = e.optDouble("duration", Double.NaN)
                        if (!dur.isNaN() && dur > 0) put("duration", dur)
                        if (unavailable) put("unavailable", true)
                    })
                }
                val totalCount = info.optInt("playlist_count", 0).let { if (it > 0) it else entries.length() }
                out.put("playlistCount", totalCount)
                if (parentExtractor.contains("bilibili")) {
                    enrichBilibiliPlaylist(webpageUrl, entries, out, effectiveProxy)
                }
                out.put("entries", entries)
            } else {
                val dur = info.optDouble("duration", Double.NaN)
                if (!dur.isNaN() && dur > 0) out.put("duration", dur)
                out.put("formats", normalizeFormats(info.optJSONArray("formats")))
                out.put("subtitles", normalizeSubtitles(info.optJSONObject("subtitles"), info.optJSONObject("automatic_captions")))
            }
            out
        } catch (e: Throwable) {
            JSONObject().put("error", e.message?.lines()?.lastOrNull { it.isNotBlank() } ?: "Inspect failed")
        } finally {
            cookiesFile?.delete()
        }
    }

    private fun normalizeFormats(raw: JSONArray?): JSONArray {
        if (raw == null) return JSONArray()
        val list = mutableListOf<JSONObject>()
        for (i in 0 until raw.length()) {
            val f = raw.optJSONObject(i) ?: continue
            val id = f.optString("format_id")
            if (id.isEmpty()) continue
            val vcodec = f.optString("vcodec").let { if (it == "none") "" else it }
            val acodec = f.optString("acodec").let { if (it == "none") "" else it }
            if (vcodec.isEmpty() && acodec.isEmpty()) continue
            val ext = f.optString("ext")
            val note = f.optString("format_note")
            if (ext == "mhtml" || note == "storyboard") continue
            val width = f.optInt("width", 0)
            val height = f.optInt("height", 0)
            val resolution = f.optString("resolution").ifEmpty { if (width > 0 && height > 0) "${width}x${height}" else "" }
            val filesize = f.optLong("filesize", 0L).let { if (it > 0) it else f.optLong("filesize_approx", 0L) }
            list.add(JSONObject().apply {
                put("formatId", id)
                put("ext", ext)
                if (resolution.isNotEmpty()) put("resolution", resolution)
                if (width > 0) put("width", width)
                if (height > 0) put("height", height)
                val fps = f.optDouble("fps", 0.0)
                if (fps > 0) put("fps", fps)
                if (vcodec.isNotEmpty()) put("vcodec", vcodec)
                if (acodec.isNotEmpty()) put("acodec", acodec)
                val tbr = f.optDouble("tbr", 0.0)
                if (tbr > 0) put("tbr", tbr)
                if (filesize > 0) put("filesize", filesize)
                if (note.isNotEmpty()) put("formatNote", note)
                put("hasVideo", vcodec.isNotEmpty())
                put("hasAudio", acodec.isNotEmpty())
            })
        }
        list.sortWith(
            compareByDescending<JSONObject> { it.optBoolean("hasVideo") }
                .thenByDescending { it.optInt("height", 0) }
                .thenByDescending { it.optBoolean("hasAudio") }
                .thenByDescending { it.optDouble("tbr", 0.0) }
        )
        val out = JSONArray()
        for (item in list.take(80)) out.put(item)
        return out
    }

    private fun normalizeSubtitles(subs: JSONObject?, autoSubs: JSONObject?): JSONArray {
        val out = JSONArray()
        val seen = HashSet<String>()
        fun add(obj: JSONObject?, auto: Boolean) {
            if (obj == null) return
            val keys = obj.keys()
            while (keys.hasNext() && out.length() < 60) {
                val lang = keys.next()
                val key = "$lang:$auto"
                if (!seen.add(key)) continue
                val first = obj.optJSONArray(lang)?.optJSONObject(0)
                out.put(JSONObject().apply {
                    put("lang", lang)
                    val name = first?.optString("name").orEmpty()
                    if (name.isNotEmpty()) put("name", name)
                    put("auto", auto)
                })
            }
        }
        add(subs, false)
        add(autoSubs, true)
        return out
    }

    fun enqueue(options: JSONObject): JSONObject {
        val url = options.optString("url", "").trim()
        if (!isValidHttpUrl(url)) return JSONObject().put("error", "Invalid URL")
        val now = System.currentTimeMillis()
        val dir = options.optString("downloadDir", "").trim().ifEmpty {
            synchronized(stateLock) { config.optString("downloadDir").trim() }.ifEmpty { defaultDownloadDirDisplay }
        }
        val mode = options.optString("mode", "video").let { if (it == "audio" || it == "custom") it else "video" }
        val reqCopy = JSONObject(options.toString()).apply {
            put("url", url)
            put("mode", mode)
        }
        val task = JSONObject().apply {
            put("id", UUID.randomUUID().toString())
            put("url", url)
            put("title", options.optString("title", url).ifEmpty { url })
            val thumb = options.optString("thumbnailDataUrl", "")
            if (thumb.startsWith("data:image/")) put("thumbnailDataUrl", thumb)
            val extractor = options.optString("extractor", "")
            if (extractor.isNotEmpty()) put("extractor", extractor)
            put("status", "queued")
            put("progress", 0)
            put("downloadDir", dir)
            put("logs", JSONArray())
            put("request", reqCopy)
            put("createdAt", now)
            put("updatedAt", now)
        }
        synchronized(stateLock) {
            if (tasks.size >= MAX_TASKS) {
                val index = tasks.indexOfLast { it.optString("status") !in ACTIVE }
                if (index < 0) return JSONObject().put("error", "Queue full")
                release(tasks.removeAt(index))
            }
            tasks.add(0, task)
            saveTasksLocked()
        }
        pumpQueue()
        return JSONObject(task.toString())
    }

    private fun pumpQueue() = synchronized(stateLock) {
        val limit = config.optInt("maxConcurrent", 2).coerceIn(1, 5)
        while (activeTasks.size < limit) {
            val next = tasks.asReversed().firstOrNull { it.optString("status") == "queued" } ?: break
            val id = next.optString("id")
            activeTasks[id] = false
            next.put("status", "fetching")
            next.put("progress", 0)
            next.put("speed", 0)
            next.remove("eta")
            next.remove("error")
            next.put("stage", "")
            next.put("updatedAt", System.currentTimeMillis())
            saveTasksLocked()
            workerPool.execute { runTask(next) }
        }
    }

    private fun appendLog(task: JSONObject, line: String) {
        if (line.isBlank()) return
        synchronized(stateLock) {
            val logs = task.optJSONArray("logs") ?: JSONArray().also { task.put("logs", it) }
            logs.put(line.take(400))
            while (logs.length() > MAX_LOGS) logs.remove(0)
        }
    }

    private fun copyToSafDir(treeUriStr: String, localFile: File): String? {
        return runCatching {
            val treeUri = Uri.parse(treeUriStr)
            val parentId = DocumentsContract.getTreeDocumentId(treeUri)
            val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentId)
            val ext = localFile.extension.lowercase()
            val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
            val docUri = DocumentsContract.createDocument(context.contentResolver, parentUri, mime, localFile.name)
                ?: return@runCatching null
            context.contentResolver.openOutputStream(docUri)?.use { out ->
                FileInputStream(localFile).use { input -> input.copyTo(out) }
            } ?: return@runCatching null
            docUri.toString()
        }.getOrNull()
    }

    /**
     * Publishes a completed file into Android public Download/ytdlp/ folder.
     * - API 29+: MediaStore.Downloads (auto-creates Download/ytdlp/, zero permissions, Google Play compliant)
     * - API 24-28: direct file copy into /storage/emulated/0/Download/ytdlp (fallback to app-private Downloads/ytdlp)
     */
    private fun publishToPublicDownloadsYtdlp(localFile: File): String {
        val ext = localFile.extension.lowercase()
        val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val published = runCatching {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, localFile.name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/$YTDLP_SUBFOLDER")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return@runCatching null
                try {
                    resolver.openOutputStream(uri)?.use { out ->
                        FileInputStream(localFile).use { input -> input.copyTo(out) }
                    } ?: throw IllegalStateException("Cannot open MediaStore output stream")
                    val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                    resolver.update(uri, done, null, null)
                    uri.toString()
                } catch (e: Throwable) {
                    runCatching { resolver.delete(uri, null, null) }
                    throw e
                }
            }.getOrNull()
            if (published != null) return published
        }

        // Legacy Android 7-9 or fallback
        val directTarget = runCatching {
            publicDownloadsYtdlpDir.mkdirs()
            val dst = uniqueFile(publicDownloadsYtdlpDir, localFile.name)
            localFile.copyTo(dst, overwrite = true)
            dst.absolutePath
        }.getOrNull()
        if (directTarget != null) return directTarget

        fallbackPrivateYtdlpDir.mkdirs()
        val fallbackDst = uniqueFile(fallbackPrivateYtdlpDir, localFile.name)
        localFile.copyTo(fallbackDst, overwrite = true)
        return fallbackDst.absolutePath
    }

    private fun uniqueFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        for (i in 1..999) {
            candidate = File(dir, "$stem ($i)$ext")
            if (!candidate.exists()) return candidate
        }
        return File(dir, "${System.currentTimeMillis()}_$name")
    }

    private fun runTask(task: JSONObject) {
        val id = task.optString("id")
        val reqObj = task.optJSONObject("request") ?: JSONObject()
        val url = reqObj.optString("url")
        val targetDirStr = task.optString("downloadDir").ifEmpty { defaultDownloadDirDisplay }
        val isSaf = targetDirStr.startsWith("content://")
        val isDefaultPublic = targetDirStr == defaultDownloadDirDisplay ||
            targetDirStr.equals("Download/$YTDLP_SUBFOLDER", ignoreCase = true)
        val transfer = reqObj.optJSONObject("transfer")
        val progressive = transfer?.optBoolean("stream") == true && reqObj.optString("mode") == "video" &&
            !reqObj.optBoolean("embedMetadata", true) && !reqObj.optBoolean("embedThumbnail") && reqObj.optString("subtitles", "none") == "none"
        var direct = false
        val useStaging = isSaf || isDefaultPublic || transfer != null
        val workDir = if (useStaging) File(stagingDir, id).apply { mkdirs() } else File(targetDirStr).apply { mkdirs() }

        val explicitCookies = if (reqObj.has("cookiesText")) reqObj.optString("cookiesText") else null
        val cookiesFile = resolveCookiesForUrl(url, explicitCookies)

        var finalFilePath: String? = null
        var lastDestination: String? = null

        try {
            if (!ensureInitialized()) throw IllegalStateException(initError ?: "Bundled yt-dlp not ready")
            val ydlReq = YoutubeDLRequest(url)
            applyBaseOptions(ydlReq, reqObj.optString("proxy", ""), cookiesFile)
            ydlReq.addOption("--newline")
            ydlReq.addOption("--progress")
            ydlReq.addOption("--progress-template", "download:${PROGRESS_PREFIX}%(progress)j")
            ydlReq.addOption("--print", "after_move:${FINAL_PREFIX}%(filepath)s")
            val safePlaylistItems = reqObj.optString("playlistItems", "").replace(Regex("[^0-9,:-]"), "")
            if (safePlaylistItems.isNotEmpty()) {
                ydlReq.addOption("--yes-playlist")
                ydlReq.addOption("--playlist-items", safePlaylistItems)
            } else {
                ydlReq.addOption("--no-playlist")
            }
            ydlReq.addOption("--continue")

            val tmpl = sanitizeFilenameTemplate(
                reqObj.optString("filenameTemplate").ifEmpty {
                    synchronized(stateLock) { config.optString("filenameTemplate") }
                }
            )
            ydlReq.addOption("-P", workDir.absolutePath)
            ydlReq.addOption("-o", tmpl)

            val mode = reqObj.optString("mode", "video")
            when (mode) {
                "audio" -> {
                    ydlReq.addOption("-f", "bestaudio/best")
                    ydlReq.addOption("-x")
                    val audioFmt = reqObj.optString("audioFormat", "mp3")
                    if (audioFmt.isNotEmpty() && audioFmt != "best") {
                        ydlReq.addOption("--audio-format", audioFmt)
                    }
                    ydlReq.addOption("--audio-quality", "0")
                }
                "custom" -> {
                    val safeId = reqObj.optString("formatId", "").replace(Regex("[^a-zA-Z0-9._+-]"), "")
                    if (safeId.isNotEmpty()) {
                        ydlReq.addOption("-f", "$safeId+bestaudio/$safeId/best")
                    } else {
                        ydlReq.addOption("-f", "bestvideo+bestaudio/best")
                    }
                    val container = reqObj.optString("videoContainer", "mp4")
                    if (container.isNotEmpty() && container != "auto") {
                        ydlReq.addOption("--merge-output-format", container)
                    }
                }
                else -> {
                    val h = reqObj.optString("quality", "best").toIntOrNull() ?: 0
                    val limit = if (h > 0) "[height<=$h]" else ""
                    var format = "bestvideo$limit+bestaudio/best$limit" + if (h > 0) "/best" else ""
                    if (progressive) {
                        ydlReq.addOption("--print", "before_dl:$SOURCE_PREFIX%(protocol)s")
                        ydlReq.addOption("--no-simulate")
                        format = "best[protocol^=http]$limit/$format"
                    }
                    ydlReq.addOption("-f", format)
                    val container = reqObj.optString("videoContainer", "mp4")
                    if (container.isNotEmpty() && container != "auto") {
                        ydlReq.addOption("--merge-output-format", container)
                    }
                }
            }

            val subs = reqObj.optString("subtitles", "none")
            if (subs.isNotEmpty() && subs != "none") {
                ydlReq.addOption("--write-subs")
                ydlReq.addOption("--write-auto-subs")
                ydlReq.addOption("--sub-langs", if (subs == "all") "all" else "zh.*,en.*")
                if (reqObj.optBoolean("embedSubtitles", false)) {
                    ydlReq.addOption("--embed-subs")
                }
            }
            if (reqObj.optBoolean("embedMetadata", true)) ydlReq.addOption("--embed-metadata")
            if (reqObj.optBoolean("embedThumbnail", false)) ydlReq.addOption("--embed-thumbnail")

            if (activeTasks[id] == true) return
            val response = YoutubeDL.getInstance().execute(ydlReq, id) { progress, etaSec, rawLine ->
                val line = rawLine.trim()
                if (activeTasks[id] == true) return@execute
                if (line.startsWith(SOURCE_PREFIX)) {
                    direct = progressive && line.removePrefix(SOURCE_PREFIX) in listOf("http", "https")
                    return@execute
                }
                if (line.startsWith(PROGRESS_PREFIX)) {
                    runCatching {
                        val p = JSONObject(line.substring(PROGRESS_PREFIX.length))
                        val downloaded = p.optLong("downloaded_bytes", 0L)
                        val exact = p.optLong("total_bytes")
                        val filename = p.optString("filename")
                        if (direct && exact > 0 && filename.isNotEmpty() && p.optString("tmpfilename") == "$filename.part") {
                            prefixes[id] = Prefix(File("$filename.part"), exact, File(filename).name)
                        }
                        val total = p.optLong("total_bytes", 0L).let { if (it > 0) it else p.optLong("total_bytes_estimate", 0L) }
                        val speed = p.optDouble("speed", 0.0)
                        val eta = p.optDouble("eta", Double.NaN)
                        synchronized(stateLock) {
                            if (activeTasks[id] == true) return@execute
                            task.put("status", "downloading")
                            task.put("stage", "")
                            task.put("downloadedBytes", downloaded)
                            if (total > 0) {
                                task.put("totalBytes", total)
                                task.put("progress", ((downloaded.toDouble() / total.toDouble()) * 100.0).coerceIn(0.0, 99.0))
                            } else if (progress >= 0f) {
                                task.put("progress", progress.toDouble().coerceIn(0.0, 99.0))
                            }
                            if (!speed.isNaN() && speed >= 0) task.put("speed", speed.toLong())
                            if (!eta.isNaN() && eta >= 0) task.put("eta", eta.toLong())
                            else if (etaSec >= 0L) task.put("eta", etaSec)
                            task.put("updatedAt", System.currentTimeMillis())
                        }
                    }
                    return@execute
                }
                if (line.startsWith(FINAL_PREFIX)) {
                    finalFilePath = line.substring(FINAL_PREFIX.length).trim()
                    return@execute
                }
                if (progress >= 0f) {
                    synchronized(stateLock) {
                        if (task.optString("status") == "fetching") task.put("status", "downloading")
                        task.put("progress", progress.toDouble().coerceIn(0.0, 99.0))
                        if (etaSec >= 0L) task.put("eta", etaSec)
                        task.put("updatedAt", System.currentTimeMillis())
                    }
                }
                if (line.isNotEmpty()) {
                    appendLog(task, line)
                    if (line.startsWith("[download] Destination:")) {
                        lastDestination = line.substringAfter("Destination:").trim()
                        synchronized(stateLock) {
                            task.put("outputName", File(lastDestination!!).name)
                        }
                    } else if (line.startsWith("[Merger]") || line.startsWith("[ExtractAudio]") ||
                        line.startsWith("[EmbedSubtitle]") || line.startsWith("[Metadata]") ||
                        line.startsWith("[EmbedThumbnail]") || line.startsWith("[VideoRemuxer]")
                    ) {
                        val stageName = line.substringAfter('[').substringBefore(']')
                        synchronized(stateLock) {
                            if (activeTasks[id] == true) return@execute
                            task.put("status", "processing")
                            task.put("stage", stageName)
                            task.put("progress", 99)
                            task.put("updatedAt", System.currentTimeMillis())
                        }
                    }
                }
            }

            if (finalFilePath.isNullOrBlank()) {
                for (l in response.out.lines()) {
                    val t = l.trim()
                    if (t.startsWith(FINAL_PREFIX)) {
                        finalFilePath = t.substring(FINAL_PREFIX.length).trim()
                    }
                }
            }
            val resolvedFile = if (transfer != null) {
                finalFilePath?.let { File(it) }?.takeIf { it.isFile && it.canonicalFile.parentFile == workDir.canonicalFile && it.length() > 0 }
            } else listOfNotNull(finalFilePath, lastDestination)
                .map { File(it) }
                .firstOrNull { it.exists() && it.isFile }
                ?: workDir.listFiles()?.filter { it.isFile }?.maxByOrNull { it.lastModified() }

            if (activeTasks[id] == true) {
                synchronized(stateLock) {
                    if (task.optString("status") != "failed") task.put("status", "cancelled")
                    task.put("speed", 0)
                    task.remove("eta")
                    task.put("stage", "")
                    task.put("updatedAt", System.currentTimeMillis())
                    saveTasksLocked()
                }
                return
            }

            if (transfer != null && resolvedFile == null) throw IllegalStateException("Storage")
            if (resolvedFile != null && resolvedFile.exists()) {
                val finalLocation = when {
                    transfer != null -> resolvedFile.absolutePath
                    isSaf -> copyToSafDir(targetDirStr, resolvedFile) ?: publishToPublicDownloadsYtdlp(resolvedFile)
                    isDefaultPublic -> publishToPublicDownloadsYtdlp(resolvedFile)
                    else -> resolvedFile.absolutePath
                }
                synchronized(stateLock) {
                    if (activeTasks[id] == true) return
                    task.put("outputPath", finalLocation)
                    task.put("outputName", resolvedFile.name)
                    task.put("fileSize", resolvedFile.length())
                    task.put("status", if (transfer == null) "completed" else "uploading")
                    task.put("progress", if (transfer == null) 100 else (task.optLong("uploaded") * 100 / resolvedFile.length()).toInt())
                    task.put("speed", 0)
                    task.remove("eta")
                    task.put("stage", "")
                    task.put("updatedAt", System.currentTimeMillis())
                    saveTasksLocked()
                }
            } else {
                synchronized(stateLock) {
                    if (activeTasks[id] == true) return
                    task.put("status", "completed")
                    task.put("progress", 100)
                    task.put("speed", 0)
                    task.remove("eta")
                    task.put("stage", "")
                    task.put("updatedAt", System.currentTimeMillis())
                    saveTasksLocked()
                }
            }
        } catch (e: Throwable) {
            synchronized(stateLock) {
                task.put("speed", 0)
                task.remove("eta")
                task.put("stage", "")
                if (activeTasks[id] == true) {
                    if (task.optString("status") != "failed") task.put("status", "cancelled")
                } else {
                    task.put("status", "failed")
                    val msg = e.message?.lines()?.lastOrNull { it.isNotBlank() } ?: "Download failed"
                    task.put("error", msg.replace(Regex("^ERROR:\\s*", RegexOption.IGNORE_CASE), ""))
                    appendLog(task, msg)
                }
                task.put("updatedAt", System.currentTimeMillis())
                saveTasksLocked()
            }
        } finally {
            cookiesFile?.delete()
            prefixes.remove(id)
            synchronized(stateLock) {
                if (useStaging && (transfer == null || task.optString("status") == "cancelled" || task !in tasks)) {
                    runCatching { workDir.deleteRecursively() }
                }
                activeTasks.remove(id)
            }
            pumpQueue()
        }
    }

    private fun release(task: JSONObject) {
        if (task.optJSONObject("request")?.has("transfer") != true) return
        val id = task.getString("id")
        if (UUID.fromString(id).toString() != id) return
        File(stagingDir, id).deleteRecursively()
        task.remove("outputPath")
    }

    fun transfer(id: String, command: JSONObject, media: LocalMediaServer): JSONObject {
        val ready: Boolean
        val source: Prefix
        val offset = command.optLong("offset", -1)
        val length = command.optInt("length")
        val result = JSONObject()
        synchronized(stateLock) {
            val task = tasks.firstOrNull { it.optString("id") == id && it.optJSONObject("request")?.has("transfer") == true }
                ?: return result.put("error", "Inactive")
            val status = task.optString("status")
            if (status !in ACTIVE) return result.put("error", "Inactive")
            ready = status == "uploading"
            when (command.optString("action")) {
                "read" -> {
                    if (offset < 0 || length !in 1..(5 * 1024 * 1024)) return result.put("error", "Invalid")
                    val verify = command.optBoolean("verify")
                    if (!verify) task.put("uploaded", offset)
                    result.put("ready", ready)
                    source = if (ready) {
                        val size = task.getLong("fileSize")
                        if (!verify) task.put("progress", (offset * 100 / size).coerceAtMost(99))
                        Prefix(File(task.getString("outputPath")), size, task.getString("outputName"))
                    } else prefixes[id] ?: return result
                    result.put("size", source.size).put("name", source.name)
                    if (offset >= source.size || !ready && (offset + length >= source.size || offset + length > task.optLong("downloadedBytes"))) return result
                }
                "media" -> {
                    if (!ready) return result.put("error", "Inactive")
                    val file = File(task.getString("outputPath"))
                    if (file.canonicalFile.parentFile != File(stagingDir, id).canonicalFile) return result.put("error", "Storage")
                    return result.put("url", media.registerLocalFile("ytdlp:$id", file, "video"))
                }
                "commit", "complete", "fail" -> {
                    when (command.getString("action")) {
                        "commit" -> if (ready) {
                            task.put("status", "sending").put("progress", 99).put("uploaded", task.optLong("fileSize"))
                        } else return result.put("error", "Inactive")
                        "complete" -> {
                            if (status != "sending") return result.put("error", "Inactive")
                            task.put("status", "completed").put("progress", 100).put("uploaded", task.optLong("fileSize"))
                            release(task)
                        }
                        else -> {
                            task.put("status", "failed").put("error", command.optString("error", "Failed").take(200))
                            if (activeTasks.replace(id, true) != null) workerPool.execute { runCatching { YoutubeDL.getInstance().destroyProcessById(id) } }
                        }
                    }
                    media.clearOwner("ytdlp:$id")
                    task.put("updatedAt", System.currentTimeMillis())
                    saveTasksLocked()
                    return result
                }
                else -> return result.put("error", "Invalid")
            }
        }
        // Keep disk reads off the queue lock. The .part file can be renamed during a read.
        return try {
            if (source.file.canonicalFile.parentFile != File(stagingDir, id).canonicalFile) return result.put("error", "Storage")
            val bytes = ByteArray(minOf(length.toLong(), source.size - offset).toInt())
            RandomAccessFile(source.file, "r").use { it.seek(offset); it.readFully(bytes) }
            if (!ready) synchronized(stateLock) {
                tasks.firstOrNull { it.optString("id") == id }?.put("streamed", true)
            }
            result.put("_bytesUrl", media.registerBinaryBuffer(bytes))
        } catch (_: java.io.IOException) {
            if (ready) result.put("error", "Storage") else result
        }
    }

    fun listTasks(): JSONObject {
        val arr = JSONArray()
        synchronized(stateLock) {
            for (t in tasks) arr.put(JSONObject(t.toString()))
        }
        return JSONObject().put("tasks", arr)
    }

    fun cancel(id: String): JSONObject {
        val stopDownload = synchronized(stateLock) {
            val found = tasks.firstOrNull { it.optString("id") == id } ?: return JSONObject().put("ok", false)
            val status = found.optString("status")
            if (status !in ACTIVE || status == "sending") return JSONObject().put("ok", false)
            val running = activeTasks.replace(id, true) != null
            found.put("status", "cancelled")
            if (!running) release(found)
            found.put("speed", 0)
            found.remove("eta")
            found.put("stage", "")
            found.put("updatedAt", System.currentTimeMillis())
            saveTasksLocked()
            running
        }
        if (stopDownload) runCatching { YoutubeDL.getInstance().destroyProcessById(id) }
        pumpQueue()
        return JSONObject().put("ok", true)
    }

    fun retry(id: String): JSONObject {
        val task = synchronized(stateLock) {
            val t = tasks.firstOrNull { it.optString("id") == id } ?: return JSONObject().put("error", "Not found")
            if (activeTasks.containsKey(id) || t.optString("status") in ACTIVE || t.optString("status") == "completed") return JSONObject().put("error", "Inactive")
            val cached = t.optJSONObject("request")?.has("transfer") == true && t.has("outputPath") &&
                File(t.getString("outputPath")).length() == t.optLong("fileSize", -1)
            t.put("status", if (cached) "uploading" else "queued")
            t.put("uploaded", 0)
            t.remove("streamed")
            t.put("progress", 0)
            t.remove("error")
            t.put("logs", JSONArray())
            t.put("stage", "")
            t.put("updatedAt", System.currentTimeMillis())
            saveTasksLocked()
            t
        }
        pumpQueue()
        return JSONObject(task.toString())
    }

    fun remove(id: String): JSONObject {
        if (activeTasks.containsKey(id)) cancel(id)
        val removed = synchronized(stateLock) {
            val idx = tasks.indexOfFirst { it.optString("id") == id }
            if (idx >= 0 && tasks[idx].optString("status") != "sending") {
                val task = tasks.removeAt(idx)
                if (!activeTasks.containsKey(id)) release(task)
                saveTasksLocked()
                true
            } else false
        }
        return JSONObject().put("ok", removed)
    }

    fun clear(scope: String, account: String = ""): JSONObject {
        synchronized(stateLock) {
            tasks.removeAll { t ->
                val tid = t.optString("id")
                val status = t.optString("status")
                val transfer = t.optJSONObject("request")?.optJSONObject("transfer")
                if (account.isNotEmpty() && transfer != null && transfer.optString("account") != account) return@removeAll false
                if (activeTasks.containsKey(tid) || status in ACTIVE) return@removeAll false
                val remove = scope == "all" || if (scope == "failed") status == "failed" || status == "cancelled" else status == "completed"
                if (remove) release(t)
                remove
            }
            saveTasksLocked()
        }
        return listTasks()
    }

    fun getTaskOutput(id: String): Pair<String, String>? {
        synchronized(stateLock) {
            val task = tasks.firstOrNull { it.optString("id") == id } ?: return null
            val outPath = task.optString("outputPath", "")
            val outName = task.optString("outputName", task.optString("title", "download"))
            if (outPath.isNotEmpty()) return outPath to outName
            val dir = task.optString("downloadDir", "")
            if (dir.isNotEmpty() && outName.isNotEmpty()) return File(dir, outName).absolutePath to outName
            return null
        }
    }

    fun getConfig(): JSONObject = synchronized(stateLock) {
        JSONObject(config.toString()).apply {
            put("cookiesText", readManualCookies())
        }
    }

    fun setConfig(patch: JSONObject?): JSONObject {
        synchronized(stateLock) {
            if (patch != null && patch.has("cookiesText")) {
                writeManualCookies(patch.optString("cookiesText", ""))
            }
            val merged = JSONObject(config.toString())
            if (patch != null) {
                val keys = patch.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    merged.put(k, patch.get(k))
                }
            }
            config = sanitizeConfig(merged).apply { put("cookiesText", "") }
            saveConfig()
        }
        pumpQueue()
        return getConfig()
    }

    fun shutdown() {
        for (id in activeTasks.keys.toList()) {
            activeTasks[id] = true
            runCatching { YoutubeDL.getInstance().destroyProcessById(id) }
        }
        workerPool.shutdownNow()
    }
}
