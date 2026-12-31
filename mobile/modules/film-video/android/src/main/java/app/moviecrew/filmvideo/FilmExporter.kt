package app.moviecrew.filmvideo

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.ChannelMixingAudioProcessor
import androidx.media3.common.audio.ChannelMixingMatrix
import androidx.media3.common.audio.DefaultGainProvider
import androidx.media3.common.audio.GainProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.OverlayEffect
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
import java.util.concurrent.atomic.AtomicLongArray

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

/** A song under the film. */
data class ExportMusic(val uri: Uri, val startUs: Long, val lengthUs: Long, val volume: Float, val fadeUs: Long)

data class ExportSpec(
  val clips: List<ExportClip>,
  val output: File,
  val width: Int,
  val height: Int,
  val videoBitrate: Int,
  /** Store a portrait picture upright. Android otherwise stores it sideways with a rotate flag, which not every reader follows. */
  val upright: Boolean = false,
  /** The first is drawn first. */
  val layers: List<Layer> = emptyList(),
  val music: ExportMusic? = null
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
    .setMaxDelayBetweenMuxerSamplesMs(PATIENCE_MS)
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
    val lengths = AtomicLongArray(spec.clips.size)
    val items = spec.clips.mapIndexed { index, clip ->
      val range = MediaItem.ClippingConfiguration.Builder().setStartPositionUs(clip.startUs)
      clip.endUs?.let { range.setEndPositionUs(it + SPARE_US) }
      val timing = Timing(lengths, index, clip.endUs?.minus(clip.startUs), clip.speed)
      EditedMediaItem.Builder(MediaItem.Builder().setUri(clip.uri).setClippingConfiguration(range.build()).build())
        .setRemoveAudio(clip.mute)
        .setEffects(
          Effects(
            timing.sound() + loudness(clip.volume),
            listOfNotNull(timing, Placed(clip.placement, spec.width, spec.height), clip.colour?.let(::Recoloured))
          )
        )
        .build()
    }
    val sequence = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO)).addItems(items).build()
    val film = Composition.Builder(listOfNotNull(sequence, spec.music?.let(::song)))
    if (spec.layers.isNotEmpty()) film.setEffects(Effects(emptyList(), listOf(OverlayEffect(listOf(Layers(spec.layers, spec.width, spec.height))))))
    return film.build()
  }

  private fun song(music: ExportMusic): EditedMediaItemSequence {
    val range = MediaItem.ClippingConfiguration.Builder().setStartPositionUs(music.startUs).setEndPositionUs(music.startUs + music.lengthUs).build()
    val fades = DefaultGainProvider.Builder(1f)
    if (music.fadeUs > 1) {
      fades.addFadeAt(0, music.fadeUs, DefaultGainProvider.FADE_IN_LINEAR)
      fades.addFadeAt(music.lengthUs - music.fadeUs, music.fadeUs, DefaultGainProvider.FADE_OUT_LINEAR)
    }
    // Some song files carry their cover as a picture track.
    val item = EditedMediaItem.Builder(MediaItem.Builder().setUri(music.uri).setClippingConfiguration(range).build())
      .setRemoveVideo(true)
      .setEffects(Effects(loudness(music.volume) + GainProcessor(fades.build()), emptyList()))
      .build()
    return EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_AUDIO)).addItem(item).build()
  }

  private fun loudness(volume: Float): List<AudioProcessor> {
    if (volume == 1f) return emptyList()
    val mixer = ChannelMixingAudioProcessor()
    for (channels in 1..2) mixer.putChannelMixingMatrix(ChannelMixingMatrix.createForConstantGain(channels, channels).scaleBy(volume))
    return listOf(mixer)
  }

  private companion object {
    /** A slow phone can take many seconds over a few frames of a large film. Media3 would give up on it after ten. */
    const val PATIENCE_MS = 60_000L
  }
}

class ExportCancelledException : Exception("Export cancelled.")
