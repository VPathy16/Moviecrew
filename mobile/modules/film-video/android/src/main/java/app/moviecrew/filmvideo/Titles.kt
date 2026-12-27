package app.moviecrew.filmvideo

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import java.io.File
import java.io.FileOutputStream
import kotlin.math.ceil

/** Sizes are in units of the film's frame when its shorter side is 1080. */
data class TitleSpec(
  val text: String,
  /** Null for the phone's own typeface. */
  val font: File?,
  val size: Float,
  /** The space between lines, by type size. */
  val pitch: Float,
  val ink: Int,
  val ground: Int?,
  val shadow: Boolean,
  val maxWidth: Float,
  /** Pixels to a unit. */
  val detail: Float
)

/** CSS colours, #RRGGBB or #RRGGBBAA. */
fun colourOf(css: String): Int {
  val digits = css.removePrefix("#")
  val rgb = digits.take(6).toInt(16)
  val alpha = if (digits.length == 8) digits.takeLast(2).toInt(16) else 255
  return Color.argb(alpha, rgb shr 16 and 255, rgb shr 8 and 255, rgb and 255)
}

/** Words as a see-through picture, for the preview and the saved film alike. Titles.swift and titles.web.ts lay them out the same way. */
object Titles {
  fun draw(title: TitleSpec): Bitmap {
    val size = title.size * title.detail
    val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG or TextPaint.SUBPIXEL_TEXT_FLAG).apply {
      typeface = title.font?.let(Typeface::createFromFile) ?: Typeface.DEFAULT_BOLD
      textSize = size
      color = title.ink
      if (title.shadow) setShadowLayer(size * 0.12f, 0f, size * 0.03f, Color.argb(153, 0, 0, 0))
    }
    val layout = StaticLayout.Builder.obtain(title.text, 0, title.text.length, paint, ceil(title.maxWidth * title.detail).toInt())
      .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
      .build()
    val lines = (0 until layout.lineCount).map { title.text.substring(layout.getLineStart(it), layout.getLineEnd(it)).trim() }
    val widths = lines.map(paint::measureText)
    val pitch = size * title.pitch
    val side = size * 0.35f
    val over = size * 0.2f
    val picture = Bitmap.createBitmap(
      ceil(widths.max() + side * 2).toInt(),
      ceil(pitch * lines.size + over * 2).toInt(),
      Bitmap.Config.ARGB_8888
    )
    val canvas = Canvas(picture)
    title.ground?.let(canvas::drawColor)
    // Capitals reach from the baseline to about the ascent, so the middle of the two is the middle of the line.
    val middle = (paint.fontMetrics.ascent + paint.fontMetrics.descent) / 2
    lines.forEachIndexed { i, line -> canvas.drawText(line, (picture.width - widths[i]) / 2, over + pitch * (i + 0.5f) - middle, paint) }
    return picture
  }

  fun save(picture: Bitmap, file: File) {
    file.parentFile?.mkdirs()
    FileOutputStream(file).use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
  }
}
