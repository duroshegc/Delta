package com.delta.mobile

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.pm.PackageManager
import android.os.Build
import android.util.Rational
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel

/** Shrinks the app to a small window over other apps during a call. See call_pip.dart. */
class CallPip(private val activity: Activity, messenger: BinaryMessenger) {
    private val channel = MethodChannel(messenger, "delta/call_pip")
    private var allowed = false

    private val works =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    init {
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "allow" -> {
                    allowed = works && call.argument<Boolean>("on") == true
                    // From Android 12 the system opens it by itself, with a smoother animation.
                    if (works && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        activity.setPictureInPictureParams(params())
                    }
                    result.success(works)
                }
                "open" -> result.success(open())
                else -> result.notImplemented()
            }
        }
    }

    /** They pressed Home or switched apps. */
    fun leaving() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) open()
    }

    fun changed(on: Boolean, closed: Boolean) {
        channel.invokeMethod("changed", mapOf("on" to on, "camera" to true))
        if (closed) channel.invokeMethod("closed", null)
    }

    private fun open(): Boolean {
        if (!allowed || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        // Throws on phones where the owner or maker switched it off.
        return runCatching { activity.enterPictureInPictureMode(params()) }.getOrDefault(false)
    }

    private fun params(): PictureInPictureParams {
        val builder = PictureInPictureParams.Builder().setAspectRatio(Rational(9, 16))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(allowed).setSeamlessResizeEnabled(true)
        }
        return builder.build()
    }
}
