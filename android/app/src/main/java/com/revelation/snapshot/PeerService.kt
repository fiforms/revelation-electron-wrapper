// PeerService: runs while master mode is on (phase 3 of android/PLAN.md). Two jobs:
//  1. Announces this phone on the LAN with NsdManager as a "_revelation._tcp" service, with the TXT
//     fields desktop followers read (same set as lib/mdnsManager.js: instanceId, mode, version,
//     hostname, pairingPort, httpsEnabled, pubKeyFingerprint), so it shows up in their peer list.
//  2. Is a foreground service, so Android keeps the app's process (and the Node server in it) running
//     while the presenter switches to another app: followers stay connected and in step.
// Started and updated by Peering.apply() with the state Node reported (android/node/peer.js); its
// notification shows the pairing PIN (hidden on the lock screen). Stopped when master mode is off.
// Service type specialUse (manifest): a LAN presentation server fits no other type, and the app is
// side-loaded, so no store review applies.
package com.revelation.snapshot

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log

class PeerService : Service() {
    companion object {
        private const val TAG = "RevelationPeer"
        private const val CHANNEL = "peering"
        private const val NOTIFICATION_ID = 8000
        const val SERVICE_TYPE = "_revelation._tcp"
        const val EXTRA_NAME = "name"
        const val EXTRA_PIN = "pin"
        const val EXTRA_INSTANCE_ID = "instanceId"
        const val EXTRA_HOSTNAME = "hostname"
        const val EXTRA_FINGERPRINT = "fingerprint"
    }

    private var nsd: NsdManager? = null
    private var registration: NsdManager.RegistrationListener? = null
    private var announced: Map<String, String>? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val name = intent?.getStringExtra(EXTRA_NAME)
        val instanceId = intent?.getStringExtra(EXTRA_INSTANCE_ID)
        if (name.isNullOrBlank() || instanceId.isNullOrBlank()) {
            // Restarted by the system without the state: Peering starts it again once Node answers.
            stopSelf()
            return START_NOT_STICKY
        }
        val notification = buildNotification(name, intent.getStringExtra(EXTRA_PIN).orEmpty())
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        announce(name, mapOf(
            "instanceId" to instanceId,
            "mode" to "network",
            "version" to BuildConfig.VERSION_NAME,
            "hostname" to intent.getStringExtra(EXTRA_HOSTNAME).orEmpty(),
            "pairingPort" to NodeRuntime.PORT.toString(),
            "httpsEnabled" to "false",
            "pubKeyFingerprint" to intent.getStringExtra(EXTRA_FINGERPRINT).orEmpty()
        ))
        return START_NOT_STICKY
    }

    private fun announce(name: String, txt: Map<String, String>) {
        val wanted = txt + ("\u0000name" to name)
        if (wanted == announced) return
        unannounce()
        val info = NsdServiceInfo().apply {
            serviceName = name
            serviceType = SERVICE_TYPE
            port = NodeRuntime.PORT
            for ((k, v) in txt) setAttribute(k, v)
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(info: NsdServiceInfo) {
                Log.i(TAG, "Announced as ${info.serviceName}")
            }
            override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {
                Log.w(TAG, "mDNS registration failed: $errorCode")
            }
            override fun onServiceUnregistered(info: NsdServiceInfo) {}
            override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) {}
        }
        val manager = getSystemService(Context.NSD_SERVICE) as NsdManager
        manager.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
        nsd = manager
        registration = listener
        announced = wanted
    }

    private fun unannounce() {
        registration?.let { runCatching { nsd?.unregisterService(it) } }
        registration = null
        announced = null
    }

    private fun buildNotification(name: String, pin: String): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.peer_channel), NotificationManager.IMPORTANCE_LOW)
        )
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE
        )
        val title = getString(R.string.peer_notification_title, name)
        // The lock screen shows this version, without the PIN.
        val public = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_peer)
            .setContentTitle(title)
            .build()
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_peer)
            .setContentTitle(title)
            .setContentText(getString(R.string.peer_notification_text, pin))
            .setContentIntent(open)
            .setOngoing(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .build()
    }

    override fun onDestroy() {
        unannounce()
        super.onDestroy()
    }
}
