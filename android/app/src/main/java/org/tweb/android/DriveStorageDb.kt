package org.tweb.android

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Native Android SQLiteDatabase replacement for desktop's node:sqlite metadata stores.
 * Works across API 24+ and every CPU ABI with zero native .so dependencies.
 */
class DriveStorageDb(context: Context) : SQLiteOpenHelper(
    context,
    File(context.filesDir, "Data/CacheIndex/telegram.sqlite").apply { parentFile?.mkdirs() }.absolutePath,
    null,
    3
) {
    val rootDir: File = context.filesDir
    val loginDir: File = File(rootDir, "Login").apply { mkdirs() }
    val dataDir: File = File(rootDir, "Data").apply { mkdirs() }
    val cacheMediaDir: File = File(rootDir, "Cache/Telegram").apply { mkdirs() }
    val cacheWebDir: File = File(rootDir, "Cache/Chromium").apply { mkdirs() }
    val cacheYtDlpDir: File = File(rootDir, "Cache/YtDlp").apply { mkdirs() }
    val transfersDir: File = File(rootDir, "Transfers").apply { mkdirs() }
    val toCloudDir: File = File(transfersDir, "ToCloud").apply { mkdirs() }
    val toTelegramDir: File = File(transfersDir, "ToTelegram").apply { mkdirs() }
    val downloadsDir: File = File(rootDir, "Downloads").apply { mkdirs() }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS cache_entries (
                id TEXT PRIMARY KEY,
                account TEXT NOT NULL,
                peer TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL,
                path TEXT NOT NULL,
                size INTEGER NOT NULL DEFAULT 0,
                sha1 TEXT,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS download_targets (
                download_key TEXT PRIMARY KEY,
                directory TEXT NOT NULL,
                saved_name TEXT,
                saved_size INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS transfer_jobs (
                id TEXT PRIMARY KEY,
                owner TEXT NOT NULL,
                direction TEXT NOT NULL,
                name TEXT NOT NULL,
                size INTEGER NOT NULL DEFAULT 0,
                status INTEGER NOT NULL DEFAULT 0,
                progress INTEGER NOT NULL DEFAULT 0,
                checkpoint BLOB,
                fingerprint TEXT,
                updated_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS guangya_downloads (
                id TEXT PRIMARY KEY,
                account_key TEXT NOT NULL,
                name TEXT NOT NULL,
                size INTEGER NOT NULL DEFAULT 0,
                status INTEGER NOT NULL DEFAULT 1,
                progress INTEGER NOT NULL DEFAULT 0,
                directory TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS app_prefs (
                k TEXT PRIMARY KEY,
                v TEXT NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        onCreate(db)
    }

    fun getCacheDirSetting(): String {
        return runCatching {
            readableDatabase.rawQuery(
                "SELECT v FROM app_prefs WHERE k = ?",
                arrayOf("download_cache_dir")
            ).use { c ->
                if (c.moveToFirst()) c.getString(0)?.trim() ?: "" else ""
            }
        }.getOrDefault("")
    }

    fun setCacheDirSetting(dir: String) {
        val clean = dir.trim()
        if (clean.isEmpty()) {
            writableDatabase.delete("app_prefs", "k = ?", arrayOf("download_cache_dir"))
            return
        }
        val values = ContentValues().apply {
            put("k", "download_cache_dir")
            put("v", clean)
        }
        writableDatabase.insertWithOnConflict("app_prefs", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun getEffectiveCachePath(): String = getCacheDirSetting().ifEmpty { cacheMediaDir.absolutePath }

    fun resolveTempCacheDir(): File {
        val configured = getCacheDirSetting()
        if (configured.isNotEmpty() && !configured.startsWith("content://")) {
            val candidate = File(configured, ".tmp")
            if (runCatching { candidate.mkdirs(); candidate.exists() && candidate.canWrite() }.getOrDefault(false)) {
                return candidate
            }
        }
        return File(cacheMediaDir, ".tmp").apply { mkdirs() }
    }

    fun setDownloadTarget(key: String, dir: String) {
        val values = ContentValues().apply {
            put("download_key", key)
            put("directory", dir)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("download_targets", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun getDownloadTargetDir(key: String): String {
        if (key.isEmpty()) return ""
        readableDatabase.rawQuery(
            "SELECT directory FROM download_targets WHERE download_key = ?",
            arrayOf(key)
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                return cursor.getString(0) ?: ""
            }
        }
        return ""
    }

    fun recordSavedDownload(key: String, name: String, size: Long, dir: String = "") {
        if (key.isEmpty()) return
        val existingDir = dir.ifEmpty { getDownloadTargetDir(key).ifEmpty { downloadsDir.absolutePath } }
        val values = ContentValues().apply {
            put("download_key", key)
            put("directory", existingDir)
            put("saved_name", name)
            put("saved_size", size)
            put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("download_targets", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun getSavedDownload(key: String): JSONObject? {
        if (key.isEmpty()) return null
        readableDatabase.rawQuery(
            "SELECT saved_name, saved_size FROM download_targets WHERE download_key = ?",
            arrayOf(key)
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                val name = cursor.getString(0) ?: ""
                val size = cursor.getLong(1)
                if (name.isNotEmpty() && size >= 0L) {
                    return JSONObject().put("name", name).put("size", size)
                }
            }
        }
        return null
    }

    fun getDownloadPaths(): JSONObject = JSONObject().apply {
        put("destination", downloadsDir.absolutePath)
        put("cache", cacheMediaDir.absolutePath)
    }

    fun upsertGuangyaDownload(
        id: String,
        accountKey: String,
        name: String,
        size: Long,
        status: Int,
        progress: Int,
        directory: String,
        updatedSec: Long = System.currentTimeMillis() / 1000L
    ) {
        val values = ContentValues().apply {
            put("id", id)
            put("account_key", accountKey)
            put("name", name)
            put("size", size)
            put("status", status)
            put("progress", progress)
            put("directory", directory)
            put("updated_at", updatedSec)
        }
        writableDatabase.insertWithOnConflict("guangya_downloads", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun listGuangyaDownloads(accountKey: String): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT id, name, size, status, progress, directory, updated_at FROM guangya_downloads WHERE account_key = ? ORDER BY updated_at DESC LIMIT 500",
            arrayOf(accountKey)
        ).use { c ->
            while (c.moveToNext()) {
                val status = c.getInt(3)
                // Historical rows not in live map that were left running are marked failed (3)
                arr.put(JSONObject().apply {
                    put("id", c.getString(0))
                    put("name", c.getString(1))
                    val sz = c.getLong(2)
                    if (sz > 0) put("size", sz)
                    put("status", if (status == 2) 2 else 3)
                    put("progress", if (status == 2) 100 else c.getInt(4))
                    val dir = c.getString(5) ?: ""
                    if (dir.isNotEmpty()) put("directory", dir)
                    val ut = c.getLong(6)
                    if (ut > 0) put("updated", ut)
                })
            }
        }
        return arr
    }

    fun clearGuangyaDownloads(accountKey: String, completedOnly: Boolean) {
        if (completedOnly) {
            writableDatabase.delete("guangya_downloads", "account_key = ? AND status = 2", arrayOf(accountKey))
        } else {
            writableDatabase.delete("guangya_downloads", "account_key = ? AND status != 2", arrayOf(accountKey))
        }
    }

    fun deleteAccountGuangyaDownloads(accountKey: String) {
        writableDatabase.delete("guangya_downloads", "account_key = ?", arrayOf(accountKey))
    }

    fun measureDirectory(dir: File): Pair<Long, Int> {
        if (!dir.exists()) return 0L to 0
        var bytes = 0L
        var count = 0
        dir.walkTopDown().forEach { f ->
            if (f.isFile) {
                bytes += f.length()
                count++
            }
        }
        return bytes to count
    }

    fun storageAction(action: String, category: String?): JSONArray {
        if (action == "sessions") {
            val arr = JSONArray()
            readableDatabase.rawQuery(
                "SELECT peer, SUM(size), COUNT(*) FROM cache_entries GROUP BY peer",
                null
            ).use { c ->
                while (c.moveToNext()) {
                    val peer = c.getString(0) ?: ""
                    arr.put(JSONObject().apply {
                        put("category", "peer:$peer")
                        put("label", if (peer.isEmpty()) "公共资源" else peer)
                        put("disk", c.getLong(1))
                        put("count", c.getInt(2))
                        put("path", File(cacheMediaDir, peer).absolutePath)
                    })
                }
            }
            return arr
        }

        if (action == "purge" && !category.isNullOrBlank()) {
            when {
                category.startsWith("peer:") -> {
                    val peer = category.removePrefix("peer:")
                    readableDatabase.rawQuery(
                        "SELECT path FROM cache_entries WHERE peer = ?",
                        arrayOf(peer)
                    ).use { c ->
                        while (c.moveToNext()) {
                            File(c.getString(0)).delete()
                        }
                    }
                    writableDatabase.delete("cache_entries", "peer = ?", arrayOf(peer))
                }
                category == "Chromium" -> {
                    cacheWebDir.deleteRecursively()
                    cacheWebDir.mkdirs()
                }
                category == "YtDlp" -> {
                    for (sub in listOf("yt-dlp", "Temp", "Cookies")) {
                        val f = File(cacheYtDlpDir, sub)
                        if (f.exists()) f.deleteRecursively()
                    }
                    File(cacheYtDlpDir, "yt-dlp").mkdirs()
                    File(cacheYtDlpDir, "Temp").mkdirs()
                }
                else -> {
                    readableDatabase.rawQuery(
                        "SELECT path FROM cache_entries WHERE category = ?",
                        arrayOf(category)
                    ).use { c ->
                        while (c.moveToNext()) {
                            File(c.getString(0)).delete()
                        }
                    }
                    writableDatabase.delete("cache_entries", "category = ?", arrayOf(category))
                }
            }
        }

        val categories = listOf("Images", "Videos", "Audio", "Documents", "Archives", "Others", "Thumbnails")
        val rows = JSONArray()
        for (cat in categories) {
            var disk = 0L
            var count = 0
            readableDatabase.rawQuery(
                "SELECT COALESCE(SUM(size), 0), COUNT(*) FROM cache_entries WHERE category = ?",
                arrayOf(cat)
            ).use { c ->
                if (c.moveToFirst()) {
                    disk = c.getLong(0)
                    count = c.getInt(1)
                }
            }
            rows.put(JSONObject().apply {
                put("category", cat)
                put("disk", disk)
                put("count", count)
                put("path", getEffectiveCachePath())
            })
        }
        val fixed = listOf(
            "Chromium" to cacheWebDir,
            "YtDlp" to cacheYtDlpDir,
            "Transfers" to transfersDir,
            "Downloads" to downloadsDir,
            "Login" to loginDir
        )
        for ((name, dir) in fixed) {
            val (disk, count) = measureDirectory(dir)
            rows.put(JSONObject().apply {
                put("category", name)
                put("protected", name != "Chromium" && name != "YtDlp")
                put("disk", disk)
                put("count", count)
                put("path", dir.absolutePath)
            })
        }
        return rows
    }

    fun listDownloads(): JSONArray {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT id, name, size, status, progress, direction, updated_at FROM transfer_jobs ORDER BY updated_at DESC LIMIT 200",
            null
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().apply {
                    put("id", c.getString(0))
                    put("name", c.getString(1))
                    put("size", c.getLong(2))
                    put("status", c.getInt(3))
                    put("progress", c.getInt(4))
                    val dir = c.getString(5)
                    put("fromTelegram", dir == "toCloud")
                    put("toTelegram", dir == "toTelegram")
                    put("updated", c.getLong(6))
                })
            }
        }
        return arr
    }

    fun clearFinishedDownloads() {
        writableDatabase.delete("transfer_jobs", "status IN (2, 3, 4)", null)
    }
}
