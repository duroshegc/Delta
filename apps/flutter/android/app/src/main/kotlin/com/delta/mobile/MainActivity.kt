package com.delta.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.res.Configuration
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
        callPip = CallPip(this, flutterEngine.dartExecutor.binaryMessenger)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        callPip = null
        super.cleanUpFlutterEngine(flutterEngine)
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // What people see under the notification settings of the app. The API picks
            // one in push-service.ts. The importance cannot be changed after a release.
            getSystemService(NotificationManager::class.java).createNotificationChannels(
                listOf(
                    NotificationChannel("calls", "Calls", NotificationManager.IMPORTANCE_HIGH),
                    NotificationChannel("messages", "Messages and matches", NotificationManager.IMPORTANCE_HIGH),
                    NotificationChannel("updates", "Updates", NotificationManager.IMPORTANCE_DEFAULT),
                    // Without a sound
                    NotificationChannel("reminders", "Reminders", NotificationManager.IMPORTANCE_LOW),
                ),
            )
        }
    }
}
