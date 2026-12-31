package app.moviecrew.filmvideo

import android.graphics.Matrix
import androidx.annotation.OptIn
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.MatrixTransformation
import androidx.media3.effect.RgbMatrix
import kotlin.math.max
import kotlin.math.min

/** Where a clip's picture sits in the film's frame. src/lib/edits.ts explains the values and does the same sums for the preview. */
data class Placement(
  val cover: Boolean = true,
  val turns: Int = 0,
  val angle: Float = 0f,
  val scale: Float = 1f,
  val x: Float = 0f,
  val y: Float = 0f,
  val flip: Boolean = false
)

/** Draws a clip's picture onto the film's frame. What falls outside is cut off, and what isn't covered is black. */
@OptIn(UnstableApi::class)
class Placed(private val placement: Placement, private val width: Int, private val height: Int) : MatrixTransformation {
  private val matrix = Matrix()

  override fun configure(inputWidth: Int, inputHeight: Int): Size {
    val sideways = placement.turns % 2 != 0
    val across = width.toFloat() / (if (sideways) inputHeight else inputWidth)
    val down = height.toFloat() / (if (sideways) inputWidth else inputHeight)
    val scale = (if (placement.cover) max(across, down) else min(across, down)) * placement.scale
    // Media3 counts both pictures from -1 to 1 with up as positive, so this goes through pixels and turns the other way.
    matrix.reset()
    matrix.postScale(inputWidth / 2f, inputHeight / 2f)
    matrix.postScale(if (placement.flip) -scale else scale, scale)
    matrix.postRotate(-(placement.turns * 90f + placement.angle))
    matrix.postTranslate(placement.x * width, -placement.y * height)
    matrix.postScale(2f / width, 2f / height)
    return Size(width, height)
  }

  override fun getMatrix(presentationTimeUs: Long) = matrix
}

/** Recolours a clip by three rows of four, for colours from 0 to 1. OpenGL wants them as columns, with a fourth row. */
@OptIn(UnstableApi::class)
class Recoloured(rows: List<Float>) : RgbMatrix {
  private val columns = FloatArray(16) { i ->
    val row = i % 4
    val column = i / 4
    if (row < 3) rows[row * 4 + column] else if (column == 3) 1f else 0f
  }

  override fun getMatrix(presentationTimeUs: Long, useHdr: Boolean) = columns
}
