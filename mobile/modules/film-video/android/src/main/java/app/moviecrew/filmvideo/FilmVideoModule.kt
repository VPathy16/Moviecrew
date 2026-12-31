package app.moviecrew.filmvideo

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.view.WindowManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.util.UUID

class ClipRecord : Record {
  @Field val uri: String = ""
  @Field val start: Double = 0.0
  @Field val end: Double? = null
  @Field val mute: Boolean = false
  @Field val cover: Boolean = true
  @Field val speed: Float = 1f
  @Field val volume: Float = 1f
  @Field val turns: Int = 0
  @Field val angle: Float = 0f
  @Field val scale: Float = 1f
  @Field val x: Float = 0f
  @Field val y: Float = 0f
  @Field val flip: Boolean = false
  @Field val colour: List<Float>? = null
}

class LayerRecord : Record {
  @Field val keys: List<List<Double>> = emptyList()
  @Field val colour: String? = null
  @Field val uri: String? = null
  @Field val clip: Int? = null
  @Field val width: Float = 0f
  @Field val height: Float = 0f
  @Field val x: Float = 0f
  @Field val y: Float = 0f
  @Field val angle: Float = 0f
}

class MusicRecord : Record {
  @Field val uri: String = ""
  @Field val start: Double = 0.0
  @Field val length: Double = 0.0
  @Field val volume: Float = 1f
  @Field val fade: Double = 0.0
}

class TitleRecord : Record {
  @Field val text: String = ""
  @Field val font: String? = null
  @Field val size: Float = 0f
  @Field val pitch: Float = 1f
  @Field val ink: String = "#FFFFFF"
  @Field val ground: String? = null
  @Field val shadow: Boolean = false
  @Field val maxWidth: Float = 0f
  @Field val detail: Float = 1f
}

class ExportRecord : Record {
  @Field val clips: List<ClipRecord> = emptyList()
  @Field val layers: List<LayerRecord> = emptyList()
  @Field val music: MusicRecord? = null
  @Field val output: String = ""
  @Field val width: Int = 0
  @Field val height: Int = 0
  @Field val videoBitrate: Int = 0
  @Field val upright: Boolean = false
}

private fun error(code: String, message: String, cause: Throwable? = null) = CodedException(code, message, cause)

class FilmVideoModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Touched on the main thread only. */
  private var exporter: FilmExporter? = null

  override fun definition() = ModuleDefinition {
    Name("FilmVideo")

    Events("onExportProgress")

    AsyncFunction("frameAt") { uri: String, seconds: Double, maxSide: Int?, quality: Double ->
      val bitmap = FrameGrabber.grab(context, Uri.parse(uri), (seconds * 1_000_000).toLong())
        ?: throw error("ERR_FRAME", "Couldn't read a frame from this video.")
      val file = File(context.cacheDir, "film-video/${UUID.randomUUID()}.jpg")
      FrameGrabber.save(bitmap, file, maxSide, quality)
      Uri.fromFile(file).toString()
    }

    AsyncFunction("cutOut") { uri: String, output: String, ground: String ->
      CutOut.cut(fileOf(uri), fileOf(output), green = ground == "green")
    }

    AsyncFunction("drawTitle") { title: TitleRecord ->
      val picture = Titles.draw(
        TitleSpec(
          title.text,
          title.font?.let(::fileOf),
          title.size,
          title.pitch,
          colourOf(title.ink),
          title.ground?.let(::colourOf),
          title.shadow,
          title.maxWidth,
          title.detail
        )
      )
      val file = File(context.cacheDir, "film-video/${UUID.randomUUID()}.png")
      Titles.save(picture, file)
      mapOf("uri" to Uri.fromFile(file).toString(), "width" to picture.width / title.detail, "height" to picture.height / title.detail)
    }

    AsyncFunction("exportFilm") { request: ExportRecord, promise: Promise ->
      if (exporter != null) {
        promise.reject(error("ERR_EXPORT_BUSY", "Another export is still running."))
        return@AsyncFunction
      }
      val clips = request.clips.map {
        ExportClip(
          Uri.parse(it.uri),
          micros(it.start),
          it.end?.let(::micros),
          it.mute,
          it.speed,
          it.volume,
          Placement(it.cover, it.turns, it.angle, it.scale, it.x, it.y, it.flip),
          it.colour
        )
      }
      val spec = ExportSpec(
        clips = clips,
        layers = request.layers.map { layerOf(it, clips) },
        music = request.music?.let { ExportMusic(Uri.parse(it.uri), micros(it.start), micros(it.length), it.volume, micros(it.fade)) },
        output = fileOf(request.output),
        width = request.width,
        height = request.height,
        videoBitrate = request.videoBitrate,
        upright = request.upright
      )
      val next = FilmExporter(
        context,
        spec,
        onProgress = { sendEvent("onExportProgress", mapOf("fraction" to it)) },
        onDone = { result ->
          exporter = null
          keepScreenOn(false)
          result.fold(
            onSuccess = { promise.resolve(Uri.fromFile(it).toString()) },
            onFailure = {
              if (it is ExportCancelledException) promise.reject(error("ERR_EXPORT_CANCELLED", "Export cancelled.", it))
              else promise.reject(error("ERR_EXPORT", it.message ?: "The export failed.", it))
            }
          )
        }
      )
      exporter = next
      keepScreenOn(true)
      try {
        next.start()
      } catch (e: Exception) {
        exporter = null
        keepScreenOn(false)
        promise.reject(error("ERR_EXPORT", e.message ?: "The export could not start.", e))
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelExport") {
      exporter?.cancel()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("saveToGallery") { uri: String, name: String ->
      saveToGallery(fileOf(uri), name)
    }

    OnDestroy {
      android.os.Handler(android.os.Looper.getMainLooper()).post { exporter?.cancel() }
    }
  }

  private fun fileOf(uri: String) = File(requireNotNull(Uri.parse(uri).path))

  private fun layerOf(layer: LayerRecord, clips: List<ExportClip>): Layer {
    val keys = layer.keys.map { LayerKey(it[0], Pose(it[1].toFloat(), it[2].toFloat(), it[3].toFloat(), it[4].toFloat())) }
    layer.colour?.let { return Layer.Flat(keys, colourOf(it)) }
    val file = fileOf(requireNotNull(layer.uri))
    val clip = layer.clip?.let(clips::get) ?: return Layer.Picture(keys, file, layer.width, layer.height, layer.x, layer.y, layer.angle)
    return Layer.Still(keys, file, clip.placement, clip.colour)
  }

  /** The screen going off mid-export would let the system pause the work. */
  private fun keepScreenOn(on: Boolean) {
    val window = appContext.currentActivity?.window ?: return
    if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  /** Copies the film into Movies/MovieCrew. Android 10 and later need no permission for an app's own files. */
  private fun saveToGallery(file: File, name: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      throw error("ERR_GALLERY_UNSUPPORTED", "Saving to the gallery needs Android 10. Use Share instead.")
    }
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.Video.Media.DISPLAY_NAME, "$name.mp4")
      put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
      put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/MovieCrew")
      put(MediaStore.Video.Media.IS_PENDING, 1)
    }
    val entry = resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
      ?: throw error("ERR_GALLERY", "Couldn't save to the gallery.")
    try {
      val out = resolver.openOutputStream(entry) ?: throw error("ERR_GALLERY", "Couldn't save to the gallery.")
      out.use { sink -> file.inputStream().use { it.copyTo(sink) } }
      resolver.update(entry, ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }, null, null)
    } catch (e: Exception) {
      resolver.delete(entry, null, null)
      throw e
    }
  }

  /** Rounded down, as Media3 rounds frame times: a start rounded up would skip the frame it falls on. */
  private fun micros(seconds: Double) = (seconds * 1_000_000).toLong()
}
