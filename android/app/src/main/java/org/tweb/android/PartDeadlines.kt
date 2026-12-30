package org.tweb.android

import android.os.SystemClock
import android.util.Log
import java.io.Closeable
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Same soft deadlines as desktop/drive/partDeadlines.cjs. Track actual PUTs only. */
internal class PartDeadlines {
    private companion object {
        val timer = ScheduledThreadPoolExecutor(1) { task ->
            Thread(task, "CloudPartDeadlines").apply { isDaemon = true }
        }.apply { removeOnCancelPolicy = true }
    }

    private class Request(val start: Long, val budget: Long) {
        var crowded = false
        var task: ScheduledFuture<*>? = null
    }

    private class Group {
        val requests = mutableSetOf<Request>()
        var nextProbe = 0L
    }

    private val groups = mutableMapOf<String, Group>()

    fun watch(scope: String, budget: Long, abort: () -> Unit): Closeable {
        val request = Request(SystemClock.elapsedRealtime(), budget)
        val group = synchronized(groups) {
            groups.getOrPut(scope) { Group() }.also { it.requests.add(request) }
        }
        fun check() {
            synchronized(groups) {
                if (request !in group.requests) return
                val time = SystemClock.elapsedRealtime()
                val age = time - request.start
                var shared = false
                for (other in group.requests) {
                    if (other === request || time - other.start < other.budget / 2) continue
                    shared = true
                    request.crowded = true
                    other.crowded = true
                }
                val delay = when {
                    !request.crowded -> 0L
                    age < budget * 2 -> budget * 2 - age
                    shared && age < budget * 3 -> minOf(5000L, budget * 3 - age)
                    else -> group.nextProbe - time
                }
                if (delay > 0L && age < 120_000L) {
                    if (BuildConfig.DEBUG) Log.d("CloudPartDeadlines", "defer")
                    request.task = timer.schedule({ check() }, minOf(delay, 120_000L - age), TimeUnit.MILLISECONDS)
                    return
                }
                if (request.crowded) group.nextProbe = time + 3000L
            }
            if (BuildConfig.DEBUG) Log.d("CloudPartDeadlines", "timeout")
            abort()
        }
        synchronized(groups) {
            request.task = timer.schedule({ check() }, budget, TimeUnit.MILLISECONDS)
        }
        return Closeable {
            synchronized(groups) {
                request.task?.cancel(false)
                group.requests.remove(request)
                if (group.requests.isEmpty()) groups.remove(scope)
            }
        }
    }
}
