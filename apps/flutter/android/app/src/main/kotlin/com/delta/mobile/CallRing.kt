package com.delta.mobile

import android.annotation.SuppressLint
import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import com.google.firebase.messaging.RemoteMessage
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.firebase.messaging.FlutterFirebaseMessagingService
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Rings like a phone call while Delta is closed or behind other apps. While Delta is
 * open it rings by itself. See lib/features/live_match/call_ring.dart.
 */
@SuppressLint("StaticFieldLeak") // Only ever holds a screen that is showing.
object CallRing {
    const val CHANNEL = "ringing"
    const val ANSWER = "com.delta.mobile.ANSWER"
    const val DECLINE = "com.delta.mobile.DECLINE"
    private const val NOTIFICATION = 7001

    /** Delta itself is on the screen. */
    var deltaIsOpen = false
    var screen: RingActivity? = null
    private var channel: MethodChannel? = null
    private var ringing: String? = null

    /** Answered here, and not yet handed to Delta */
    private var answered: String? = null

    /** Answered, turned down or over. Its push may still be on the way. */
    private val finished = mutableSetOf<String>()

    fun attach(messenger: BinaryMessenger) {
        val channel = MethodChannel(messenger, "delta/call_ring")
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "start" -> {
                    this.channel = channel
                    handOver()
                    result.success(null)
                }
                "token" -> result.success(null)
                "end" -> {
                    (call.arguments as? String)?.let { finished += it }
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    fun detach() {
        channel = null
    }

    fun received(context: Context, data: Map<String, String>) {
        val sessionId = data["sessionId"] ?: return
        if (data["type"] == "call_ended") {
            finished += sessionId
            if (ringing == sessionId) stop(context)
            return
        }
        val left = (data["until"]?.toLongOrNull() ?: 0) - System.currentTimeMillis()
        if (left <= 0 || deltaIsOpen || sessionId in finished) return
        show(context, sessionId, data["callerName"] ?: "Your match", data["declineUrl"].orEmpty(), left)
    }

    private fun show(context: Context, sessionId: String, name: String, declineUrl: String, left: Long) {
        fun Intent.about() = putExtra("sessionId", sessionId).putExtra("name", name)
            .putExtra("declineUrl", declineUrl).putExtra("left", left)

        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val answer = PendingIntent.getActivity(context, 1, answerIntent(context, sessionId), flags)
        val decline = PendingIntent.getBroadcast(
            context, 2, Intent(context, CallDeclined::class.java).setAction(DECLINE).about(), flags,
        )
        val open = PendingIntent.getActivity(
            context, 3,
            Intent(context, RingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).about(), flags,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(name)
            .setContentText("Video call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            // The name stays hidden on a locked phone if its owner wants that.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOngoing(true)
            .setTimeoutAfter(left)
            .setContentIntent(open)
            // On a locked phone this opens by itself. Where that is not allowed, it only pops up.
            .setFullScreenIntent(open, true)
            .setStyle(
                NotificationCompat.CallStyle.forIncomingCall(
                    Person.Builder().setName(name).setImportant(true).build(), decline, answer,
                ).setIsVideo(true),
            )
            .build()
        // Rings until it is answered, not just once.
        notification.flags = notification.flags or Notification.FLAG_INSISTENT
        ringing = sessionId
        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION, notification)
        } catch (_: SecurityException) {
            // Notifications are switched off for Delta.
        }
    }

    fun answerIntent(context: Context, sessionId: String): Intent =
        Intent(context, MainActivity::class.java).setAction(ANSWER).putExtra("sessionId", sessionId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    /** Delta was opened with this. */
    fun opened(context: Context, intent: Intent?) {
        if (intent?.action != ANSWER) return
        // Or it would answer again after the screen is made anew.
        intent.action = Intent.ACTION_MAIN
        val sessionId = intent.getStringExtra("sessionId") ?: return
        stop(context)
        finished += sessionId
        answered = sessionId
        handOver()
    }

    private fun handOver() {
        val sessionId = answered ?: return
        val to = channel ?: return
        answered = null
        to.invokeMethod("answered", sessionId)
    }

    fun declined(context: Context, intent: Intent, done: () -> Unit = {}) {
        intent.getStringExtra("sessionId")?.let { finished += it }
        stop(context)
        val url = intent.getStringExtra("declineUrl").orEmpty()
        if (url.isEmpty()) return done()
        thread {
            // If it fails, the call just rings out on the other side.
            runCatching {
                (URL(url).openConnection() as HttpURLConnection).run {
                    requestMethod = "POST"
                    connectTimeout = 8000
                    readTimeout = 8000
                    responseCode
                    disconnect()
                }
            }
            done()
        }
    }

    fun stop(context: Context) {
        ringing = null
        context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
        Handler(Looper.getMainLooper()).post { screen?.finish() }
    }
}

/** Takes the place of the plugin's own service, which does nothing with messages. */
class CallPushService : FlutterFirebaseMessagingService() {
    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        val data = remoteMessage.data
        if (data["type"] != "call" && data["type"] != "call_ended") return super.onMessageReceived(remoteMessage)
        Handler(Looper.getMainLooper()).post { CallRing.received(applicationContext, data) }
    }
}

class CallDeclined : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        CallRing.declined(context, intent) { pending.finish() }
    }
}

