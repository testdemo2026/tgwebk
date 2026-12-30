package org.tweb.android

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import android.os.StatFs
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.URI
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Full Kotlin port of desktop/drive/telegramExports.cjs + exportDownload.cjs.
 * Supports both transfer modes for Guangya Drive -> Telegram:
 * - Download-then-upload (options.stream=false): downloads full file via 4 MiB Range requests, verifies SHA-256/MD5/GCID,
 *   then serves chunks to telegramExportRunner for Telegram upload.
 * - Stream / save-while-downloading (options.stream=true): serves flushed 4 MiB blocks immediately while OkHttp downloads ahead,
 *   holding only the final block until full-file checksum verification completes.
 */
class CloudToTelegramManager(
    private val directory: File,
    private val mediaServer: LocalMediaServer,
    private val onActivity: (Boolean) -> Unit
) {
    class ExportException(val reason: String) : RuntimeException(reason)

    interface Backend {
        fun api(path: String, body: JSONObject): JSONObject
        fun httpClient(): OkHttpClient
    }

    companion object {
        const val BLOCK_SIZE = 4 * 1024 * 1024
        private val MD5_RE = Regex("^[a-f0-9]{32}$", RegexOption.IGNORE_CASE)
        private val GCID_RE = Regex("^[a-f0-9]{40}$", RegexOption.IGNORE_CASE)
        private val UUID_RE = Regex("^[a-f0-9-]{36}$", RegexOption.IGNORE_CASE)
    }

    private class LiveTask(
        val job: JSONObject,
        val key: String
    ) {
        val aborted = AtomicBoolean(false)
        @Volatile var currentCall: Call? = null
        @Volatile var work: Future<*>? = null
        @Volatile var error: String? = null
        @Volatile var received: Long = 0L

        fun abort() {
            aborted.set(true)
            runCatching { currentCall?.cancel() }
        }
    }

    private val rng = SecureRandom()
    private val downloadPool = Executors.newCachedThreadPool()
    private val dbLock = Any()
    private val live = ConcurrentHashMap<String, LiveTask>()

    private val dbFile = File(directory.apply { mkdirs() }, "exports.sqlite")
    private val sqlDb: SQLiteDatabase = SQLiteDatabase.openOrCreateDatabase(dbFile, null).apply {
        enableWriteAheadLogging()
        execSQL("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, scope TEXT NOT NULL, dest TEXT NOT NULL, data TEXT NOT NULL)")
        execSQL("CREATE TABLE IF NOT EXISTS receipts (dest TEXT NOT NULL, identity TEXT NOT NULL, mid INTEGER NOT NULL, doc TEXT NOT NULL, PRIMARY KEY(dest, identity, mid))")
        execSQL("CREATE TABLE IF NOT EXISTS claims (dest TEXT NOT NULL, identity TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(dest, identity))")
        execSQL("CREATE TABLE IF NOT EXISTS cache_actions (id TEXT PRIMARY KEY, name TEXT)")
    }

    init {
        recoverOnStartup()
        flushPendingCacheActions()
    }

    private fun recoverOnStartup() {
        val updates = mutableListOf<JSONObject>()
        synchronized(dbLock) {
            sqlDb.rawQuery("SELECT data FROM tasks", null).use { c ->
                while (c.moveToNext()) {
                    val job = JSONObject(c.getString(0))
                    val st = job.optString("state")
                    if (st == "sending") {
                        job.put("state", "uncertain")
                        updates.add(job)
                    } else if (st == "running") {
                        job.put("state", "queued")
                        updates.add(job)
                    } else if (st in listOf("done", "cancelled", "duplicate") && !job.optJSONObject("options")?.optBoolean("keepCache", false)!!) {
                        runCatching { partFile(job.getString("id")).delete() }
                    }
                }
            }
            for (j in updates) saveJobLocked(j)
        }
    }

    private fun partFile(id: String): File {
        if (!UUID_RE.matches(id)) throw ExportException("Invalid")
        return File(directory, "$id.part")
    }

    private fun flushPendingCacheActions() {
        val actions = mutableListOf<Pair<String, String?>>()
        synchronized(dbLock) {
            sqlDb.rawQuery("SELECT id, name FROM cache_actions", null).use { c ->
                while (c.moveToNext()) {
                    actions.add(c.getString(0) to if (c.isNull(1)) null else c.getString(1))
                }
            }
        }
        for ((id, name) in actions) flushCache(id, name)
    }

    private fun scheduleCacheLocked(id: String, keepName: String?) {
        val cv = ContentValues().apply {
            put("id", id)
            if (keepName != null) put("name", keepName) else putNull("name")
        }
        sqlDb.insertWithOnConflict("cache_actions", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun flushCache(id: String, keepName: String?) {
        runCatching {
            val file = partFile(id)
            if (!keepName.isNullOrEmpty() && file.exists()) {
                val keptDir = File(directory, "Kept").apply { mkdirs() }
                val dst = LocalMediaServer.uniqueFile(keptDir, keepName)
                if (!file.renameTo(dst)) {
                    file.copyTo(dst, overwrite = true)
                    file.delete()
                }
            } else {
                file.delete()
            }
            synchronized(dbLock) {
                sqlDb.delete("cache_actions", "id = ?", arrayOf(id))
            }
        }
    }

    private fun saveJobLocked(job: JSONObject) {
        val cv = ContentValues().apply { put("data", job.toString()) }
        sqlDb.update("tasks", cv, "id = ?", arrayOf(job.getString("id")))
    }

    private fun saveJob(job: JSONObject) {
        synchronized(dbLock) { saveJobLocked(job) }
    }

    private fun identities(owner: String, file: JSONObject, sha: String? = null): List<String> {
        val keys = mutableListOf<String>()
        if (!sha.isNullOrEmpty()) keys.add("sha:$sha")
        val gcid = file.optString("gcid")
        val md5 = file.optString("md5")
        if (gcid.isNotEmpty()) keys.add("gcid:$gcid")
        if (md5.isNotEmpty()) keys.add("md5:$md5")
        if (gcid.isEmpty() && md5.isEmpty()) {
            keys.add(JSONArray().put(owner).put(file.optString("id")).put(file.opt("updated")).toString())
        }
        val size = file.getLong("size")
        return keys.map { "$size:$it" }
    }

    private fun finishJob(job: JSONObject, state: String) {
        val id = job.getString("id")
        synchronized(dbLock) {
            sqlDb.beginTransaction()
            try {
                scheduleCacheLocked(id, null)
                job.put("state", state)
                if (state == "cancelled" && (job.optString("sha").isEmpty() || job.optBoolean("downloadCleared"))) {
                    sqlDb.delete("tasks", "id = ?", arrayOf(id))
                } else {
                    saveJobLocked(job)
                }
                sqlDb.delete("claims", "id = ?", arrayOf(id))
                sqlDb.setTransactionSuccessful()
            } finally {
                sqlDb.endTransaction()
            }
        }
        live.remove(id)
        flushCache(id, null)
        updateActivity()
    }

    private fun updateActivity() {
        onActivity(live.isNotEmpty())
    }

    fun suspend(key: String) {
        for (task in live.values.toList()) {
            if (task.key != key || task.job.optString("state") != "running") continue
            task.abort()
            runCatching { task.work?.get() }
            if (live[task.job.getString("id")] === task) {
                live.remove(task.job.getString("id"))
                task.job.put("state", "queued")
                saveJob(task.job)
            }
        }
        updateActivity()
    }

    fun run(key: String, owner: String, args: JSONObject, backend: Backend): JSONObject {
        val requestedOwner = args.optString("owner")
        if (requestedOwner.isNotEmpty() && requestedOwner != owner) throw ExportException("AccountChanged")
        val scope = JSONArray().put(key).put(owner).toString()
        val action = args.optString("action")
        val result = JSONObject().put("owner", owner)

        when (action) {
            "suspend" -> {
                suspend(key)
                return result
            }
            "recover" -> {
                val jobs = listScopeJobs(scope)
                for (job in jobs) {
                    val st = job.optString("state")
                    if (st == "sending" || st == "running") {
                        val id = job.getString("id")
                        val old = live.remove(id)
                        old?.abort()
                        runCatching { old?.work?.get() }
                        val base = old?.job ?: job
                        base.put("state", if (st == "sending") "uncertain" else "queued")
                        saveJob(base)
                    }
                }
                updateActivity()
                return result
            }
            "list" -> {
                val out = JSONArray()
                for (job in listScopeJobs(scope)) {
                    val rec = live[job.getString("id")]?.received ?: 0L
                    if (rec > job.optLong("offset", 0L)) job.put("offset", rec)
                    out.put(job)
                }
                return result.put("jobs", out)
            }
            "describe" -> {
                val id = args.optString("id")
                if (id.isEmpty()) throw ExportException("Invalid")
                return result.put("file", describeFile(backend, id))
            }
            "check", "add" -> {
                val target = args.optJSONObject("target") ?: throw ExportException("Invalid")
                val peerId = target.optLong("peerId", 0L)
                val threadId = target.optLong("threadId", 0L)
                val filesArr = args.optJSONArray("files") ?: throw ExportException("Invalid")
                val options = args.optJSONObject("options") ?: JSONObject()
                if (peerId == 0L || filesArr.length() > 5000) throw ExportException("Invalid")
                val dest = JSONArray().put(key).put(peerId).put(threadId).toString()
                val seen = HashSet<String>()
                val batch = UUID.randomUUID().toString()
                val candidatesMap = LinkedHashMap<Long, JSONObject>()
                val reasons = JSONArray()

                synchronized(dbLock) {
                    sqlDb.beginTransaction()
                    try {
                        for (i in 0 until filesArr.length()) {
                            val file = filesArr.optJSONObject(i) ?: throw ExportException("Invalid")
                            val fid = file.optString("id")
                            val fname = file.optString("name")
                            val fsize = file.optLong("size", -1L)
                            if (fid.isEmpty() || fname.isEmpty() || fsize <= 0L) throw ExportException("Invalid")
                            val keys = identities(owner, file)
                            val isBatchDup = keys.any { seen.contains(it) }
                            val isClaimed = !isBatchDup && keys.any { k ->
                                sqlDb.rawQuery("SELECT id FROM claims WHERE dest = ? AND identity = ?", arrayOf(dest, k)).use { it.moveToFirst() }
                            }
                            val isSaved = !isBatchDup && !isClaimed && !options.optBoolean("force", false) &&
                                (file.optString("md5").isNotEmpty() || file.optString("gcid").isNotEmpty()) &&
                                keys.any { k ->
                                    var found = false
                                    sqlDb.rawQuery("SELECT mid, doc FROM receipts WHERE dest = ? AND identity = ?", arrayOf(dest, k)).use { c ->
                                        while (c.moveToNext()) {
                                            val mid = c.getLong(0)
                                            candidatesMap[mid] = JSONObject().put("mid", mid).put("doc", c.getString(1))
                                            found = true
                                        }
                                    }
                                    found
                                }
                            val reason = when {
                                isBatchDup -> "batch"
                                isClaimed -> "queued"
                                isSaved -> "saved"
                                else -> ""
                            }
                            seen.addAll(keys)
                            if (reason.isEmpty() && action == "add") {
                                val randomId = (rng.nextLong() and Long.MAX_VALUE).toString()
                                val jobId = UUID.randomUUID().toString()
                                val job = JSONObject().apply {
                                    put("id", jobId)
                                    put("batch", batch)
                                    put("target", target)
                                    put("file", file)
                                    put("options", options)
                                    put("state", "queued")
                                    put("offset", 0L)
                                    put("uploaded", 0L)
                                    put("randomId", randomId)
                                }
                                val cv = ContentValues().apply {
                                    put("id", jobId)
                                    put("scope", scope)
                                    put("dest", dest)
                                    put("data", job.toString())
                                }
                                sqlDb.insert("tasks", null, cv)
                                for (k in keys) {
                                    val ccv = ContentValues().apply {
                                        put("dest", dest)
                                        put("identity", k)
                                        put("id", jobId)
                                    }
                                    sqlDb.insertWithOnConflict("claims", null, ccv, SQLiteDatabase.CONFLICT_IGNORE)
                                }
                            }
                            reasons.put(reason)
                        }
                        sqlDb.setTransactionSuccessful()
                    } finally {
                        sqlDb.endTransaction()
                    }
                }
                val candidates = JSONArray()
                for (c in candidatesMap.values) candidates.put(c)
                return result.put("reasons", reasons).put("candidates", candidates)
            }
            "invalidate" -> {
                val target = args.optJSONObject("target") ?: throw ExportException("Invalid")
                val dest = JSONArray().put(key).put(target.optLong("peerId")).put(target.optLong("threadId", 0L)).toString()
                val mids = args.optJSONArray("mids") ?: JSONArray()
                synchronized(dbLock) {
                    sqlDb.beginTransaction()
                    try {
                        for (i in 0 until mids.length()) {
                            sqlDb.delete("receipts", "dest = ? AND mid = ?", arrayOf(dest, mids.getLong(i).toString()))
                        }
                        sqlDb.setTransactionSuccessful()
                    } finally {
                        sqlDb.endTransaction()
                    }
                }
                return result
            }
        }

        // Single-task actions
        val id = args.optString("id")
        val taskRow: Pair<String, String>? = synchronized(dbLock) {
            sqlDb.rawQuery("SELECT data, dest FROM tasks WHERE scope = ? AND id = ?", arrayOf(scope, id)).use { c ->
                if (c.moveToFirst()) c.getString(0) to c.getString(1) else null
            }
        }
        if (taskRow == null) throw ExportException("Missing")
        val dest = taskRow.second
        val liveTask = live[id]
        val job = liveTask?.job ?: JSONObject(taskRow.first)

        when (action) {
            "start" -> {
                if (liveTask != null || job.optString("state") != "queued") throw ExportException("Inactive")
                val entry = LiveTask(job, key)
                live[id] = entry
                val resumeOffset = job.optLong("offset", 0L)
                job.put("state", "running")
                job.put("fast", args.optBoolean("fast", false))
                job.put("uploaded", args.optLong("offset", 0L))
                job.remove("sha")
                job.remove("error")
                saveJob(job)
                job.put("offset", 0L)
                val limit = args.optLong("limit", 0L)
                updateActivity()
                entry.work = downloadPool.submit {
                    try {
                        downloadJob(partFile(id), job, entry, backend, limit, resumeOffset)
                    } catch (e: ExportException) {
                        if (e.reason == "Restart") job.put("offset", 0L)
                        entry.error = e.reason
                    } catch (_: InterruptedException) {
                        if (!entry.aborted.get()) entry.error = "Download"
                    } catch (e: Exception) {
                        if (!entry.aborted.get()) entry.error = e.message?.ifEmpty { "Download" } ?: "Download"
                    } finally {
                        saveJob(job)
                    }
                }
                return result
            }
            "clearDownload" -> {
                if (job.optString("sha").isEmpty()) throw ExportException("Invalid")
                job.put("downloadCleared", true)
                synchronized(dbLock) {
                    if (job.optBoolean("uploadCleared") || job.optString("state") == "cancelled") {
                        sqlDb.delete("tasks", "id = ?", arrayOf(id))
                    } else {
                        saveJobLocked(job)
                    }
                }
                return result
            }
            "clearUpload" -> {
                if (job.optString("state") !in listOf("done", "duplicate")) throw ExportException("Invalid")
                job.put("uploadCleared", true)
                synchronized(dbLock) {
                    if (job.optBoolean("downloadCleared")) {
                        sqlDb.delete("tasks", "id = ?", arrayOf(id))
                    } else {
                        saveJobLocked(job)
                    }
                }
                return result
            }
            "clear" -> {
                if (job.optString("state") !in listOf("done", "cancelled", "duplicate")) throw ExportException("Invalid")
                synchronized(dbLock) { sqlDb.delete("tasks", "id = ?", arrayOf(id)) }
                return result
            }
            "discard" -> {
                if (job.optString("state") != "uncertain") throw ExportException("Invalid")
                finishJob(job, "cancelled")
                return result
            }
            "retryUnconfirmed" -> {
                if (job.optString("state") != "uncertain") throw ExportException("Invalid")
                job.put("state", "queued")
                saveJob(job)
                return result
            }
            "resume" -> {
                if (job.optString("state") !in listOf("paused", "failed")) throw ExportException("Invalid")
                val idKeys = identities(owner, job.getJSONObject("file"))
                synchronized(dbLock) {
                    sqlDb.beginTransaction()
                    try {
                        for (ik in idKeys) {
                            val other = sqlDb.rawQuery(
                                "SELECT id FROM claims WHERE dest = ? AND identity = ?",
                                arrayOf(dest, ik)
                            ).use { c -> if (c.moveToFirst()) c.getString(0) else null }
                            if (other != null && other != id) throw ExportException("PendingDuplicate")
                            val cv = ContentValues().apply {
                                put("dest", dest)
                                put("identity", ik)
                                put("id", id)
                            }
                            sqlDb.insertWithOnConflict("claims", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
                        }
                        job.put("state", "queued")
                        saveJobLocked(job)
                        sqlDb.setTransactionSuccessful()
                    } finally {
                        sqlDb.endTransaction()
                    }
                }
                return result
            }
            "pause", "cancel", "failed" -> {
                val st = job.optString("state")
                if (action == "failed" && st == "paused") return result
                if (st !in listOf("queued", "running", "failed", "paused")) throw ExportException("Invalid")
                if (liveTask != null) {
                    liveTask.abort()
                    runCatching { liveTask.work?.get() }
                    if (live[id] !== liveTask) return result
                    live.remove(id)
                }
                if (action == "cancel") {
                    finishJob(job, "cancelled")
                } else {
                    job.put("state", if (action == "pause") "paused" else "failed")
                    val err = args.optString("error")
                    if (err.isNotEmpty()) job.put("error", err) else job.remove("error")
                    synchronized(dbLock) {
                        sqlDb.beginTransaction()
                        try {
                            if (job.optString("state") == "failed") {
                                sqlDb.delete("claims", "id = ?", arrayOf(id))
                            }
                            saveJobLocked(job)
                            sqlDb.setTransactionSuccessful()
                        } finally {
                            sqlDb.endTransaction()
                        }
                    }
                    updateActivity()
                }
                return result
            }
            "uncertain" -> {
                if (job.optString("state") != "sending") throw ExportException("Invalid")
                job.put("state", "uncertain")
                val err = args.optString("error")
                if (err.isNotEmpty()) job.put("error", err)
                live.remove(id)
                saveJob(job)
                updateActivity()
                return result
            }
            "rejected" -> {
                if (job.optString("state") != "sending") throw ExportException("Invalid")
                job.put("state", "failed")
                val err = args.optString("error")
                if (err.isNotEmpty()) job.put("error", err)
                live.remove(id)
                synchronized(dbLock) {
                    sqlDb.beginTransaction()
                    try {
                        sqlDb.delete("claims", "id = ?", arrayOf(id))
                        saveJobLocked(job)
                        sqlDb.setTransactionSuccessful()
                    } finally {
                        sqlDb.endTransaction()
                    }
                }
                updateActivity()
                return result
            }
            "complete" -> {
                if (job.optString("state") !in listOf("sending", "uncertain")) throw ExportException("Invalid")
                val mid = args.optLong("mid", 0L)
                val doc = args.optString("doc")
                if (mid <= 0L || doc.isEmpty()) throw ExportException("Receipt")
                val fileObj = job.getJSONObject("file")
                val keep = if (job.optJSONObject("options")?.optBoolean("keepCache", false) == true) fileObj.optString("name").ifEmpty { null } else null
                val idKeys = identities(owner, fileObj, job.optString("sha").ifEmpty { null })
                synchronized(dbLock) {
                    sqlDb.beginTransaction()
                    try {
                        scheduleCacheLocked(id, keep)
                        for (ik in idKeys) {
                            val cv = ContentValues().apply {
                                put("dest", dest)
                                put("identity", ik)
                                put("mid", mid)
                                put("doc", doc)
                            }
                            sqlDb.insertWithOnConflict("receipts", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
                        }
                        job.put("mid", mid)
                        job.put("doc", doc)
                        job.put("state", "done")
                        job.put("uploaded", fileObj.getLong("size"))
                        saveJobLocked(job)
                        sqlDb.delete("claims", "id = ?", arrayOf(id))
                        sqlDb.setTransactionSuccessful()
                    } finally {
                        sqlDb.endTransaction()
                    }
                }
                live.remove(id)
                flushCache(id, keep)
                updateActivity()
                return result
            }
        }

        // Running-task actions (read, media, progress, prepare, duplicate)
        if (liveTask == null || job.optString("state") != "running" || liveTask.aborted.get()) {
            throw ExportException("Inactive")
        }
        liveTask.error?.let { throw ExportException(it) }

        val fileObj = job.getJSONObject("file")
        val fileSize = fileObj.getLong("size")

        when (action) {
            "read" -> {
                val offset = args.optLong("offset", -1L)
                if (offset < 0L || offset >= fileSize) throw ExportException("Invalid")
                val hasSha = job.optString("sha").isNotEmpty()
                val curOffset = job.optLong("offset", 0L)
                val isStream = job.optJSONObject("options")?.optBoolean("stream", false) == true
                // Serve 4 MiB chunks (or 8 MiB when fast and 8 MiB is ready) via loopback binary buffer
                val canDoubleBlock = job.optBoolean("fast") &&
                    (hasSha || (isStream && offset + 2L * BLOCK_SIZE < fileSize && offset + 2L * BLOCK_SIZE <= curOffset))
                val available = if (canDoubleBlock) 2 * BLOCK_SIZE else BLOCK_SIZE
                val length = minOf(available.toLong(), fileSize - offset).toInt()
                result.put("downloaded", curOffset)
                if (((!isStream || offset + length == fileSize) && !hasSha) || offset + length > curOffset) {
                    return result
                }
                val chunk = ByteArray(length)
                RandomAccessFile(partFile(id), "r").use { raf ->
                    raf.seek(offset)
                    var got = 0
                    while (got < length) {
                        val n = raf.read(chunk, got, length - got)
                        if (n <= 0) throw ExportException("Storage")
                        got += n
                    }
                }
                if (live[id] !== liveTask || liveTask.aborted.get()) throw ExportException("Inactive")
                if (!job.optBoolean("uploadStarted")) {
                    job.put("uploadStarted", true)
                    saveJob(job)
                }
                val bufUrl = mediaServer.registerBinaryBuffer(chunk)
                return result.put("_bytesUrl", bufUrl)
            }
            "media" -> {
                runCatching { liveTask.work?.get() }
                if (live[id] !== liveTask || liveTask.aborted.get()) throw ExportException("Inactive")
                liveTask.error?.let { throw ExportException(it) }
                val mediaUrl = mediaServer.registerLocalFile("export:$key", partFile(id), "video")
                return result.put("url", mediaUrl)
            }
            "progress" -> {
                job.put("uploaded", args.optLong("uploaded", 0L))
                saveJob(job)
                return result
            }
            "prepare" -> {
                if (job.optString("sha").isEmpty()) {
                    runCatching { liveTask.work?.get() }
                    if (live[id] !== liveTask || liveTask.aborted.get()) throw ExportException("Inactive")
                    liveTask.error?.let { throw ExportException(it) }
                }
                val sha = job.optString("sha")
                if (sha.isEmpty()) throw ExportException("Invalid")
                val hashKey = identities(owner, fileObj, sha)[0]
                if (job.optJSONObject("options")?.optBoolean("force", false) != true) {
                    val candidates = JSONArray()
                    synchronized(dbLock) {
                        sqlDb.rawQuery("SELECT mid, doc FROM receipts WHERE dest = ? AND identity = ?", arrayOf(dest, hashKey)).use { c ->
                            while (c.moveToNext()) {
                                candidates.put(JSONObject().put("mid", c.getLong(0)).put("doc", c.getString(1)))
                            }
                        }
                    }
                    if (candidates.length() > 0) return result.put("candidates", candidates)
                    val otherId = synchronized(dbLock) {
                        sqlDb.rawQuery("SELECT id FROM claims WHERE dest = ? AND identity = ?", arrayOf(dest, hashKey)).use { c ->
                            if (c.moveToFirst()) c.getString(0) else null
                        }
                    }
                    if (otherId != null && otherId != id) {
                        val priorState = synchronized(dbLock) {
                            sqlDb.rawQuery("SELECT data FROM tasks WHERE id = ?", arrayOf(otherId)).use { c ->
                                if (c.moveToFirst()) JSONObject(c.getString(0)).optString("state") else ""
                            }
                        }
                        if (priorState == "sending") return result.put("wait", true)
                        throw ExportException("PendingDuplicate")
                    }
                    synchronized(dbLock) {
                        val cv = ContentValues().apply {
                            put("dest", dest)
                            put("identity", hashKey)
                            put("id", id)
                        }
                        sqlDb.insertWithOnConflict("claims", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
                    }
                }
                job.put("state", "sending")
                saveJob(job)
                return result
            }
            "duplicate" -> {
                if (job.optString("sha").isEmpty()) throw ExportException("Invalid")
                finishJob(job, "duplicate")
                return result
            }
            else -> throw ExportException("Invalid")
        }
    }

    private fun listScopeJobs(scope: String): List<JSONObject> {
        val out = mutableListOf<JSONObject>()
        synchronized(dbLock) {
            sqlDb.rawQuery("SELECT data FROM tasks WHERE scope = ? ORDER BY rowid", arrayOf(scope)).use { c ->
                while (c.moveToNext()) out.add(JSONObject(c.getString(0)))
            }
        }
        return out
    }

    private fun describeFile(backend: Backend, id: String): JSONObject {
        val res = backend.api("file/get_file_detail", JSONObject().put("fileId", id))
        val item = res.optJSONObject("fileInfo") ?: res
        val rawMd5 = item.optString("md5")
        val md5 = if (MD5_RE.matches(rawMd5)) rawMd5.lowercase() else ""
        val rawGcid = item.optString("gcid")
        val gcid = if (GCID_RE.matches(rawGcid)) rawGcid.lowercase() else ""
        val size = item.optLong("fileSize", item.optLong("totalSize", 0L))
        if (size <= 0L) throw ExportException("Size")
        val vi = item.optJSONObject("videoInfo")
        val duration = item.optDouble("duration", vi?.optDouble("duration", 0.0) ?: 0.0).takeIf { !it.isNaN() && it > 0 } ?: 0.0
        val width = item.optInt("width", vi?.optInt("width", 0) ?: 0)
        val height = item.optInt("height", vi?.optInt("height", 0) ?: 0)
        return JSONObject().apply {
            put("id", id)
            put("size", size)
            put("md5", md5)
            put("gcid", gcid)
            put("updated", item.opt("utime"))
            put("duration", duration)
            put("width", width)
            put("height", height)
        }
    }

    private fun fetchRange(client: OkHttpClient, entry: LiveTask, address: String, start: Long, end: Long): Response {
        var current = address
        for (hop in 0..5) {
            if (entry.aborted.get()) throw InterruptedException("Aborted")
            if (!GuangyaCrypto.isSafeHttps(current)) throw ExportException("Address")
            val req = Request.Builder()
                .url(current)
                .header("Range", "bytes=$start-$end")
                .header("Accept-Encoding", "identity")
                .build()
            val call = client.newCall(req)
            entry.currentCall = call
            val resp = call.execute()
            if (resp.code == 200 || resp.code == 206) return resp
            val loc = resp.header("Location")
            resp.close()
            if (resp.code !in listOf(301, 302, 303, 307, 308)) throw ExportException("Download")
            if (loc.isNullOrBlank() || hop == 5) throw ExportException("Address")
            current = try {
                URI(current).resolve(loc).toString()
            } catch (_: Exception) {
                throw ExportException("Address")
            }
        }
        throw ExportException("Address")
    }

    private fun downloadJob(
        file: File,
        job: JSONObject,
        entry: LiveTask,
        backend: Backend,
        limit: Long,
        resume: Long
    ) {
        val fileObj = job.getJSONObject("file")
        val fileId = fileObj.getString("id")
        val fileSize = fileObj.getLong("size")
        val fileMd5 = fileObj.optString("md5")
        val fileGcid = fileObj.optString("gcid")

        var offset = minOf(resume, if (file.exists()) file.length() else 0L)
        if (fileMd5.isEmpty() && fileGcid.isEmpty() && offset < fileSize) offset = 0L
        if (job.optLong("uploaded", 0L) > offset) throw ExportException("Restart")

        val statFs = StatFs(directory.absolutePath)
        if (statFs.availableBytes < fileSize - offset) throw ExportException("Space")

        file.parentFile?.mkdirs()
        val raf = RandomAccessFile(file, "rw")
        var address: String? = null
        try {
            raf.setLength(offset)
            job.put("offset", offset)
            entry.received = offset
            var failures = 0
            var nextAllowed = System.currentTimeMillis()
            val client = backend.httpClient()
            val buf = ByteArray(64 * 1024)

            while (offset < fileSize) {
                if (entry.aborted.get()) throw InterruptedException("Aborted")
                val end = minOf(fileSize, offset + BLOCK_SIZE) - 1L
                try {
                    if (address == null) {
                        val cur = describeFile(backend, fileId)
                        if (cur.getLong("size") != fileSize ||
                            cur.optString("md5") != fileMd5 ||
                            cur.optString("gcid") != fileGcid ||
                            (fileMd5.isEmpty() && fileGcid.isEmpty() && cur.optString("updated") != fileObj.optString("updated"))
                        ) {
                            throw ExportException("Changed")
                        }
                        val link = backend.api("/userres/v1/get_res_download_url", JSONObject().put("fileId", fileId))
                        address = link.optString("signedURL").ifEmpty { link.optString("downloadUrl").ifEmpty { link.optString("url") } }
                        if (address.isNullOrEmpty()) throw ExportException("Address")
                    }
                    fetchRange(client, entry, address!!, offset, end).use { resp ->
                        val partial = resp.code == 206
                        val expectedRange = "bytes $offset-$end/$fileSize"
                        if (partial && resp.header("Content-Range") != expectedRange) {
                            throw ExportException("Range")
                        }
                        val stop = if (partial) end + 1L else fileSize
                        if (!partial && offset > 0L) throw ExportException("Restart")
                        val stream = resp.body?.byteStream() ?: throw ExportException("Download")
                        var pos = offset
                        raf.seek(pos)
                        while (true) {
                            if (entry.aborted.get()) throw InterruptedException("Aborted")
                            val n = stream.read(buf)
                            if (n <= 0) break
                            if (pos + n > stop) throw ExportException("Range")
                            if (limit > 0L) {
                                val now = System.currentTimeMillis()
                                nextAllowed = maxOf(nextAllowed, now) + (n * 1000L) / limit
                                val waitMs = nextAllowed - System.currentTimeMillis()
                                if (waitMs > 0L) Thread.sleep(waitMs)
                            }
                            raf.write(buf, 0, n)
                            pos += n
                            entry.received = pos
                            if (!partial && pos - offset >= BLOCK_SIZE && pos < stop) {
                                offset = pos
                                job.put("offset", offset)
                                saveJob(job)
                            }
                        }
                        if (pos != stop) throw ExportException("Download")
                        if (pos >= fileSize) raf.fd.sync()
                        offset = pos
                        job.put("offset", offset)
                        saveJob(job)
                        failures = 0
                    }
                } catch (e: ExportException) {
                    entry.received = offset
                    if (e.reason !in listOf("Download", "Range") || ++failures > 3 || entry.aborted.get()) throw e
                    address = null
                    Thread.sleep(400L * (1L shl failures))
                } catch (e: InterruptedException) {
                    throw e
                } catch (e: Exception) {
                    entry.received = offset
                    if (++failures > 3 || entry.aborted.get()) throw ExportException("Download")
                    address = null
                    Thread.sleep(400L * (1L shl failures))
                }
            }
        } finally {
            entry.currentCall = null
            runCatching { raf.fd.sync() }
            runCatching { raf.close() }
        }

        // Full-file checksum verification
        try {
            val digest = TransferFingerprint.compute(
                file = file,
                expectedSize = fileSize,
                computeMd5 = fileMd5.isNotEmpty(),
                isCancelled = { entry.aborted.get() }
            )
            if (file.length() != fileSize ||
                (fileMd5.isNotEmpty() && digest.md5 != fileMd5) ||
                (fileGcid.isNotEmpty() && digest.gcid.lowercase() != fileGcid)
            ) {
                throw ExportException("Checksum")
            }
            job.put("sha", digest.hash)
        } catch (e: ExportException) {
            if (e.reason == "Checksum") {
                job.put("offset", 0L)
                file.delete()
            }
            throw e
        }
    }

    fun close() {
        for (t in live.values) t.abort()
        downloadPool.shutdownNow()
        runCatching { sqlDb.close() }
    }
}
