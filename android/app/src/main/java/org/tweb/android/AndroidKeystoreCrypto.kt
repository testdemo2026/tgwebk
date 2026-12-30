package org.tweb.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware-backed AES-256-GCM encryption via Android Keystore (API 24+ compatible).
 * Replaces Electron's safeStorage for persisting Guangya auth tokens and proxy credentials.
 */
class AndroidKeystoreCrypto(context: Context) {
    private val keyAlias = "${context.packageName}.guangya.master"
    private val keyStoreType = "AndroidKeyStore"
    private val transformation = "AES/GCM/NoPadding"
    private val ivSize = 12
    private val tagBits = 128

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(keyStoreType).apply { load(null) }
        val existing = ks.getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, keyStoreType)
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    fun encrypt(plainText: String): ByteArray {
        val cipher = Cipher.getInstance(transformation)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
        return ByteArray(1 + iv.size + ciphertext.size).apply {
            this[0] = iv.size.toByte()
            System.arraycopy(iv, 0, this, 1, iv.size)
            System.arraycopy(ciphertext, 0, this, 1 + iv.size, ciphertext.size)
        }
    }

    fun decrypt(payload: ByteArray): String {
        require(payload.size > 1 + ivSize) { "Invalid encrypted payload" }
        val len = payload[0].toInt() and 0xFF
        require(len in 12..16 && payload.size > 1 + len) { "Invalid IV length" }
        val iv = payload.copyOfRange(1, 1 + len)
        val ciphertext = payload.copyOfRange(1 + len, payload.size)
        val cipher = Cipher.getInstance(transformation)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(tagBits, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }

    fun writeEncryptedFile(file: File, plainText: String) {
        file.parentFile?.mkdirs()
        val temp = File(file.parentFile, file.name + ".tmp")
        temp.writeBytes(encrypt(plainText))
        if (!temp.renameTo(file)) {
            file.writeBytes(temp.readBytes())
            temp.delete()
        }
    }

    fun readEncryptedFile(file: File): String? {
        if (!file.exists()) return null
        return try {
            decrypt(file.readBytes())
        } catch (_: Exception) {
            null
        }
    }

    fun encryptBase64(plainText: String): String =
        Base64.encodeToString(encrypt(plainText), Base64.NO_WRAP)

    fun decryptBase64(encoded: String): String =
        decrypt(Base64.decode(encoded, Base64.NO_WRAP))
}
