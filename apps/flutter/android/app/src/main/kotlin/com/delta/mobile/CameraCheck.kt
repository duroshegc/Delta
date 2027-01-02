package com.delta.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.imageclassifier.ImageClassifier
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/**
 * Tells how likely a picture of your own camera shows nudity, with a model that
 * is part of the app. See lib/features/live_match/camera_check.dart.
 */
class CameraCheck(private val context: Context, messenger: BinaryMessenger) {
    private val work = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var model: ImageClassifier? = null

    init {
        MethodChannel(messenger, "delta/camera_check").setMethodCallHandler { call, result ->
            when (call.method) {
                "look" -> run(result) { look(call.arguments as ByteArray) }
                "close" -> run(result) { model?.close(); model = null; null }
                else -> result.notImplemented()
            }
        }
    }

    private fun run(result: MethodChannel.Result, task: () -> Any?) {
        work.execute {
            // Also errors: some phones may not be able to load the library.
            val found = runCatching(task)
            main.post {
                found.fold({ result.success(it) }, { result.error("mediapipe", it.toString(), null) })
            }
        }
    }

    /** From 0 to 1, and the picture, small enough to send. */
    private fun look(file: ByteArray): Map<String, Any> {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(file, 0, file.size, bounds)
        val options = BitmapFactory.Options().apply {
            // At least as large as the model wants it, and no larger than needed.
            inSampleSize = (minOf(bounds.outWidth, bounds.outHeight) / SIDE).coerceAtLeast(1).takeHighestOneBit()
        }
        val picture = BitmapFactory.decodeByteArray(file, 0, file.size, options) ?: error("Not a picture")
        val open = model ?: ImageClassifier.createFromOptions(
            context,
            ImageClassifier.ImageClassifierOptions.builder()
                .setBaseOptions(BaseOptions.builder().setModelAssetPath("camera_check.tflite").build())
                .setRunningMode(RunningMode.IMAGE)
                .build(),
        ).also { model = it }
        val score = squares(picture).maxOf { square ->
            val image = BitmapImageBuilder(square).build()
            val classes = open.classify(image).classificationResult().classifications().first().categories()
            classes.first { it.categoryName() == "nudity" }.score()
        }
        val small = ByteArrayOutputStream()
        picture.compress(Bitmap.CompressFormat.JPEG, 85, small)
        return mapOf("score" to score.toDouble(), "picture" to small.toByteArray())
    }

    /** The model wants squares, so both ends of the picture are looked at. */
    private fun squares(picture: Bitmap): List<Bitmap> {
        val side = minOf(picture.width, picture.height)
        return listOf(0 to 0, picture.width - side to picture.height - side).distinct().map { (x, y) ->
            Bitmap.createScaledBitmap(Bitmap.createBitmap(picture, x, y, side, side), SIDE, SIDE, true)
        }
    }

    private companion object {
        const val SIDE = 384
    }
}
