package com.delta.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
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
