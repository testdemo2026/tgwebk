package org.tweb.android

import android.content.Context
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.regex.Pattern

/**
 * Full Kotlin port of desktop/drive/client.cjs, bridge.cjs, and upload.cjs.
 * Supports all Guangya operations with isolated per-account proxies, Android Keystore
 * session persistence, OSS multipart uploads, HLS/Range media proxy handles, and vault locking.
 */
class GuangyaEngine(
    private val context: Context,
    private val crypto: AndroidKeystoreCrypto,
    private val proxyHttp: ProxyHttpClient,
    private val mediaServer: LocalMediaServer,
    private val db: DriveStorageDb
) {
    private val clientId = "aMe-8VSlkrbQXpUR"
    private val origin = "https://www.guangyapan.com"
    private val filesPrefix = "/nd.bizuserres.s/v1/"
    private val cloudPrefix = "/cloudcollection/v1/"
    private val cloudV2Prefix = "/cloudcollection/v2/"
    private val partSize = 5 * 1024 * 1024
    private val partDeadlines = PartDeadlines()
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val octetMediaType = "application/octet-stream".toMediaType()
    private val xmlMediaType = "application/xml; charset=utf-8".toMediaType()

    private val vaultAllowedOps = setOf(
        "vault", "detail", "preview", "download", "mkdir", "rename",
        "copy", "move", "moveIn", "moveOut", "upload", "taskStatus", "offline"
    )

    private data class AuthState(
        val device: String,
        val accessToken: String,
        val refreshToken: String?,
        val expiresAt: Long
    ) {
        fun toJson(key: String) = JSONObject().apply {
            put("key", key)
            put("device", device)
            put("access_token", accessToken)
            if (refreshToken != null) put("refresh_token", refreshToken)
            if (expiresAt > 0) put("expiresAt", expiresAt)
        }
    }

    private data class PendingSms(val phone: String, val headers: Map<String, String>, val verificationId: String)
    private data class PendingQr(val deviceCode: String, val expiresAt: Long, val interval: Int)
    private data class SharedState(val ref: String, val accessToken: String)
    private data class VaultState(val ref: String, val token: String, var root: String = "")
    private data class UploadState(
        val token: JSONObject,
        val size: Long,
        var received: Long,
        val parts: MutableList<String>,
        var uploadId: String? = null,
        var verifying: Boolean = false,
        var vault: String? = null
    )

    private class AccountSession(val key: String) {
        var auth: AuthState? = null
        var owner: String? = null
        var deviceId: String = GuangyaCrypto.randomHex(16)
        var pendingSms: PendingSms? = null
        var pendingQr: PendingQr? = null
        var shared: SharedState? = null
        var vault: VaultState? = null
        var uploadState: UploadState? = null
        val toolUploads = mutableMapOf<String, UploadState>()
        val lock = Any()
    }

    private class DriveException(val reason: String, val providerCode: Int? = null, val stale: Boolean = false) : RuntimeException(reason)

    private class ActiveDirectDownload(
        val id: String,
        val accountKey: String,
        val name: String,
        val directory: String,
        val url: String,
        val tempFile: File
    ) {
        @Volatile var size: Long = 0L
        @Volatile var downloaded: Long = 0L
        @Volatile var progress: Int = 0
        @Volatile var speed: Long = 0L
        @Volatile var status: Int = 1 // 0=paused, 1=running, 2=done, 3=failed
        @Volatile var updated: Long = System.currentTimeMillis() / 1000L
        @Volatile var call: Call? = null
        val paused = AtomicBoolean(false)
        val cancelled = AtomicBoolean(false)

        fun toJson(): JSONObject = JSONObject().apply {
            put("id", id)
            put("name", name)
            if (size > 0L) put("size", size)
            put("position", downloaded)
            put("status", status)
            put("progress", progress)
            if (status == 1 && speed > 0L) put("speed", speed)
            put("canControl", status == 0 || status == 1)
            if (directory.isNotEmpty()) put("directory", directory)
            put("updated", updated)
        }
    }

    private val sessions = ConcurrentHashMap<String, AccountSession>()
    private val directDownloads = ConcurrentHashMap<String, ActiveDirectDownload>()
    private val directDownloadPool = Executors.newCachedThreadPool()
    @Volatile private var toCloudActive = false
    @Volatile private var toTelegramActive = false

    private fun refreshForegroundService() {
        val anyActive = toCloudActive || toTelegramActive || directDownloads.values.any { it.status == 1 }
        runCatching { TransferForegroundService.setActive(context, anyActive) }
    }

    private val toCloudManager = TelegramToCloudManager(context, db.toCloudDir, crypto) { active ->
        toCloudActive = active
        refreshForegroundService()
    }

    private val toTelegramManager = CloudToTelegramManager(db.toTelegramDir, mediaServer) { active ->
        toTelegramActive = active
        refreshForegroundService()
    }

    private fun authFile(key: String) = File(db.loginDir, "Guangya/$key.bin")

    private fun loadAuth(key: String): AuthState? {
        val raw = crypto.readEncryptedFile(authFile(key)) ?: return null
        return try {
            val obj = JSONObject(raw)
            if (obj.optString("key") != key) return null
            val access = obj.optString("access_token")
            val device = obj.optString("device")
            if (access.isEmpty() || device.isEmpty()) return null
            AuthState(
                device = device,
                accessToken = access,
                refreshToken = obj.optString("refresh_token").ifEmpty { null },
                expiresAt = obj.optLong("expiresAt", 0L)
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun saveAuth(key: String, state: AuthState) {
        crypto.writeEncryptedFile(authFile(key), state.toJson(key).toString())
    }

    private fun removeAuth(key: String) {
        val f = authFile(key)
        if (f.exists()) f.delete()
        File(f.parentFile, f.name + ".tmp").delete()
    }

    private fun getSession(key: String): AccountSession {
        return sessions.computeIfAbsent(key) { k ->
            AccountSession(k).also { s ->
                val saved = loadAuth(k)
                if (saved != null) {
                    s.auth = saved
                    s.deviceId = saved.device
                }
            }
        }
    }

    fun invoke(key: String, args: JSONObject, bytes: ByteArray?): JSONObject {
        if (!GuangyaCrypto.isValidSessionKey(key)) return err("Invalid")
        if (bytes != null && bytes.size > partSize) return err("Invalid")
        val op = args.optString("op")
        if (op.isEmpty()) return err("Invalid")

        return try {
            when (op) {
                "setTransferConfig" -> {
                    args.optJSONObject("config")?.let { proxyHttp.updateConfig(key, it) }
                    JSONObject()
                }
                "setPowerSave" -> {
                    TransferForegroundService.setActive(context, args.optBoolean("active", false))
                    JSONObject()
                }
                "downloads" -> listAllDirectDownloads(key)
                "clearDownloads" -> {
                    val completedOnly = args.optBoolean("completed", false)
                    db.clearGuangyaDownloads(key, completedOnly)
                    directDownloads.entries.removeIf { (_, d) ->
                        d.accountKey == key && d.status != 0 && d.status != 1 && ((d.status == 2) == completedOnly)
                    }
                    listAllDirectDownloads(key)
                }
                "controlDownloads" -> handleControlDownloads(key, args)
                "logout" -> {
                    toTelegramManager.suspend(key)
                    for (d in directDownloads.values.filter { it.accountKey == key }) {
                        d.cancelled.set(true)
                        runCatching { d.call?.cancel() }
                        directDownloads.remove(d.id)
                    }
                    db.deleteAccountGuangyaDownloads(key)
                    val s = sessions.remove(key)
                    s?.vault?.let { mediaServer.clearOwner("vault:${s.key}:${it.ref}") }
                    mediaServer.clearOwner("acct:$key")
                    removeAuth(key)
                    refreshForegroundService()
                    JSONObject()
                }
                "telegramTransfer" -> handleTelegramTransferOuter(key, args, bytes)
                else -> {
                    val s = getSession(key)
                    synchronized(s.lock) {
                        executeSessionOp(s, op, args, bytes)
                    }
                }
            }
        } catch (e: DriveException) {
            if (e.reason == "Expired") {
                sessions.remove(key)
                mediaServer.clearOwner("acct:$key")
                removeAuth(key)
            }
            if (e.reason == "Locked") {
                sessions[key]?.let { s ->
                    s.vault?.let { mediaServer.clearOwner("vault:$key:${it.ref}") }
                    s.vault = null
                }
            }
            JSONObject().apply {
                put("error", e.reason)
                if (e.providerCode != null) put("providerCode", e.providerCode)
            }
        } catch (e: Exception) {
            err(if (e is IllegalArgumentException) "Invalid" else "Failed")
        }
    }

    private fun executeSessionOp(s: AccountSession, op: String, args: JSONObject, bytes: ByteArray?): JSONObject {
        if (op == "status") {
            val out = JSONObject().put("signedIn", s.auth != null)
            val v = s.vault
            if (s.auth != null && v != null) {
                out.put("unlocked", JSONObject().put("ref", v.ref).put("root", v.root))
            }
            return out
        }

        // Unauthenticated auth operations
        if (s.auth == null) {
            return when (op) {
                "qrStart" -> qrStart(s)
                "qrPoll" -> qrPoll(s)
                "send" -> sendSms(s, args.optString("phone"))
                "login" -> loginSms(s, args.optString("code"))
                else -> throw DriveException("Expired")
            }
        }

        val vaultRef = args.optString("vault").ifEmpty { null }
        val inVault = vaultRef != null
        if (inVault && (s.vault == null || s.vault?.ref != vaultRef)) throw DriveException("Locked")
        if (inVault && op !in vaultAllowedOps) throw DriveException("Invalid")

        if (op == "lock") {
            val ref = args.optString("ref")
            val v = s.vault
            if (v != null && (ref.isEmpty() || v.ref == ref)) {
                mediaServer.clearOwner("vault:${s.key}:${v.ref}")
                s.vault = null
                if (s.uploadState?.vault != null) s.uploadState = null
                runCatching { api(s, "/userres/v1/lock_safe_box", JSONObject(), true, v.token) }
            }
            return JSONObject()
        }

        if (op == "unlock") {
            val pwd = args.optString("password")
            if (pwd.length !in 4..16) throw DriveException("Invalid")
            val md5 = GuangyaCrypto.md5Hex(pwd)
            val data = api(s, "/userres/v1/get_safe_box_access_token", JSONObject().put("password", md5), false, null)
            val token = required(data.optString("access_token"))
            val ref = GuangyaCrypto.randomHex(16)
            val v = VaultState(ref = ref, token = token)
            val rootResp = api(s, "/userres/v1/file/get_info_by_file_id", JSONObject().put("fileId", "safebox"), true, token)
            val rootId = rootResp.optString("fileId")
            if (rootId.isEmpty() || rootId == "safebox") throw DriveException("Failed")
            v.root = rootId
            s.vault = v
            val out = JSONObject().put("ref", v.ref).put("root", v.root)
            val ts = pickTimestamp(rootResp.optJSONObject("fileInfo") ?: rootResp)
            if (ts > 0) out.put("vaultUpdated", ts)
            return out
        }

        val vaultToken = if (inVault) s.vault?.token else null
        val owner = if (inVault) "vault:${s.key}:${s.vault?.ref}" else "acct:${s.key}"
        val mediaFn: (String, String, String?) -> String? = { addr, kind, resize ->
            mediaServer.register(owner, s.key, addr, kind, resize)
        }

        val page = args.optInt("page", 0)
        var parentId = args.optString("parentId")
        if (op == "vault" && parentId.isEmpty()) parentId = s.vault?.root ?: ""
        val orderBy = if (args.has("orderBy")) args.optInt("orderBy", 0) else 0
        val sortType = if (args.has("sortType")) args.optInt("sortType", 0) else 0
        val directory = JSONObject().apply {
            put("page", page)
            put("pageSize", 50)
            put("parentId", parentId)
            put("orderBy", orderBy)
            put("sortType", sortType)
        }

        return when (op) {
            "profile" -> fetchProfile(s, mediaFn)
            "vault", "files", "trash" -> {
                if (op == "trash") {
                    directory.put("parentId", "")
                    directory.put("orderBy", if (args.has("orderBy")) args.optInt("orderBy") else 12)
                    directory.put("sortType", if (args.has("sortType")) args.optInt("sortType") else 1)
                    directory.put("dirType", 4)
                } else {
                    val cat = args.optInt("category", -1)
                    if (cat in listOf(1, 2, 3, 4, 5, 8, 9)) {
                        directory.put("parentId", "*")
                        directory.put("resType", 1)
                        directory.put("fileTypes", JSONArray().put(cat))
                        if (cat == 2) directory.put("needPlayRecord", true)
                    } else if (args.has("fileTypes")) {
                        val types = args.optJSONArray("fileTypes")
                        if (types != null && types.length() > 0) {
                            directory.put("resType", 1)
                            directory.put("fileTypes", types)
                        }
                    }
                }
                mapRows(api(s, "/userres/v1/file/get_file_list", directory, inVault, vaultToken), op, mediaFn, inVault)
            }
            "search" -> {
                val reqSize = args.optInt("pageSize", 50).coerceIn(1, 50)
                val body = JSONObject().put("page", page).put("pageSize", reqSize).put("name", required(args.optString("name")))
                mapRows(api(s, "/userres/v1/file/search_files", body, inVault, vaultToken), op, mediaFn, inVault)
            }
            "recent" -> {
                val body = JSONObject()
                    .put("pageSize", 50)
                    .put("cursor", args.optString("cursor"))
                    .put("excludeFileTypes", JSONArray().put(2))
                    .put("clientId", clientId)
                mapRecent(api(s, "/userres/v1/get_user_action", body, false, null), mediaFn)
            }
            "deleteRecent" -> {
                val arr = JSONArray()
                for (cid in extractIds(args)) arr.put(JSONObject().put("collectionId", cid))
                api(s, "/userres/v1/delete_user_action", JSONObject().put("actionCollections", arr), false, null)
                JSONObject()
            }
            "tasks" -> {
                val completed = args.optBoolean("completed", false)
                val statusArr = JSONArray().apply {
                    if (completed) put(2) else listOf(0, 1, 3, 4, 5).forEach { put(it) }
                }
                val body = JSONObject().put("pageSize", 50).put("status", statusArr)
                if (args.has("cursor") && args.optString("cursor").isNotEmpty()) body.put("cursor", args.optString("cursor"))
                val data = api(s, cloudPrefix + "list_task", body, false, null)
                val mapped = mapRows(data, op, mediaFn, false)
                if (data.has("total")) mapped.put("total", data.optLong("total"))
                if (data.optBoolean("hasMore", false) && data.optString("cursor").isNotEmpty()) {
                    mapped.put("cursor", data.optString("cursor"))
                }
                mapped
            }
            "cloudTask" -> {
                val tid = required(args.optString("id"))
                val data = api(s, cloudPrefix + "list_task", JSONObject().put("taskIds", JSONArray().put(tid)), false, null)
                val list = data.optJSONArray("list") ?: data.optJSONArray("tasks") ?: JSONArray()
                var match: JSONObject? = null
                for (i in 0 until list.length()) {
                    val item = list.optJSONObject(i) ?: continue
                    if (item.optString("taskId") == tid) { match = item; break }
                }
                val item = match ?: list.optJSONObject(0) ?: throw DriveException("Failed")
                JSONObject().apply {
                    put("name", item.optString("fileName").ifEmpty { item.optString("name").ifEmpty { item.optString("title").ifEmpty { item.optString("url") } } })
                    put("size", item.optLong("totalSize", item.optLong("fileSize", 0L)))
                    put("status", item.optInt("status"))
                    put("progress", item.optInt("progress"))
                    put("created", item.optLong("ctime"))
                    put("updated", item.optLong("utime"))
                }
            }
            "retryTask" -> {
                api(s, cloudV2Prefix + "retry_task", JSONObject().put("taskIds", JSONArray(extractIds(args))), false, null)
                JSONObject()
            }
            "deleteTask" -> {
                val body = JSONObject().put("taskIds", JSONArray(extractIds(args)))
                if (args.optBoolean("deleteFile", false)) body.put("deleteFile", true)
                api(s, cloudV2Prefix + "delete_task", body, false, null)
                JSONObject()
            }
            "shares" -> {
                val body = JSONObject().put("page", page).put("pageSize", 50)
                    .put("orderType", if (args.has("orderBy")) args.optInt("orderBy") else 1)
                    .put("sortType", if (args.has("sortType")) args.optInt("sortType") else 1)
                mapRows(api(s, "/userres/v1/get_share_list", body, false, null), op, mediaFn, false)
            }
            "clearInvalidShares" -> {
                api(s, "/userres/v1/delete_invalid_share", JSONObject(), false, null)
                JSONObject()
            }
            "trafficStats" -> {
                val bizType = args.optInt("bizType")
                if (bizType !in listOf(8, 15)) throw DriveException("Invalid")
                val groupBy = if (args.optInt("groupBy") == 1) 1 else 0
                val data = api(s, "/assets/v1/get_traffic_statistics", JSONObject().apply {
                    put("bizType", bizType)
                    put("groupBy", groupBy)
                    put("startDate", required(args.optString("startDate")))
                    put("endDate", required(args.optString("endDate")))
                }, false, null)
                val statsArr = JSONArray()
                val rawStats = data.optJSONArray("statistics") ?: JSONArray()
                for (i in 0 until rawStats.length()) {
                    val p = rawStats.optJSONObject(i) ?: continue
                    statsArr.put(JSONObject().apply {
                        put("date", p.optString("key"))
                        put("traffic", p.optLong("traffic"))
                        put("count", p.optLong("count"))
                    })
                }
                JSONObject().put("traffic", JSONObject().apply {
                    for (f in listOf(
                        "totalRemained", "totalTraffic", "totalUsed", "usedLastDay", "usedThisMonth",
                        "callsLastDay", "purchaseRemainedTraffic", "rewardRemainedTraffic",
                        "purchaseTotalTraffic", "rewardTotalTraffic"
                    )) put(f, data.optLong(f, 0L))
                    put("statistics", statsArr)
                })
            }
            "trafficHistory" -> {
                val bizType = args.optInt("bizType")
                if (bizType !in listOf(7, 14)) throw DriveException("Invalid")
                val data = api(s, "/assets/v1/get_traffic_purchase_history", JSONObject().apply {
                    put("bizType", bizType)
                    put("page", page + 1)
                    put("pageSize", 100)
                }, false, null)
                val records = JSONArray()
                val raw = data.optJSONArray("records") ?: JSONArray()
                for (i in 0 until raw.length()) {
                    val e = raw.optJSONObject(i) ?: continue
                    records.put(JSONObject().apply {
                        if (e.has("type")) put("type", e.optInt("type"))
                        put("size", e.optLong("size"))
                        put("startDate", e.optLong("startDate"))
                        put("endDate", e.optLong("endDate"))
                        put("source", e.optInt("source", 0))
                        put("status", e.optInt("status", 0))
                        put("description", e.optString("description"))
                    })
                }
                JSONObject().put("records", records).put("total", data.optLong("total"))
            }
            "directLinkLogs" -> {
                val data = api(s, "/assets/v1/get_download_records", JSONObject().apply {
                    put("bizType", 8)
                    put("page", page + 1)
                    put("pageSize", 100)
                    put("startDate", required(args.optString("startDate")))
                    put("endDate", required(args.optString("endDate")))
                }, false, null)
                val logs = JSONArray()
                val raw = data.optJSONArray("records") ?: JSONArray()
                for (i in 0 until raw.length()) {
                    val e = raw.optJSONObject(i) ?: continue
                    logs.put(JSONObject().apply {
                        put("fileId", e.optString("fileId"))
                        put("createTime", e.optLong("createTime"))
                        put("downloadTime", e.optLong("downloadTime"))
                        put("fileName", e.optString("fileName"))
                        put("filePath", e.optString("filePath"))
                        put("fileSize", e.optLong("fileSize"))
                        put("fileSource", e.optInt("fileSource", 0))
                        put("traffic", e.optLong("traffic"))
                        put("url", e.optString("url"))
                    })
                }
                JSONObject().put("logs", logs).put("total", data.optLong("total"))
            }
            "directLinkLimits" -> {
                val data = api(s, "/assets/v1/get_direct_link_limits", JSONObject(), false, null)
                JSONObject().put("dailyLimit", data.optLong("dailyLimit")).put("dailyIpLimit", data.optLong("dailyIpLimit"))
            }
            "setDirectLinkLimits" -> {
                val dl = args.optLong("dailyLimit", 0L)
                val dip = args.optLong("dailyIpLimit", 0L)
                if (dl < 0 || dip < 0) throw DriveException("Invalid")
                api(s, "/assets/v1/set_direct_link_limits", JSONObject().put("dailyLimit", dl).put("dailyIpLimit", dip), false, null)
                JSONObject()
            }
            "detail" -> fetchDetail(s, required(args.optString("id")), inVault, vaultToken)
            "taskStatus" -> {
                val data = api(s, "get_task_status", JSONObject().put("taskId", required(args.optString("id"))), inVault, vaultToken)
                JSONObject().apply {
                    put("status", if (data.has("status")) data.optInt("status") else data.optInt("taskStatus"))
                    put("progress", data.optInt("progress"))
                }
            }
            "preview", "download" -> fetchPreviewOrDownload(s, op, args, inVault, vaultToken, mediaFn)
            "mkdir" -> {
                val data = api(s, "file/create_dir", JSONObject()
                    .put("dirName", required(args.optString("name")))
                    .put("parentId", parentId)
                    .put("failIfNameExist", true), inVault, vaultToken)
                val out = JSONObject()
                val fid = data.optString("fileId")
                if (fid.isNotEmpty()) out.put("folderId", fid)
                out
            }
            "quickAccess" -> {
                val data = api(s, "/userres/v1/get_collected_folder_list", JSONObject(), false, null)
                val out = mapRows(data, op, mediaFn, false)
                val max = data.optInt("maxCount", 0)
                if (max > 0) out.put("maxCount", max)
                out
            }
            "collectFolder" -> {
                api(s, "/userres/v1/collect_folder", JSONObject().put("fileId", required(args.optString("id"))), false, null)
                JSONObject()
            }
            "uncollectFolder" -> {
                api(s, "/userres/v1/uncollect_folder", JSONObject().put("fileId", required(args.optString("id"))), false, null)
                JSONObject()
            }
            "rename" -> {
                api(s, "file/rename", JSONObject()
                    .put("fileId", required(args.optString("id")))
                    .put("newName", required(args.optString("name"))), inVault, vaultToken)
                JSONObject()
            }
            "setDirectLink" -> {
                api(s, "/userres/v1/set_direct_link", JSONObject().put("fileId", required(args.optString("id"))), false, null)
                JSONObject()
            }
            "unsetDirectLink" -> {
                api(s, "/userres/v1/unset_direct_link", JSONObject().put("fileId", required(args.optString("id"))), false, null)
                JSONObject()
            }
            "getDirectLink" -> {
                val data = api(s, "/userres/v1/get_direct_link", JSONObject()
                    .put("fileId", required(args.optString("id")))
                    .put("shortLink", args.optBoolean("shortLink", false)), false, null)
                JSONObject().put("url", required(data.optString("directLink")))
            }
            "moveIn", "moveOut" -> {
                if (!inVault || !args.optBoolean("confirm", false)) throw DriveException("Invalid")
                val target = if (op == "moveIn") s.vault!!.root else ""
                taskResp(api(s, "file/move_file", JSONObject().put("fileIds", JSONArray(extractIds(args))).put("parentId", target), inVault, vaultToken))
            }
            "copy", "move" -> {
                taskResp(api(s, "file/${op}_file", JSONObject().put("fileIds", JSONArray(extractIds(args))).put("parentId", parentId), inVault, vaultToken))
            }
            "delete", "recycle" -> {
                taskResp(api(s, "file/${op}_file", JSONObject().put("fileIds", JSONArray(extractIds(args))), inVault, vaultToken))
            }
            "clearTrash" -> {
                if (!args.optBoolean("confirm", false)) throw DriveException("Invalid")
                taskResp(api(s, "file/clear_recycle_bin", JSONObject(), false, null))
            }
            "torrent" -> resolveTorrent(s, bytes)
            "resolve" -> resolveResource(s, required(args.optString("url")))
            "offline" -> {
                val targetUrl = required(args.optString("url"))
                if (!Regex("^(https?://|magnet:\\?|ed2k://)", RegexOption.IGNORE_CASE).containsMatchIn(targetUrl)) throw DriveException("Invalid")
                taskResp(api(s, cloudPrefix + "create_task", JSONObject().put("url", targetUrl).put("parentId", parentId), inVault, vaultToken))
            }
            "share", "updateShare" -> {
                val isUpdate = op == "updateShare"
                val body = buildShareOptions(args.optJSONObject("options"), args.optString("code"))
                body.put("title", required(args.optString("name")))
                if (isUpdate) body.put("id", required(args.optString("id")))
                else body.put("fileIds", JSONArray(extractIds(args)))
                val data = api(s, if (isUpdate) "update_share" else "share_file", body, false, null)
                val out = JSONObject()
                val shareUrl = data.optString("shareUrl")
                if (isUpdate) out.put("url", shareUrl) else out.put("url", required(shareUrl))
                if (data.has("code")) out.put("code", data.optString("code"))
                out
            }
            "unshare" -> {
                api(s, "delete_share", JSONObject().put("ids", JSONArray(extractIds(args))), false, null)
                JSONObject()
            }
            "summary" -> {
                val (shareId, _) = parseShareLink(args.optString("url"), args.optString("code"))
                val data = api(s, "get_share_summary", JSONObject().put("shareId", shareId), false, null)
                JSONObject().apply {
                    put("name", data.optString("title"))
                    put("size", data.optLong("totalFileSize"))
                    put("count", data.optLong("totalFileNum"))
                }
            }
            "shared" -> {
                val ref = args.optString("ref").ifEmpty {
                    val token = getShareAccessToken(s, args.optString("url"), args.optString("code"))
                    val newRef = GuangyaCrypto.randomHex(16)
                    s.shared = SharedState(newRef, token)
                    newRef
                }
                val sh = s.shared?.takeIf { it.ref == ref } ?: throw DriveException("Invalid")
                directory.put("page", page + 1)
                directory.put("accessToken", sh.accessToken)
                mapRows(api(s, "get_share_page_files_list", directory, false, null), op, mediaFn, false)
                    .put("ref", sh.ref)
            }
            "shareSize" -> {
                val sh = s.shared?.takeIf { it.ref == args.optString("ref") } ?: throw DriveException("Invalid")
                val data = api(s, "get_share_files_size", JSONObject()
                    .put("accessToken", sh.accessToken)
                    .put("fileIds", JSONArray(extractIds(args)))
                    .put("download", args.optBoolean("download", true)), false, null)
                val size = when {
                    data.has("totalFileSize") -> data.optLong("totalFileSize")
                    data.has("totalSize") -> data.optLong("totalSize")
                    data.has("fileSize") -> data.optLong("fileSize")
                    else -> data.optLong("size")
                }
                JSONObject().put("size", size)
            }
            "restoreShare" -> {
                val sh = s.shared?.takeIf { it.ref == args.optString("ref") } ?: throw DriveException("Invalid")
                taskResp(api(s, "restore_share", JSONObject()
                    .put("accessToken", sh.accessToken)
                    .put("fileIds", JSONArray(extractIds(args)))
                    .put("parentId", parentId), false, null))
            }
            "import" -> {
                val token = getShareAccessToken(s, args.optString("url"), args.optString("code"))
                val fileIds = JSONArray()
                for (current in 1..99) {
                    val body = JSONObject().apply {
                        put("page", current); put("pageSize", 50); put("parentId", "")
                        put("orderBy", orderBy); put("sortType", sortType); put("accessToken", token)
                    }
                    val mapped = mapRows(api(s, "get_share_page_files_list", body, false, null), op, mediaFn, false)
                    if (mapped.optInt("skipped", 0) > 0) throw DriveException("InvalidList")
                    val items = mapped.optJSONArray("items") ?: JSONArray()
                    for (i in 0 until items.length()) fileIds.put(items.getJSONObject(i).getString("id"))
                    if (items.length() < 50) break
                }
                if (fileIds.length() == 0) throw DriveException("Failed")
                taskResp(api(s, "restore_share", JSONObject().put("accessToken", token).put("fileIds", fileIds).put("parentId", parentId), false, null))
            }
            "upload" -> handleUpload(s, args, bytes, inVault, vaultToken)
            "ytDlpUpload" -> {
                if (inVault) throw DriveException("Invalid")
                val account = resolveOwner(s)
                val id = args.optString("id")
                if (id.isEmpty()) return JSONObject().put("owner", account)
                if (args.optString("owner") != account) throw DriveException("AccountChanged")
                if (args.optString("control") == "cancel") {
                    val state = s.toolUploads.remove(id)
                    if (state != null && !state.verifying) state.uploadId?.let { uploadId ->
                        runCatching { ossRequest(s.key, state.token, "DELETE", mapOf("uploadId" to uploadId), null, "application/octet-stream") }
                    }
                    return JSONObject()
                }
                handleUpload(s, args, bytes, false, null, id)
            }
            "telegramTransfer" -> handleTelegramTransfer(s, args, inVault)
            else -> throw DriveException("Invalid")
        }
    }

    private fun qrStart(s: AccountSession): JSONObject {
        s.pendingSms = null; s.pendingQr = null
        val res = account(s, "auth/device/code", JSONObject().put("client_id", clientId).put("scope", "user"), emptyMap(), false, "POST")
        val verifyUrl = required(res.optString("short_uri_complete").ifEmpty { res.optString("verification_uri_complete") })
        val interval = maxOf(1, res.optInt("interval", 3))
        val expiresIn = res.optLong("expires_in", 120L)
        s.pendingQr = PendingQr(required(res.optString("device_code")), System.currentTimeMillis() + expiresIn * 1000L, interval)
        return JSONObject().put("url", verifyUrl).put("interval", interval)
    }

    private fun qrPoll(s: AccountSession): JSONObject {
        val qr = s.pendingQr ?: throw DriveException("QrExpired")
        if (System.currentTimeMillis() >= qr.expiresAt) throw DriveException("QrExpired")
        val res = account(s, "auth/token", JSONObject()
            .put("client_id", clientId)
            .put("grant_type", "urn:ietf:params:oauth:grant-type:device_code")
            .put("device_code", qr.deviceCode), emptyMap(), true, "POST")
        val err = res.optString("error")
        if (err.isNotEmpty()) {
            return JSONObject().put("interval", qr.interval * if (err == "slow_down") 2 else 1)
        }
        signIn(s, res)
        s.pendingQr = null
        return JSONObject().put("signedIn", true)
    }

    private fun sendSms(s: AccountSession, phone: String): JSONObject {
        if (!Regex("^\\+\\d{1,4} \\d{5,15}$").matches(phone)) throw DriveException("Invalid")
        s.pendingSms = null; s.pendingQr = null
        val init = account(s, "shield/captcha/init", JSONObject()
            .put("client_id", clientId)
            .put("action", "POST:/v1/auth/verification")
            .put("device_id", s.deviceId)
            .put("meta", JSONObject().put("phone_number", phone)), emptyMap(), false, "POST")
        val headers = mapOf("x-captcha-token" to required(init.optString("captcha_token")))
        val sent = account(s, "auth/verification", JSONObject()
            .put("phone_number", phone)
            .put("target", "ANY")
            .put("client_id", clientId), headers, false, "POST")
        s.pendingSms = PendingSms(phone, headers, required(sent.optString("verification_id")))
        return JSONObject()
    }

    private fun loginSms(s: AccountSession, code: String): JSONObject {
        val pending = s.pendingSms ?: throw DriveException("Expired")
        val vCode = required(code)
        val verify = account(s, "auth/verification/verify", JSONObject()
            .put("client_id", clientId)
            .put("verification_code", vCode)
            .put("verification_id", pending.verificationId), emptyMap(), false, "POST")
        val signed = account(s, "auth/signin", JSONObject()
            .put("client_id", clientId)
            .put("verification_code", vCode)
            .put("username", pending.phone)
            .put("verification_token", required(verify.optString("verification_token"))), pending.headers, false, "POST")
        signIn(s, signed)
        s.pendingSms = null
        return JSONObject().put("signedIn", true)
    }

    private fun signIn(s: AccountSession, result: JSONObject) {
        val access = result.optString("access_token")
        if (access.isEmpty()) throw DriveException("LoginFailed")
        val expiresIn = result.optLong("expires_in", 0L)
        val next = AuthState(
            device = s.deviceId,
            accessToken = access,
            refreshToken = result.optString("refresh_token").ifEmpty { s.auth?.refreshToken },
            expiresAt = if (expiresIn > 0) System.currentTimeMillis() + expiresIn * 1000L else 0L
        )
        saveAuth(s.key, next)
        s.auth = next
    }

    private fun refreshToken(s: AccountSession) {
        val rt = s.auth?.refreshToken ?: throw DriveException("Expired")
        val next = account(s, "auth/token", JSONObject()
            .put("client_id", clientId)
            .put("grant_type", "refresh_token")
            .put("refresh_token", rt), mapOf("x-action" to "401"), false, "POST")
        signIn(s, next)
    }

    private fun accountHeaders(s: AccountSession, extra: Map<String, String>): Map<String, String> = linkedMapOf(
        "x-client-id" to clientId,
        "x-client-version" to "0.0.1",
        "x-device-id" to s.deviceId,
        "x-device-model" to "android",
        "x-device-name" to "Android-tgwebk",
        "x-device-sign" to "wdi10.${s.deviceId}${GuangyaCrypto.randomHex(16)}",
        "x-net-work-type" to "NONE",
        "x-os-version" to "Android",
        "x-platform-version" to "1",
        "x-protocol-version" to "301",
        "x-provider-name" to "NONE",
        "x-sdk-version" to "9.0.2"
    ).apply { putAll(extra) }

    private fun requestHost(
        s: AccountSession,
        host: String,
        path: String,
        body: JSONObject?,
        headers: Map<String, String>,
        method: String
    ): okhttp3.Response {
        val trace = "00-${GuangyaCrypto.randomHex(16)}-${GuangyaCrypto.randomHex(8)}-01"
        val rb = Request.Builder()
            .url("https://$host.guangyapan.com$path")
            .header("Origin", origin)
            .header("Referer", "$origin/")
            .header("traceparent", trace)
        for ((k, v) in headers) rb.header(k, v)
        if (method == "GET") {
            rb.get()
        } else {
            val payload = (body ?: JSONObject()).toString().toRequestBody(jsonMediaType)
            rb.method(method, payload)
        }
        return proxyHttp.clientFor(s.key).newCall(rb.build()).execute()
    }

    private fun account(
        s: AccountSession,
        path: String,
        body: JSONObject?,
        extra: Map<String, String>,
        polling: Boolean,
        method: String
    ): JSONObject {
        val refreshing = body?.optString("grant_type") == "refresh_token"
        requestHost(s, "account", "/v1/$path", body, accountHeaders(s, extra), method).use { resp ->
            val text = resp.body?.string() ?: "{}"
            val result = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
            if (refreshing && (resp.code >= 500 || resp.code == 429)) throw DriveException("Failed")
            val err = result.optString("error")
            if (refreshing && (resp.code == 401 || err in listOf("invalid_grant", "invalid_token", "expired_token"))) {
                throw DriveException("Expired")
            }
            if (refreshing && (!resp.isSuccessful || err.isNotEmpty())) throw DriveException("Failed")
            if (polling && err in listOf("authorization_pending", "slow_down")) return result
            if (polling && err == "expired_token") throw DriveException("QrExpired")
            if (result.optString("url").isNotEmpty() && path.startsWith("shield/")) throw DriveException("Captcha")
            if (!resp.isSuccessful || err.isNotEmpty()) throw DriveException("LoginFailed")
            return result
        }
    }

    private fun resolveOwner(s: AccountSession): String {
        s.owner?.let { return it }
        val user = userMe(s)
        val info = user.optJSONObject("data") ?: user.optJSONObject("user_info") ?: user.optJSONObject("user") ?: user
        val id = listOf("sub", "id", "user_id", "userId")
            .firstNotNullOfOrNull { k -> info.optString(k).trim().takeIf { it.isNotEmpty() && it != "null" } }
            ?: throw DriveException("Identity")
        s.owner = id
        return id
    }

    private fun handleTelegramTransferOuter(key: String, args: JSONObject, bytes: ByteArray?): JSONObject {
        if (args.optString("vault").isNotEmpty()) throw DriveException("Invalid")
        val s = getSession(key)
        val owner = synchronized(s.lock) {
            if (s.auth == null) throw DriveException("Expired")
            resolveOwner(s)
        }
        val direction = args.optString("direction")
        return try {
            if (direction == "toTelegram") {
                val backend = object : CloudToTelegramManager.Backend {
                    override fun api(path: String, body: JSONObject): JSONObject {
                        return synchronized(s.lock) {
                            if (sessions[key] !== s || s.auth == null) throw CloudToTelegramManager.ExportException("AccountChanged")
                            try {
                                this@GuangyaEngine.api(s, path, body, false, null)
                            } catch (e: DriveException) {
                                throw CloudToTelegramManager.ExportException(e.reason)
                            }
                        }
                    }

                    override fun httpClient() = proxyHttp.clientFor(s.key)
                }
                toTelegramManager.run(key, owner, args, backend)
            } else {
                val backend = object : TelegramToCloudManager.DriveBackend {
                    override fun api(path: String, body: JSONObject): JSONObject {
                        return synchronized(s.lock) {
                            if (sessions[key] !== s || s.auth == null) throw TelegramToCloudManager.TransferException("AccountChanged")
                            try {
                                this@GuangyaEngine.api(s, path, body, false, null)
                            } catch (e: DriveException) {
                                throw TelegramToCloudManager.TransferException(e.reason, e.providerCode, e.stale)
                            }
                        }
                    }

                    override fun oss(
                        method: String,
                        token: JSONObject,
                        query: Map<String, String>,
                        body: ByteArray?,
                        contentType: String,
                        timeoutMs: Long
                    ): Pair<String, String?> {
                        return try {
                            this@GuangyaEngine.ossRequest(s.key, token, method, query, body, contentType, timeoutMs)
                        } catch (e: DriveException) {
                            throw TelegramToCloudManager.TransferException(e.reason, e.providerCode, e.stale)
                        }
                    }
                }
                toCloudManager.run(key, owner, args, bytes, backend)
            }
        } catch (e: TelegramToCloudManager.TransferException) {
            throw DriveException(e.reason, e.providerCode, e.stale)
        } catch (e: CloudToTelegramManager.ExportException) {
            throw DriveException(e.reason)
        }
    }

    private fun handleTelegramTransfer(s: AccountSession, args: JSONObject, inVault: Boolean): JSONObject {
        if (inVault) throw DriveException("Invalid")
        return handleTelegramTransferOuter(s.key, args, null)
    }

    private fun listAllDirectDownloads(accountKey: String): JSONObject {
        val out = JSONArray()
        val seen = HashSet<String>()
        val liveList = directDownloads.values
            .filter { it.accountKey == accountKey }
            .sortedByDescending { it.updated }
        for (d in liveList) {
            seen.add(d.id)
            out.put(d.toJson())
        }
        val persisted = db.listGuangyaDownloads(accountKey)
        for (i in 0 until persisted.length()) {
            val row = persisted.getJSONObject(i)
            val id = row.optString("id")
            if (seen.add(id)) out.put(row)
        }
        return JSONObject().put("items", out)
    }

    private fun handleControlDownloads(accountKey: String, args: JSONObject): JSONObject {
        val control = args.optString("control")
        val idsArr = args.optJSONArray("ids")
        val filterIds = if (idsArr != null) {
            val set = HashSet<String>()
            for (i in 0 until idsArr.length()) set.add(idsArr.optString(i))
            set
        } else null
        for (d in directDownloads.values) {
            if (d.accountKey != accountKey) continue
            if (filterIds != null && !filterIds.contains(d.id)) continue
            when (control) {
                "pause" -> if (d.status == 1) {
                    d.paused.set(true)
                    d.status = 0
                    d.speed = 0L
                    runCatching { d.call?.cancel() }
                }
                "resume" -> if (d.status == 0) {
                    d.paused.set(false)
                    d.status = 1
                    startDirectDownloadWorker(d)
                }
                "cancel" -> {
                    d.cancelled.set(true)
                    d.status = 3
                    d.speed = 0L
                    runCatching { d.call?.cancel() }
                    runCatching { d.tempFile.delete() }
                    directDownloads.remove(d.id)
                }
            }
        }
        refreshForegroundService()
        return listAllDirectDownloads(accountKey)
    }

    private fun startDirectDownloadWorker(d: ActiveDirectDownload) {
        refreshForegroundService()
        directDownloadPool.execute {
            try {
                var currentUrl = d.url
                var offset = if (d.tempFile.exists()) d.tempFile.length() else 0L
                val client = proxyHttp.clientFor(d.accountKey)
                var resp: okhttp3.Response? = null
                for (hop in 0..5) {
                    if (d.cancelled.get() || d.paused.get()) return@execute
                    if (!GuangyaCrypto.isSafeHttps(currentUrl)) throw IllegalStateException("Unsafe URL")
                    val rb = Request.Builder().url(currentUrl)
                        .header("Accept-Encoding", "identity")
                        .header("Origin", origin)
                        .header("Referer", "$origin/")
                    if (offset > 0L) rb.header("Range", "bytes=$offset-")
                    val call = client.newCall(rb.build())
                    d.call = call
                    val r = call.execute()
                    if (r.code in listOf(301, 302, 303, 307, 308)) {
                        val loc = r.header("Location")
                        r.close()
                        if (loc.isNullOrBlank() || hop == 5) throw IllegalStateException("Bad redirect")
                        currentUrl = URI(currentUrl).resolve(loc).toString()
                        continue
                    }
                    resp = r
                    break
                }
                val r = resp ?: throw IllegalStateException("No response")
                r.use { response ->
                    if (response.code != 200 && response.code != 206) {
                        throw IllegalStateException("HTTP ${response.code}")
                    }
                    if (response.code == 200) {
                        offset = 0L
                    }
                    val contentLen = response.header("Content-Length")?.toLongOrNull() ?: 0L
                    val total = if (response.code == 206) {
                        response.header("Content-Range")?.substringAfter('/')?.toLongOrNull() ?: (offset + contentLen)
                    } else {
                        contentLen
                    }
                    if (total > 0L) d.size = total
                    val stream = response.body?.byteStream() ?: throw IllegalStateException("Empty body")
                    d.tempFile.parentFile?.mkdirs()
                    RandomAccessFile(d.tempFile, "rw").use { raf ->
                        if (offset == 0L) raf.setLength(0L)
                        raf.seek(offset)
                        val buf = ByteArray(64 * 1024)
                        var written = offset
                        var lastAt = System.currentTimeMillis()
                        var lastBytes = written
                        while (true) {
                            if (d.cancelled.get() || d.paused.get()) return@execute
                            val n = stream.read(buf)
                            if (n <= 0) break
                            raf.write(buf, 0, n)
                            written += n
                            d.downloaded = written
                            if (d.size > 0L) {
                                d.progress = ((written * 100L) / d.size).toInt().coerceIn(0, 100)
                            }
                            val now = System.currentTimeMillis()
                            if (now - lastAt >= 400L) {
                                d.speed = ((written - lastBytes) * 1000L) / maxOf(1L, now - lastAt)
                                lastAt = now
                                lastBytes = written
                            }
                        }
                        raf.fd.sync()
                    }
                }
                if (d.cancelled.get() || d.paused.get()) return@execute
                val (savedName, savedSize) = LocalMediaServer.commitTempFile(context, d.tempFile, d.name, d.directory, db)
                d.size = savedSize
                d.downloaded = savedSize
                d.progress = 100
                d.speed = 0L
                d.status = 2
                d.updated = System.currentTimeMillis() / 1000L
                db.upsertGuangyaDownload(d.id, d.accountKey, savedName, savedSize, 2, 100, d.directory, d.updated)
            } catch (_: Exception) {
                if (!d.paused.get() && !d.cancelled.get()) {
                    d.status = 3
                    d.speed = 0L
                    d.updated = System.currentTimeMillis() / 1000L
                    db.upsertGuangyaDownload(d.id, d.accountKey, d.name, d.size, 3, d.progress, d.directory, d.updated)
                    runCatching { d.tempFile.delete() }
                }
            } finally {
                d.call = null
                refreshForegroundService()
            }
        }
    }

    private fun userMe(s: AccountSession, retry: Boolean = true): JSONObject {
        val auth = s.auth ?: return JSONObject()
        requestHost(
            s, "account", "/v1/user/me", null,
            accountHeaders(s, mapOf("Authorization" to "Bearer ${auth.accessToken}")), "GET"
        ).use { resp ->
            if (resp.code == 401 && retry && auth.refreshToken != null) {
                resp.close()
                refreshToken(s)
                return userMe(s, false)
            }
            if (!resp.isSuccessful) return JSONObject()
            val text = resp.body?.string() ?: "{}"
            return try { JSONObject(quoteLargeIds(text)) } catch (_: Exception) { JSONObject() }
        }
    }

    private fun api(
        s: AccountSession,
        path: String,
        body: JSONObject,
        inVault: Boolean,
        vaultToken: String?,
        retry: Boolean = true
    ): JSONObject {
        val auth = s.auth ?: throw DriveException("Expired")
        if (retry && auth.refreshToken != null && auth.expiresAt in 1..System.currentTimeMillis()) {
            refreshToken(s)
        }
        val prefix = if (inVault) "/userres/v1/" else filesPrefix
        val fullPath = if (path.startsWith("/")) path else prefix + path
        val headers = linkedMapOf(
            "Authorization" to "Bearer ${s.auth!!.accessToken}",
            "did" to s.deviceId,
            "dt" to "4"
        )
        if (inVault && !vaultToken.isNullOrEmpty()) headers["X-SafeBox-Token"] = vaultToken

        requestHost(s, "api", fullPath, body, headers, "POST").use { resp ->
            if (resp.code == 401) {
                if (!retry) throw DriveException("Expired")
                resp.close()
                refreshToken(s)
                return api(s, path, body, inVault, vaultToken, false)
            }
            if (!resp.isSuccessful) throw DriveException("Rejected", resp.code)
            val text = resp.body?.string() ?: "{}"
            val result = JSONObject(quoteLargeIds(text))
            val code = result.optInt("code", 0)
            if (code != 0 && !(code == 156 && path.endsWith("get_res_center_token"))) {
                if (inVault && code in listOf(179, 180)) throw DriveException("Locked")
                if (result.optString("msg") == "文件上传中" ||
                    (path.endsWith("get_info_by_task_id") && code in listOf(145, 146, 155, 163))
                ) {
                    throw DriveException("Pending")
                }
                throw DriveException("Rejected", code)
            }
            return result.optJSONObject("data") ?: JSONObject()
        }
    }

    private fun fetchProfile(s: AccountSession, media: (String, String, String?) -> String?): JSONObject {
        val assets = api(s, "/assets/v1/get_assets", JSONObject(), false, null)
        val user = runCatching { userMe(s) }.getOrDefault(JSONObject())
        val info = user.optJSONObject("data") ?: user.optJSONObject("user_info") ?: user.optJSONObject("user") ?: user
        val rawAvatar = listOf("picture", "avatar", "portrait", "headUrl", "avatarUrl", "head_img", "photo", "icon")
            .firstNotNullOfOrNull { info.optString(it).trim().ifEmpty { null } }
            ?: listOf("avatar", "picture").firstNotNullOfOrNull { assets.optString(it).trim().ifEmpty { null } }
        val avatarUrl = when {
            rawAvatar == null -> null
            rawAvatar.startsWith("//") -> "https:$rawAvatar"
            rawAvatar.startsWith("/") -> origin + rawAvatar
            rawAvatar.startsWith("http://") -> "https://" + rawAvatar.removePrefix("http://")
            else -> rawAvatar
        }
        val avatar = avatarUrl?.let { media(it, "image", null) }
        val vip = assets.optInt("vipStatus") == 2 || assets.optInt("svipStatus") == 2
        val vipExpired = !vip && (assets.optInt("vipStatus") == 3 || assets.optInt("svipStatus") == 3)
        val out = JSONObject().apply {
            put("name", info.optString("name").ifEmpty { info.optString("nickname").ifEmpty { info.optString("nickName").ifEmpty { info.optString("username") } } })
            if (avatar != null) put("avatar", avatar)
            put("used", assets.optLong("usedSpaceSize"))
            put("total", assets.optLong("totalSpaceSize"))
            put("vip", vip)
            if (vipExpired) put("vipExpired", true)
            if (assets.has("vipExpireTime")) put("expiry", assets.opt("vipExpireTime"))
        }
        val retention = listOf("recycleBinRetentionDays", "recycleDays", "trashRetentionDays", "recycleBinDays", "trashDays")
            .firstNotNullOfOrNull { k -> assets.optInt(k, 0).takeIf { it > 0 } }
        if (retention != null) out.put("trashRetentionDays", retention)
        val vu = parseTimestamp(assets.opt("safeBoxUtime") ?: assets.opt("safeBoxUpdateTime") ?: assets.opt("safeboxUtime"))
        if (vu > 0) out.put("vaultUpdated", vu)
        return out
    }

    private fun fetchDetail(s: AccountSession, id: String, inVault: Boolean, vaultToken: String?): JSONObject {
        val result = api(s, "file/get_file_detail", JSONObject().put("fileId", id), inVault, vaultToken)
        val data = result.optJSONObject("fileInfo") ?: result
        val parentIds = data.optString("fullParentIds").split('/').filter { it.isNotEmpty() }
        val locParts = result.optString("location").split('/').filter { it.isNotEmpty() }
        val pathArr = JSONArray()
        if (parentIds.isNotEmpty() && locParts.size == parentIds.size + 1) {
            for (i in parentIds.indices) {
                pathArr.put(JSONObject().put("id", parentIds[i]).put("name", locParts[i]).put("folder", true))
            }
        }
        return JSONObject().apply {
            put("size", data.optLong("fileSize", data.optLong("totalSize")))
            put("created", data.opt("ctime"))
            put("updated", data.opt("utime"))
            if (data.has("fileCount")) put("count", data.opt("fileCount"))
            else if (data.has("fileNum")) put("count", data.opt("fileNum"))
            val vi = data.optJSONObject("videoInfo")
            if (data.has("duration")) put("duration", data.opt("duration"))
            else if (vi?.has("duration") == true) put("duration", vi.opt("duration"))
            if (data.has("width")) put("width", data.opt("width"))
            else if (vi?.has("width") == true) put("width", vi.opt("width"))
            if (data.has("height")) put("height", data.opt("height"))
            else if (vi?.has("height") == true) put("height", vi.opt("height"))
            val hash = data.optString("md5").ifEmpty { data.optString("gcid") }
            if (hash.isNotEmpty()) put("hash", hash)
            if (pathArr.length() > 0) put("path", pathArr)
        }
    }

    private fun fetchPreviewOrDownload(
        s: AccountSession,
        op: String,
        args: JSONObject,
        inVault: Boolean,
        vaultToken: String?,
        media: (String, String, String?) -> String?
    ): JSONObject {
        val fileId = required(args.optString("id"))
        val kind = args.optString("kind").ifEmpty { "video" }
        var data: JSONObject? = null
        val shareRef = args.optString("ref")
        if (shareRef.isNotEmpty()) {
            val sh = s.shared?.takeIf { it.ref == shareRef } ?: throw DriveException("Invalid")
            data = api(s, "get_share_download_url", JSONObject().put("fileId", fileId).put("accessToken", sh.accessToken), false, null)
        } else if (op == "preview" && kind == "video" && !args.optBoolean("raw", false)) {
            val preferTranscode = args.optBoolean("preferTranscode", false)
            try {
                val detail = api(s, "/userres/v1/file/get_file_detail", JSONObject().put("fileId", fileId), inVault, vaultToken)
                val gcid = pickVideoGcid(detail, preferTranscode)
                if (!gcid.isNullOrEmpty()) {
                    data = api(s, "/userres/v1/file/get_vod_download_url", JSONObject().put("fileId", fileId).put("gcid", gcid), inVault, vaultToken)
                }
            } catch (e: DriveException) {
                if (e.reason == "Expired" || e.reason == "Locked") throw e
            }
        } else if (op == "preview" && kind == "image") {
            try {
                data = api(s, "/userres/v1/get_res_download_url", JSONObject().put("fileId", fileId), inVault, vaultToken)
            } catch (e: DriveException) {
                if (e.reason == "Expired" || e.reason == "Locked") throw e
                val detail = api(s, "/userres/v1/file/get_file_detail", JSONObject().put("fileId", fileId), inVault, vaultToken)
                val info = detail.optJSONObject("fileInfo") ?: detail
                val thumb = listOf("thumbnail", "thumbnailUrl", "thumb").firstNotNullOfOrNull { info.optString(it).ifEmpty { null } }
                if (thumb != null) return JSONObject().put("url", required(media(thumb, "image", "preview")))
                throw e
            }
        }
        val finalData = data ?: api(s, "/userres/v1/get_res_download_url", JSONObject().put("fileId", fileId), inVault, vaultToken)
        val address = finalData.optString("signedURL").ifEmpty { finalData.optString("downloadUrl").ifEmpty { finalData.optString("url") } }
        if (op == "preview") {
            val pathLower = runCatching { URI(address).path?.lowercase() ?: "" }.getOrDefault("")
            val isHls = kind == "video" && pathLower.endsWith(".m3u8")
            val mediaKind = if (isHls) "hls" else kind
            val out = JSONObject().put("url", required(media(address, mediaKind, null)))
            if (kind == "video" && (isHls || pathLower.endsWith(".mp4") || pathLower.endsWith(".webm") || pathLower.endsWith(".mov") || pathLower.endsWith(".mkv"))) {
                out.put("hls", isHls)
            }
            return out
        }
        if (!GuangyaCrypto.isSafeHttps(address)) throw DriveException("Failed")
        val dir = args.optString("dir").ifEmpty { db.downloadsDir.absolutePath }
        val rawName = args.optString("name").ifEmpty { "download" }
        val dlId = UUID.randomUUID().toString()
        val tmpFile = File(db.resolveTempCacheDir(), "gy-$dlId.part")
        val dl = ActiveDirectDownload(dlId, s.key, rawName, dir, address, tmpFile)
        if (!inVault && shareRef.isEmpty()) {
            directDownloads[dlId] = dl
            db.upsertGuangyaDownload(dlId, s.key, rawName, 0L, 1, 0, dir, dl.updated)
        }
        startDirectDownloadWorker(dl)
        return JSONObject().put("id", dlId)
    }

    private fun resolveTorrent(s: AccountSession, bytes: ByteArray?): JSONObject {
        if (bytes == null || bytes.isEmpty()) throw DriveException("Invalid")
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("torrent", "file.torrent", bytes.toRequestBody(octetMediaType))
            .build()
        val auth = s.auth ?: throw DriveException("Expired")
        val req = Request.Builder()
            .url("https://api.guangyapan.com/nd.bizcloudcollection.s/v1/resolve_torrent")
            .header("Authorization", "Bearer ${auth.accessToken}")
            .header("Origin", origin)
            .header("Referer", "$origin/")
            .header("did", s.deviceId)
            .header("dt", "4")
            .post(form)
            .build()
        proxyHttp.clientFor(s.key).newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw DriveException("Rejected", resp.code)
            val result = JSONObject(quoteLargeIds(resp.body?.string() ?: "{}"))
            if (result.optInt("code", 0) != 0) throw DriveException("Rejected", result.optInt("code"))
            val data = result.optJSONObject("data") ?: JSONObject()
            val bt = data.optJSONObject("btResInfo") ?: throw DriveException("Failed")
            val hash = required(bt.optString("infoHash"))
            return JSONObject().apply {
                put("url", "magnet:?xt=urn:btih:$hash")
                put("name", bt.optString("name").ifEmpty { bt.optString("fileName").ifEmpty { bt.optString("title") } })
                put("size", bt.optLong("totalSize", bt.optLong("fileSize")))
                put("count", bt.optInt("fileCount", bt.optJSONArray("fileList")?.length() ?: 0))
            }
        }
    }

    private fun resolveResource(s: AccountSession, url: String): JSONObject {
        val data = api(s, "/nd.bizcloudcollection.s/v1/resolve_res", JSONObject().put("url", url), false, null)
        val info = data.optJSONObject("btResInfo") ?: data.optJSONObject("urlResInfo") ?: data.optJSONObject("emuleResInfo") ?: data
        return JSONObject().apply {
            put("url", url)
            put("name", info.optString("name").ifEmpty { info.optString("fileName").ifEmpty { info.optString("title") } })
            put("size", info.optLong("totalSize", info.optLong("fileSize")))
            put("count", info.optInt("fileCount", info.optJSONArray("fileList")?.length() ?: 0))
        }
    }

    private fun handleUpload(s: AccountSession, args: JSONObject, bytes: ByteArray?, inVault: Boolean, vaultToken: String?, toolId: String? = null): JSONObject {
        val offset = args.optLong("offset", 0L)
        val vaultRef = args.optString("vault").ifEmpty { null }
        var state = if (toolId != null) s.toolUploads[toolId] else s.uploadState
        if (offset > 0 && state?.vault != vaultRef || toolId != null && offset == 0L && state != null) throw DriveException("Invalid")
        val name = args.optString("name")
        val size = args.optLong("size", 0L)
        val parentId = args.optString("parentId")
        val gcid = args.optString("gcid")

        if (offset == 0L) {
            if (name.isEmpty() || size <= 0L || size > 10000L * partSize) throw DriveException("Invalid")
            val small = size < 1024L * 1024L
            if (small && (bytes == null || bytes.size.toLong() != size)) throw DriveException("Invalid")
            if (toolId == null && !small && !Regex("^[A-F0-9]{40}$").matches(gcid)) throw DriveException("Invalid")
            val resObj = JSONObject().put("fileSize", size)
            if (small && bytes != null) resObj.put("md5", GuangyaCrypto.md5Base64(bytes))
            val token = api(s, "get_res_center_token", JSONObject().apply {
                put("capacity", 2); put("name", name); put("parentId", parentId); put("res", resObj)
            }, inVault, vaultToken)
            val taskId = token.optString("taskId")
            if (taskId.isEmpty()) throw DriveException("Failed")
            state = UploadState(token = token, size = size, received = 0L, parts = mutableListOf(), vault = vaultRef)
            if (small && bytes != null) {
                if (token.has("creds")) ossRequest(s.key, token, "PUT", emptyMap(), bytes, "application/octet-stream")
            } else {
                if (toolId != null || !api(s, "check_can_flash_upload", JSONObject().put("taskId", taskId).put("gcid", gcid), inVault, vaultToken).optBoolean("canFlashUpload", false)) {
                    val (xml, _) = ossRequest(s.key, token, "POST", mapOf("uploads" to ""), null, "application/octet-stream")
                    val m = Pattern.compile("<UploadId>([^<]+)</UploadId>").matcher(xml)
                    if (!m.find()) throw DriveException("Failed")
                    state.uploadId = m.group(1)
                }
            }
            if (toolId != null) s.toolUploads[toolId] = state else s.uploadState = state
        }

        val st = state ?: throw DriveException("Invalid")
        if (st.received != offset || st.size != size) throw DriveException("Invalid")
        if (st.uploadId != null && offset < size) {
            if (bytes == null || bytes.size.toLong() != minOf(partSize.toLong(), size - offset)) throw DriveException("Invalid")
            val partNum = (st.parts.size + 1).toString()
            val (_, etag) = ossRequest(s.key, st.token, "PUT", mapOf("partNumber" to partNum, "uploadId" to st.uploadId!!), bytes, "application/octet-stream")
            if (etag.isNullOrEmpty() || etag.any { it == '<' || it == '>' || it == '&' }) throw DriveException("Failed")
            st.parts.add("<Part><PartNumber>$partNum</PartNumber><ETag>\"$etag\"</ETag></Part>")
            st.received += bytes.size
            if (st.received < size) return JSONObject().put("done", false)
        }
        if (st.uploadId != null) {
            val xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CompleteMultipartUpload>${st.parts.joinToString("")}</CompleteMultipartUpload>"
            ossRequest(s.key, st.token, "POST", mapOf("uploadId" to st.uploadId!!), xml.toByteArray(Charsets.UTF_8), "application/xml")
        }
        st.verifying = true
        for (attempt in 0..3) {
            try {
                val info = api(s, "file/get_info_by_task_id", JSONObject().put("taskId", st.token.getString("taskId")), inVault, vaultToken)
                val fid = info.optString("fileId").ifEmpty { info.optJSONObject("fileInfo")?.optString("fileId") ?: "" }
                if (fid.isNotEmpty()) {
                    if (toolId != null) s.toolUploads.remove(toolId) else s.uploadState = null
                    return JSONObject().put("done", true)
                }
                throw DriveException("Pending")
            } catch (e: DriveException) {
                if (e.reason != "Pending" || attempt == 3) throw e
                Thread.sleep(2000)
            }
        }
        return JSONObject().put("done", true)
    }

    private fun ossRequest(
        accountKey: String,
        token: JSONObject,
        method: String,
        query: Map<String, String>,
        body: ByteArray?,
        contentType: String,
        timeoutMs: Long = 0L
    ): Pair<String, String?> {
        val creds = token.getJSONObject("creds")
        val endpoint = token.getString("fullEndPoint").trimEnd('/')
        val objectPath = token.getString("objectPath").trimStart('/')
        val bucketName = token.getString("bucketName")
        val baseUrl = "$endpoint/$objectPath"
        if (!baseUrl.startsWith("https://")) throw DriveException("Invalid")
        val sortedKeys = query.keys.sorted()
        val suffix = sortedKeys.joinToString("&") { k -> val v = query[k]; if (!v.isNullOrEmpty()) "$k=$v" else k }
        val qs = sortedKeys.joinToString("&") { k ->
            URLEncoder.encode(k, "UTF-8") + "=" + URLEncoder.encode(query[k] ?: "", "UTF-8")
        }
        val finalUrl = if (qs.isNotEmpty()) "$baseUrl?$qs" else baseUrl
        val dateFmt = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss z", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("GMT")
        }
        val date = dateFmt.format(Date())
        val digest = if (body != null) GuangyaCrypto.md5Base64(body) else ""
        val secToken = creds.getString("sessionToken").trim()
        val resource = "/$bucketName/$objectPath${if (suffix.isNotEmpty()) "?$suffix" else ""}"
        val canonical = listOf(method, digest, contentType, date, "x-oss-date:$date", "x-oss-security-token:$secToken", resource).joinToString("\n")
        val sig = GuangyaCrypto.hmacSha1Base64(creds.getString("secretAccessKey"), canonical)

        val rb = Request.Builder().url(finalUrl)
            .header("Authorization", "OSS ${creds.getString("accessKeyID")}:$sig")
            .header("x-oss-date", date)
            .header("x-oss-security-token", secToken)
            .header("Content-Type", contentType)
        if (digest.isNotEmpty()) rb.header("Content-MD5", digest)
        val reqBody = when {
            body != null -> body.toRequestBody(contentType.toMediaType())
            method == "POST" || method == "PUT" -> ByteArray(0).toRequestBody(contentType.toMediaType())
            else -> null
        }
        rb.method(method, reqBody)
        val call = proxyHttp.clientFor(accountKey).newCall(rb.build())
        if (timeoutMs > 0) call.timeout().timeout(120_000L, TimeUnit.MILLISECONDS)
        val watch = if (timeoutMs in 1L until 120_000L) {
            partDeadlines.watch(accountKey, timeoutMs) { call.cancel() }
        } else null
        try {
            call.execute().use { resp ->
                val xml = resp.body?.string() ?: ""
                if (!resp.isSuccessful || xml.contains("<Error>")) {
                    val isStale = Regex("<Code>(SecurityTokenExpired|InvalidAccessKeyId|NoSuchUpload|InvalidSecurityToken|ExpiredToken)</Code>").containsMatchIn(xml)
                    throw DriveException("Failed", stale = isStale)
                }
                return xml to resp.header("etag")?.replace("\"", "")
            }
        } catch (e: IOException) {
            if (timeoutMs > 0 && call.isCanceled()) throw TelegramToCloudManager.PartTimeout(e)
            throw e
        } finally {
            watch?.close()
        }
    }

    private fun mapRows(data: JSONObject, kind: String, media: (String, String, String?) -> String?, privateList: Boolean): JSONObject {
        val list = data.optJSONArray("list")
            ?: data.optJSONArray("files")
            ?: data.optJSONArray("tasks")
            ?: data.optJSONArray("shares")
            ?: if (data.optLong("total", 0L) > 0L) throw DriveException("InvalidList") else JSONArray()
        val items = JSONArray()
        var hidden = 0
        var vaultUpdated = 0L

        for (i in 0 until list.length()) {
            val item = list.optJSONObject(i) ?: continue
            when (kind) {
                "tasks" -> {
                    val obj = JSONObject().apply {
                        put("name", item.optString("name").ifEmpty { item.optString("fileName").ifEmpty { item.optString("title").ifEmpty { item.optString("url").ifEmpty { item.optString("taskId") } } } })
                        if (item.has("taskId")) put("id", item.optString("taskId"))
                        put("status", item.optInt("status"))
                        put("progress", item.optInt("progress"))
                        val sz = positiveSize(item.opt("totalSize") ?: item.opt("fileSize"))
                        if (sz > 0) put("size", sz)
                        val ut = item.optLong("utime", 0L)
                        if (ut > 0) put("updated", ut)
                    }
                    items.put(obj)
                }
                "shares" -> {
                    val thumb = firstNonEmpty(item, "thumbnail", "thumbnailUrl", "thumb", "coverUrl")
                    val created = item.optLong("createTime", item.optLong("ctime", 0L))
                    val opts = JSONObject().apply {
                        put("shareType", item.optInt("shareType", 0))
                        put("autoFillCode", item.optBoolean("autoFillCode", false))
                        put("validateDuration", item.optInt("validateDuration", 604800))
                        put("trafficLimit", item.optString("trafficLimit", "0"))
                        put("maxRestoreCount", item.optInt("maxRestoreCount", 0))
                        put("downloadType", item.optInt("downloadType", 1))
                    }
                    items.put(JSONObject().apply {
                        put("name", item.optString("title"))
                        put("id", item.optString("id").ifEmpty { item.optString("shareId") })
                        put("url", item.optString("shareUrl"))
                        put("code", item.optString("code"))
                        put("folder", item.optInt("resType") == 2)
                        put("fileType", item.optInt("fileType", 0))
                        if (created > 0) put("updated", created)
                        put("shareStatus", if (item.has("shareStatus")) item.optInt("shareStatus") else 1)
                        if (item.has("leftTime")) put("leftTime", item.optLong("leftTime"))
                        put("usedTraffic", item.optLong("usedTraffic", 0L))
                        if (item.optBoolean("enableShareCode", false)) put("enableShareCode", true)
                        if (item.optString("shareCode").isNotEmpty()) put("shareCode", item.optString("shareCode"))
                        if (item.optBoolean("hasAuditReject", false)) put("hasAuditReject", true)
                        if (item.optInt("rejectedCount", 0) > 0) put("rejectedCount", item.optInt("rejectedCount"))
                        thumb?.let { media(it, "image", "thumb") }?.let { put("thumbnail", it) }
                        put("options", opts)
                    })
                }
                else -> {
                    val fid = item.optString("fileId")
                    if ((item.optInt("dirType") == 20 || fid == "safebox") && !privateList) {
                        val ts = pickTimestamp(item)
                        if (ts > 0) vaultUpdated = ts
                        hidden++
                        continue
                    }
                    val fname = item.optString("fileName")
                    if (fid.isEmpty() || fname.isEmpty()) continue
                    val thumb = firstNonEmpty(item, "thumbnail", "thumbnailUrl", "thumb", "coverUrl")
                    val parentName = firstNonEmpty(item, "parentName", "parentFileName", "dirName", "folderName")
                    val deletedAt = if (kind == "trash") parseTimestamp(item.opt("deleteTime") ?: item.opt("dtime") ?: item.opt("delTime") ?: item.opt("utime")) else 0L
                    items.put(JSONObject().apply {
                        put("id", fid)
                        put("name", fname)
                        put("size", positiveSize(item.opt("fileSize")))
                        put("folder", if (kind == "quickAccess") (!item.has("resType") || item.optInt("resType") == 2) else item.optInt("resType") == 2)
                        put("fileType", item.optInt("fileType", 0))
                        put("updated", if (deletedAt > 0) deletedAt else item.optLong("utime", 0L))
                        if (item.optInt("dirType") == 5) put("directLink", true)
                        if (kind == "quickAccess" || item.optBoolean("collected", false)) put("collected", true)
                        if (item.optString("parentId").isNotEmpty()) put("parentId", item.optString("parentId"))
                        if (parentName != null) put("parentName", parentName)
                        if (kind == "trash") {
                            val exp = parseTimestamp(item.opt("expireTime") ?: item.opt("expiredTime") ?: item.opt("deleteExpireTime") ?: item.opt("clearTime") ?: item.opt("recycleExpireTime"))
                            if (exp > 0) put("expireTime", exp)
                            val ld = listOf("leftDays", "remainDays", "retentionDays", "expireDays").firstNotNullOfOrNull { if (item.has(it)) item.optInt(it) else null }
                            if (ld != null && ld >= 0) put("leftDays", ld)
                            val lt = listOf("leftTime", "remainTime").firstNotNullOfOrNull { if (item.has(it)) item.optLong(it) else null }
                            if (lt != null && lt > 0) put("leftTime", lt)
                        }
                        thumb?.let { media(it, "image", "thumb") }?.let { put("thumbnail", it) }
                    })
                }
            }
        }
        val skipped = list.length() - items.length() - hidden
        return JSONObject().apply {
            put("items", items)
            if (kind == "search" && data.has("total")) put("total", data.optLong("total"))
            if (vaultUpdated > 0) put("vaultUpdated", vaultUpdated)
            if (hidden > 0) put("hidden", hidden)
            if (skipped > 0) put("skipped", skipped)
        }
    }

    private fun mapRecent(data: JSONObject, media: (String, String, String?) -> String?): JSONObject {
        val batches = data.optJSONArray("list") ?: JSONArray()
        val items = JSONArray()
        val opMap = mapOf(1 to "view", 2 to "download", 3 to "upload", 4 to "delete", 5 to "share")
        for (i in 0 until batches.length()) {
            val batch = batches.optJSONObject(i) ?: continue
            val batchTime = parseTimestamp(batch.opt("ctime") ?: batch.opt("createTime") ?: batch.opt("actionTime") ?: batch.opt("utime"))
            val recentOp = opMap[batch.optInt("actionType", batch.optInt("action", batch.optInt("opType", batch.optInt("type", -1))))]
            val recentLabel = firstNonEmpty(batch, "actionDesc", "actionName", "actionText", "opDesc", "opName", "desc", "title")
            val details = batch.optJSONArray("actionDetails") ?: continue
            val mapped = mutableListOf<JSONObject>()
            for (j in 0 until details.length()) {
                val d = details.optJSONObject(j) ?: continue
                val fid = d.optString("fileId").ifEmpty { d.optString("id") }
                val fname = d.optString("fileName").ifEmpty { d.optString("name") }
                if (fid.isEmpty() || fname.isEmpty()) continue
                val thumb = firstNonEmpty(d, "thumbnail", "thumbnailUrl", "thumb", "coverUrl")
                val actedAt = parseTimestamp(d.opt("utime") ?: d.opt("ctime") ?: d.opt("actionTime") ?: d.opt("time")).let { if (it > 0) it else batchTime }
                mapped.add(JSONObject().apply {
                    put("id", fid); put("name", fname)
                    put("size", positiveSize(d.opt("fileSize") ?: d.opt("size")))
                    put("folder", d.optInt("resType") == 2)
                    put("fileType", d.optInt("fileType", 0))
                    put("updated", actedAt); put("actedAt", actedAt)
                    if (recentOp != null) put("recentOp", recentOp)
                    if (recentLabel != null) put("recentLabel", recentLabel)
                    thumb?.let { media(it, "image", "thumb") }?.let { put("thumbnail", it) }
                })
            }
            if (mapped.isEmpty()) continue
            val cid = batch.optString("collectionId").ifEmpty { batch.optString("id") }.ifEmpty { null }
            if (mapped.size == 1) {
                val one = mapped[0]
                if (cid != null) one.put("collectionId", cid)
                items.put(one)
            } else {
                val first = mapped[0]
                val arr = JSONArray()
                mapped.forEach { arr.put(it) }
                items.put(JSONObject().apply {
                    put("id", cid ?: first.getString("id"))
                    if (cid != null) put("collectionId", cid)
                    put("name", first.getString("name"))
                    put("fileType", first.optInt("fileType"))
                    put("folder", false)
                    put("updated", if (batchTime > 0) batchTime else first.optLong("actedAt"))
                    put("actedAt", if (batchTime > 0) batchTime else first.optLong("actedAt"))
                    if (recentOp != null) put("recentOp", recentOp)
                    if (recentLabel != null) put("recentLabel", recentLabel)
                    put("recentCount", mapped.size)
                    put("recentFiles", arr)
                    if (first.has("thumbnail")) put("thumbnail", first.getString("thumbnail"))
                })
            }
        }
        val out = JSONObject().put("items", items)
        if (data.optBoolean("hasMore", false) && data.optString("cursor").isNotEmpty()) out.put("cursor", data.optString("cursor"))
        return out
    }

    private fun pickVideoGcid(detail: JSONObject, preferTranscode: Boolean = false): String? {
        val raw = detail.optJSONArray("videoResource") ?: JSONArray()
        val variants = mutableListOf<JSONObject>()
        for (i in 0 until raw.length()) {
            val item = raw.optJSONObject(i) ?: continue
            val info = item.optJSONObject("info")
            val src = info?.optInt("source", item.optInt("source", 0)) ?: item.optInt("source", 0)
            if (src in listOf(0, 1) && (item.optString("gcid").isNotEmpty() || item.optString("media_id").isNotEmpty())) {
                variants.add(item)
            }
        }
        val firstSrc = if (preferTranscode) 0 else 1
        val secondSrc = if (preferTranscode) 1 else 0
        fun sourceOf(it: JSONObject): Int = it.optJSONObject("info")?.optInt("source", it.optInt("source", 0)) ?: it.optInt("source", 0)
        fun isDefault(it: JSONObject): Boolean = it.optBoolean("defaultResolution") || it.optJSONObject("info")?.optBoolean("defaultResolution") == true
        fun pixels(it: JSONObject): Long {
            val info = it.optJSONObject("info")
            val res = info?.optJSONObject("resolution")
            val w = res?.optInt("width", info.optInt("width", 0)) ?: 0
            val h = res?.optInt("height", info.optInt("height", 0)) ?: 0
            return if (w > 0 && h > 0) w.toLong() * h.toLong() else Long.MAX_VALUE
        }
        val byDefault = variants.firstOrNull { sourceOf(it) == firstSrc && isDefault(it) }
            ?: variants.filter { sourceOf(it) == firstSrc }.minByOrNull(::pixels)
            ?: variants.firstOrNull { sourceOf(it) == secondSrc && isDefault(it) }
            ?: variants.filter { sourceOf(it) == secondSrc }.minByOrNull(::pixels)
        val picked = byDefault ?: variants.minByOrNull(::pixels)
        return picked?.optString("gcid")?.ifEmpty { picked.optString("media_id") }
            ?: detail.optJSONObject("fileInfo")?.optString("gcid")?.ifEmpty { null }
    }

    private fun parseShareLink(raw: String, explicitCode: String?): Pair<String, String> {
        val text = required(raw)
        val m = Pattern.compile("https://(?:www\\.)?guangyapan\\.com/s/([\\w-]+)(?:\\?[^\\s\"'\\u3000-\\u9fff]*)?").matcher(text)
        if (!m.find()) throw DriveException("Invalid")
        val shareId = m.group(1)!!
        val fullUrl = m.group(0)!!
        var code = explicitCode?.trim() ?: ""
        if (code.isEmpty()) {
            val q = try { URI(fullUrl).rawQuery ?: "" } catch (_: Exception) { "" }
            for (part in q.split('&')) {
                if (part.startsWith("shareCode=")) code = URLDecoder.decode(part.substringAfter('='), "UTF-8")
            }
        }
        if (code.isEmpty()) {
            val cm = Pattern.compile("(?:提取码|密码)\\s*[:：]?\\s*([a-z0-9]{4})(?![a-z0-9])", Pattern.CASE_INSENSITIVE).matcher(text)
            if (cm.find()) code = cm.group(1) ?: ""
        }
        return shareId to code
    }

    private fun getShareAccessToken(s: AccountSession, url: String, code: String?): String {
        val (shareId, extracted) = parseShareLink(url, code)
        val data = api(s, "get_share_access_token", JSONObject().put("shareId", shareId).put("code", extracted), false, null)
        return required(data.optString("accessToken"))
    }

    private fun buildShareOptions(options: JSONObject?, code: String?): JSONObject {
        val opts = options ?: JSONObject()
        val validateDuration = opts.optInt("validateDuration", 604800)
        val shareType = opts.optInt("shareType", 0)
        val trafficLimit = opts.optString("trafficLimit", "0")
        val maxRestoreCount = opts.optInt("maxRestoreCount", 0)
        val downloadType = opts.optInt("downloadType", 1)
        if (validateDuration !in listOf(0, 86400, 604800, 2592000) || shareType !in 0..2 ||
            (shareType == 2 && !Regex("^[a-z0-9]{4}$", RegexOption.IGNORE_CASE).matches(code ?: "")) ||
            !Regex("^\\d+$").matches(trafficLimit) || maxRestoreCount < 0 || downloadType !in 0..1
        ) throw DriveException("Invalid")
        return JSONObject().apply {
            put("validateDuration", validateDuration)
            put("shareType", shareType)
            put("code", if (shareType == 2) code ?: "" else "")
            put("autoFillCode", shareType != 0 && opts.optBoolean("autoFillCode", false))
            put("trafficLimit", trafficLimit)
            put("maxRestoreCount", maxRestoreCount)
            put("downloadType", downloadType)
        }
    }

    private fun extractIds(args: JSONObject): List<String> {
        val out = mutableListOf<String>()
        val arr = args.optJSONArray("ids")
        if (arr != null) {
            for (i in 0 until arr.length()) out.add(required(arr.optString(i)))
        } else {
            out.add(required(args.optString("id")))
        }
        if (out.isEmpty() || out.size > 50) throw DriveException("Invalid")
        return out
    }

    private fun taskResp(data: JSONObject): JSONObject = JSONObject().apply {
        val tid = data.optString("taskId")
        if (tid.isNotEmpty()) put("taskId", tid)
    }

    private fun required(value: String?): String {
        val t = value?.trim() ?: ""
        if (t.isEmpty()) throw DriveException("Invalid")
        return t
    }

    private fun positiveSize(raw: Any?): Long {
        val num = when (raw) {
            is Number -> raw.toLong()
            is String -> raw.toLongOrNull() ?: 0L
            else -> 0L
        }
        return if (num > 0L) num else 0L
    }

    private fun parseTimestamp(raw: Any?): Long {
        val num = when (raw) {
            is Number -> raw.toLong()
            is String -> raw.toLongOrNull() ?: 0L
            else -> 0L
        }
        if (num <= 0L) return 0L
        return if (num > 1_000_000_000_000L) num / 1000L else num
    }

    private fun pickTimestamp(obj: JSONObject?): Long {
        if (obj == null) return 0L
        for (k in listOf("utime", "updateTime", "modifyTime", "mtime", "ctime", "createTime")) {
            val ts = parseTimestamp(obj.opt(k))
            if (ts > 0) return ts
        }
        return 0L
    }

    private fun firstNonEmpty(obj: JSONObject, vararg keys: String): String? {
        for (k in keys) {
            val v = obj.optString(k).trim()
            if (v.isNotEmpty()) return v
        }
        return null
    }

    /**
     * Preserve 64-bit integer IDs before org.json converts them to Double.
     */
    private fun quoteLargeIds(json: String): String {
        val p = Pattern.compile("\"([a-zA-Z0-9_]*[iI][dD])\"\\s*:\\s*(\\d{16,})")
        return p.matcher(json).replaceAll("\"$1\":\"$2\"")
    }

    fun close() {
        for (d in directDownloads.values) {
            d.cancelled.set(true)
            runCatching { d.call?.cancel() }
        }
        directDownloads.clear()
        directDownloadPool.shutdownNow()
        toCloudManager.close()
        toTelegramManager.close()
    }

    private fun err(reason: String) = JSONObject().put("error", reason)
}
