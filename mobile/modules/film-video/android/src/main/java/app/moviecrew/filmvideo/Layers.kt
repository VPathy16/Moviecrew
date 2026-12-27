package app.moviecrew.filmvideo

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import java.io.File
import kotlin.math.max
import kotlin.math.min

/** A layer at one moment. `x` counts in frame widths; `cut` is how much of its left side is gone. */
data class Pose(val opacity: Float, val x: Float, val scale: Float, val cut: Float)

data class LayerKey(val at: Double, val pose: Pose)

/** A picture over the film. src/lib/layers.ts works out where it is; this only draws it. */
sealed class Layer {
  abstract val keys: List<LayerKey>

  data class Flat(override val keys: List<LayerKey>, val colour: Int) : Layer()

  /** The last frame of a clip, placed and coloured as the clip is. */
  data class Still(override val keys: List<LayerKey>, val file: File, val placement: Placement, val colour: List<Float>?) : Layer()

  /** Sized in the film's pixels, with its middle this far from the frame's in frame widths and heights. */
  data class Picture(
    override val keys: List<LayerKey>,
    val file: File,
    val width: Float,
    val height: Float,
    val x: Float,
    val y: Float,
    val angle: Float
  ) : Layer()

  /** Null when it isn't showing. */
  fun at(seconds: Double): Pose? {
    if (keys.isEmpty() || seconds < keys.first().at || seconds >= keys.last().at) return null
    val i = keys.indexOfLast { it.at <= seconds }
    val (from, a) = keys[i]
    val (to, b) = keys[i + 1]
    val p = ((seconds - from) / (to - from)).toFloat()
    fun mix(a: Float, b: Float) = a + (b - a) * p
    return Pose(mix(a.opacity, b.opacity), mix(a.x, b.x), mix(a.scale, b.scale), mix(a.cut, b.cut))
  }
}

/** Draws the film's layers into one picture, only when something has changed since the last frame. */
@OptIn(UnstableApi::class)
class Layers(private val layers: List<Layer>, private val width: Int, private val height: Int) : BitmapOverlay() {
  private val nothing = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
  private var sheet: Bitmap? = null
  private var drawn: List<Pose?> = emptyList()
  private val pictures = mutableMapOf<Int, Bitmap>()
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

  override fun getBitmap(presentationTimeUs: Long): Bitmap {
    // Media3 rounds frame times down, so a layer that starts on a frame would miss it without a little slack.
    val poses = layers.map { it.at((presentationTimeUs + SLACK_US) / 1_000_000.0) }
    pictures.keys.filter { poses[it] == null }.forEach { pictures.remove(it)?.recycle() }
    if (poses.all { it == null }) return nothing
    val onto = sheet ?: Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { sheet = it }
    if (poses != drawn) {
      onto.eraseColor(Color.TRANSPARENT)
      val canvas = Canvas(onto)
      poses.forEachIndexed { i, pose -> if (pose != null) draw(canvas, i, pose) }
      drawn = poses
    }
    return onto
  }

  private fun draw(canvas: Canvas, index: Int, pose: Pose) {
    val layer = layers[index]
    paint.alpha = (pose.opacity * 255).toInt().coerceIn(0, 255)
    if (layer is Layer.Flat) {
      canvas.drawColor(Color.argb(paint.alpha, Color.red(layer.colour), Color.green(layer.colour), Color.blue(layer.colour)))
      return
    }
    val picture = pictures.getOrPut(index) { load(layer) }
    val matrix = Matrix().apply { postTranslate(-picture.width / 2f, -picture.height / 2f) }
    if (layer is Layer.Picture) {
      matrix.postScale(layer.width / picture.width, layer.height / picture.height)
      matrix.postRotate(layer.angle)
      matrix.postTranslate(layer.x * width, layer.y * height)
    }
    matrix.postScale(pose.scale, pose.scale)
    matrix.postTranslate((0.5f + pose.x) * width, 0.5f * height)
    canvas.save()
    canvas.clipRect(pose.cut * width, 0f, width.toFloat(), height.toFloat())
    canvas.drawBitmap(picture, matrix, paint)
    canvas.restore()
  }

  private fun load(layer: Layer): Bitmap {
    val file = when (layer) {
      is Layer.Still -> layer.file
      is Layer.Picture -> layer.file
      is Layer.Flat -> error("A flat colour has no picture.")
    }
    val picture = BitmapFactory.decodeFile(file.path) ?: error("Couldn't read a picture for the film.")
    return if (layer is Layer.Still) compose(picture, layer) else picture
  }

  /** The frame as the clip showed it: the same sums as [Placed] and [Recoloured], in pixels with down as positive. */
  private fun compose(still: Bitmap, layer: Layer.Still): Bitmap {
    val p = layer.placement
    val sideways = p.turns % 2 != 0
    val across = width.toFloat() / (if (sideways) still.height else still.width)
    val down = height.toFloat() / (if (sideways) still.width else still.height)
    val scale = (if (p.cover) max(across, down) else min(across, down)) * p.scale
    val matrix = Matrix().apply {
      postTranslate(-still.width / 2f, -still.height / 2f)
      postScale(if (p.flip) -scale else scale, scale)
      postRotate(p.turns * 90f + p.angle)
      postTranslate((0.5f + p.x) * width, (0.5f + p.y) * height)
    }
    val frame = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val brush = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    layer.colour?.let { m ->
      val rows = (0 until 3).flatMap { r -> listOf(m[r * 4], m[r * 4 + 1], m[r * 4 + 2], 0f, m[r * 4 + 3] * 255) }
      brush.colorFilter = ColorMatrixColorFilter(ColorMatrix((rows + listOf(0f, 0f, 0f, 1f, 0f)).toFloatArray()))
    }
    Canvas(frame).apply {
      drawColor(Color.BLACK)
      drawBitmap(still, matrix, brush)
    }
    still.recycle()
    return frame
  }

  override fun release() {
    super.release()
    pictures.values.forEach(Bitmap::recycle)
    pictures.clear()
    sheet?.recycle()
    sheet = null
    drawn = emptyList()
  }

  private companion object {
    const val SLACK_US = 500L
  }
}
