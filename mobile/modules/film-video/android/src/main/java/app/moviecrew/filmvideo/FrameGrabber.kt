package app.moviecrew.filmvideo

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import java.io.File
import java.io.FileOutputStream

/**
 * A still of the exact frame at a time. Generated clips often hold a single
 * keyframe, so taking the nearest keyframe would return the first frame of
 * the shot when an extension needs its last.
 */
object FrameGrabber {
  /** How far to step back when the time asked for lies past the last frame. */
  private const val STEP_US = 20_000L
  private const val STEPS = 12

  fun grab(context: Context, uri: Uri, timeUs: Long): Bitmap? {
    val retriever = MediaMetadataRetriever()
    try {
      retriever.setDataSource(context, uri)
      for (step in 0..STEPS) {
        val at = timeUs - step * STEP_US
        if (at < 0) break
        retriever.getFrameAtTime(at, MediaMetadataRetriever.OPTION_CLOSEST)?.let { return it }
      }
      return retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST)
    } finally {
      retriever.release()
    }
  }

  /** Writes the still as a JPEG, scaled down so its longer side is at most `maxSide` when that is given. */
  fun save(bitmap: Bitmap, file: File, maxSide: Int?, quality: Double) {
    val longest = maxOf(bitmap.width, bitmap.height)
    val scaled = if (maxSide == null || longest <= maxSide) bitmap else {
      val by = maxSide.toDouble() / longest
      Bitmap.createScaledBitmap(bitmap, maxOf(1, (bitmap.width * by).toInt()), maxOf(1, (bitmap.height * by).toInt()), true)
    }
    file.parentFile?.mkdirs()
    FileOutputStream(file).use { scaled.compress(Bitmap.CompressFormat.JPEG, (quality * 100).toInt().coerceIn(1, 100), it) }
  }
}
