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
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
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
data class ExportClip(val uri: Uri, val startUs: Long, val endUs: Long?, val mute: Boolean)

data class ExportSpec(
  val clips: List<ExportClip>,
  val output: File,
  val width: Int,
  val height: Int,
  /** True fills the frame and crops the overhang; false fits with bars. */
  val cover: Boolean,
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
    val layout = if (spec.cover) Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP else Presentation.LAYOUT_SCALE_TO_FIT
    val frame = listOf<Effect>(Presentation.createForWidthAndHeight(spec.width, spec.height, layout))
    val items = spec.clips.map { clip ->
      val range = MediaItem.ClippingConfiguration.Builder().setStartPositionUs(clip.startUs)
      clip.endUs?.let { range.setEndPositionUs(it) }
      EditedMediaItem.Builder(MediaItem.Builder().setUri(clip.uri).setClippingConfiguration(range.build()).build())
        .setRemoveAudio(clip.mute)
        .setEffects(Effects(emptyList(), frame))
        .build()
    }
    val sequence = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO)).addItems(items).build()
    return Composition.Builder(sequence).build()
  }
}

class ExportCancelledException : Exception("Export cancelled.")
