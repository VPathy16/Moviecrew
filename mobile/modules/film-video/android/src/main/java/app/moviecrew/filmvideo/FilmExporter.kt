package app.moviecrew.filmvideo

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.ChannelMixingAudioProcessor
import androidx.media3.common.audio.ChannelMixingMatrix
import androidx.media3.common.audio.SpeedChangingAudioProcessor
import androidx.media3.common.audio.SpeedProvider
import androidx.media3.common.util.TimestampConsumer
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.TimestampAdjustment
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.File

/** One stretch of a video file. A null end plays to the end of the file. */
data class ExportClip(
  val uri: Uri,
  val startUs: Long,
  val endUs: Long?,
  val mute: Boolean,
  /** How many times faster it plays. The sound keeps its pitch. */
  val speed: Float = 1f,
  /** A multiple of the clip's own loudness. */
  val volume: Float = 1f,
  val placement: Placement = Placement(),
  /** Three rows of four, for colours from 0 to 1. Null leaves them alone. */
  val colour: List<Float>? = null
)

data class ExportSpec(
  val clips: List<ExportClip>,
  val output: File,
  val width: Int,
  val height: Int,
  val videoBitrate: Int,
  /** Store a portrait picture upright. Android otherwise stores it sideways with a rotate flag, which not every reader follows. */
  val upright: Boolean = false
)

/**
 * Joins clips into one H.264 and AAC MP4 with Media3 Transformer. Clips
 * without sound become silence, so the sound never slips against the
 * picture. Everything here runs on the main thread; Transformer does the
 * work on threads of its own.
 */
@OptIn(UnstableApi::class)
class FilmExporter(
  context: Context,
  private val spec: ExportSpec,
  private val onProgress: (Double) -> Unit,
  private val onDone: (Result<File>) -> Unit
) {
  private val main = Handler(Looper.getMainLooper())
  private var finished = false

  // Written beside the final file and renamed at the end, so a broken export never looks finished.
  private val partial = File(spec.output.parentFile, "${spec.output.name}.part")

  private val transformer = Transformer.Builder(context)
    .setVideoMimeType(MimeTypes.VIDEO_H264)
    .setAudioMimeType(MimeTypes.AUDIO_AAC)
    .setPortraitEncodingEnabled(spec.upright)
    .setEncoderFactory(
      DefaultEncoderFactory.Builder(context)
        .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(spec.videoBitrate).build())
        .build()
    )
    .addListener(object : Transformer.Listener {
      override fun onCompleted(composition: Composition, result: ExportResult) {
        spec.output.delete()
        if (partial.renameTo(spec.output)) finish(Result.success(spec.output))
        else finish(Result.failure(IllegalStateException("Couldn't save the finished film.")))
      }

      override fun onError(composition: Composition, result: ExportResult, exception: ExportException) {
        finish(Result.failure(exception))
      }
    })
    .build()

  private val poll = object : Runnable {
    override fun run() {
      if (finished) return
      val holder = ProgressHolder()
      if (transformer.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) onProgress(holder.progress / 100.0)
      main.postDelayed(this, 250)
    }
  }

  fun start() {
    spec.output.parentFile?.mkdirs()
    partial.delete()
    transformer.start(composition(), partial.absolutePath)
    main.post(poll)
  }

  fun cancel() {
    if (finished) return
    transformer.cancel()
    finish(Result.failure(ExportCancelledException()))
  }

  private fun finish(result: Result<File>) {
    if (finished) return
    finished = true
    main.removeCallbacks(poll)
    if (result.isFailure) partial.delete()
    onDone(result)
  }

  private fun composition(): Composition {
    val items = spec.clips.map { clip ->
      val range = MediaItem.ClippingConfiguration.Builder().setStartPositionUs(clip.startUs)
      clip.endUs?.let { range.setEndPositionUs(it) }
      EditedMediaItem.Builder(MediaItem.Builder().setUri(clip.uri).setClippingConfiguration(range.build()).build())
        .setRemoveAudio(clip.mute)
        .setEffects(effects(clip))
        .build()
    }
    val sequence = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO)).addItems(items).build()
    return Composition.Builder(sequence).build()
  }

  private fun loudness(volume: Float): List<AudioProcessor> {
    if (volume == 1f) return emptyList()
    val mixer = ChannelMixingAudioProcessor()
    for (channels in 1..2) mixer.putChannelMixingMatrix(ChannelMixingMatrix.createForConstantGain(channels, channels).scaleBy(volume))
    return listOf(mixer)
  }

  /**
   * EditedMediaItem.setSpeed (Media3 1.9.1) also divides the time at which the clip starts in the film, so every
   * clip after the first lands in the wrong place. This does the same work, but only stretches the clip itself.
   */
  private fun effects(clip: ExportClip): Effects {
    val picture = listOfNotNull(Placed(clip.placement, spec.width, spec.height), clip.colour?.let(::Recoloured))
    if (clip.speed == 1f) return Effects(loudness(clip.volume), picture)
    val speed = Steady(clip.speed)
    return Effects(listOf(SpeedChangingAudioProcessor(speed)) + loudness(clip.volume), listOf(TimestampAdjustment(Stretch(clip.speed), speed)) + picture)
  }
}

private data class Steady(val speed: Float) : SpeedProvider {
  override fun getSpeed(timeUs: Long) = speed
  override fun getNextSpeedChangeTimeUs(timeUs: Long) = C.TIME_UNSET
}

/** Spreads frames out from the clip's first one, whose time is where the clip starts in the film. */
private class Stretch(private val speed: Float) : TimestampAdjustment.TimestampMap {
  private var firstUs = C.TIME_UNSET

  override fun calculateOutputTimeUs(inputTimeUs: Long, outputTimeConsumer: TimestampConsumer) {
    if (firstUs == C.TIME_UNSET) firstUs = inputTimeUs
    outputTimeConsumer.onTimestamp(firstUs + ((inputTimeUs - firstUs) / speed.toDouble()).toLong())
  }
}

class ExportCancelledException : Exception("Export cancelled.")
