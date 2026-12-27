package app.moviecrew.filmvideo

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.GlObjectsProvider
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.audio.SpeedChangingAudioProcessor
import androidx.media3.common.audio.SpeedProvider
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import androidx.media3.effect.PassthroughShaderProgram
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLongArray
import kotlin.math.min

/** Read past a cut by this much, then drop it. See [Timing]. */
const val SPARE_US = 500_000L

/** Frame times are rounded down to a microsecond, so a frame this close to the cut is the one after it. */
private const val ROUNDING_US = 500L

/**
 * Ends a clip on the right frame and plays it at its speed. Media3 1.9.1 gets both wrong:
 * - It stops reading at the first frame past the cut. Frames are stored out of order, so the last few before the cut
 *   may still be to come. Clips are therefore read [SPARE_US] too far, and the extra is dropped here.
 * - EditedMediaItem.setSpeed also divides the time at which a clip starts in the film, which moves every clip but the first.
 *
 * [lengths] is shared by the film's clips. Each fills in its own length before the next clip begins, which gives the start.
 */
@OptIn(UnstableApi::class)
class Timing(private val lengths: AtomicLongArray, private val index: Int, private val lengthUs: Long?, private val speed: Float) : GlEffect {
  override fun getDurationAfterEffectApplied(durationUs: Long): Long {
    val length = (min(durationUs, lengthUs ?: Long.MAX_VALUE) / speed.toDouble()).toLong()
    lengths.set(index, length)
    return length
  }

  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram = object : PassthroughShaderProgram() {
    override fun queueInputFrame(glObjectsProvider: GlObjectsProvider, inputTexture: GlTextureInfo, presentationTimeUs: Long) {
      val startUs = (0 until index).sumOf(lengths::get)
      val clipUs = presentationTimeUs - startUs
      if (lengthUs != null && clipUs >= lengthUs - ROUNDING_US) {
        inputListener.onInputFrameProcessed(inputTexture)
        inputListener.onReadyToAcceptInputFrame()
      } else {
        super.queueInputFrame(glObjectsProvider, inputTexture, startUs + (clipUs / speed.toDouble()).toLong())
      }
    }
  }

  /** The same for the clip's sound. */
  fun sound(): List<AudioProcessor> =
    listOfNotNull(lengthUs?.let(::Ending), if (speed == 1f) null else SpeedChangingAudioProcessor(Steady(speed)))
}

private class Steady(private val speed: Float) : SpeedProvider {
  override fun getSpeed(timeUs: Long) = speed
  override fun getNextSpeedChangeTimeUs(timeUs: Long) = C.TIME_UNSET
}

/** Drops the sound after [lengthUs]. */
@OptIn(UnstableApi::class)
private class Ending(private val lengthUs: Long) : BaseAudioProcessor() {
  private var bytesLeft = 0L

  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat) = inputAudioFormat

  override fun onFlush(streamMetadata: AudioProcessor.StreamMetadata) {
    bytesLeft = Util.durationUsToSampleCount(lengthUs, inputAudioFormat.sampleRate) * inputAudioFormat.bytesPerFrame
  }

  override fun queueInput(inputBuffer: ByteBuffer) {
    val size = min(inputBuffer.remaining().toLong(), bytesLeft).toInt()
    if (size > 0) {
      val kept = inputBuffer.duplicate().apply { limit(position() + size) }
      replaceOutputBuffer(size).put(kept).flip()
      bytesLeft -= size
    }
    inputBuffer.position(inputBuffer.limit())
  }

  override fun getDurationAfterProcessorApplied(durationUs: Long) = min(durationUs, lengthUs)
}
