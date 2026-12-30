package org.tweb.android

import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Exposes the exact same 4 globals as desktop/downloads-preload.cjs:
 * - window.guangya(key, args, bytes)
 * - window.desktopDownloads.{storage,saved,show,paths,selected,folder,target,exists,saveStream}
 * - window.desktopMediaViewer.{enabled,focusMain}
 * - window.desktopCloudDrive.{enabled,titleBarOverlay,focus,setTitleBarTheme}
 */
class WebBridge(
    private val webView: WebView,
    private val guangyaEngine: GuangyaEngine,
    private val ytDlpEngine: YtDlpEngine,
    private val mediaServer: LocalMediaServer,
    private val db: DriveStorageDb,
    private val onPickFolder: (callbackId: String, account: String, currentDir: String, mode: String) -> Unit,
    private val onPickCacheFolder: (callbackId: String, currentDir: String) -> Unit,
    private val onOpenFile: (name: String, size: Long, dir: String, open: Boolean) -> Boolean,
    private val onOpenPath: (pathOrUri: String, displayName: String) -> Boolean,
    private val onFileExists: (name: String, size: Long, dir: String?) -> Boolean,
    private val onSetTitleBarTheme: (dark: Boolean) -> Unit,
    private val onSwitchToMain: () -> Unit,
    private val onSetKeepScreenOn: (keep: Boolean) -> Unit,
    private val onSetFullscreenOrientation: (mode: String) -> Unit,
    private val onLoginYtDlpSite: (callbackId: String, siteId: String) -> Unit
) {
    private val executor = Executors.newCachedThreadPool()

    companion object {
        const val JS_NAME = "__TwebAndroidNative"

        /**
         * Injected before any app module executes so frontend detects native desktop-parity APIs.
         */
        fun bootstrapScript(deviceForm: String, mediaPort: Int, authToken: String): String = """
            (function() {
              if (window.__twebBridgeReady) return;
              window.__twebBridgeReady = true;
              window.__twebPlatform = 'android';
              window.__twebDeviceForm = '$deviceForm';

              var mediaOrigin = 'http://127.0.0.1:$mediaPort';
              var authToken = '$authToken';
              var pending = {};
              var pendingSaves = {};
              var seq = 0;

              window.__twebResolve = function(id, ok, jsonPayload) {
                var p = pending[id];
                if (!p) return;
                delete pending[id];
                try {
                  var val = jsonPayload ? JSON.parse(jsonPayload) : undefined;
                  if (ok) {
                    if (val && typeof val === 'object' && typeof val._bytesUrl === 'string') {
                      var bUrl = val._bytesUrl;
                      delete val._bytesUrl;
                      fetch(bUrl, {headers: {'X-Tweb-Token': authToken}})
                        .then(function(r) {
                          if (!r.ok) throw new Error('Binary fetch failed: ' + r.status);
                          return r.arrayBuffer();
                        })
                        .then(function(buf) {
                          val.bytes = new Uint8Array(buf);
                          p.resolve(val);
                        })
                        .catch(function(err) { p.reject(err); });
                      return;
                    }
                    p.resolve(val);
                  } else {
                    p.reject(new Error((val && val.error) || jsonPayload || 'Failed'));
                  }
                } catch (e) {
                  if (ok) p.resolve(jsonPayload);
                  else p.reject(e);
                }
              };

              function bytesToBase64(bytes) {
                if (!bytes || !bytes.length) return '';
                var chunk = 0x8000;
                var parts = [];
                for (var i = 0; i < bytes.length; i += chunk) {
                  parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
                }
                return btoa(parts.join(''));
              }

              function call(method, payload) {
                return new Promise(function(resolve, reject) {
                  var id = 'c' + (++seq);
                  pending[id] = {resolve: resolve, reject: reject};
                  try {
                    window.$JS_NAME.invoke(id, method, JSON.stringify(payload || {}));
                  } catch (e) {
                    delete pending[id];
                    reject(e);
                  }
                });
              }

              async function postSaveChunk(saveId, bytes) {
                var r = await fetch(mediaOrigin + '/_tweb/save/chunk', {
                  method: 'POST',
                  headers: {'X-Tweb-Token': authToken, 'X-Save-Id': saveId, 'Content-Type': 'application/octet-stream'},
                  body: bytes
                });
                if (!r.ok) throw new Error('Save chunk failed: ' + r.status);
              }

              function saveStream(url, fileName, dir, key) {
                var saveKey = key || url;
                var work = (async function() {
                  var saveId = '';
                  try {
                    var resp = await fetch(url);
                    if (!resp.ok) throw new Error('Download fetch failed: ' + resp.status);
                    var beginRes = await fetch(mediaOrigin + '/_tweb/save/begin', {
                      method: 'POST',
                      headers: {'X-Tweb-Token': authToken, 'Content-Type': 'application/json'},
                      body: JSON.stringify({name: fileName || 'download', dir: dir || '', key: saveKey})
                    });
                    if (!beginRes.ok) throw new Error('Save begin failed');
                    var beginData = await beginRes.json();
                    saveId = beginData.id;

                    if (resp.body && typeof resp.body.getReader === 'function') {
                      var reader = resp.body.getReader();
                      var acc = [];
                      var accLen = 0;
                      var FLUSH = 1024 * 1024;
                      while (true) {
                        var step = await reader.read();
                        if (step.done) break;
                        if (step.value && step.value.byteLength) {
                          acc.push(step.value);
                          accLen += step.value.byteLength;
                          if (accLen >= FLUSH) {
                            var merged = new Uint8Array(accLen);
                            var off = 0;
                            for (var i = 0; i < acc.length; i++) { merged.set(acc[i], off); off += acc[i].byteLength; }
                            acc = [];
                            accLen = 0;
                            await postSaveChunk(saveId, merged);
                          }
                        }
                      }
                      if (accLen > 0) {
                        var tail = new Uint8Array(accLen);
                        var toff = 0;
                        for (var j = 0; j < acc.length; j++) { tail.set(acc[j], toff); toff += acc[j].byteLength; }
                        await postSaveChunk(saveId, tail);
                      }
                    } else {
                      var blob = await resp.blob();
                      var CHUNK = 2 * 1024 * 1024;
                      for (var pos = 0; pos < blob.size; pos += CHUNK) {
                        var sliceBuf = await blob.slice(pos, Math.min(blob.size, pos + CHUNK)).arrayBuffer();
                        await postSaveChunk(saveId, new Uint8Array(sliceBuf));
                      }
                    }

                    var commitRes = await fetch(mediaOrigin + '/_tweb/save/commit', {
                      method: 'POST',
                      headers: {'X-Tweb-Token': authToken, 'X-Save-Id': saveId}
                    });
                    if (!commitRes.ok) throw new Error('Save commit failed');
                    return await commitRes.json();
                  } catch (err) {
                    if (saveId) {
                      fetch(mediaOrigin + '/_tweb/save/abort', {
                        method: 'POST',
                        headers: {'X-Tweb-Token': authToken, 'X-Save-Id': saveId}
                      }).catch(function() {});
                    }
                    throw err;
                  }
                })();
                if (saveKey) {
                  pendingSaves[saveKey] = work;
                  work.catch(function() {}).finally(function() {
                    setTimeout(function() {
                      if (pendingSaves[saveKey] === work) delete pendingSaves[saveKey];
                    }, 30000);
                  });
                }
                return work;
              }

              window.guangya = async function(key, args, bytes) {
                if (bytes && bytes.byteLength) {
                  try {
                    var up = await fetch(mediaOrigin + '/_tweb/buf', {
                      method: 'POST',
                      headers: {'X-Tweb-Token': authToken, 'Content-Type': 'application/octet-stream'},
                      // WebView 101 retains the typed-array POST bodies across long transfers.
                      // A Blob snapshots just this view and lets Chromium release each request.
                      body: new Blob([bytes], {type: 'application/octet-stream'})
                    });
                    if (up.ok) {
                      var meta = await up.json();
                      if (meta && meta.id) {
                        // Once submitted, propagate native failures without replaying the command as base64.
                        return call('guangya', {key: key, args: args || {}, _bytesId: meta.id});
                      }
                    }
                  } catch (_e) {}
                  return await call('guangya', {
                    key: key,
                    args: args || {},
                    bytes: bytesToBase64(bytes)
                  });
                }
                return call('guangya', {
                  key: key,
                  args: args || {},
                  bytes: ''
                });
              };

              window.desktopMediaViewer = {
                enabled: false,
                focusMain: function() { return call('focusMain', {}); },
                setKeepScreenOn: function(keep) { return call('setKeepScreenOn', {keep: !!keep}); },
                setFullscreenOrientation: function(mode) { return call('setFullscreenOrientation', {mode: mode || 'auto'}); }
              };

              window.desktopCloudDrive = {
                enabled: false,
                titleBarOverlay: false,
                focus: function() { return call('focusMain', {}); },
                setTitleBarTheme: function(_frameName, dark) { return call('setTitleBarTheme', {dark: !!dark}); }
              };

              // Never let popup-based desktop windows return the main window itself in WebView
              var origOpen = window.open;
              window.open = function(url, target, features) {
                var t = String(target || '');
                if (url === 'about:blank' || t.indexOf('tweb-cloud-drive-') === 0 || t === 'tweb-media-viewer') {
                  return null;
                }
                return origOpen ? origOpen.call(window, url, target, features) : null;
              };

              // Polyfill AbortSignal.timeout for older Android WebViews (e.g. Chrome 101)
              if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function') {
                AbortSignal.timeout = function(ms) {
                  var c = new AbortController();
                  setTimeout(function() { c.abort(); }, ms);
                  return c.signal;
                };
              }

              window.desktopDownloads = {
                storage: function(action, category) { return call('storage', {action: action, category: category || ''}); },
                saved: async function(key) {
                  if (key && !pendingSaves[key]) {
                    await new Promise(function(r) { setTimeout(r, 60); });
                  }
                  if (key && pendingSaves[key]) {
                    try { return await pendingSaves[key]; } catch (_e) { return null; }
                  }
                  return call('saved', {key: key});
                },
                saveStream: saveStream,
                show: function(name, size, directory, open) { return call('show', {name: name, size: size || 0, directory: directory || '', open: !!open}); },
                paths: function() { return call('paths', {}); },
                selected: function(name) { return call('selected', {name: name || ''}); },
                folder: function(account, dir, mode) { return call('folder', {account: account || '', dir: dir || '', mode: mode || 'once'}); },
                cacheFolder: function(dir, mode) { return call('cacheFolder', {dir: dir || '', mode: mode || 'get'}); },
                target: function(key, dir) { return call('target', {key: key, dir: dir || ''}); },
                exists: function(name, size, dir) { return call('exists', {name: name || '', size: size || 0, dir: dir || ''}); }
              };

              window.desktopYtDlp = {
                status: function() { return call('ytdlp', {op: 'status'}); },
                inspect: function(options) { return call('ytdlp', {op: 'inspect', options: options || {}}); },
                download: function(options) { return call('ytdlp', {op: 'download', options: options || {}}); },
                transfer: function(id, command) { return call('ytdlp', {op: 'transfer', id: id, command: command}); },
                list: function() { return call('ytdlp', {op: 'list'}); },
                cancel: function(id) { return call('ytdlp', {op: 'cancel', id: id || ''}); },
                retry: function(id) { return call('ytdlp', {op: 'retry', id: id || ''}); },
                remove: function(id) { return call('ytdlp', {op: 'remove', id: id || ''}); },
                clear: function(scope, account) { return call('ytdlp', {op: 'clear', scope: scope || 'completed', account: account}); },
                pickDir: function(currentDir) { return call('ytdlp', {op: 'pickDir', currentDir: currentDir || ''}); },
                openFile: function(id, showInFolder) { return call('ytdlp', {op: 'openFile', id: id || '', showInFolder: !!showInFolder}); },
                getConfig: function() { return call('ytdlp', {op: 'getConfig'}); },
                setConfig: function(patch) { return call('ytdlp', {op: 'setConfig', patch: patch || {}}); },
                listSites: function() { return call('ytdlp', {op: 'listSites'}); },
                loginSite: function(siteId) { return call('ytdlp', {op: 'loginSite', siteId: siteId || ''}); },
                importSiteCookies: function(siteId, cookiesText) { return call('ytdlp', {op: 'importSiteCookies', siteId: siteId || '', cookiesText: cookiesText || ''}); },
                logoutSite: function(siteId) { return call('ytdlp', {op: 'logoutSite', siteId: siteId || ''}); },
                setSiteEnabled: function(siteId, enabled) { return call('ytdlp', {op: 'setSiteEnabled', siteId: siteId || '', enabled: !!enabled}); },
                addCustomSite: function(payload) { return call('ytdlp', Object.assign({op: 'addCustomSite'}, payload || {})); },
                removeCustomSite: function(siteId) { return call('ytdlp', {op: 'removeCustomSite', siteId: siteId || ''}); },
                clearCache: function() { return call('ytdlp', {op: 'clearCache'}); }
              };

              // Native root container handles Edge-to-Edge WindowInsets padding so WebView's
              // 100vw/100vh/position:fixed coordinate space stays exact in both portrait & landscape.
              function mountStyle() {
                if (document.documentElement) {
                  document.documentElement.setAttribute('data-platform', 'android');
                  document.documentElement.setAttribute('data-device-form', window.__twebDeviceForm || 'phone');
                }
                if (document.getElementById('tweb-android-safe-area')) return;
                var parent = document.head || document.documentElement;
                if (!parent) return;
                var style = document.createElement('style');
                style.id = 'tweb-android-safe-area';
                style.textContent = [
                  'html, body { width: 100%; height: 100%; margin: 0; padding: 0; overscroll-behavior: none; touch-action: manipulation; }',
                  '@media (hover: none), (pointer: coarse) { * { -webkit-tap-highlight-color: transparent; } }'
                ].join('\n');
                parent.appendChild(style);
              }
              if (document.head || document.documentElement) mountStyle();
              else document.addEventListener('DOMContentLoaded', mountStyle, {once: true});
            })();
        """.trimIndent()
    }

    @JavascriptInterface
    @Synchronized
    fun invoke(callbackId: String, method: String, rawPayload: String) {
        if (executor.isShutdown) return
        executor.execute {
            try {
                val payload = if (rawPayload.isNotEmpty()) JSONObject(rawPayload) else JSONObject()
                when (method) {
                    "guangya" -> {
                        val key = payload.optString("key")
                        val args = payload.optJSONObject("args") ?: JSONObject()
                        val bytesId = payload.optString("_bytesId")
                        val bytes = if (bytesId.isNotEmpty()) {
                            mediaServer.consumeBinaryBuffer(bytesId)
                        } else {
                            val b64 = payload.optString("bytes")
                            if (b64.isNotEmpty()) Base64.decode(b64, Base64.DEFAULT) else null
                        }
                        val result = guangyaEngine.invoke(key, args, bytes)
                        resolve(callbackId, true, result.toString())
                    }
                    "storage" -> {
                        val action = payload.optString("action")
                        val category = payload.optString("category").ifEmpty { null }
                        val rows = db.storageAction(action, category)
                        resolve(callbackId, true, rows.toString())
                    }
                    "saved" -> {
                        val saved = db.getSavedDownload(payload.optString("key"))
                        resolve(callbackId, true, saved?.toString() ?: "null")
                    }
                    "paths" -> {
                        resolve(callbackId, true, db.getDownloadPaths().toString())
                    }
                    "target" -> {
                        db.setDownloadTarget(payload.optString("key"), payload.optString("dir"))
                        resolve(callbackId, true, "null")
                    }
                    "selected" -> {
                        resolve(callbackId, true, JSONObject.quote(db.downloadsDir.absolutePath))
                    }
                    "folder" -> {
                        val account = payload.optString("account")
                        val dir = payload.optString("dir")
                        val mode = payload.optString("mode")
                        if (mode == "default") {
                            val resolved = dir.ifEmpty { db.downloadsDir.absolutePath }
                            resolve(callbackId, true, JSONObject.quote(resolved))
                        } else if (mode == "once" && dir.isNotEmpty()) {
                            resolve(callbackId, true, JSONObject.quote(dir))
                        } else if (mode == "once") {
                            resolve(callbackId, true, JSONObject.quote(db.downloadsDir.absolutePath))
                        } else {
                            onPickFolder(callbackId, account, dir, mode)
                        }
                    }
                    "cacheFolder" -> {
                        val dir = payload.optString("dir")
                        val mode = payload.optString("mode")
                        when (mode) {
                            "get" -> resolve(callbackId, true, JSONObject.quote(db.getCacheDirSetting()))
                            "reset" -> {
                                db.setCacheDirSetting("")
                                resolve(callbackId, true, JSONObject.quote(""))
                            }
                            "set" -> {
                                db.setCacheDirSetting(dir)
                                resolve(callbackId, true, JSONObject.quote(db.getCacheDirSetting()))
                            }
                            else -> onPickCacheFolder(callbackId, dir)
                        }
                    }
                    "show" -> {
                        val ok = onOpenFile(
                            payload.optString("name"),
                            payload.optLong("size", 0L),
                            payload.optString("directory"),
                            payload.optBoolean("open", false)
                        )
                        resolve(callbackId, true, ok.toString())
                    }
                    "exists" -> {
                        val exists = onFileExists(
                            payload.optString("name"),
                            payload.optLong("size", 0L),
                            payload.optString("dir").ifEmpty { null }
                        )
                        resolve(callbackId, true, exists.toString())
                    }
                    "setTitleBarTheme" -> {
                        onSetTitleBarTheme(payload.optBoolean("dark", false))
                        resolve(callbackId, true, "null")
                    }
                    "focusMain" -> {
                        onSwitchToMain()
                        resolve(callbackId, true, "null")
                    }
                    "setKeepScreenOn" -> {
                        onSetKeepScreenOn(payload.optBoolean("keep", false))
                        resolve(callbackId, true, "null")
                    }
                    "setFullscreenOrientation" -> {
                        onSetFullscreenOrientation(payload.optString("mode", "auto"))
                        resolve(callbackId, true, "null")
                    }
                    "ytdlp" -> {
                        when (payload.optString("op")) {
                            "status" -> resolve(callbackId, true, ytDlpEngine.getStatus().toString())
                            "inspect" -> resolve(callbackId, true, ytDlpEngine.inspect(payload.optJSONObject("options") ?: JSONObject()).toString())
                            "download" -> resolve(callbackId, true, ytDlpEngine.enqueue(payload.optJSONObject("options") ?: JSONObject()).toString())
                            "transfer" -> resolve(callbackId, true, ytDlpEngine.transfer(payload.optString("id"), payload.getJSONObject("command"), mediaServer).toString())
                            "list" -> resolve(callbackId, true, ytDlpEngine.listTasks().toString())
                            "cancel" -> {
                                val id = payload.optString("id")
                                mediaServer.clearOwner("ytdlp:$id")
                                resolve(callbackId, true, ytDlpEngine.cancel(id).toString())
                            }
                            "retry" -> resolve(callbackId, true, ytDlpEngine.retry(payload.optString("id")).toString())
                            "remove" -> resolve(callbackId, true, ytDlpEngine.remove(payload.optString("id")).toString())
                            "clear" -> resolve(callbackId, true, ytDlpEngine.clear(payload.optString("scope", "completed"), payload.optString("account")).toString())
                            "pickDir" -> onPickFolder(callbackId, "", payload.optString("currentDir"), "pick")
                            "openFile" -> {
                                val target = ytDlpEngine.getTaskOutput(payload.optString("id"))
                                val ok = if (target != null) onOpenPath(target.first, target.second) else false
                                resolve(callbackId, true, ok.toString())
                            }
                            "getConfig" -> resolve(callbackId, true, ytDlpEngine.getConfig().toString())
                            "setConfig" -> resolve(callbackId, true, ytDlpEngine.setConfig(payload.optJSONObject("patch")).toString())
                            "listSites" -> resolve(callbackId, true, ytDlpEngine.listSites().toString())
                            "loginSite" -> onLoginYtDlpSite(callbackId, payload.optString("siteId"))
                            "importSiteCookies" -> resolve(callbackId, true, ytDlpEngine.importSiteCookies(payload.optString("siteId"), payload.optString("cookiesText")).toString())
                            "logoutSite" -> resolve(callbackId, true, ytDlpEngine.logoutSite(payload.optString("siteId")).toString())
                            "setSiteEnabled" -> resolve(callbackId, true, ytDlpEngine.setSiteEnabled(payload.optString("siteId"), payload.optBoolean("enabled", true)).toString())
                            "addCustomSite" -> resolve(callbackId, true, ytDlpEngine.addCustomSite(payload).toString())
                            "removeCustomSite" -> resolve(callbackId, true, ytDlpEngine.removeCustomSite(payload.optString("siteId")).toString())
                            "clearCache" -> resolve(callbackId, true, ytDlpEngine.clearCache().toString())
                            else -> resolve(callbackId, false, JSONObject().put("error", "Unsupported").toString())
                        }
                    }
                    else -> resolve(callbackId, false, JSONObject().put("error", "Unsupported").toString())
                }
            } catch (e: Exception) {
                resolve(callbackId, false, JSONObject().put("error", e.message ?: "Failed").toString())
            }
        }
    }

    fun resolve(callbackId: String, ok: Boolean, jsonPayload: String) {
        if (executor.isShutdown) return
        val escapedId = JSONObject.quote(callbackId)
        val escapedPayload = JSONObject.quote(jsonPayload)
        webView.post {
            if (executor.isShutdown) return@post
            webView.evaluateJavascript("window.__twebResolve($escapedId, $ok, $escapedPayload);", null)
        }
    }

    @Synchronized
    fun shutdown() {
        executor.shutdownNow()
    }
}
