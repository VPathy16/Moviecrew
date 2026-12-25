package app.moviecrew.filmvideo

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Runs on a device or emulator: ./gradlew :film-video:connectedDebugAndroidTest */
@RunWith(AndroidJUnit4::class)
class FilmVideoTest {
  private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext

  private fun asset(name: String): Uri {
    val file = File(context.cacheDir, name)
    InstrumentationRegistry.getInstrumentation().context.assets.open(name).use { source ->
      file.outputStream().use { source.copyTo(it) }
    }
    return Uri.fromFile(file)
  }

  private fun assertMostly(color: Int, bitmap: Bitmap?) {
    assertNotNull(bitmap)
    val pixel = bitmap!!.getPixel(bitmap.width / 2, bitmap.height / 2)
    val channels = listOf(Color.red(pixel), Color.green(pixel), Color.blue(pixel))
    val wanted = listOf(Color.red(color), Color.green(color), Color.blue(color))
    assertEquals("pixel was $channels", wanted.indexOf(wanted.max()), channels.indexOf(channels.max()))
  }

  private fun export(spec: ExportSpec, onStarted: (FilmExporter) -> Unit = {}): Result<File> {
    val done = CountDownLatch(1)
    var result: Result<File>? = null
    Handler(Looper.getMainLooper()).post {
      val exporter = FilmExporter(context, spec, onProgress = {}, onDone = {
        result = it
        done.countDown()
      })
      exporter.start()
      onStarted(exporter)
    }
    assertTrue("export timed out", done.await(10, TimeUnit.MINUTES))
    return result!!
  }

  private fun spec(name: String, vararg clips: ExportClip) =
    ExportSpec(clips.toList(), File(context.cacheDir, "exports/$name"), 320, 180, cover = true, videoBitrate = 500_000)

  @Test
  fun lastFrameIsNotTheKeyframe() {
    val clip = asset("red-then-blue.mp4")
    assertMostly(Color.RED, FrameGrabber.grab(context, clip, 0))
    assertMostly(Color.BLUE, FrameGrabber.grab(context, clip, 47 * 1_000_000L / 24))
    assertMostly(Color.BLUE, FrameGrabber.grab(context, clip, 2_100_000))
  }

  @Test
  fun joinsClipsOfDifferentShapesWithAndWithoutSound() {
    val film = export(
      spec(
        "joined.mp4",
        ExportClip(asset("green-silent.mp4"), 500_000, 1_500_000, mute = false),
        ExportClip(asset("red-then-blue.mp4"), 1_000_000, null, mute = false)
      )
    ).getOrThrow()
    val uri = Uri.fromFile(film)
    MediaMetadataRetriever().use {
      it.setDataSource(film.path)
      val ms = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong()
      assertTrue("lasted $ms ms", ms in 1_900..2_150)
      assertEquals("yes", it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO))
      assertEquals("320", it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH))
      assertEquals("180", it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT))
    }
    assertMostly(Color.GREEN, FrameGrabber.grab(context, uri, 500_000))
    assertMostly(Color.RED, FrameGrabber.grab(context, uri, 1_250_000))
    assertMostly(Color.BLUE, FrameGrabber.grab(context, uri, 1_800_000))
  }

  @Test
  fun joinsClipsThatAreAllSilent() {
    val clip = asset("green-silent.mp4")
    val film = export(spec("silent.mp4", ExportClip(clip, 0, 1_000_000, mute = false), ExportClip(clip, 1_000_000, null, mute = false))).getOrThrow()
    assertMostly(Color.GREEN, FrameGrabber.grab(context, Uri.fromFile(film), 1_500_000))
  }

  /** The way a phone's recording is sent to a video model: the middle of it, upright and silent. */
  @Test
  fun keepsPartOfATurnedRecording() {
    val clip = ExportClip(asset("turned.mp4"), 1_000_000, 3_000_000, mute = true)
    val part = export(ExportSpec(listOf(clip), File(context.cacheDir, "exports/part.mp4"), 180, 320, cover = true, videoBitrate = 500_000, upright = true)).getOrThrow()
    MediaMetadataRetriever().use {
      it.setDataSource(part.path)
      val ms = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong()
      assertTrue("lasted $ms ms", ms in 1_900..2_150)
      assertEquals("0", it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION))
      assertEquals("320", it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT))
    }
    val frame = FrameGrabber.grab(context, Uri.fromFile(part), 500_000)!!
    assertTrue("${frame.width}x${frame.height}", frame.height > frame.width)
    assertTrue(Color.red(frame.getPixel(frame.width / 4, frame.height / 2)) != Color.red(frame.getPixel(frame.width * 3 / 4, frame.height / 2)))
  }

  /** A red figure on green, with one half-green pixel column at its edge. */
  @Test
  fun cutsAFigureOffItsGround() {
    val picture = Bitmap.createBitmap(100, 60, Bitmap.Config.ARGB_8888)
    for (x in 0 until 100) for (y in 0 until 60) {
      picture.setPixel(x, y, if (y < 20 || x < 40) Color.rgb(20, 230, 30) else if (x == 40) Color.rgb(110, 180, 60) else Color.rgb(200, 40, 40))
    }
    val input = File(context.cacheDir, "figure.png").also { file -> file.outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    val output = File(context.cacheDir, "cut/figure.png")
    assertTrue(CutOut.cut(input, output, green = true))
    val cut = android.graphics.BitmapFactory.decodeFile(output.path)
    assertEquals(0, Color.alpha(cut.getPixel(10, 10)))
    assertEquals(Color.rgb(200, 40, 40), cut.getPixel(70, 40))
    val edge = cut.getPixel(40, 40)
    assertTrue("edge alpha ${Color.alpha(edge)}", Color.alpha(edge) in 1..254)
    assertTrue(Color.green(edge) <= Color.red(edge) + 2)
    assertFalse(CutOut.cut(input, output, green = false))
  }

  @Test
  fun cancellingLeavesNoFile() {
    val spec = spec("cancelled.mp4", ExportClip(asset("red-then-blue.mp4"), 0, null, mute = false))
    val result = export(spec) { it.cancel() }
    assertTrue(result.exceptionOrNull() is ExportCancelledException)
    assertFalse(spec.output.exists())
    assertFalse(File(spec.output.parentFile, "cancelled.mp4.part").exists())
  }
}
