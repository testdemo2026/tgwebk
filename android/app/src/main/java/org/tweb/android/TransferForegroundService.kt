package org.tweb.android

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Play-compliant Foreground Service (foregroundServiceType="dataSync") keeping
 * high-speed downloads, uploads, and bidirectional transfers alive in background.
 */
class TransferForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "tgwebk_transfers"
        private const val NOTIFICATION_ID = 1001
        private const val EXTRA_ACTIVE = "active"
        private const val EXTRA_TEXT = "text"
        private val stateLock = Any()
        @Volatile private var lastActive = false
        @Volatile private var lastText: String? = null

        fun setActive(context: Context, active: Boolean, text: String? = null) {
            synchronized(stateLock) {
                if (active == lastActive && (!active || text == lastText)) {
                    return
                }
                lastActive = active
                lastText = if (active) text else null
            }
            val intent = Intent(context, TransferForegroundService::class.java).apply {
                putExtra(EXTRA_ACTIVE, active)
                if (text != null) putExtra(EXTRA_TEXT, text)
            }
            if (active) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } else {
                context.stopService(intent)
            }
        }
    }

    override fun onDestroy() {
        synchronized(stateLock) {
            lastActive = false
            lastText = null
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val active = intent?.getBooleanExtra(EXTRA_ACTIVE, true) ?: false
        if (!active) {
            stopForegroundCompat()
            stopSelf()
            return START_NOT_STICKY
        }
        val text = intent?.getStringExtra(EXTRA_TEXT) ?: getString(R.string.transfer_running_text)
        val notification = buildNotification(text)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        return START_STICKY
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pi = PendingIntent.getActivity(this, 0, openIntent, pendingFlags)
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(getString(R.string.transfer_running_title))
            .setContentText(text)
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }
}
