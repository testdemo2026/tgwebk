package org.tweb.android

import okhttp3.Authenticator
import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.Route
import org.json.JSONObject
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

data class DriveProxyConfig(
    val mode: String = "direct",
    val protocol: String = "http",
    val host: String = "",
    val port: Int = 0,
    val username: String = "",
    val password: String = ""
) {
    companion object {
        private val validModes = setOf("direct", "system", "custom")
        private val validProtocols = setOf("http", "https", "socks5")

        fun fromJson(obj: JSONObject?): DriveProxyConfig {
            if (obj == null) return DriveProxyConfig()
            val rawMode = obj.optString("proxyMode").ifEmpty { obj.optString("mode") }
            val mode = if (rawMode in validModes) rawMode else "direct"
            val rawProto = obj.optString("proxyProtocol").ifEmpty { obj.optString("protocol") }
            val protocol = if (rawProto in validProtocols) rawProto else "http"
            val host = GuangyaCrypto.sanitizeHost(obj.optString("proxyHost").ifEmpty { obj.optString("host") })
            val portRaw = if (obj.has("proxyPort")) obj.optInt("proxyPort", 0) else obj.optInt("port", 0)
            val port = if (portRaw in 1..65535) portRaw else 0
            val username = obj.optString("proxyUsername").ifEmpty { obj.optString("username") }.trim()
            val password = if (obj.has("proxyPassword")) obj.optString("proxyPassword") else obj.optString("password")
            return DriveProxyConfig(mode, protocol, host, port, username, password)
        }
    }

    fun toJson(): JSONObject = JSONObject().apply {
        put("mode", mode)
        put("protocol", protocol)
        put("host", host)
        put("port", port)
        put("username", username)
        put("password", password)
    }
}

/**
 * Per-account isolated OkHttp client matching desktop/portable/driveNetwork.cjs.
 * Proxy settings apply strictly to Guangya requests and never leak into Telegram MTProto traffic.
 */
class ProxyHttpClient(private val crypto: AndroidKeystoreCrypto, private val loginDir: java.io.File) {
    private val clients = ConcurrentHashMap<String, OkHttpClient>()
    private val configs = ConcurrentHashMap<String, DriveProxyConfig>()

    private val baseClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    fun getConfig(accountKey: String): DriveProxyConfig {
        configs[accountKey]?.let { return it }
        val file = java.io.File(loginDir, "Guangya/$accountKey.proxy")
        val raw = crypto.readEncryptedFile(file)
        val cfg = try {
            if (raw != null) DriveProxyConfig.fromJson(JSONObject(raw)) else DriveProxyConfig()
        } catch (_: Exception) {
            DriveProxyConfig()
        }
        configs[accountKey] = cfg
        return cfg
    }

    fun updateConfig(accountKey: String, input: JSONObject) {
        val prev = getConfig(accountKey)
        var next = DriveProxyConfig.fromJson(input)
        if (next.password == "••••••••") {
            val same = prev.host == next.host &&
                prev.port == next.port &&
                prev.protocol == next.protocol &&
                prev.username == next.username
            if (!same) throw IllegalArgumentException("请重新输入代理密码")
            next = next.copy(password = prev.password)
        }
        val file = java.io.File(loginDir, "Guangya/$accountKey.proxy")
        crypto.writeEncryptedFile(file, next.toJson().toString())
        configs[accountKey] = next
        clients.remove(accountKey)
    }

    fun clientFor(accountKey: String): OkHttpClient {
        clients[accountKey]?.let { return it }
        val cfg = getConfig(accountKey)
        val built = buildClient(cfg)
        clients[accountKey] = built
        return built
    }

    private fun buildClient(cfg: DriveProxyConfig): OkHttpClient {
        val builder = baseClient.newBuilder()
        when (cfg.mode) {
            "direct" -> builder.proxy(Proxy.NO_PROXY)
            "system" -> builder.proxySelector(ProxySelector.getDefault())
            "custom" -> {
                if (cfg.host.isNotEmpty() && cfg.port in 1..65535) {
                    val proxyType = if (cfg.protocol == "socks5") Proxy.Type.SOCKS else Proxy.Type.HTTP
                    val addr = InetSocketAddress.createUnresolved(cfg.host, cfg.port)
                    builder.proxy(Proxy(proxyType, addr))
                    if (cfg.username.isNotEmpty() && cfg.protocol != "socks5") {
                        val credential = Credentials.basic(cfg.username, cfg.password)
                        builder.proxyAuthenticator(object : Authenticator {
                            override fun authenticate(route: Route?, response: Response): Request? {
                                if (response.request.header("Proxy-Authorization") != null) return null
                                return response.request.newBuilder()
                                    .header("Proxy-Authorization", credential)
                                    .build()
                            }
                        })
                    }
                } else {
                    builder.proxy(Proxy.NO_PROXY)
                }
            }
        }
        return builder.build()
    }
}
