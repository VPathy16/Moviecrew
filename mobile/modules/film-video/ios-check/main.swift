// Saves films on an iPhone simulator and looks at what came out, as FilmVideoTest.kt does on Android.
// Built and run by .github/workflows/phone.yml, on its own so that it needs none of the app:
//   main <folder with the test videos> <folder to write to>
import AVFoundation
import UIKit

let videos = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let out = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
var failures = 0

func check(_ ok: Bool, _ what: String) {
  print(ok ? "ok   " : "FAIL ", what)
  if !ok { failures += 1 }
}

typealias Pixel = (red: Int, green: Int, blue: Int)

func frame(_ film: URL, _ seconds: Double) async throws -> CGImage {
  let generator = AVAssetImageGenerator(asset: AVURLAsset(url: film))
  generator.appliesPreferredTrackTransform = true
  generator.requestedTimeToleranceBefore = CMTime(value: 1, timescale: 24)
  generator.requestedTimeToleranceAfter = .zero
  return try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 90_000)).image
}

/// The pixel this far across and down.
func pixel(_ image: CGImage, _ x: Double, _ y: Double) -> Pixel {
  var bytes = [UInt8](repeating: 0, count: 4)
  let context = CGContext(data: &bytes, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  let (width, height) = (Double(image.width), Double(image.height))
  context.draw(image, in: CGRect(x: -(x * width).rounded(.down), y: -((1 - y) * height).rounded(.down), width: width, height: height))
  return (Int(bytes[0]), Int(bytes[1]), Int(bytes[2]))
}

func near(_ a: Pixel, _ b: Pixel, _ slack: Int = 16) -> Bool {
  abs(a.red - b.red) <= slack && abs(a.green - b.green) <= slack && abs(a.blue - b.blue) <= slack
}

func clip(_ name: String, _ start: Double, _ end: Double, mute: Bool = true, speed: Double = 1, placement: Placement = whole, colour: [Double]? = nil) -> ExportClip {
  ExportClip(url: videos.appendingPathComponent(name), start: start, end: end, mute: mute, speed: speed, volume: 1, placement: placement, colour: colour)
}

let whole = Placement(cover: true, turns: 0, angle: 0, scale: 1, x: 0, y: 0, flip: false)
let shown = Pose(opacity: 1, x: 0, scale: 1, cut: 0)

func export(_ name: String, _ clips: [ExportClip], layers: [Layer] = [], music: ExportMusic? = nil) async throws -> URL {
  let spec = ExportSpec(clips: clips, layers: layers, music: music, output: out.appendingPathComponent(name), size: CGSize(width: 320, height: 180), videoBitrate: 500_000)
  return try await FilmExporter(spec: spec) { _ in }.run()
}

/// The clip before is held over the next one, matching its own last frame, and is wiped away.
func carriesOneClipIntoTheNext() async throws {
  let half = Placement(cover: true, turns: 0, angle: 0, scale: 0.5, x: 0.2, y: 0, flip: false)
  let tint = [0.8, 0, 0, 0.1, 0, 0.8, 0, 0.1, 0, 0, 0.8, 0.1]
  let held = out.appendingPathComponent("held.jpg")
  try UIImage(cgImage: try await frame(videos.appendingPathComponent("green-silent.mp4"), 23.25 / 24)).jpegData(compressionQuality: 0.95)!.write(to: held)
  let gone = Pose(opacity: 1, x: 0, scale: 1, cut: 1)
  let film = try await export("wipe.mp4", [clip("green-silent.mp4", 0, 1, placement: half, colour: tint), clip("red-then-blue.mp4", 0, 1)],
                              layers: [Layer(keys: [(1, shown), (1.5, gone)], content: .still(held, half, tint))])
  let (before, cut, middle) = (try await frame(film, 0.93), try await frame(film, 1.01), try await frame(film, 1.26))
  for (x, y) in [(0.7, 0.5), (0.1, 0.5), (0.7, 0.1)] {
    check(near(pixel(before, x, y), pixel(cut, x, y)), "held frame matches the clip at \(x) \(y): \(pixel(before, x, y)) \(pixel(cut, x, y))")
  }
  check(pixel(middle, 0.2, 0.5).red > 150, "wiped on the left: \(pixel(middle, 0.2, 0.5))")
  check(near(pixel(before, 0.8, 0.5), pixel(middle, 0.8, 0.5)), "not yet on the right: \(pixel(middle, 0.8, 0.5))")
  let after = pixel(try await frame(film, 1.6), 0.7, 0.5)
  check(after.red > 150 && after.green < 90, "gone afterwards: \(after)")
}

func writesTitlesAndDipsToBlack() async throws {
  let (png, size) = Titles.draw(TitleSpec(text: "I I", font: nil, size: 100, pitch: 1.1, ink: .blue, ground: UIColor(css: "#00FF00"), shadow: false, maxWidth: 900, detail: 2))
  let picture = out.appendingPathComponent("title.png")
  try png.write(to: picture)
  let read = UIImage(contentsOfFile: picture.path)!.cgImage!
  check(abs(Double(read.width) - size.width * 2) < 2, "a title is drawn at its detail: \(read.width) for \(size.width)")
  let title = Layer(keys: [(0, shown), (0.5, shown)], content: .picture(picture, size: CGSize(width: 80, height: 40), x: 0.25, y: -0.25, angle: 0))
  let clear = Pose(opacity: 0, x: 0, scale: 1, cut: 0)
  let dip = Layer(keys: [(0.5, clear), (0.75, shown), (1, shown)], content: .flat(CIColor(color: UIColor(css: "#000000"))))
  let film = try await export("title.mp4", [clip("red-then-blue.mp4", 0, 1)], layers: [dip, title])
  let early = try await frame(film, 0.26)
  for (x, y) in [(206.0, 30.0), (274, 30), (206, 60), (274, 60)] { check(pixel(early, x / 320, y / 180).green > 180, "title at \(x) \(y): \(pixel(early, x / 320, y / 180))") }
  for (x, y) in [(190.0, 45.0), (290, 45), (240, 80)] { check(pixel(early, x / 320, y / 180).red > 150, "no title at \(x) \(y): \(pixel(early, x / 320, y / 180))") }
  let dark = pixel(try await frame(film, 0.88), 0.5, 0.5)
  check(max(dark.red, dark.green, dark.blue) < 40, "black: \(dark)")
}

func wrapsATitle() {
  func draw(_ text: String, _ width: CGFloat) -> CGSize {
    Titles.draw(TitleSpec(text: text, font: nil, size: 100, pitch: 1.1, ink: .white, ground: nil, shadow: true, maxWidth: width, detail: 1)).size
  }
  let (one, three) = (draw("RAIN", 900), draw("RAIN RAIN\nRAIN", 340))
  check(abs(one.width - three.width) < 3 && abs(one.height + 220 - three.height) < 3, "three lines of one word: \(one) \(three)")
}

/// The loudest sample in each tenth of a second, on either side: put together as one, two alike sides read louder than each is.
func peaks(_ film: URL) async throws -> [Int] {
  let asset = AVURLAsset(url: film)
  let reader = try AVAssetReader(asset: asset)
  let output = AVAssetReaderTrackOutput(track: try await asset.loadTracks(withMediaType: .audio).first!, outputSettings: [
    AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
    AVLinearPCMIsNonInterleaved: false, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 2
  ])
  reader.add(output)
  reader.startReading()
  var samples: [Int16] = []
  while let buffer = output.copyNextSampleBuffer(), let block = CMSampleBufferGetDataBuffer(buffer) {
    var part = [Int16](repeating: 0, count: CMBlockBufferGetDataLength(block) / 2)
    CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: part.count * 2, destination: &part)
    samples += part
  }
  return stride(from: 0, to: samples.count, by: 9_600).map { start in samples[start..<min(samples.count, start + 9_600)].map { abs(Int($0)) }.max() ?? 0 }
}

