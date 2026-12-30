package org.tweb.android

import java.net.InetAddress
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Cryptographic and SSRF-validation utilities matching desktop/drive/media.cjs & upload.cjs.
 */
object GuangyaCrypto {
    private val rng = SecureRandom()

    fun randomHex(bytes: Int = 16): String {
        val buf = ByteArray(bytes)
        rng.nextBytes(buf)
        return buf.joinToString("") { "%02x".format(it) }
    }

    fun md5Hex(text: String): String = digestHex("MD5", text.toByteArray(Charsets.UTF_8))

    fun md5Base64(bytes: ByteArray): String {
        val md = MessageDigest.getInstance("MD5").digest(bytes)
        return android.util.Base64.encodeToString(md, android.util.Base64.NO_WRAP)
    }

    fun sha1Bytes(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-1").digest(bytes)

    fun hmacSha1Base64(secret: String, message: String): String {
        val mac = Mac.getInstance("HmacSHA1")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA1"))
        val raw = mac.doFinal(message.toByteArray(Charsets.UTF_8))
        return android.util.Base64.encodeToString(raw, android.util.Base64.NO_WRAP)
    }

    private fun digestHex(algorithm: String, bytes: ByteArray): String =
        MessageDigest.getInstance(algorithm).digest(bytes).joinToString("") { "%02x".format(it) }

    fun isValidSessionKey(key: String?): Boolean {
        if (key == null || key.length != 36) return false
        return key.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' || it == '-' }
    }

    /**
     * Strict HTTPS SSRF guard matching desktop/drive/media.cjs#isSafeHttps.
     */
    fun isSafeHttps(raw: String?): Boolean {
        if (raw.isNullOrBlank()) return false
        val uri = try {
            URI(raw)
        } catch (_: Exception) {
            return false
        }
        if (uri.scheme?.lowercase(Locale.US) != "https") return false
        if (!uri.userInfo.isNullOrEmpty()) return false
        val host = uri.host?.lowercase(Locale.US) ?: return false
        if (host == "localhost" || host.endsWith(".localhost") || host.endsWith(".invalid") || host == "0.0.0.0") {
            return false
        }
        if (Regex("^(127\\.|10\\.|192\\.168\\.|169\\.254\\.|172\\.(1[6-9]|2\\d|3[01])\\.)").containsMatchIn(host)) {
            return false
        }
        if (Regex("^\\[?(::1|0:0:0:0:0:0:0:1|f[cd][\\da-f]{2}:|fe80:)", RegexOption.IGNORE_CASE).containsMatchIn(host)) {
            return false
        }
        return true
    }

    fun isSignedUrl(raw: String): Boolean {
        val query = try {
            URI(raw).rawQuery ?: return false
        } catch (_: Exception) {
            return false
        }
        val sigRe = Regex("^(signature|x-oss-signature|x-amz-signature|sign)$", RegexOption.IGNORE_CASE)
        return query.split('&').any { pair ->
            val key = pair.substringBefore('=')
            sigRe.matches(key)
        }
    }

    fun sanitizeHost(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val trimmed = raw.trim()
        if (Regex("[\\s/@?#\\\\;,]").containsMatchIn(trimmed)) return ""
        return trimmed
    }
}
