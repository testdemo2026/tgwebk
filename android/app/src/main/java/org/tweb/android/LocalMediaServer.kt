package org.tweb.android

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.webkit.MimeTypeMap
import okhttp3.Request
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Loopback-only HTTP server (127.0.0.1 random port) replacing Electron's custom protocol & download handler.
 * Supports:
 * - Guangya HTTP Range seeking, HLS .m3u8 manifest rewriting, SSRF blocking, vault handle revocation
 * - Local file Range serving for Cloud->Telegram export video metadata/poster probing
 * - Authenticated binary buffer serving (zero-Base64 Uint8Array transfer for Cloud->Telegram chunks)
 * - Authenticated streaming file save-to-disk (Telegram normal/fast downloads -> Downloads or SAF folder)
 */
class LocalMediaServer(
    private val context: Context,
    private val proxyHttp: ProxyHttpClient,
    private val db: DriveStorageDb
) {
    data class Handle(
        val owner: String,
        val accountKey: String,
        val url: String,
        val kind: String,
        val expiresAt: Long,
        val localFile: File? = null,
        @Volatile var resolvedUrl: String? = null,
        @Volatile var resolvedAt: Long = 0L
    )

    private data class SaveSession(
        val id: String,
        val fileName: String,
        val directory: String,
        val key: String,
        val tempFile: File?,
        val tempSafUri: Uri?,
        val out: OutputStream,
        val rawFos: FileOutputStream?,
        var written: Long = 0L
    )

    private data class BufferEntry(
        val bytes: ByteArray,
        val expiresAt: Long
    )

    private val mediaTypes = mapOf(
        "image" to "image/jpeg",
        "video" to "video/mp4",
        "audio" to "audio/mpeg",
        "text" to "text/plain; charset=utf-8",
        "pdf" to "application/pdf",
        "hls" to "application/vnd.apple.mpegurl",
        "segment" to "video/mp2t"
    )

    private val prefix = "/_guangya/media/"
    private val bufPrefix = "/_tweb/buf/"
    private val handles = ConcurrentHashMap<String, Handle>()
    private val buffers = ConcurrentHashMap<String, BufferEntry>()
    private val saves = ConcurrentHashMap<String, SaveSession>()
    private val running = AtomicBoolean(false)
    private val pool = Executors.newCachedThreadPool()
    private var serverSocket: ServerSocket? = null

    val authToken: String = GuangyaCrypto.randomHex(24)

    @Volatile var port: Int = 0
        private set

    fun start() {
        if (!running.compareAndSet(false, true)) return
        val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        serverSocket = socket
        port = socket.localPort
        pool.execute {
            while (running.get()) {
                val client = try {
                    socket.accept()
                } catch (_: Exception) {
                    break
                }
                pool.execute { handleClient(client) }
            }
        }
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        handles.clear()
        buffers.clear()
        for (s in saves.values) {
            runCatching { s.out.close() }
            cleanupTempSession(s)
        }
        saves.clear()
        try { serverSocket?.close() } catch (_: Exception) {}
        pool.shutdownNow()
    }

    fun register(owner: String, accountKey: String, address: String, kind: String, resize: String? = null): String? {
        if (!mediaTypes.containsKey(kind) || !GuangyaCrypto.isSafeHttps(address)) return null
        var finalUrl = address
        if (resize != null && !GuangyaCrypto.isSignedUrl(address)) {
            val (w, h) = if (resize == "preview") "1280" to "720" else "192" to "192"
            val sep = if (address.contains('?')) '&' else '?'
            finalUrl = "$address${sep}w=$w&h=$h"
        }
        val now = System.currentTimeMillis()
        for ((existingPath, h) in handles) {
            if (h.localFile == null && h.owner == owner && h.kind == kind && h.url == finalUrl && h.expiresAt > now) {
                handles[existingPath] = h.copy(expiresAt = now + 3_600_000L)
                return "http://127.0.0.1:$port$existingPath"
            }
        }
        if (handles.size >= 4096) {
            handles.keys.firstOrNull()?.let { handles.remove(it) }
        }
        val path = prefix + UUID.randomUUID().toString()
        handles[path] = Handle(owner, accountKey, finalUrl, kind, now + 3_600_000L)
        return "http://127.0.0.1:$port$path"
    }

    fun registerLocalFile(owner: String, file: File, kind: String = "video"): String {
        val path = prefix + "export-" + UUID.randomUUID().toString()
        handles[path] = Handle(
            owner = owner,
            accountKey = "",
            url = "",
            kind = kind,
            expiresAt = System.currentTimeMillis() + 3_600_000L,
            localFile = file
        )
        return "http://127.0.0.1:$port$path"
    }

    fun registerBinaryBuffer(bytes: ByteArray): String {
        val now = System.currentTimeMillis()
        buffers.entries.removeIf { it.value.expiresAt <= now }
        val id = UUID.randomUUID().toString()
        val path = bufPrefix + id
        buffers[path] = BufferEntry(bytes, now + 120_000L)
        return "http://127.0.0.1:$port$path"
    }

    fun consumeBinaryBuffer(id: String): ByteArray? {
        val entry = buffers.remove(bufPrefix + id) ?: return null
        if (entry.expiresAt <= System.currentTimeMillis()) return null
        return entry.bytes
    }

    fun clearOwner(owner: String) {
        handles.entries.removeIf { it.value.owner == owner }
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 60_000
                s.tcpNoDelay = true
                val input = BufferedInputStream(s.getInputStream())
                val output = BufferedOutputStream(s.getOutputStream(), 128 * 1024)
                val headerText = readHeaders(input) ?: return
                val lines = headerText.split("\r\n")
                if (lines.isEmpty()) return
                val reqParts = lines[0].split(' ')
                if (reqParts.size < 2) return
                val method = reqParts[0]
                val rawTarget = reqParts[1]
                val rawPath = rawTarget.substringBefore('?')
                val headersMap = mutableMapOf<String, String>()
                for (i in 1 until lines.size) {
                    val idx = lines[i].indexOf(':')
                    if (idx > 0) {
                        headersMap[lines[i].substring(0, idx).trim().lowercase()] =
                            lines[i].substring(idx + 1).trim()
                    }
                }

                if (method == "OPTIONS") {
                    writeHeaders(
                        output, 204, "No Content",
                        mapOf(
                            "Access-Control-Allow-Origin" to "https://localhost",
                            "Access-Control-Allow-Methods" to "GET, HEAD, POST, OPTIONS",
                            "Access-Control-Allow-Headers" to "Range, Content-Type, X-Tweb-Token, X-Save-Id, X-Save-Name, X-Save-Dir, X-Save-Key",
                            "Access-Control-Max-Age" to "86400",
                            "Content-Length" to "0"
                        )
                    )
                    output.flush()
                    return
                }

                // Authenticated binary buffer upload (JS -> Kotlin zero-Base64)
                if (method == "POST" && rawPath == "/_tweb/buf") {
                    if (headersMap["x-tweb-token"] != authToken) {
                        sendStatus(output, 403, "Forbidden")
                        return
                    }
                    val contentLength = headersMap["content-length"]?.toLongOrNull() ?: 0L
                    if (contentLength <= 0L || contentLength > 32L * 1024L * 1024L) {
                        drainExact(input, contentLength.coerceAtLeast(0L))
                        sendStatus(output, 413, "Payload Too Large")
                        return
                    }
                    val bodyBytes = readExact(input, contentLength.toInt())
                    val now = System.currentTimeMillis()
                    buffers.entries.removeIf { it.value.expiresAt <= now }
                    val id = UUID.randomUUID().toString()
                    buffers[bufPrefix + id] = BufferEntry(bodyBytes, now + 120_000L)
                    sendJson(output, 200, JSONObject().put("id", id))
                    return
                }

                // Authenticated binary buffer fetch (for Cloud->TG chunk reads)
                if (rawPath.startsWith(bufPrefix)) {
                    if (headersMap["x-tweb-token"] != authToken) {
                        sendStatus(output, 403, "Forbidden")
                        return
                    }
                    val entry = buffers.remove(rawPath)
                    if (entry == null || entry.expiresAt <= System.currentTimeMillis()) {
                        sendStatus(output, 404, "Not Found")
                        return
                    }
                    writeHeaders(
                        output, 200, "OK",
                        mapOf(
                            "Content-Type" to "application/octet-stream",
                            "Content-Length" to entry.bytes.size.toString(),
                            "Cache-Control" to "no-store",
                            "Access-Control-Allow-Origin" to "https://localhost"
                        )
                    )
                    if (method != "HEAD") output.write(entry.bytes)
                    output.flush()
                    return
                }

                // Authenticated streaming download save endpoints
                if (rawPath.startsWith("/_tweb/save/")) {
                    if (headersMap["x-tweb-token"] != authToken) {
                        sendStatus(output, 403, "Forbidden")
                        return
                    }
                    handleSaveEndpoint(rawPath, headersMap, input, output)
                    return
                }

                if (method != "GET" && method != "HEAD") {
                    sendStatus(output, 405, "Method Not Allowed")
                    return
                }
                val handle = handles[rawPath]
                if (handle == null || handle.expiresAt <= System.currentTimeMillis()) {
                    handles.remove(rawPath)
                    sendStatus(output, 404, "Not Found")
                    return
                }
                val range = headersMap["range"]
                if (range != null && !Regex("^bytes=\\d*-\\d*$").matches(range)) {
                    sendStatus(output, 416, "Range Not Satisfiable")
                    return
                }
                if (handle.localFile != null) {
                    serveLocalFile(output, method, handle.localFile, handle.kind, range)
                } else {
                    serveHandle(output, method, rawPath, handle, range)
                }
            } catch (_: Exception) {
                // Client disconnected or upstream failed
            }
        }
    }

    private fun handleSaveEndpoint(
        path: String,
        headers: Map<String, String>,
        input: BufferedInputStream,
        output: BufferedOutputStream
    ) {
        val contentLength = headers["content-length"]?.toLongOrNull() ?: 0L
        when (path) {
            "/_tweb/save/begin" -> {
                val bodyBytes = readExact(input, contentLength.toInt().coerceIn(0, 65536))
                val obj = if (bodyBytes.isNotEmpty()) JSONObject(String(bodyBytes, Charsets.UTF_8)) else JSONObject()
                val rawName = obj.optString("name").ifEmpty { "download" }
                val key = obj.optString("key")
                val dir = obj.optString("dir").ifEmpty {
                    db.getDownloadTargetDir(key).ifEmpty { db.downloadsDir.absolutePath }
                }
                val id = UUID.randomUUID().toString()
                saves[id] = createTempSaveSession(id, rawName, dir, key)
                sendJson(output, 200, JSONObject().put("id", id))
            }
            "/_tweb/save/chunk" -> {
                val id = headers["x-save-id"] ?: ""
                val session = saves[id]
                if (session == null) {
                    drainExact(input, contentLength)
                    sendStatus(output, 404, "Not Found")
                    return
                }
                val buf = ByteArray(64 * 1024)
                var remaining = contentLength
                synchronized(session) {
                    while (remaining > 0L) {
                        val toRead = minOf(buf.size.toLong(), remaining).toInt()
                        val n = input.read(buf, 0, toRead)
                        if (n <= 0) break
                        session.out.write(buf, 0, n)
                        session.written += n
                        remaining -= n
                    }
                }
                sendJson(output, 200, JSONObject().put("written", session.written))
            }
            "/_tweb/save/commit" -> {
                val id = headers["x-save-id"] ?: ""
                drainExact(input, contentLength)
                val session = saves.remove(id)
                if (session == null) {
                    sendStatus(output, 404, "Not Found")
                    return
                }
                try {
                    synchronized(session) {
                        session.out.flush()
                        runCatching { session.rawFos?.fd?.sync() }
                        session.out.close()
                    }
                    val (savedName, savedSize) = if (session.tempSafUri != null) {
                        commitTempSafUri(context, session.tempSafUri, session.written, session.fileName, session.directory, db)
                    } else {
                        commitTempFile(context, session.tempFile!!, session.fileName, session.directory, db)
                    }
                    if (session.key.isNotEmpty()) {
                        db.recordSavedDownload(session.key, savedName, savedSize, session.directory)
                    }
                    sendJson(output, 200, JSONObject().put("name", savedName).put("size", savedSize))
                } catch (e: Exception) {
                    runCatching { session.out.close() }
                    cleanupTempSession(session)
                    sendJson(output, 500, JSONObject().put("error", e.message ?: "SaveFailed"))
                }
            }
            "/_tweb/save/abort" -> {
                val id = headers["x-save-id"] ?: ""
                drainExact(input, contentLength)
                val session = saves.remove(id)
                if (session != null) {
                    runCatching { session.out.close() }
                    cleanupTempSession(session)
                }
                sendJson(output, 200, JSONObject().put("ok", true))
            }
            else -> sendStatus(output, 404, "Not Found")
        }
    }

    private fun createTempSaveSession(id: String, rawName: String, dir: String, key: String): SaveSession {
        val customCache = db.getCacheDirSetting()
        if (customCache.startsWith("content://")) {
            val saf = runCatching {
                val treeUri = Uri.parse(customCache)
                val parentDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
                val docUri = DocumentsContract.createDocument(
                    context.contentResolver,
                    parentUri,
                    "application/octet-stream",
                    "tweb-cache-$id.part"
                ) ?: return@runCatching null
                val os = context.contentResolver.openOutputStream(docUri, "w")
                if (os == null) {
                    runCatching { DocumentsContract.deleteDocument(context.contentResolver, docUri) }
                    return@runCatching null
                }
                docUri to BufferedOutputStream(os, 64 * 1024)
            }.getOrNull()
            if (saf != null) {
                return SaveSession(id, rawName, dir, key, null, saf.first, saf.second, null)
            }
        }
        val tmpDir = db.resolveTempCacheDir()
        val tmpFile = File(tmpDir, "$id.part")
        val fos = FileOutputStream(tmpFile)
        return SaveSession(id, rawName, dir, key, tmpFile, null, fos, fos)
    }

    private fun cleanupTempSession(session: SaveSession) {
        session.tempFile?.let { runCatching { it.delete() } }
        session.tempSafUri?.let { runCatching { DocumentsContract.deleteDocument(context.contentResolver, it) } }
    }

    private fun serveLocalFile(
        output: BufferedOutputStream,
        method: String,
        file: File,
        kind: String,
        range: String?
    ) {
        if (!file.exists() || !file.isFile) {
            sendStatus(output, 404, "Not Found")
            return
        }
        val total = file.length()
        var start = 0L
        var end = total - 1L
        var partial = false
        if (range != null) {
            val spec = range.removePrefix("bytes=")
            val dash = spec.indexOf('-')
            val sPart = spec.substring(0, dash)
            val ePart = spec.substring(dash + 1)
            if (sPart.isEmpty() && ePart.isNotEmpty()) {
                val suffix = ePart.toLongOrNull() ?: 0L
                start = maxOf(0L, total - suffix)
                end = total - 1L
            } else {
                start = sPart.toLongOrNull() ?: 0L
                end = if (ePart.isNotEmpty()) minOf(total - 1L, ePart.toLongOrNull() ?: (total - 1L)) else total - 1L
            }
            if (start < 0L || start > end || start >= total) {
                sendStatus(output, 416, "Range Not Satisfiable")
                return
            }
            partial = true
        }
        val length = if (total == 0L) 0L else (end - start + 1L)
        val headers = linkedMapOf(
            "Content-Type" to (mediaTypes[kind] ?: "application/octet-stream"),
            "Content-Length" to length.toString(),
            "Accept-Ranges" to "bytes",
            "Cache-Control" to "no-store",
            "Access-Control-Allow-Origin" to "https://localhost",
            "Access-Control-Expose-Headers" to "Accept-Ranges, Content-Length, Content-Range, Content-Type"
        )
        if (partial) {
            headers["Content-Range"] = "bytes $start-$end/$total"
        }
        writeHeaders(output, if (partial) 206 else 200, if (partial) "Partial Content" else "OK", headers)
        if (method != "HEAD" && length > 0L) {
            RandomAccessFile(file, "r").use { raf ->
                raf.seek(start)
                val buf = ByteArray(64 * 1024)
                var rem = length
                while (rem > 0L) {
                    val n = raf.read(buf, 0, minOf(buf.size.toLong(), rem).toInt())
                    if (n <= 0) break
                    output.write(buf, 0, n)
                    rem -= n
                }
            }
        }
        output.flush()
    }

    private fun serveHandle(
        output: BufferedOutputStream,
        method: String,
        handlePath: String,
        handle: Handle,
        range: String?
    ) {
        val isHls = handle.kind == "hls" || (handle.kind == "video" && URI(handle.url).path.endsWith(".m3u8", ignoreCase = true))
        val now = System.currentTimeMillis()
        val cachedTarget = handle.resolvedUrl?.takeIf { !isHls && now - handle.resolvedAt < 300_000L }
        var result = fetchWithRedirects(handle.accountKey, cachedTarget ?: handle.url, if (isHls) null else range, true)
        if (cachedTarget != null && (result == null || result.first.code in listOf(401, 403, 404, 410))) {
            result?.first?.close()
            handle.resolvedUrl = null
            handle.resolvedAt = 0L
            result = fetchWithRedirects(handle.accountKey, handle.url, if (isHls) null else range, true)
        }
        if (handle.kind == "image" && result != null && (result.first.code == 401 || result.first.code == 403) && handles.containsKey(handlePath)) {
            result.first.close()
            result = fetchWithRedirects(handle.accountKey, handle.url, range, false)
        }
        val (resp, finalUrl) = result ?: run {
            sendStatus(output, 502, "Bad Gateway")
            return
        }
        if (!isHls && (resp.code == 200 || resp.code == 206) && finalUrl != handle.url) {
            handle.resolvedUrl = finalUrl
            handle.resolvedAt = System.currentTimeMillis()
        }
        resp.use {
            if (resp.code != 200 && resp.code != 206) {
                sendStatus(output, if (resp.code == 416) 416 else 502, "Upstream Error")
                return
            }
            if (!handles.containsKey(handlePath)) {
                sendStatus(output, 404, "Not Found")
                return
            }
            val mime = resp.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
            if (isHls || (handle.kind == "video" && mime != null && (mime.contains("mpegurl") || mime.contains("m3u")))) {
                val bodyText = resp.body?.string() ?: ""
                if (bodyText.length > 2 * 1024 * 1024) {
                    sendStatus(output, 502, "Bad Gateway")
                    return
                }
                val rewritten = if (bodyText.trimStart().startsWith("#EXTM3U")) {
                    rewriteHls(handle, bodyText, finalUrl)
                } else {
                    bodyText
                }
                if (rewritten == null) {
                    sendStatus(output, 502, "Bad Gateway")
                    return
                }
                val payload = rewritten.toByteArray(Charsets.UTF_8)
                writeHeaders(
                    output, 200, "OK",
                    mapOf(
                        "Content-Type" to mediaTypes.getValue("hls"),
                        "Content-Length" to payload.size.toString(),
                        "Cache-Control" to "no-store",
                        "X-Content-Type-Options" to "nosniff",
                        "Access-Control-Allow-Origin" to "https://localhost",
                        "Access-Control-Expose-Headers" to "Accept-Ranges, Content-Length, Content-Range, Content-Type"
                    )
                )
                if (method != "HEAD") output.write(payload)
                output.flush()
                return
            }

            val contentType = resolveContentType(handle.kind, mime)
            val respHeaders = linkedMapOf(
                "Content-Type" to contentType,
                "Cache-Control" to "no-store",
                "X-Content-Type-Options" to "nosniff",
                "Access-Control-Allow-Origin" to "https://localhost",
                "Access-Control-Expose-Headers" to "Accept-Ranges, Content-Length, Content-Range, Content-Type"
            )
            for (h in listOf("Content-Length", "Content-Range", "Accept-Ranges")) {
                resp.header(h)?.let { respHeaders[h] = it }
            }
            writeHeaders(output, resp.code, if (resp.code == 206) "Partial Content" else "OK", respHeaders)
            if (method != "HEAD") {
                val stream = resp.body?.byteStream()
                if (stream != null) {
                    val buf = ByteArray(128 * 1024)
                    while (handles.containsKey(handlePath)) {
                        val n = stream.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                    }
                }
            }
            output.flush()
        }
    }

    private fun fetchWithRedirects(
        accountKey: String,
        target: String,
        range: String?,
        withReferer: Boolean
    ): Pair<okhttp3.Response, String>? {
        val client = proxyHttp.clientFor(accountKey)
        var current = target
        for (hop in 0..5) {
            if (!GuangyaCrypto.isSafeHttps(current)) return null
            val rb = Request.Builder().url(current)
                .header("Accept-Encoding", "identity")
            if (withReferer) {
                rb.header("Origin", "https://www.guangyapan.com")
                rb.header("Referer", "https://www.guangyapan.com/")
            }
            if (range != null) rb.header("Range", range)
            val resp = client.newCall(rb.build()).execute()
            if (resp.code in listOf(301, 302, 303, 307, 308)) {
                val loc = resp.header("Location")
                resp.close()
                if (loc.isNullOrBlank() || hop == 5) return null
                current = try {
                    URI(current).resolve(loc).toString()
                } catch (_: Exception) {
                    return null
                }
                continue
            }
            return resp to current
        }
        return null
    }

    private fun rewriteHls(parent: Handle, text: String, baseUrl: String): String? {
        val base = try { URI(baseUrl) } catch (_: Exception) { return null }
        fun mapUri(raw: String): String? {
            val resolved = try { base.resolve(raw.trim()).toString() } catch (_: Exception) { return null }
            val kind = if (Regex("\\.m3u8($|\\?)", RegexOption.IGNORE_CASE).containsMatchIn(resolved)) "hls" else "segment"
            return register(parent.owner, parent.accountKey, resolved, kind)
        }
        val uriRegex = Regex("""URI="([^"]+)"""")
        val out = ArrayList<String>()
        for (line in text.split(Regex("\\r?\\n"))) {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) {
                out.add(line)
                continue
            }
            if (trimmed.startsWith("#")) {
                var ok = true
                val replaced = uriRegex.replace(line) { m ->
                    val mapped = mapUri(m.groupValues[1])
                    if (mapped == null) {
                        ok = false
                        ""
                    } else {
                        "URI=\"$mapped\""
                    }
                }
                if (!ok) return null
                out.add(replaced)
                continue
            }
            val mapped = mapUri(trimmed) ?: return null
            out.add(mapped)
        }
        return out.joinToString("\n")
    }

    private fun resolveContentType(kind: String, mime: String?): String {
        if (mime != null) {
            if (kind == "image" && Regex("^image/(jpeg|png|gif|webp|avif|bmp|svg\\+xml|x-icon)$").matches(mime)) return mime
            if ((kind == "video" || kind == "audio") && mime.startsWith("$kind/")) return mime
            if (kind == "segment" && (mime.startsWith("video/") || mime.startsWith("audio/") || mime == "application/octet-stream")) return mime
        }
        return mediaTypes[kind] ?: "application/octet-stream"
    }

    private fun readHeaders(input: BufferedInputStream): String? {
        val buf = ByteArrayOutputStream()
        var matched = 0
        while (buf.size() < 16384) {
            val b = input.read()
            if (b == -1) return null
            buf.write(b)
            matched = when {
                b == '\r'.code && (matched == 0 || matched == 2) -> matched + 1
                b == '\n'.code && (matched == 1 || matched == 3) -> matched + 1
                else -> 0
            }
            if (matched == 4) return buf.toString("UTF-8")
        }
        return null
    }

    private fun readExact(input: BufferedInputStream, length: Int): ByteArray {
        if (length <= 0) return ByteArray(0)
        val out = ByteArray(length)
        var off = 0
        while (off < length) {
            val n = input.read(out, off, length - off)
            if (n <= 0) break
            off += n
        }
        return if (off == length) out else out.copyOf(off)
    }

    private fun drainExact(input: BufferedInputStream, length: Long) {
        var rem = length
        val buf = ByteArray(8192)
        while (rem > 0L) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), rem).toInt())
            if (n <= 0) break
            rem -= n
        }
    }

    private fun sendJson(output: BufferedOutputStream, code: Int, json: JSONObject) {
        val bytes = json.toString().toByteArray(Charsets.UTF_8)
        writeHeaders(
            output, code, if (code == 200) "OK" else "Error",
            mapOf(
                "Content-Type" to "application/json; charset=utf-8",
                "Content-Length" to bytes.size.toString(),
                "Cache-Control" to "no-store",
                "Access-Control-Allow-Origin" to "https://localhost"
            )
        )
        output.write(bytes)
        output.flush()
    }

    private fun sendStatus(output: BufferedOutputStream, code: Int, message: String) {
        writeHeaders(
            output, code, message,
            mapOf(
                "Content-Length" to "0",
                "Cache-Control" to "no-store",
                "Access-Control-Allow-Origin" to "https://localhost"
            )
        )
        output.flush()
    }

    private fun writeHeaders(output: BufferedOutputStream, code: Int, message: String, headers: Map<String, String>) {
        val sb = StringBuilder("HTTP/1.1 $code $message\r\n")
        for ((k, v) in headers) {
            sb.append(k).append(": ").append(v).append("\r\n")
        }
        sb.append("Connection: close\r\n\r\n")
        output.write(sb.toString().toByteArray(Charsets.US_ASCII))
    }

    companion object {
        fun sanitizeFileName(raw: String): String {
            val decoded = runCatching { URLDecoder.decode(raw, "UTF-8") }.getOrDefault(raw)
            val base = decoded.substringAfterLast('/').substringAfterLast('\\')
            val clean = base.replace(Regex("[<>:\"/\\\\|?*\\p{Cc}]"), "_").trim().trimEnd('.', ' ')
            return clean.ifEmpty { "download" }
        }

        fun uniqueFile(dir: File, rawName: String): File {
            dir.mkdirs()
            val name = sanitizeFileName(rawName)
            val dot = name.lastIndexOf('.')
            val stem = if (dot > 0) name.substring(0, dot) else name
            val ext = if (dot > 0) name.substring(dot) else ""
            var candidate = File(dir, name)
            var idx = 1
            while (candidate.exists()) {
                candidate = File(dir, "$stem ($idx)$ext")
                idx++
            }
            return candidate
        }

        /**
         * Atomically moves/copies a completed temp file into either a standard File directory
         * or a SAF content:// tree URI, returning (actualSavedName, actualSize).
         */
        fun commitTempFile(
            context: Context,
            tempFile: File,
            desiredName: String,
            targetDir: String,
            db: DriveStorageDb
        ): Pair<String, Long> {
            val size = tempFile.length()
            val cleanName = sanitizeFileName(desiredName)
            if (targetDir.startsWith("content://")) {
                val treeUri = Uri.parse(targetDir)
                val parentDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
                val ext = cleanName.substringAfterLast('.', "").lowercase()
                val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                val docUri = DocumentsContract.createDocument(context.contentResolver, parentUri, mime, cleanName)
                    ?: throw IllegalStateException("Cannot create document in selected folder")
                context.contentResolver.openOutputStream(docUri, "w")?.use { dst ->
                    FileInputStream(tempFile).use { src ->
                        src.copyTo(dst, 64 * 1024)
                    }
                    dst.flush()
                } ?: throw IllegalStateException("Cannot write document")
                tempFile.delete()
                val actualName = querySafDisplayName(context, docUri) ?: cleanName
                return actualName to size
            }
            val destDir = if (targetDir.isNotEmpty()) File(targetDir) else db.downloadsDir
            val target = uniqueFile(destDir, cleanName)
            if (!tempFile.renameTo(target)) {
                FileInputStream(tempFile).use { src ->
                    FileOutputStream(target).use { dst ->
                        src.copyTo(dst, 64 * 1024)
                        dst.flush()
                        dst.fd.sync()
                    }
                }
                tempFile.delete()
            }
            return target.name to target.length()
        }

        fun commitTempSafUri(
            context: Context,
            tempSafUri: Uri,
            fallbackSize: Long,
            desiredName: String,
            targetDir: String,
            db: DriveStorageDb
        ): Pair<String, Long> {
            val cleanName = sanitizeFileName(desiredName)
            var copied = 0L
            try {
                if (targetDir.startsWith("content://")) {
                    val treeUri = Uri.parse(targetDir)
                    val parentDocId = DocumentsContract.getTreeDocumentId(treeUri)
                    val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId)
                    val ext = cleanName.substringAfterLast('.', "").lowercase()
                    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
                    val docUri = DocumentsContract.createDocument(context.contentResolver, parentUri, mime, cleanName)
                        ?: throw IllegalStateException("Cannot create document in selected folder")
                    context.contentResolver.openInputStream(tempSafUri)?.use { src ->
                        context.contentResolver.openOutputStream(docUri, "w")?.use { dst ->
                            copied = src.copyTo(dst, 64 * 1024)
                            dst.flush()
                        } ?: throw IllegalStateException("Cannot write document")
                    } ?: throw IllegalStateException("Cannot read cached document")
                    val actualName = querySafDisplayName(context, docUri) ?: cleanName
                    return actualName to if (copied > 0L) copied else fallbackSize
                }
                val destDir = if (targetDir.isNotEmpty()) File(targetDir) else db.downloadsDir
                val target = uniqueFile(destDir, cleanName)
                context.contentResolver.openInputStream(tempSafUri)?.use { src ->
                    FileOutputStream(target).use { dst ->
                        copied = src.copyTo(dst, 64 * 1024)
                        dst.flush()
                        dst.fd.sync()
                    }
                } ?: throw IllegalStateException("Cannot read cached document")
                return target.name to target.length()
            } finally {
                runCatching { DocumentsContract.deleteDocument(context.contentResolver, tempSafUri) }
            }
        }

        private fun querySafDisplayName(context: Context, uri: Uri): String? {
            return runCatching {
                context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0) else null
                }
            }.getOrNull()
        }
    }
}
