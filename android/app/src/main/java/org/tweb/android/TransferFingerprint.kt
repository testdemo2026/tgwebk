package org.tweb.android

import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/**
 * Exact Kotlin port of desktop/drive/transferFingerprint.cjs.
 * Computes Guangya GCID (SHA-1 of tiered block SHA-1 digests), SHA-256 hex, and optional MD5 hex.
 */
object TransferFingerprint {
    data class DigestResult(
        val gcid: String,
        val hash: String,
        val md5: String = ""
    )

    fun blockSizeFor(size: Long): Int = when {
        size <= 0x8000000L -> 262_144
        size <= 0x10000000L -> 524_288
        size <= 0x20000000L -> 1_048_576
        else -> 2_097_152
    }

    fun compute(
        file: File,
        expectedSize: Long,
        computeMd5: Boolean = false,
        isCancelled: () -> Boolean = { false }
    ): DigestResult {
        val blockSize = blockSizeFor(expectedSize)
        val gcidTotal = MessageDigest.getInstance("SHA-1")
        val blockSha1 = MessageDigest.getInstance("SHA-1")
        val sha256 = MessageDigest.getInstance("SHA-256")
        val md5 = if (computeMd5) MessageDigest.getInstance("MD5") else null

        val buf = ByteArray(64 * 1024)
        var inBlock = 0
        FileInputStream(file).use { input ->
            while (true) {
                if (isCancelled()) throw InterruptedException("Cancelled")
                val n = input.read(buf)
                if (n <= 0) break
                sha256.update(buf, 0, n)
                md5?.update(buf, 0, n)

                var off = 0
                while (off < n) {
                    val take = minOf(blockSize - inBlock, n - off)
                    blockSha1.update(buf, off, take)
                    inBlock += take
                    off += take
                    if (inBlock == blockSize) {
                        gcidTotal.update(blockSha1.digest())
                        blockSha1.reset()
                        inBlock = 0
                    }
                }
            }
        }
        if (inBlock > 0) {
            gcidTotal.update(blockSha1.digest())
        }
        return DigestResult(
            gcid = toHex(gcidTotal.digest(), upper = true),
            hash = toHex(sha256.digest(), upper = false),
            md5 = if (md5 != null) toHex(md5.digest(), upper = false) else ""
        )
    }

    private fun toHex(bytes: ByteArray, upper: Boolean): String {
        val chars = if (upper) "0123456789ABCDEF" else "0123456789abcdef"
        val out = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            out[i * 2] = chars[v ushr 4]
            out[i * 2 + 1] = chars[v and 0x0F]
        }
        return String(out)
    }
}
