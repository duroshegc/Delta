package com.delta.mobile

import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.components.containers.NormalizedLandmark
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facelandmarker.FaceLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.Executors
import kotlin.math.abs

/**
 * Finds where the face and hands are in one picture of the verification
 * camera, with models that are part of the app. The picture and the points
 * stay on the phone, and nothing is kept. It can't tell who someone is.
 *
 * See lib/features/profile/move_reader.dart.
 */
class MoveReader(private val context: Context, messenger: BinaryMessenger) {
    private val work = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var faces: FaceLandmarker? = null
    private var hands: HandLandmarker? = null
    private var lastTime = 0L

    init {
        MethodChannel(messenger, "delta/move_reader").setMethodCallHandler { call, result ->
            when (call.method) {
                "open" -> run(result) { open() }
                "read" -> run(result) { read(call) }
                "close" -> run(result) { close() }
                else -> result.notImplemented()
            }
        }
    }

    private fun run(result: MethodChannel.Result, task: () -> Any?) {
        work.execute {
            // Also errors: some phones may not be able to load the library.
            val found = runCatching(task)
            main.post {
                found.fold(
                    { result.success(if (it == Unit) null else it) },
                    { result.error("mediapipe", it.toString(), null) },
                )
            }
        }
    }

    private fun open() {
        fun model(name: String) = BaseOptions.builder().setModelAssetPath(name).build()
        if (faces == null) {
            faces = FaceLandmarker.createFromOptions(
                context,
                FaceLandmarker.FaceLandmarkerOptions.builder()
                    .setBaseOptions(model("face_landmarker.task"))
                    .setRunningMode(RunningMode.VIDEO)
                    .setNumFaces(1)
                    .build(),
            )
        }
        if (hands == null) {
            hands = HandLandmarker.createFromOptions(
                context,
                HandLandmarker.HandLandmarkerOptions.builder()
                    .setBaseOptions(model("hand_landmarker.task"))
                    .setRunningMode(RunningMode.VIDEO)
                    .setNumHands(2)
                    .build(),
            )
        }
    }

    private fun close() {
        faces?.close()
        hands?.close()
        faces = null
        hands = null
    }

    /** Points in pixels from the top left of the upright, mirrored picture. */
    private fun read(call: MethodCall): Map<String, Any> {
        open()
        val picture = upright(
            call.argument<ByteArray>("bytes")!!,
            call.argument<Int>("width")!!,
            call.argument<Int>("height")!!,
            call.argument<Int>("rotation")!!,
        )
        val image = BitmapImageBuilder(picture).build()
        val time = maxOf(SystemClock.uptimeMillis(), lastTime + 1).also { lastTime = it }
        val found = mutableMapOf<String, Any>()
        val width = picture.width.toDouble()
        val height = picture.height.toDouble()

        faces!!.detectForVideo(image, time).faceLandmarks().firstOrNull()?.let { face ->
            fun x(vararg points: Int) = points.sumOf { face[it].x().toDouble() } / points.size * width
            fun y(vararg points: Int) = points.sumOf { face[it].y().toDouble() } / points.size * height
            // The numbers are fixed places in MediaPipe's face mesh.
            val eyes = listOf(x(33, 133) to y(33, 133), x(263, 362) to y(263, 362)).sortedBy { it.first }
            found["face"] = listOf(
                eyes[0].first, eyes[0].second, eyes[1].first, eyes[1].second,
                x(NOSE), y(NOSE),
                x(0, 17, 61, 291), y(0, 17, 61, 291),
                x(CHIN), y(CHIN),
                abs(x(61) - x(291)),
                abs(y(13) - y(14)),
            )
        }
        found["hands"] = hands!!.detectForVideo(image, time).landmarks().map { hand: List<NormalizedLandmark> ->
            hand.flatMap { listOf(it.x() * width, it.y() * height) }
        }
        image.close()
        return found
    }

    private companion object {
        const val NOSE = 1
        const val CHIN = 152

        /**
         * Turns an NV21 picture of the front camera upright, mirrors it like the
         * preview, and halves it, which is plenty for the models.
         */
        fun upright(nv21: ByteArray, width: Int, height: Int, rotation: Int): Bitmap {
            val w = width / 2
            val h = height / 2
            val sideways = rotation == 90 || rotation == 270
            val outWidth = if (sideways) h else w
            val outHeight = if (sideways) w else h
            val pixels = IntArray(w * h)
            for (row in 0 until h) {
                for (column in 0 until w) {
                    val light = (nv21[row * 2 * width + column * 2].toInt() and 0xff)
                    val color = width * height + row * width + column * 2
                    val v = (nv21[color].toInt() and 0xff) - 128
                    val u = (nv21[color + 1].toInt() and 0xff) - 128
                    val r = (light + ((359 * v) shr 8)).coerceIn(0, 255)
                    val g = (light - ((88 * u + 183 * v) shr 8)).coerceIn(0, 255)
                    val b = (light + ((454 * u) shr 8)).coerceIn(0, 255)
                    val x: Int
                    val y: Int
                    when (rotation) {
                        90 -> { x = h - 1 - row; y = column }
                        180 -> { x = w - 1 - column; y = h - 1 - row }
                        270 -> { x = row; y = w - 1 - column }
                        else -> { x = column; y = row }
                    }
                    pixels[y * outWidth + (outWidth - 1 - x)] =
                        (0xff shl 24) or (r shl 16) or (g shl 8) or b
                }
            }
            return Bitmap.createBitmap(pixels, outWidth, outHeight, Bitmap.Config.ARGB_8888)
        }
    }
}
