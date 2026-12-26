package app.moviecrew.filmvideo

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import java.io.File
import java.io.FileOutputStream

/**
 * Cuts poster figures off the flat green or magenta ground they were drawn
 * on. The ground's strength is read from the top corners, so a slightly
 * different green still works. CutOut.swift and media.web.ts do the same.
 */
object CutOut {
  /** Weaker than this in a corner and the picture has no such ground. */
  private const val FAINTEST = 70

  /** Writes the PNG and returns true, or returns false when there is no flat ground to remove. */
  fun cut(input: File, output: File, green: Boolean): Boolean {
    val options = BitmapFactory.Options().apply { inMutable = true }
    val bitmap = requireNotNull(BitmapFactory.decodeFile(input.path, options)) { "Couldn't open the picture." }
    val corner = minOf(excess(bitmap.getPixel(4, 4), green), excess(bitmap.getPixel(bitmap.width - 5, 4), green))
    if (corner < FAINTEST) return false
    val low = corner * 0.15f
    val high = corner * 0.6f
    val pixels = IntArray(bitmap.width * bitmap.height)
    bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
    for (i in pixels.indices) {
      val pixel = pixels[i]
      val over = excess(pixel, green)
      if (over <= low) continue
      val solid = (1 - (over - low) / (high - low)).coerceIn(0f, 1f)
      // The ground's colour is taken out of the edge, so no green or pink line is left around hair.
      val (red, middle, blue) =
        if (green) Triple(Color.red(pixel), Color.green(pixel) - over, Color.blue(pixel))
        else Triple(Color.red(pixel) - over, Color.green(pixel), Color.blue(pixel) - over)
      pixels[i] = Color.argb((solid * 255).toInt(), red, middle, blue)
    }
    bitmap.setHasAlpha(true)
    bitmap.setPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
    output.parentFile?.mkdirs()
    FileOutputStream(output).use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    return true
  }

  private fun excess(pixel: Int, green: Boolean): Int {
    val r = Color.red(pixel)
    val g = Color.green(pixel)
    val b = Color.blue(pixel)
    return if (green) g - maxOf(r, b) else minOf(r, b) - g
  }
}
