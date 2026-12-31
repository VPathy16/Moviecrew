package app.moviecrew.filmvideo

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaExtractor
import android.media.MediaFormat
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
    ExportSpec(clips.toList(), File(context.cacheDir, "exports/$name"), 320, 180, videoBitrate = 500_000)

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
      assertTrue("lasted $ms ms", ms in 1_900..2_100)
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
    val part = export(ExportSpec(listOf(clip), File(context.cacheDir, "exports/part.mp4"), 180, 320, videoBitrate = 500_000, upright = true)).getOrThrow()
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

  private fun still(name: String, clip: ExportClip): Bitmap =
    FrameGrabber.grab(context, Uri.fromFile(export(spec(name, clip)).getOrThrow()), 300_000)!!

  private fun Bitmap.at(x: Float, y: Float) = getPixel((x * width).toInt(), (y * height).toInt())
  private fun assertBlack(pixel: Int) = assertTrue("pixel was ${Integer.toHexString(pixel)}", maxOf(Color.red(pixel), Color.green(pixel), Color.blue(pixel)) < 40)

  @Test
  fun putsASmallerPictureWhereItWasDragged() {
    val clip = ExportClip(asset("green-silent.mp4"), 0, 700_000, mute = true, placement = Placement(scale = 0.4f, x = 0.25f, y = -0.25f))
    val frame = still("moved.mp4", clip)
    assertTrue(Color.green(frame.at(0.75f, 0.25f)) > 100)
    assertBlack(frame.at(0.25f, 0.75f))
    assertBlack(frame.at(0.25f, 0.25f))
    assertBlack(frame.at(0.75f, 0.75f))
  }

  /** The recording's left and right differ, so a clockwise quarter turn puts its left on top, and mirroring first its right. */
  @Test
  fun turnsClockwiseAndMirrors() {
    val whole = Placement(cover = false)
    val upright = still("upright.mp4", ExportClip(asset("turned.mp4"), 0, 700_000, mute = true, placement = whole))
    val left = Color.red(upright.at(0.45f, 0.5f))
    val right = Color.red(upright.at(0.55f, 0.5f))
    assertTrue("left $left right $right", kotlin.math.abs(left - right) > 60)
    assertBlack(upright.at(0.1f, 0.5f))
    for (placement in listOf(whole.copy(turns = 1), whole.copy(angle = 90f), whole.copy(turns = 1, flip = true))) {
      val frame = still("turn.mp4", ExportClip(asset("turned.mp4"), 0, 700_000, mute = true, placement = placement))
      val (top, bottom) = if (placement.flip) right to left else left to right
      assertEquals("$placement", top.toFloat(), Color.red(frame.at(0.5f, 0.3f)).toFloat(), 40f)
      assertEquals("$placement", bottom.toFloat(), Color.red(frame.at(0.5f, 0.7f)).toFloat(), 40f)
    }
  }

  @Test
  fun changesSpeedLoudnessAndColour() {
    val grey = listOf(0.213f, 0.715f, 0.072f, 0f, 0.213f, 0.715f, 0.072f, 0f, 0.213f, 0.715f, 0.072f, 0f)
    val fast = ExportClip(asset("red-then-blue.mp4"), 0, 2_000_000, mute = false, speed = 2f, volume = 0.5f, colour = grey)
    val film = export(spec("fast.mp4", fast, fast.copy(speed = 0.5f, endUs = 500_000))).getOrThrow()
    MediaMetadataRetriever().use {
      it.setDataSource(film.path)
      val ms = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong()
      assertTrue("lasted $ms ms", ms in 1_900..2_150)
      assertEquals("yes", it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO))
    }
    // Every frame of both: 48 at twice the speed, then 12 at half. The last ones are stored after the frame at the cut.
    val times = MediaExtractor().run {
      setDataSource(film.path)
      selectTrack((0 until trackCount).first { getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith("video/") })
      generateSequence { sampleTime.takeIf { it >= 0 }?.also { advance() } }.toList().sorted().also { release() }
    }
    assertEquals(60, times.size)
    assertEquals(1_000_000f, times[48].toFloat(), 1_000f)
    assertEquals(1_916_667f, times.last().toFloat(), 1_000f)
    // CSS gives red 21 percent of full and blue 7. Red, blue at twice the speed, then the slow red clip from one second in.
    for ((timeUs, grey) in listOf(300_000L to 54f, 800_000L to 18f, 1_300_000L to 54f, 1_800_000L to 54f)) {
      val pixel = FrameGrabber.grab(context, Uri.fromFile(film), timeUs)!!.at(0.5f, 0.5f)
      assertEquals(Color.red(pixel).toFloat(), Color.green(pixel).toFloat(), 12f)
      assertEquals("at $timeUs", grey, Color.red(pixel).toFloat(), 15f)
    }
  }

  private val shown = Pose(opacity = 1f, x = 0f, scale = 1f, cut = 0f)
  private fun assertNear(message: String, wanted: Int, got: Int, slack: Float = 14f) {
    for (channel in listOf(Color::red, Color::green, Color::blue)) assertEquals(message, channel(wanted).toFloat(), channel(got).toFloat(), slack)
  }

  private fun picture(name: String, bitmap: Bitmap) = File(context.cacheDir, name).also { Titles.save(bitmap, it) }

  /** The first clip's last frame is held over the second: whole at the cut, half gone midway and gone when its time is up. */
  @Test
  fun carriesOneClipIntoTheNext() {
    val half = Placement(scale = 0.5f, x = 0.2f)
    val tint = listOf(0.8f, 0f, 0f, 0.1f, 0f, 0.8f, 0f, 0.1f, 0f, 0f, 0.8f, 0.1f)
    val green = ExportClip(asset("green-silent.mp4"), 0, 1_000_000, mute = true, placement = half, colour = tint)
    val red = ExportClip(asset("red-then-blue.mp4"), 0, 1_000_000, mute = true)
    val held = picture("held.png", FrameGrabber.grab(context, green.uri, 958_333)!!)
    val wipe = listOf(LayerKey(1.0, shown), LayerKey(1.5, shown.copy(cut = 1f)))
    val film = export(spec("wipe.mp4", green, red).copy(layers = listOf(Layer.Still(wipe, held, half, tint)))).getOrThrow()
    fun at(us: Long) = FrameGrabber.grab(context, Uri.fromFile(film), us)!!
    val before = at(916_667)
    val cut = at(1_000_000)
    val middle = at(1_250_000)
    for ((x, y) in listOf(0.7f to 0.5f, 0.1f to 0.5f, 0.7f to 0.1f)) assertNear("at the cut, $x $y", before.at(x, y), cut.at(x, y))
    assertMostly(Color.RED, Bitmap.createBitmap(middle, 0, 0, middle.width / 3, middle.height))
    assertNear("not wiped yet", before.at(0.8f, 0.5f), middle.at(0.8f, 0.5f))
    assertMostly(Color.RED, at(1_600_000))
  }

  @Test
  fun writesTitlesAndDipsToBlack() {
    val clip = ExportClip(asset("red-then-blue.mp4"), 0, 1_000_000, mute = true)
    val block = Titles.draw(TitleSpec("I I", null, 100f, 1.1f, Color.BLUE, colourOf("#00FF00"), shadow = false, maxWidth = 900f, detail = 2f))
    val title = Layer.Picture(listOf(LayerKey(0.0, shown), LayerKey(0.5, shown)), picture("title.png", block), 80f, 40f, 0.25f, -0.25f, 0f)
    val dip = Layer.Flat(listOf(LayerKey(0.5, shown.copy(opacity = 0f)), LayerKey(0.75, shown), LayerKey(1.0, shown)), Color.BLACK)
    val film = export(spec("title.mp4", clip).copy(layers = listOf(dip, title))).getOrThrow()
    val early = FrameGrabber.grab(context, Uri.fromFile(film), 250_000)!!
    // Its corners are ground: 80 by 40 about (240, 45).
    for ((x, y) in listOf(206 to 30, 274 to 30, 206 to 60, 274 to 60)) assertTrue("$x $y", Color.green(early.getPixel(x, y)) > 180)
    for ((x, y) in listOf(190 to 45, 290 to 45, 240 to 80)) assertTrue("$x $y", Color.red(early.getPixel(x, y)) > 150)
    assertBlack(FrameGrabber.grab(context, Uri.fromFile(film), 875_000)!!.at(0.5f, 0.5f))
  }

  @Test
  fun wrapsATitleAndKeepsItsWordsWhole() {
    val one = Titles.draw(TitleSpec("RAIN", null, 100f, 1.1f, Color.WHITE, null, shadow = true, maxWidth = 900f, detail = 1f))
    val three = Titles.draw(TitleSpec("RAIN RAIN\nRAIN", null, 100f, 1.1f, Color.WHITE, null, shadow = true, maxWidth = 320f, detail = 1f))
    assertEquals(one.width.toFloat(), three.width.toFloat(), 2f)
    assertEquals(one.height + 220f, three.height.toFloat(), 2f)
    assertEquals(Color.argb(0x80, 1, 2, 3), colourOf("#01020380"))
  }

  /** A steady tone, as a WAV file. */
  private fun song(rate: Int, seconds: Int): Uri {
    val sound = java.nio.ByteBuffer.allocate(44 + rate * seconds * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
    sound.put("RIFF".toByteArray()).putInt(sound.capacity() - 8).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
    sound.putInt(rate).putInt(rate * 2).putShort(2).putShort(16).put("data".toByteArray()).putInt(rate * seconds * 2)
    for (i in 0 until rate * seconds) sound.putShort((16_000 * kotlin.math.sin(i * 2 * Math.PI * 440 / rate)).toInt().toShort())
    return Uri.fromFile(File(context.cacheDir, "song.wav").also { it.writeBytes(sound.array()) })
  }

  /** The loudest sample in each tenth of a second. */
  private fun peaks(film: File): List<Int> {
    val extractor = MediaExtractor().apply { setDataSource(film.path) }
    val track = (0 until extractor.trackCount).first { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!!.startsWith("audio/") }
    val format = extractor.getTrackFormat(track)
    extractor.selectTrack(track)
    val codec = android.media.MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!).apply { configure(format, null, null, 0); start() }
    val samples = format.getInteger(MediaFormat.KEY_SAMPLE_RATE) * format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) / 10
    val heard = mutableListOf<Short>()
    val info = android.media.MediaCodec.BufferInfo()
    var fed = false
    while (info.flags and android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM == 0) {
      val slot = if (fed) -1 else codec.dequeueInputBuffer(10_000)
      if (slot >= 0) {
        val size = extractor.readSampleData(codec.getInputBuffer(slot)!!, 0)
        fed = size < 0
        codec.queueInputBuffer(slot, 0, maxOf(0, size), maxOf(0, extractor.sampleTime), if (fed) android.media.MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
        extractor.advance()
      }
      val out = codec.dequeueOutputBuffer(info, 10_000)
      if (out >= 0) {
        val pcm = codec.getOutputBuffer(out)!!.asShortBuffer()
        while (pcm.hasRemaining()) heard.add(pcm.get())
        codec.releaseOutputBuffer(out, false)
      }
    }
    codec.release()
    extractor.release()
    return heard.chunked(samples) { part -> part.maxOf { kotlin.math.abs(it.toInt()) } }
  }

  /** Half as loud, coming and going over half a second, and over before the film is. */
  @Test
  fun putsASongUnderTheFilm() {
    val clip = ExportClip(asset("green-silent.mp4"), 0, 2_000_000, mute = true)
    val music = ExportMusic(song(44_100, 3), 1_000_000, 1_500_000, volume = 0.5f, fadeUs = 500_000)
    val film = export(spec("song.mp4", clip).copy(music = music)).getOrThrow()
    val loud = peaks(film)
    assertTrue("$loud", loud[0] < 3_000)
    assertEquals("$loud", 8_000f, loud[8].toFloat(), 1_500f)
    assertTrue("$loud", loud[13] in 500..5_500)
    assertTrue("$loud", loud[18] < 300)
    assertMostly(Color.GREEN, FrameGrabber.grab(context, Uri.fromFile(film), 1_500_000))
    MediaMetadataRetriever().use {
      it.setDataSource(film.path)
      assertTrue(it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong() in 1_900..2_150)
    }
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
