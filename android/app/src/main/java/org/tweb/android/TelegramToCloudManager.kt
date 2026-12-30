package org.tweb.android

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.regex.Pattern

/**
 * Full Kotlin port of desktop/drive/transfers.cjs + transferFolders.cjs + upload.cjs.
 * Supports both transfer modes for Telegram -> Guangya Drive:
 * - Download-then-upload (stream=false): downloads full temp file, hashes GCID+SHA256, checks flash upload, else OSS multipart.
 * - Stream / save-while-downloading (stream=true, size > 5 MiB): uploads flushed 5 MiB OSS multipart chunks concurrently via `prefix`
 *   while download continues, then commits on final part & verifies.
 */
class TelegramToCloudManager(
    private val context: Context,
    private val directory: File,
    private val crypto: AndroidKeystoreCrypto,
    private val onActivity: (Boolean) -> Unit
) {
    class TransferException(val reason: String, val providerCode: Int? = null, val stale: Boolean = false) : RuntimeException(reason)
    class PartTimeout(cause: java.io.IOException) : java.io.IOException(cause)
    private data class Receipt(val xml: String, val length: Int, val elapsed: Long)

    interface DriveBackend {
        fun api(path: String, body: JSONObject): JSONObject
        fun oss(method: String, token: JSONObject, query: Map<String, String>, body: ByteArray?, contentType: String, timeoutMs: Long = 0L): Pair<String, String?>
    }

    companion object {
        const val CHUNK_SIZE = 512 * 1024
        const val PART_SIZE = 5 * 1024 * 1024
        private val SOURCE_RE = Regex("^(document|photo):-?\\d+(:[\\w-]+)?$")
        private val UUID_RE = Regex("^[a-f0-9-]{36}$", RegexOption.IGNORE_CASE)
        private val UPLOAD_ID_RE = Pattern.compile("<UploadId>([^<]+)</UploadId>")
    }

    private data class RateSample(var phase: String, var position: Long, var at: Long, var speed: Long = 0L)

    private val dbFile = File(directory.apply { mkdirs() }, "transfers.sqlite")
    private val sqlDb: SQLiteDatabase = SQLiteDatabase.openOrCreateDatabase(dbFile, null).apply {
        enableWriteAheadLogging()
        execSQL(
            """
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                scope TEXT NOT NULL,
                file TEXT NOT NULL,
                data TEXT NOT NULL,
                status TEXT NOT NULL,
                checkpoint BLOB,
                UNIQUE(scope, file)
            )
            """.trimIndent()
        )
        execSQL(
            """
            CREATE TABLE IF NOT EXISTS saved_files (
                scope TEXT NOT NULL,
                root TEXT NOT NULL,
                hash TEXT NOT NULL,
                file TEXT NOT NULL,
                fileId TEXT NOT NULL,
                parents TEXT NOT NULL,
                PRIMARY KEY(scope, root, hash)
            )
            """.trimIndent()
        )
        execSQL("CREATE INDEX IF NOT EXISTS saved_source ON saved_files(scope, root, file)")
        execSQL(
            """
            CREATE TABLE IF NOT EXISTS fingerprints (
                scope TEXT NOT NULL,
                file TEXT NOT NULL,
                hash TEXT NOT NULL,
                gcid TEXT NOT NULL,
                PRIMARY KEY(scope, file)
            )
            """.trimIndent()
        )
        execSQL("CREATE TABLE IF NOT EXISTS cache_actions (id TEXT PRIMARY KEY, name TEXT)")
    }

    private val dbLock = Any()
    private val jobLocks = ConcurrentHashMap<String, Any>()
    private val activeLocks = ConcurrentHashMap<String, Boolean>()
    private val partWorkers = Executors.newFixedThreadPool(6)
    private class PutWindow(val key: String, val owner: String, val width: Int) {
        @Volatile var until = android.os.SystemClock.elapsedRealtime() + 15_000L
        @Volatile var stop = false
        @Volatile var aheadParts = 0
    }
    private val windows = ConcurrentHashMap<String, PutWindow>()
    private val rates = ConcurrentHashMap<String, RateSample>()

    init {
        flushPendingCacheActions()
    }

    private fun lockFor(key: String): Any = jobLocks.computeIfAbsent(key) { Any() }

    private fun partFile(id: String): File {
        if (!UUID_RE.matches(id)) throw TransferException("Invalid")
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
        for ((id, name) in actions) {
            flushCache(id, name)
        }
    }

    private fun scheduleCacheAction(id: String, keepName: String?) {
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

    private fun sample(job: JSONObject, position: Long, rateKey: String = job.getString("id")) {
        val now = System.currentTimeMillis()
        val phase = job.optString("phase")
        val existing = rates[rateKey]
        if (existing == null || existing.phase != phase) {
            rates[rateKey] = RateSample(phase, position, now, 0L)
        } else if (now - existing.at >= 400L) {
            val dt = maxOf(1L, now - existing.at)
            existing.speed = maxOf(0L, ((position - existing.position) * 1000L) / dt)
            existing.position = position
            existing.at = now
        }
    }

    private fun canStream(job: JSONObject): Boolean {
        val uploaded = job.optLong("uploaded", 0L)
        val offset = job.optLong("offset", 0L)
        val size = job.optLong("size", 0L)
        return job.optBoolean("stream", false) &&
            !job.optBoolean("deferred", false) &&
            (job.optJSONObject("prefixRetry")?.optLong("at") ?: 0L) <= System.currentTimeMillis() &&
            job.optString("phase") == "download" &&
            uploaded + PART_SIZE <= offset &&
            uploaded + PART_SIZE < size
    }

    private fun readState(blob: ByteArray?): JSONObject? {
        if (blob == null || blob.isEmpty()) return null
        return JSONObject(crypto.decrypt(blob))
    }

    private fun encryptState(state: JSONObject): ByteArray = crypto.encrypt(state.toString())

    private fun readPart(file: File, offset: Long, length: Int): ByteArray {
        if (length == 0) return ByteArray(0)
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(offset)
            val data = ByteArray(length)
            var got = 0
            while (got < length) {
                val n = raf.read(data, got, length - got)
                if (n <= 0) throw TransferException("Cache")
                got += n
            }
            return data
        }
    }

    private fun saveJob(job: JSONObject) {
        synchronized(dbLock) {
            val cv = ContentValues().apply {
                put("data", job.toString())
                put("status", job.optString("status", "running"))
            }
            sqlDb.update("jobs", cv, "id = ?", arrayOf(job.getString("id")))
        }
    }

    private fun hasActiveJobs(scope: String): Boolean {
        synchronized(dbLock) {
            sqlDb.rawQuery(
                "SELECT 1 FROM jobs WHERE scope = ? AND status = 'running' LIMIT 1",
                arrayOf(scope)
            ).use { return it.moveToFirst() }
        }
    }

    private fun discardJob(id: String) {
        synchronized(dbLock) {
            sqlDb.beginTransaction()
            try {
                scheduleCacheAction(id, null)
                sqlDb.delete("jobs", "id = ?", arrayOf(id))
                sqlDb.setTransactionSuccessful()
            } finally {
                sqlDb.endTransaction()
            }
        }
        flushCache(id, null)
    }

    fun run(
        key: String,
        owner: String,
        args: JSONObject,
        bytes: ByteArray?,
        backend: DriveBackend
    ): JSONObject {
        val action = args.optString("action")
        val lockKeys = mutableListOf<String>()
        val singleId = args.optString("id").ifEmpty { null }
        val idList = mutableListOf<String>()
        if (singleId != null) idList.add(singleId)
        val idsArr = args.optJSONArray("ids")
        if (idsArr != null) {
            for (i in 0 until idsArr.length()) {
                idsArr.optString(i).takeIf { it.isNotEmpty() }?.let { idList.add(it) }
            }
        }
        for (id in idList) {
            when {
                action == "prefix" -> lockKeys.add("put:$id")
                action == "step" && args.optBoolean("downloading", false) -> lockKeys.add(id)
                else -> {
                    lockKeys.add(id)
                    lockKeys.add("put:$id")
                }
            }
        }
        val sortedLocks = lockKeys.distinct().sorted()
        // Stop refilling before a control waits for the PUT lock. An abandoned
        // WebView stops renewing its active windows through the scheduler.
        for ((id, current) in windows) {
            if (key != current.key || owner != current.owner) continue
            if (action == "plan") {
                if (args.optInt("partConcurrency", 4) == 1) current.stop = true
                current.until = android.os.SystemClock.elapsedRealtime() + 15_000L
            } else if (action == "priority" || (id in idList && (action == "pause" || action == "cancel"))) {
                current.stop = true
            }
        }
        val width = args.optInt("partConcurrency", 1).coerceIn(1, 4)
        val window = if (singleId != null && width > 1 && (action == "prefix" || action == "step" && !args.optBoolean("downloading"))) {
            PutWindow(key, owner, width).also { windows.put(singleId, it)?.stop = true }
        } else null
        return acquireLocks(sortedLocks, 0) {
            sortedLocks.forEach { activeLocks[it] = true }
            try {
                execute(key, owner, args, bytes, backend, window)
            } finally {
                if (window != null && singleId != null) windows.remove(singleId, window)
                sortedLocks.forEach { activeLocks.remove(it) }
            }
        }
    }

    private fun <T> acquireLocks(keys: List<String>, idx: Int, block: () -> T): T {
        if (idx >= keys.size) return block()
        synchronized(lockFor(keys[idx])) {
            return acquireLocks(keys, idx + 1, block)
        }
    }

    private class FolderHelper(private val backend: DriveBackend) {
        private data class FolderCache(val items: MutableList<JSONObject> = mutableListOf(), var page: Int = 0, var end: Boolean = false)
        private val pages = mutableMapOf<String, FolderCache>()

        fun find(parentId: String, matches: (JSONObject) -> Boolean): JSONObject? {
            val folder = pages.getOrPut(parentId) { FolderCache() }
            folder.items.firstOrNull(matches)?.let { return it }
            while (!folder.end) {
                val res = backend.api(
                    "/userres/v1/file/get_file_list",
                    JSONObject().apply {
                        put("parentId", parentId)
                        put("page", folder.page++)
                        put("pageSize", 50)
                        put("orderBy", 0)
                        put("sortType", 0)
                    }
                )
                val rows = res.optJSONArray("list") ?: res.optJSONArray("files") ?: JSONArray()
                val total = res.optLong("total", 0L)
                if (rows.length() == 0 && total > folder.items.size) throw TransferException("InvalidList")
                val rowList = ArrayList<JSONObject>(rows.length())
                for (i in 0 until rows.length()) {
                    rows.optJSONObject(i)?.let { rowList.add(it) }
                }
                if (rowList.isNotEmpty() && folder.items.size >= 50 &&
                    rowList[0].optString("fileId") == folder.items[folder.items.size - 50].optString("fileId")
                ) {
                    throw TransferException("InvalidList")
                }
                folder.items.addAll(rowList)
                folder.end = rowList.size < 50 || (total > 0L && folder.items.size >= total)
                rowList.firstOrNull(matches)?.let { return it }
            }
            return null
        }

        fun child(parentId: String, name: String): String {
            if (name.isEmpty() || name.contains('/') || name.contains('\\') || name.length > 200 || Regex("^\\.+$").matches(name)) {
                throw TransferException("Invalid")
            }
            val matcher: (JSONObject) -> Boolean = { it.optInt("resType") == 2 && it.optInt("dirType") != 20 && it.optString("fileName") == name }
            find(parentId, matcher)?.optString("fileId")?.takeIf { it.isNotEmpty() }?.let { return it }
            val created = try {
                backend.api(
                    "file/create_dir",
                    JSONObject().put("parentId", parentId).put("dirName", name).put("failIfNameExist", true)
                )
            } catch (e: TransferException) {
                if (e.reason != "Rejected") throw e
                pages.remove(parentId)
                val found = find(parentId, matcher)?.optString("fileId")
                if (!found.isNullOrEmpty()) return found
                throw e
            }
            val fid = created.optString("fileId")
            if (fid.isEmpty()) {
                pages.remove(parentId)
                return find(parentId, matcher)?.optString("fileId")?.takeIf { it.isNotEmpty() }
                    ?: throw TransferException("Directory")
            }
            pages.getOrPut(parentId) { FolderCache() }.items.add(
                JSONObject().put("fileId", fid).put("fileName", name).put("resType", 2)
            )
            return fid
        }

        fun root(pathArr: JSONArray?): JSONArray {
            if (pathArr == null) {
                return JSONArray().put(JSONObject().put("id", child("", "tg")).put("name", "tg"))
            }
            var parent = ""
            val current = JSONArray()
            for (i in 0 until pathArr.length()) {
                val entry = pathArr.optJSONObject(i) ?: throw TransferException("Invalid")
                val id = entry.optString("id")
                val item = find(parent) {
                    it.optString("fileId") == id && it.optInt("resType") == 2 && it.optInt("dirType") != 20
                } ?: throw TransferException("Directory")
                current.put(JSONObject().put("id", id).put("name", item.optString("fileName")))
                parent = id
            }
            return current
        }

        fun contains(rootId: String, fileId: String, fallbackParents: List<String>): Boolean {
            if (fileId.isEmpty()) return false
            val info: JSONObject? = try {
                val detail = backend.api("file/get_file_detail", JSONObject().put("fileId", fileId))
                detail.optJSONObject("fileInfo") ?: detail
            } catch (e: TransferException) {
                if (e.reason != "Rejected") throw e
                null
            }
            val fullParents = info?.optString("fullParentIds")?.takeIf { it.isNotEmpty() }
                ?.split('/')?.filter { it.isNotEmpty() && it != "0" }
                ?: fallbackParents.filter { it.isNotEmpty() }
            if (rootId.isNotEmpty() && !fullParents.contains(rootId)) return false
            var parent = ""
            for (pid in fullParents) {
                if (find(parent) { it.optString("fileId") == pid && it.optInt("resType") == 2 && it.optInt("dirType") != 20 } == null) {
                    return false
                }
                parent = pid
            }
            return find(parent) { it.optString("fileId") == fileId } != null
        }
    }

    private fun execute(
        key: String,
        owner: String,
        args: JSONObject,
        bytes: ByteArray?,
        backend: DriveBackend,
        window: PutWindow?
    ): JSONObject {
        val scope = JSONArray().put(key).put(owner).toString()
        val action = args.optString("action")
        val requestedOwner = args.optString("owner")
        if (requestedOwner.isNotEmpty() && requestedOwner != owner) throw TransferException("AccountChanged")

        val result = JSONObject().put("owner", owner)
        val folders = FolderHelper(backend)

        fun isAlreadySaved(job: JSONObject): Boolean {
            if (job.optBoolean("force", false)) return false
            val rootId = job.optString("rootId").ifEmpty { job.optString("parentId") }
            val fileKey = job.optString("file")
            val hash = job.optString("hash")
            val matches = mutableListOf<Pair<String, List<String>>>()
            synchronized(dbLock) {
                sqlDb.rawQuery(
                    "SELECT fileId, parents FROM saved_files WHERE scope = ? AND root = ? AND (file = ? OR (hash != '' AND hash = ?))",
                    arrayOf(scope, rootId, fileKey, hash)
                ).use { c ->
                    while (c.moveToNext()) {
                        val fid = c.getString(0)
                        val parentsJson = runCatching { JSONArray(c.getString(1)) }.getOrDefault(JSONArray())
                        val plist = mutableListOf<String>()
                        for (i in 0 until parentsJson.length()) {
                            parentsJson.optString(i).takeIf { it.isNotEmpty() }?.let { plist.add(it) }
                        }
                        matches.add(fid to plist)
                    }
                }
            }
            val checkedFile = job.optString("checkedFile")
            for ((fid, plist) in matches) {
                if (fid != checkedFile && folders.contains(rootId, fid, plist)) return true
            }
            if (matches.isNotEmpty()) job.put("checkedFile", matches[0].first)
            return false
        }

        when (action) {
            "identity" -> return result
            "root" -> {
                val pathArg = if (args.has("path") && !args.isNull("path")) args.optJSONArray("path") else null
                return result.put("path", folders.root(pathArg))
            }
            "add", "check" -> {
                val filesArr = args.optJSONArray("files") ?: throw TransferException("Invalid")
                if (filesArr.length() > 5000) throw TransferException("Invalid")
                val parentIdArg = args.optString("parentId", "")
                val force = args.optBoolean("force", false)
                val organize = args.optBoolean("organize", false)
                val pathArg = if (args.has("path") && !args.isNull("path")) args.optJSONArray("path") else null
                val rootPath = if (organize) folders.root(pathArg) else JSONArray()
                val rootId = if (rootPath.length() > 0) rootPath.getJSONObject(rootPath.length() - 1).optString("id") else parentIdArg
                val seen = HashSet<String>()
                val fast = args.optBoolean("fast", false)
                val reqPart = args.optInt("part", CHUNK_SIZE)
                val part = if (fast && reqPart in listOf(262_144, CHUNK_SIZE, 1_048_576)) reqPart else CHUNK_SIZE
                val baseDest = if (organize) {
                    val parts = mutableListOf("我的云盘")
                    for (i in 0 until rootPath.length()) parts.add(rootPath.getJSONObject(i).optString("name"))
                    parts.joinToString(" / ")
                } else {
                    args.optString("destination", "").take(1024)
                }

                // Read current queued jobs for this scope to check duplicates
                val existingQueued = mutableSetOf<String>()
                synchronized(dbLock) {
                    sqlDb.rawQuery("SELECT file, data FROM jobs WHERE scope = ?", arrayOf(scope)).use { c ->
                        while (c.moveToNext()) {
                            val fk = c.getString(0)
                            val j = JSONObject(c.getString(1))
                            val jr = j.optString("rootId").ifEmpty { j.optString("parentId") }
                            if (jr == rootId) existingQueued.add(fk)
                        }
                    }
                }

                data class PendingItem(val job: JSONObject, var reason: String, val queueKey: String)
                val pendingItems = mutableListOf<PendingItem>()

                for (i in 0 until filesArr.length()) {
                    val f = filesArr.optJSONObject(i) ?: throw TransferException("Invalid")
                    val peerId = f.optLong("peerId", Long.MIN_VALUE)
                    val mid = f.optLong("mid", Long.MIN_VALUE)
                    val size = f.optLong("size", -1L)
                    val name = f.optString("name")
                    val source = f.optString("source")
                    if (peerId == Long.MIN_VALUE || mid == Long.MIN_VALUE || size <= 0L || size > 10000L * PART_SIZE ||
                        name.isEmpty() || name.length > 1024 || !SOURCE_RE.matches(source)
                    ) {
                        throw TransferException("Invalid")
                    }
                    val namesArr = f.optJSONArray("folders") ?: JSONArray()
                    if (namesArr.length() > 2) throw TransferException("Invalid")

                    val fileKey = "$source/$size"
                    val queueKey = if (rootId.isNotEmpty()) JSONArray().put(rootId).put(fileKey).toString() else fileKey
                    var knownHash = ""
                    synchronized(dbLock) {
                        sqlDb.rawQuery(
                            "SELECT hash FROM fingerprints WHERE scope = ? AND file = ?",
                            arrayOf(scope, fileKey)
                        ).use { c ->
                            if (c.moveToFirst()) knownHash = c.getString(0) ?: ""
                        }
                    }
                    val queued = existingQueued.contains(queueKey) || existingQueued.contains(fileKey)
                    val probeJob = JSONObject().put("force", force).put("file", fileKey).put("rootId", rootId).put("hash", knownHash)
                    val reason = when {
                        seen.contains(fileKey) -> "batch"
                        queued -> "queued"
                        isAlreadySaved(probeJob) -> "saved"
                        else -> ""
                    }
                    val stream = args.optBoolean("stream", false) && size > PART_SIZE
                    val parentsArr = JSONArray()
                    if (organize) {
                        for (k in 0 until rootPath.length()) parentsArr.put(rootPath.getJSONObject(k).optString("id"))
                    } else if (rootId.isNotEmpty()) {
                        parentsArr.put(rootId)
                    }
                    var jobParentId = rootId
                    var jobDest = baseDest
                    if (reason.isEmpty()) {
                        seen.add(fileKey)
                        if (action == "add" && organize) {
                            for (k in 0 until namesArr.length()) {
                                val sub = namesArr.optString(k)
                                if (sub.isNotEmpty()) {
                                    jobParentId = folders.child(jobParentId, sub)
                                    parentsArr.put(jobParentId)
                                    jobDest += " / $sub"
                                }
                            }
                        }
                    }
                    val job = JSONObject().apply {
                        put("id", UUID.randomUUID().toString())
                        put("file", fileKey)
                        put("source", source)
                        put("peerId", peerId)
                        put("mid", mid)
                        put("name", name)
                        put("size", size)
                        put("rootId", rootId)
                        put("parentId", jobParentId)
                        put("destination", jobDest)
                        put("force", force)
                        put("fast", fast)
                        put("part", part)
                        put("stream", stream)
                        put("keepCache", args.optBoolean("keepCache", false))
                        put("parents", parentsArr)
                        put("status", "running")
                        put("offset", 0L)
                        put("uploaded", 0L)
                        put("phase", "download")
                    }
                    pendingItems.add(PendingItem(job, reason, queueKey))
                }

                val reasonsArr = JSONArray()
                var skipped = 0
                synchronized(dbLock) {
                    sqlDb.beginTransaction()
                    try {
                        for (item in pendingItems) {
                            if (action == "add" && item.reason.isEmpty()) {
                                val cv = ContentValues().apply {
                                    put("id", item.job.getString("id"))
                                    put("scope", scope)
                                    put("file", item.queueKey)
                                    put("data", item.job.toString())
                                    put("status", "running")
                                    putNull("checkpoint")
                                }
                                val inserted = sqlDb.insertWithOnConflict("jobs", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
                                if (inserted == -1L) item.reason = "queued"
                            }
                            if (item.reason.isNotEmpty()) skipped++
                            reasonsArr.put(item.reason)
                        }
                        sqlDb.setTransactionSuccessful()
                    } finally {
                        sqlDb.endTransaction()
                    }
                }
                result.put("skipped", skipped).put("reasons", reasonsArr)
            }
            "plan" -> {
                val allRunning = mutableListOf<Triple<String, JSONObject, Boolean>>()
                synchronized(dbLock) {
                    sqlDb.rawQuery(
                        "SELECT id, data, checkpoint IS NOT NULL FROM jobs WHERE scope = ? AND status = 'running' ORDER BY rowid",
                        arrayOf(scope)
                    ).use { c ->
                        while (c.moveToNext()) {
                            allRunning.add(Triple(c.getString(0), JSONObject(c.getString(1)), c.getInt(2) != 0))
                        }
                    }
                }
                // Sort by priority DESC, original rowid order preserved
                val sorted = allRunning.sortedByDescending { it.second.optLong("priority", 0L) }
                val backlog = sorted.count { it.second.optString("phase") != "download" }
                val maxUploads = args.optInt("uploads", 2).coerceIn(2, 10)
                var downSlots = if (backlog >= maxUploads) 0 else 10
                var upSlots = 10
                var hashSlots = 2

                val reserved = mutableMapOf<String, String>()
                for ((id, job, hasCheckpoint) in sorted) {
                    val ph = job.optString("phase")
                    if ((ph == "upload" || ph == "verify") && (!job.optBoolean("stream") || job.optBoolean("finalizing"))) {
                        if (hasCheckpoint || activeLocks.containsKey(id)) {
                            val hk = JSONArray().put(job.optString("rootId").ifEmpty { job.optString("parentId") }).put(job.optString("hash")).toString()
                            reserved[hk] = id
                        }
                    }
                }

                val seenHashes = HashSet<String>()
                val planned = JSONArray()
                val now = System.currentTimeMillis()
                for ((id, job, _) in sorted) {
                    if (job.optLong("retryAt", 0L) > now) continue
                    if (canStream(job) && upSlots > 0 && !activeLocks.containsKey("put:$id")) {
                        upSlots--
                        val prefixJob = JSONObject(job.toString()).put("phase", "upload").put("prefix", true)
                        planned.put(prefixJob)
                    }
                    val ph = job.optString("phase")
                    if (ph == "hash" && activeLocks.containsKey("put:$id")) continue
                    // This hint is only attached to the plan, never the checkpoint.
                    if (ph == "download") {
                        val ahead = windows[id]?.aheadParts ?: 0
                        if (ahead > 0) job.put("aheadParts", ahead)
                    }
                    val lane = if (ph == "download" || ph == "hash") ph else "upload"
                    val hasSlot = when (lane) {
                        "download" -> downSlots > 0
                        "hash" -> hashSlots > 0
                        else -> upSlots > 0
                    }
                    if (!hasSlot) continue
                    if (lane == "upload") {
                        val hk = JSONArray().put(job.optString("rootId").ifEmpty { job.optString("parentId") }).put(job.optString("hash")).toString()
                        if (!job.optBoolean("force") && (seenHashes.contains(hk) || (reserved.containsKey(hk) && reserved[hk] != id))) continue
                        seenHashes.add(hk)
                    }
                    when (lane) {
                        "download" -> downSlots--
                        "hash" -> hashSlots--
                        else -> upSlots--
                    }
                    planned.put(job)
                }
                result.put("jobs", planned)
            }
            "list" -> {
                val rows = mutableListOf<JSONObject>()
                synchronized(dbLock) {
                    sqlDb.rawQuery("SELECT data FROM jobs WHERE scope = ? ORDER BY rowid", arrayOf(scope)).use { c ->
                        while (c.moveToNext()) rows.add(JSONObject(c.getString(0)))
                    }
                }
                val sorted = rows.sortedByDescending { it.optLong("priority", 0L) }
                val outArr = JSONArray()
                val now = System.currentTimeMillis()
                for (job in sorted) {
                    val id = job.getString("id")
                    val rate = rates[id]
                    val sending = rates["put:$id"]
                    if (job.optString("phase") == "download" && sending != null && now - sending.at < 12_000L) {
                        job.put("uploadSpeed", sending.speed)
                    }
                    job.put("started", rate != null || activeLocks.containsKey(id))
                    if (rate != null && rate.phase == job.optString("phase") && now - rate.at < 12_000L) {
                        job.put("speed", rate.speed)
                    }
                    outArr.put(job)
                }
                result.put("jobs", outArr)
            }
            "prefix" -> {
                val id = args.optString("id")
                val rowData: Pair<JSONObject, ByteArray?>? = synchronized(dbLock) {
                    sqlDb.rawQuery(
                        "SELECT data, checkpoint FROM jobs WHERE scope = ? AND id = ? AND status = 'running'",
                        arrayOf(scope, id)
                    ).use { c ->
                        if (c.moveToFirst()) JSONObject(c.getString(0)) to c.getBlob(1) else null
                    }
                }
                if (rowData != null) {
                    val (job, cpBlob) = rowData
                    if (canStream(job) && job.optLong("uploaded", 0L) == args.optLong("uploaded", -1L)) {
                        val offset = job.optLong("uploaded", 0L)
                        val rKey = "put:$id"
                        try {
                            val state = readState(cpBlob)
                            val data = readPart(partFile(id), offset, PART_SIZE)
                            sample(job, offset, rKey)
                            uploadStep(
                                backend = backend,
                                stateIn = state,
                                job = job,
                                offset = offset,
                                bytes = data,
                                direct = true,
                                window = window,
                                prefix = true,
                                onCheckpoint = { nextState ->
                                    val enc = encryptState(nextState)
                                    val received = nextState.optLong("received", 0L)
                                    synchronized(dbLock) {
                                        val freshStr = sqlDb.rawQuery("SELECT data FROM jobs WHERE id = ?", arrayOf(id)).use { c ->
                                            if (c.moveToFirst()) c.getString(0) else null
                                        }
                                        if (freshStr != null) {
                                            val fresh = JSONObject(freshStr).put("uploaded", received)
                                            if (received > 0L) fresh.remove("prefixRetry")
                                            val cv = ContentValues().apply {
                                                put("checkpoint", enc)
                                                put("data", fresh.toString())
                                            }
                                            sqlDb.update("jobs", cv, "id = ?", arrayOf(id))
                                        }
                                    }
                                    sample(job, received, rKey)
                                },
                                onConfirmed = {}
                            )
                        } catch (e: Exception) {
                            val te = e as? TransferException
                            if (te?.reason == "Expired" || te?.reason == "AccountChanged") throw e
                            synchronized(dbLock) {
                                sqlDb.rawQuery("SELECT data, checkpoint IS NOT NULL FROM jobs WHERE id = ?", arrayOf(id)).use { c ->
                                    if (c.moveToFirst()) {
                                        val fresh = JSONObject(c.getString(0))
                                        val attempt = (fresh.optJSONObject("prefixRetry")?.optInt("attempt") ?: 0) + 1
                                        // Prefix backoff must not delay the independent download lane.
                                        if (window != null && c.getInt(1) != 0 && te?.stale != true &&
                                            (te == null || te.reason == "Failed") && attempt < 5) {
                                            val at = System.currentTimeMillis() + (1000L shl attempt)
                                            fresh.put("prefixRetry", JSONObject().put("attempt", attempt).put("at", at))
                                        } else {
                                            fresh.put("deferred", true)
                                        }
                                        saveJob(fresh)
                                    }
                                }
                            }
                            rates.remove(rKey)
                        }
                    }
                }
            }
            "pause", "resume", "cancel", "priority" -> {
                val ids = args.optJSONArray("ids") ?: throw TransferException("Invalid")
                for (i in 0 until ids.length()) {
                    val id = ids.optString(i)
                    val rowData: Pair<JSONObject, ByteArray?>? = synchronized(dbLock) {
                        sqlDb.rawQuery("SELECT data, checkpoint FROM jobs WHERE scope = ? AND id = ?", arrayOf(scope, id)).use { c ->
                            if (c.moveToFirst()) JSONObject(c.getString(0)) to c.getBlob(1) else null
                        }
                    }
                    if (rowData == null) continue
                    val (job, cpBlob) = rowData
                    rates.remove(id)
                    rates.remove("put:$id")
                    when (action) {
                        "priority" -> {
                            job.put("priority", System.currentTimeMillis())
                            saveJob(job)
                        }
                        "cancel" -> {
                            if (job.optBoolean("stream")) {
                                runCatching { readState(cpBlob)?.let { abortMultipart(backend, it) } }
                            }
                            discardJob(id)
                        }
                        else -> {
                            job.put("status", if (action == "pause") "paused" else "running")
                            job.put("retryAt", 0L)
                            job.remove("error")
                            job.put("attempt", 0)
                            saveJob(job)
                        }
                    }
                }
            }
            "step" -> {
                val reqId = args.optString("id").ifEmpty { null }
                val rowData: Triple<String, JSONObject, ByteArray?>? = synchronized(dbLock) {
                    val cursor = if (reqId != null) {
                        sqlDb.rawQuery(
                            "SELECT id, data, checkpoint FROM jobs WHERE scope = ? AND id = ? AND status = 'running'",
                            arrayOf(scope, reqId)
                        )
                    } else {
                        sqlDb.rawQuery(
                            "SELECT id, data, checkpoint FROM jobs WHERE scope = ? AND status = 'running' ORDER BY rowid LIMIT 1",
                            arrayOf(scope)
                        )
                    }
                    cursor.use { c ->
                        if (c.moveToFirst()) Triple(c.getString(0), JSONObject(c.getString(1)), c.getBlob(2)) else null
                    }
                }
                if (rowData != null) {
                    val (jobId, job, cpBlob) = rowData
                    if (args.optBoolean("downloading", false) && job.optString("phase") != "download") {
                        val act = hasActiveJobs(scope)
                        result.put("active", act)
                        onActivity(act)
                        return result
                    }
                    val file = partFile(jobId)
                    // Merge and write under the same lock as the OSS checkpoint.
                    // A completed PUT must not be overwritten by a stale download cursor.
                    fun saveDownload() = synchronized(dbLock) {
                        if (job.optBoolean("stream")) {
                            val curStr = sqlDb.rawQuery("SELECT data FROM jobs WHERE id = ?", arrayOf(jobId)).use { c ->
                                if (c.moveToFirst()) c.getString(0) else null
                            }
                            if (curStr != null) {
                                val cur = JSONObject(curStr)
                                job.put("uploaded", cur.optLong("uploaded", 0L))
                                job.put("prefixRetry", cur.optJSONObject("prefixRetry"))
                                if (cur.optBoolean("deferred")) job.put("deferred", true)
                            }
                        }
                        saveJob(job)
                    }
                    fun skipDuplicate() {
                        if (job.optBoolean("stream")) {
                            runCatching { readState(cpBlob)?.let { abortMultipart(backend, it) } }
                        }
                        discardJob(jobId)
                        result.put("duplicate", true)
                        rates.remove(jobId)
                    }

                    job.put("retryAt", 0L)
                    try {
                        if (args.optBoolean("failed", false)) throw TransferException("Source")
                        var offset = job.optLong("offset", 0L)
                        val size = job.getLong("size")
                        if (offset > 0L && (!file.exists() || file.length() < offset)) {
                            offset = 0L
                            job.put("offset", 0L)
                            job.put("phase", "download")
                            saveDownload()
                        }
                        val part = job.optInt("part", CHUNK_SIZE)
                        if (offset < size) {
                            sample(job, offset)
                            if (bytes != null && reqId == jobId && args.optLong("offset", -1L) == offset) {
                                val expected = minOf(part.toLong(), size - offset).toInt()
                                if (bytes.size != expected) throw TransferException("Invalid")
                                file.parentFile?.mkdirs()
                                RandomAccessFile(file, "rw").use { raf ->
                                    if (offset == 0L) raf.setLength(0L)
                                    raf.seek(offset)
                                    raf.write(bytes)
                                    if (offset + bytes.size >= size) raf.fd.sync()
                                }
                                job.remove("error")
                                offset += bytes.size
                                job.put("offset", offset)
                                sample(job, offset)
                                job.put("attempt", 0)
                                if (offset == size) job.put("phase", "hash")
                                saveDownload()
                            }
                            if (offset < size) {
                                result.put("read", JSONObject(job.toString()).put("limit", part))
                            }
                        } else if (job.optString("hash").isEmpty() || job.optString("phase") == "hash") {
                            rates.remove("put:$jobId")
                            val digest = TransferFingerprint.compute(file, size)
                            val prevHash = job.optString("hash")
                            if (prevHash.isNotEmpty() && prevHash != digest.hash) throw TransferException("Changed")
                            job.put("hash", digest.hash)
                            job.put("gcid", digest.gcid)
                            synchronized(dbLock) {
                                val cv = ContentValues().apply {
                                    put("scope", scope)
                                    put("file", job.getString("file"))
                                    put("hash", digest.hash)
                                    put("gcid", digest.gcid)
                                }
                                sqlDb.insertWithOnConflict("fingerprints", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
                            }
                            if (isAlreadySaved(job)) {
                                skipDuplicate()
                            } else {
                                job.put("phase", "upload")
                                saveJob(job)
                            }
                        } else if (job.optString("phase") != "verify" && isAlreadySaved(job)) {
                            skipDuplicate()
                        } else {
                            if (job.optBoolean("stream") && !job.optBoolean("finalizing")) {
                                job.put("finalizing", true)
                                saveJob(job)
                            }
                            sample(job, job.optLong("uploaded", 0L))
                            val freshCp: ByteArray? = synchronized(dbLock) {
                                sqlDb.rawQuery("SELECT checkpoint FROM jobs WHERE id = ?", arrayOf(jobId)).use { c ->
                                    if (c.moveToFirst()) c.getBlob(0) else null
                                }
                            }
                            val state = readState(freshCp)
                            val upOffset = state?.optLong("received", 0L) ?: 0L
                            val verifying = state?.optBoolean("verifying", false) == true
                            val dataLen = if (verifying) 0 else minOf(PART_SIZE.toLong(), size - upOffset).toInt()
                            val data = readPart(file, upOffset, dataLen)
                            var confirmedFileId: String? = null
                            val nextState = uploadStep(
                                backend = backend,
                                stateIn = state,
                                job = job,
                                offset = upOffset,
                                bytes = data,
                                direct = job.optBoolean("stream"),
                                window = window,
                                prefix = false,
                                onCheckpoint = { st ->
                                    val enc = encryptState(st)
                                    val rec = st.optLong("received", 0L)
                                    job.put("uploaded", rec)
                                    sample(job, rec)
                                    if (st.optBoolean("verifying")) job.put("phase", "verify")
                                    synchronized(dbLock) {
                                        val cv = ContentValues().apply {
                                            put("checkpoint", enc)
                                            put("data", job.toString())
                                        }
                                        sqlDb.update("jobs", cv, "id = ?", arrayOf(jobId))
                                    }
                                },
                                onConfirmed = { fid -> confirmedFileId = fid }
                            )
                            job.put("attempt", 0)
                            job.remove("error")
                            if (nextState != null) {
                                saveJob(job)
                                result.put("next", job)
                            } else {
                                val fid = confirmedFileId ?: throw TransferException("Pending")
                                rates.remove(jobId)
                                val keepName = if (job.optBoolean("keepCache")) job.optString("name").ifEmpty { null } else null
                                synchronized(dbLock) {
                                    sqlDb.beginTransaction()
                                    try {
                                        scheduleCacheAction(jobId, keepName)
                                        val rootId = job.optString("rootId").ifEmpty { job.optString("parentId") }
                                        val parents = job.optJSONArray("parents") ?: JSONArray().put(job.optString("parentId"))
                                        val cv = ContentValues().apply {
                                            put("scope", scope)
                                            put("root", rootId)
                                            put("hash", job.getString("hash"))
                                            put("file", job.getString("file"))
                                            put("fileId", fid)
                                            put("parents", parents.toString())
                                        }
                                        sqlDb.insertWithOnConflict("saved_files", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
                                        sqlDb.delete("jobs", "id = ?", arrayOf(jobId))
                                        sqlDb.setTransactionSuccessful()
                                    } finally {
                                        sqlDb.endTransaction()
                                    }
                                }
                                flushCache(jobId, keepName)
                                result.put("completed", job.optString("name"))
                                result.put(
                                    "finished",
                                    JSONObject().apply {
                                        put("id", jobId)
                                        put("peerId", job.getLong("peerId"))
                                        put("mid", job.getLong("mid"))
                                        put("name", job.getString("name"))
                                        put("size", size)
                                        put("fast", job.optBoolean("fast"))
                                    }
                                )
                            }
                        }
                    } catch (e: Exception) {
                        val te = e as? TransferException
                        if (te?.reason == "Expired" || te?.reason == "AccountChanged") throw e
                        if (te?.stale == true && job.optString("phase") != "verify") {
                            val cp = synchronized(dbLock) {
                                sqlDb.rawQuery("SELECT checkpoint FROM jobs WHERE id = ?", arrayOf(jobId)).use { c ->
                                    if (c.moveToFirst()) c.getBlob(0) else null
                                }
                            }
                            if (cp != null) {
                                val st = runCatching { readState(cp) }.getOrNull()
                                val taskId = st?.optJSONObject("token")?.optString("taskId")
                                val info = if (!taskId.isNullOrEmpty()) {
                                    runCatching { backend.api("file/get_info_by_task_id", JSONObject().put("taskId", taskId)) }.getOrNull()
                                } else null
                                val fid = info?.optString("fileId")?.ifEmpty { info.optJSONObject("fileInfo")?.optString("fileId") ?: "" } ?: ""
                                if (fid.isNotEmpty() && st != null) {
                                    st.put("verifying", true)
                                    synchronized(dbLock) {
                                        val cv = ContentValues().apply { put("checkpoint", encryptState(st)) }
                                        sqlDb.update("jobs", cv, "id = ?", arrayOf(jobId))
                                    }
                                } else if (job.optLong("uploaded", 0L) < job.getLong("size")) {
                                    synchronized(dbLock) {
                                        val cv = ContentValues().apply { putNull("checkpoint") }
                                        sqlDb.update("jobs", cv, "id = ?", arrayOf(jobId))
                                    }
                                    job.put("uploaded", 0L)
                                }
                            }
                        }
                        rates.remove(jobId)
                        val isNoSpace = e.message?.contains("ENOSPC", ignoreCase = true) == true ||
                            e.message?.contains("No space", ignoreCase = true) == true
                        val errMsg = when {
                            isNoSpace -> "磁盘空间不足"
                            te?.reason == "Rejected" -> "光鸭拒绝请求 ${te.providerCode ?: ""}".trim()
                            te?.reason == "Pending" -> "等待云盘确认"
                            te?.stale == true -> "上传授权过期"
                            job.optString("phase") == "download" -> "下载中断或文件不可用"
                            job.optString("phase") == "hash" -> "文件校验失败"
                            else -> "上传中断"
                        }
                        job.put("error", errMsg)
                        val attempt = job.optInt("attempt", 0) + 1
                        job.put("attempt", attempt)
                        if (attempt >= 5 || isNoSpace) {
                            job.put("status", "failed")
                        } else {
                            val delay = 1000L * (1L shl attempt)
                            result.put("delay", delay)
                            job.put("retryAt", System.currentTimeMillis() + delay)
                        }
                        if (job.optString("phase") == "download") saveDownload() else saveJob(job)
                    }
                }
            }
            else -> throw TransferException("Invalid")
        }

        val act = hasActiveJobs(scope)
        result.put("active", act)
        onActivity(act)
        return result
    }

    private fun uploadStep(
        backend: DriveBackend,
        stateIn: JSONObject?,
        job: JSONObject,
        offset: Long,
        bytes: ByteArray,
        direct: Boolean,
        window: PutWindow?,
        prefix: Boolean,
        onCheckpoint: (JSONObject) -> Unit,
        onConfirmed: (String) -> Unit
    ): JSONObject? {
        val name = job.getString("name")
        val size = job.getLong("size")
        val parentId = job.optString("parentId")
        val gcid = job.optString("gcid")
        var state = stateIn

        if (offset == 0L && state == null) {
            if (name.isEmpty() || size <= 0L || size > 10000L * PART_SIZE) throw TransferException("Invalid")
            val small = size < 1024L * 1024L
            if (small && bytes.size.toLong() != size) throw TransferException("Invalid")
            if (!small && !direct && !Regex("^[A-F0-9]{40}$").matches(gcid)) throw TransferException("Invalid")
            val resObj = JSONObject().put("fileSize", size)
            if (small) resObj.put("md5", GuangyaCrypto.md5Base64(bytes))
            val token = backend.api(
                "get_res_center_token",
                JSONObject().put("capacity", 2).put("name", name).put("parentId", parentId).put("res", resObj)
            )
            val taskId = token.optString("taskId")
            if (taskId.isEmpty()) throw TransferException("Failed")
            state = JSONObject().apply {
                put("token", token)
                put("size", size)
                put("received", 0L)
                put("parts", JSONArray())
            }
            if (small) {
                if (token.has("creds")) {
                    backend.oss("PUT", token, emptyMap(), bytes, "application/octet-stream")
                }
            } else {
                val canFlash = if (direct) false else {
                    backend.api("check_can_flash_upload", JSONObject().put("taskId", taskId).put("gcid", gcid))
                        .optBoolean("canFlashUpload", false)
                }
                if (!canFlash) {
                    val (xml, _) = backend.oss("POST", token, mapOf("uploads" to ""), null, "application/octet-stream")
                    val m = UPLOAD_ID_RE.matcher(xml)
                    if (!m.find()) throw TransferException("Failed")
                    state.put("uploadId", m.group(1))
                }
            }
        }

        val st = state ?: throw TransferException("Invalid")
        if (st.optLong("received", 0L) == 0L) {
            onCheckpoint(st)
        }
        val token = st.getJSONObject("token")
        if (st.optBoolean("verifying", false)) {
            verifyUpload(backend, token.getString("taskId"), onConfirmed)
            return null
        }
        if (st.optLong("received", -1L) != offset || st.optLong("size", -1L) != size) {
            throw TransferException("Invalid")
        }
        val uploadId = st.optString("uploadId").ifEmpty { null }
        val parts = st.optJSONArray("parts") ?: JSONArray().also { st.put("parts", it) }

        if (uploadId != null && offset < size) {
            val expected = minOf(PART_SIZE.toLong(), size - offset).toInt()
            if (bytes.size != expected) throw TransferException("Invalid")
            val width = if (job.optBoolean("fast")) window?.width ?: 1 else 1
            val first = parts.length() + 1
            val id = job.getString("id")
            val file = partFile(id)
            var synced = job.optLong("offset")
            val partTime = AtomicLong(st.optLong("partTimeMs"))
            val failed = AtomicBoolean(false)
            fun active() = window != null && !window.stop && !failed.get() &&
                android.os.SystemClock.elapsedRealtime() <= window.until
            fun ready(index: Int): Boolean {
                if (index == 0) return true
                if (width == 1 || !active()) return false
                val position = offset + index.toLong() * PART_SIZE
                if (!prefix) return position < size
                // Refresh the synced cursor only when the original prefix is exhausted.
                val end = position + PART_SIZE
                if (end >= size) return false
                if (end > synced) {
                    synced = synchronized(dbLock) {
                        sqlDb.rawQuery("SELECT data FROM jobs WHERE id = ? AND status = 'running'", arrayOf(id)).use { c ->
                            if (c.moveToFirst()) JSONObject(c.getString(0)).optLong("offset") else 0L
                        }
                    }
                }
                return end <= synced
            }
            fun put(index: Int): Receipt {
                val position = offset + index.toLong() * PART_SIZE
                val data = if (index == 0) bytes else readPart(file, position, minOf(PART_SIZE.toLong(), size - position).toInt())
                val partNum = (first + index).toString()
                val mean = partTime.get()
                val budget = when {
                    width == 1 -> 0L
                    mean == 0L -> 30_000L
                    else -> (mean * 4 + 2_000L).coerceIn(15_000L, 120_000L)
                }
                val started = android.os.SystemClock.elapsedRealtime()
                fun send(timeout: Long) = backend.oss(
                    "PUT", token, mapOf("partNumber" to partNum, "uploadId" to uploadId),
                    data, "application/octet-stream", timeout
                )
                // Reuse the part number and bytes only after the first call has unwound.
                val (_, etag) = try {
                    send(budget)
                } catch (e: PartTimeout) {
                    if (budget == 0L || budget >= 120_000L || !active()) throw e
                    send(120_000L)
                }
                if (etag.isNullOrEmpty() || etag.any { it == '<' || it == '>' || it == '&' }) {
                    throw TransferException("Failed")
                }
                return Receipt("<Part><PartNumber>$partNum</PartNumber><ETag>\"$etag\"</ETag></Part>",
                    data.size, android.os.SystemClock.elapsedRealtime() - started)
            }
            var nextReceived = offset
            fun accept(result: Receipt) {
                val (part, length, elapsed) = result
                if (width > 1 && length == PART_SIZE) {
                    val old = partTime.get().takeIf { it > 0L } ?: elapsed
                    val mean = (3 * old + elapsed + 2) / 4
                    partTime.set(mean)
                    st.put("partTimeMs", mean)
                }
                parts.put(part)
                nextReceived += length
                st.put("received", nextReceived)
            }
            if (width == 1) {
                accept(put(0))
                onCheckpoint(st)
            } else {
                val queue = ExecutorCompletionService<Pair<Int, Receipt>>(partWorkers)
                val completed = mutableMapOf<Int, Receipt>()
                var next = 0
                var cursor = 0
                var pending = 0
                var failure: Throwable? = null
                fun fill() {
                    // A missing acknowledgement bounds speculative work to three windows.
                    while (failure == null && pending < width && next - cursor < 3 * width && ready(next)) {
                        val index = next++
                        queue.submit(Callable { index to put(index) })
                        pending++
                    }
                }
                try {
                    fill()
                    while (pending > 0) {
                        val result = queue.take()
                        pending--
                        try {
                            val (index, part) = result.get()
                            completed[index] = part
                        } catch (e: ExecutionException) {
                            failed.set(true)
                            if (failure == null) failure = e.cause ?: e
                        }
                        val before = cursor
                        while (true) {
                            val part = completed.remove(cursor) ?: break
                            accept(part)
                            cursor++
                        }
                        window?.aheadParts = completed.size
                        fill()
                        if (before != cursor) onCheckpoint(st)
                    }
                    failure?.let { throw it }
                } finally {
                    failed.set(true)
                    // Don't release the job lock while an older PUT could still overwrite a retry.
                    while (pending > 0) {
                        queue.take()
                        pending--
                    }
                }
            }
            if (nextReceived < size) return st
        }

        if (uploadId != null) {
            val sb = StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><CompleteMultipartUpload>")
            for (i in 0 until parts.length()) sb.append(parts.getString(i))
            sb.append("</CompleteMultipartUpload>")
            backend.oss(
                "POST", token,
                mapOf("uploadId" to uploadId),
                sb.toString().toByteArray(Charsets.UTF_8),
                "application/xml"
            )
        }
        st.put("verifying", true)
        onCheckpoint(st)
        verifyUpload(backend, token.getString("taskId"), onConfirmed)
        return null
    }

    private fun verifyUpload(backend: DriveBackend, taskId: String, onConfirmed: (String) -> Unit) {
        for (attempt in 0..3) {
            try {
                val info = backend.api("file/get_info_by_task_id", JSONObject().put("taskId", taskId))
                val fid = info.optString("fileId").ifEmpty { info.optJSONObject("fileInfo")?.optString("fileId") ?: "" }
                if (fid.isNotEmpty()) {
                    onConfirmed(fid)
                    return
                }
                throw TransferException("Pending")
            } catch (e: TransferException) {
                if (e.reason != "Pending" || attempt == 3) throw e
                Thread.sleep(2000L)
            }
        }
    }

    private fun abortMultipart(backend: DriveBackend, state: JSONObject) {
        val uploadId = state.optString("uploadId")
        if (uploadId.isNotEmpty() && !state.optBoolean("verifying", false)) {
            val token = state.optJSONObject("token") ?: return
            backend.oss("DELETE", token, mapOf("uploadId" to uploadId), null, "application/octet-stream")
        }
    }

    fun close() {
        partWorkers.shutdown()
        runCatching { sqlDb.close() }
    }
}