/// Half as loud, coming and going over half a second, and over before the film is.
func putsASongUnderTheFilm() async throws {
  let song = out.appendingPathComponent("song.wav")
  let rate = 44_100
  var wav = Data("RIFF".utf8)
  func add<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { wav.append(contentsOf: $0) } }
  add(UInt32(36 + rate * 6)); wav.append(Data("WAVEfmt ".utf8)); add(UInt32(16)); add(UInt16(1)); add(UInt16(1))
  add(UInt32(rate)); add(UInt32(rate * 2)); add(UInt16(2)); add(UInt16(16)); wav.append(Data("data".utf8)); add(UInt32(rate * 6))
  for i in 0..<rate * 3 { add(Int16(16_000 * sin(Double(i) * 2 * .pi * 440 / Double(rate)))) }
  try wav.write(to: song)
  let music = ExportMusic(url: song, start: 1, length: 1.5, volume: 0.5, fade: 0.5)
  let loud = try await peaks(try await export("song.mp4", [clip("green-silent.mp4", 0, 2)], music: music))
  check(loud[0] < 3_000 && abs(loud[8] - 8_000) < 1_500 && (500...5_500).contains(loud[13]), "comes and goes: \(loud)")
  check(loud.count < 17 || loud[17] < 300, "over before the film")
}

/// The clips' own picture and sound, with nothing over them, still come out at the right length.
func joinsAtSpeed() async throws {
  let film = try await export("speed.mp4", [clip("red-then-blue.mp4", 0, 2, mute: false, speed: 2), clip("green-silent.mp4", 0, 1, mute: false)])
  let seconds = try await AVURLAsset(url: film).load(.duration).seconds
  check(abs(seconds - 2) < 0.1, "lasts \(seconds)")
  check(pixel(try await frame(film, 1.5), 0.5, 0.5).green > 100, "the second clip follows")
}

do {
  try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
  try await joinsAtSpeed()
  try await carriesOneClipIntoTheNext()
  try await writesTitlesAndDipsToBlack()
  wrapsATitle()
  try await putsASongUnderTheFilm()
} catch {
  check(false, "stopped: \(error)")
}
print(failures == 0 ? "All good" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
