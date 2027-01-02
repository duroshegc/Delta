package com.delta.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.content.res.Configuration
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import androidx.annotation.RequiresApi
import androidx.lifecycle.Lifecycle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterActivity() {
    private var callPip: CallPip? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MoveReader(applicationContext, flutterEngine.dartExecutor.binaryMessenger)
        CameraCheck(applicationContext, flutterEngine.dartExecutor.binaryMessenger)
        callPip = CallPip(this, flutterEngine.dartExecutor.binaryMessenger)
        CallRing.attach(flutterEngine.dartExecutor.binaryMessenger)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        callPip = null
        CallRing.detach()
        super.cleanUpFlutterEngine(flutterEngine)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        CallRing.opened(this, intent)
    }

    override fun onResume() {
        super.onResume()
        // From here on the app itself rings.
        CallRing.deltaIsOpen = true
        CallRing.stop(this)
    }

    override fun onPause() {
        CallRing.deltaIsOpen = false
        super.onPause()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        callPip?.leaving()
    }

    @RequiresApi(Build.VERSION_CODES.O)
    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        // Someone who comes back starts the app first. After closing the window it is stopped.
        val closed = !isInPictureInPictureMode && !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        callPip?.changed(isInPictureInPictureMode, closed)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) CallRing.opened(this, intent)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // What people see under the notification settings of the app. The API picks
            // one in push-service.ts. The importance cannot be changed after a release.
            getSystemService(NotificationManager::class.java).createNotificationChannels(
                listOf(
                    NotificationChannel("calls", "Calls", NotificationManager.IMPORTANCE_HIGH),
                    ringing(),
                    NotificationChannel("messages", "Messages and matches", NotificationManager.IMPORTANCE_HIGH),
                    NotificationChannel("updates", "Updates", NotificationManager.IMPORTANCE_DEFAULT),
                    // Without a sound
                    NotificationChannel("reminders", "Reminders", NotificationManager.IMPORTANCE_LOW),
                ),
            )
        }
    }

    /** For calls while Delta is closed: the phone's own ringtone, until someone answers. */
    @RequiresApi(Build.VERSION_CODES.O)
    private fun ringing() =
        NotificationChannel(CallRing.CHANNEL, "Ringing calls", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 1000, 1000)
        }
}