/**
 * Over the lock screen. Kept apart from Delta itself, so that nobody can read chats
 * on a locked phone: answering asks to unlock it first.
 */
class RingActivity : Activity() {
    private val hide = Runnable { finish() }
    private val handler = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        CallRing.screen = this
        setContentView(content())
        handler.postDelayed(hide, intent.getLongExtra("left", 0))
    }

    override fun onDestroy() {
        handler.removeCallbacks(hide)
        if (CallRing.screen === this) CallRing.screen = null
        super.onDestroy()
    }

    private fun answer() {
        val go = {
            startActivity(CallRing.answerIntent(this, intent.getStringExtra("sessionId").orEmpty()))
            finish()
        }
        val lock = getSystemService(KeyguardManager::class.java)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !lock.isKeyguardLocked) return go()
        lock.requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = go()
            },
        )
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private fun text(value: String, size: Float, color: Int) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(color)
        gravity = Gravity.CENTER
    }

    private fun button(label: String, icon: Int, color: Int, onClick: () -> Unit): View =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            addView(
                ImageButton(context).apply {
                    setImageResource(icon)
                    setColorFilter(Color.WHITE)
                    contentDescription = label
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(color)
                    }
                    setOnClickListener { onClick() }
                },
                LinearLayout.LayoutParams(dp(76), dp(76)),
            )
            addView(
                text(label, 16f, Color.WHITE).apply {
                    setPadding(0, dp(12), 0, 0)
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                },
            )
        }

    private fun content() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setBackgroundColor(getColor(R.color.ring_background))
        setPadding(dp(24), dp(48), dp(24), dp(64))
        val space = { weight: Float -> LinearLayout.LayoutParams(1, 0, weight) }
        addView(View(context), space(1f))
        addView(text(intent.getStringExtra("name").orEmpty(), 34f, Color.WHITE))
        addView(text("is calling you on Delta", 17f, 0xCCFFFFFF.toInt()).apply { setPadding(0, dp(8), 0, 0) })
        addView(View(context), space(2f))
        addView(
            LinearLayout(context).apply {
                val half = { LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
                addView(
                    button("Decline", R.drawable.ic_call_end, getColor(R.color.ring_decline)) {
                        CallRing.declined(applicationContext, intent)
                    },
                    half(),
                )
                addView(button("Answer", R.drawable.ic_videocam, getColor(R.color.ring_answer)) { answer() }, half())
            },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT),
        )
    }
}
