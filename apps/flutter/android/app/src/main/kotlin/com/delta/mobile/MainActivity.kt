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
            // Shown without a sound. The API names it in push-service.ts.
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel("reminders", "Reminders", NotificationManager.IMPORTANCE_LOW),
            )
        }
    }
}
