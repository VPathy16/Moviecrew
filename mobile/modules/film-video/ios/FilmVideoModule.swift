import AVFoundation
import CoreImage
import ExpoModulesCore
import Photos
import UIKit

struct ClipRecord: Record {
  // Expo needs a starting value; a missing address is refused before it is used.
  @Field(.required) var uri: URL = URL(fileURLWithPath: "/")
  @Field var start: Double = 0
  @Field var end: Double?
  @Field var mute: Bool = false
  @Field var cover: Bool = true
  @Field var speed: Double = 1
  @Field var volume: Double = 1
  @Field var turns: Int = 0
  @Field var angle: Double = 0
  @Field var scale: Double = 1
  @Field var x: Double = 0
  @Field var y: Double = 0
  @Field var flip: Bool = false
  @Field var colour: [Double]?
}

struct LayerRecord: Record {
  @Field var keys: [[Double]] = []
  @Field var colour: String?
  @Field var uri: URL?
  @Field var clip: Int?
  @Field var width: Double = 0
  @Field var height: Double = 0
  @Field var x: Double = 0
  @Field var y: Double = 0
  @Field var angle: Double = 0

  func layer(over clips: [ExportClip]) throws -> Layer {
    let poses = keys.map { (at: $0[0], pose: Pose(opacity: $0[1], x: $0[2], scale: $0[3], cut: $0[4])) }
    if let colour { return Layer(keys: poses, content: .flat(CIColor(color: UIColor(css: colour)))) }
    guard let uri else { throw ExportError("A picture over the film is missing.") }
    guard let clip else {
      return Layer(keys: poses, content: .picture(uri, size: CGSize(width: width, height: height), x: x, y: y, angle: angle))
    }
    return Layer(keys: poses, content: .still(uri, clips[clip].placement, clips[clip].colour))
  }
}

struct MusicRecord: Record {
  @Field(.required) var uri: URL = URL(fileURLWithPath: "/")
  @Field var start: Double = 0
  @Field var length: Double = 0
  @Field var volume: Double = 1
  @Field var fade: Double = 0
}

struct TitleRecord: Record {
  @Field var text: String = ""
  @Field var font: URL?
  @Field var size: Double = 0
  @Field var pitch: Double = 1
  @Field var ink: String = "#FFFFFF"
  @Field var ground: String?
  @Field var shadow: Bool = false
  @Field var maxWidth: Double = 0
  @Field var detail: Double = 1
}

struct ExportRecord: Record {
  @Field var clips: [ClipRecord] = []
  @Field var layers: [LayerRecord] = []
  @Field var music: MusicRecord?
  @Field(.required) var output: URL = URL(fileURLWithPath: "/")
  @Field var width: Int = 0
  @Field var height: Int = 0
  @Field var videoBitrate: Int = 0
}

public class FilmVideoModule: Module {
  /// Touched on the main actor only.
  @MainActor private var exporter: FilmExporter?

  public func definition() -> ModuleDefinition {
    Name("FilmVideo")

    Events("onExportProgress")

    AsyncFunction("frameAt") { (uri: URL, seconds: Double, maxSide: Int?, quality: Double) async throws -> String in
      let generator = AVAssetImageGenerator(asset: AVURLAsset(url: uri))
      generator.appliesPreferredTrackTransform = true
      // The exact frame, not the nearest keyframe; a little slack before it covers a time past the last frame.
      generator.requestedTimeToleranceBefore = CMTime(value: 1, timescale: 24)
      generator.requestedTimeToleranceAfter = .zero
      if let maxSide { generator.maximumSize = CGSize(width: maxSide, height: maxSide) }
      let (image, _) = try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 90_000))
      guard let data = UIImage(cgImage: image).jpegData(compressionQuality: quality) else {
        throw Exception(name: "ERR_FRAME", description: "Couldn't read a frame from this video.")
      }
      return try self.keep(data, as: "jpg").absoluteString
    }

    AsyncFunction("drawTitle") { (title: TitleRecord) throws -> [String: Any] in
      let (png, size) = Titles.draw(
        TitleSpec(
          text: title.text,
          font: title.font,
          size: title.size,
          pitch: title.pitch,
          ink: UIColor(css: title.ink),
          ground: title.ground.map { UIColor(css: $0) },
          shadow: title.shadow,
          maxWidth: title.maxWidth,
          detail: title.detail
        )
      )
      return ["uri": try self.keep(png, as: "png").absoluteString, "width": size.width, "height": size.height]
    }

    AsyncFunction("cutOut") { (uri: URL, output: URL, ground: String) throws -> Bool in
      try CutOut.cut(input: uri, output: output, green: ground == "green")
    }

    AsyncFunction("exportFilm") { (request: ExportRecord) async throws -> String in
      let clips = request.clips.map {
        ExportClip(
          url: $0.uri,
          start: $0.start,
          end: $0.end,
          mute: $0.mute,
          speed: $0.speed,
          volume: Float($0.volume),
          placement: Placement(cover: $0.cover, turns: $0.turns, angle: $0.angle, scale: $0.scale, x: $0.x, y: $0.y, flip: $0.flip),
          colour: $0.colour
        )
      }
      let spec = ExportSpec(
        clips: clips,
        layers: try request.layers.map { try $0.layer(over: clips) },
        music: request.music.map { ExportMusic(url: $0.uri, start: $0.start, length: $0.length, volume: Float($0.volume), fade: $0.fade) },
        output: request.output,
        size: CGSize(width: request.width, height: request.height),
        videoBitrate: request.videoBitrate
      )
      let exporter = FilmExporter(spec: spec) { [weak self] fraction in
        self?.sendEvent("onExportProgress", ["fraction": fraction])
      }
      try await self.begin(exporter)
      do {
        let url = try await exporter.run()
        await self.end()
        return url.absoluteString
      } catch {
        await self.end()
        if error is CancellationError {
          throw Exception(name: "ExportCancelled", description: "Export cancelled.", code: "ERR_EXPORT_CANCELLED")
        }
        throw Exception(name: "ExportFailed", description: error.localizedDescription, code: "ERR_EXPORT")
      }
    }

    AsyncFunction("cancelExport") { () async in
      await self.stop()
    }

    AsyncFunction("saveToGallery") { (uri: URL, _: String) async throws in
      let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
      guard status == .authorized || status == .limited else {
        throw Exception(name: "GalleryDenied", description: "Allow MovieCrew to add to Photos in Settings, or use Share.", code: "ERR_GALLERY")
      }
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: uri)
      }
    }
  }

  /// Writes a picture where the phone may clear it away again.
  private func keep(_ data: Data, as ending: String) throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("film-video", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appendingPathComponent("\(UUID().uuidString).\(ending)")
    try data.write(to: file, options: .atomic)
    return file
  }

  @MainActor private func begin(_ next: FilmExporter) throws {
    guard exporter == nil else {
      throw Exception(name: "ExportBusy", description: "Another export is still running.", code: "ERR_EXPORT_BUSY")
    }
    exporter = next
    UIApplication.shared.isIdleTimerDisabled = true
  }

  @MainActor private func end() {
    exporter = nil
    UIApplication.shared.isIdleTimerDisabled = false
  }

  @MainActor private func stop() {
    exporter?.cancel()
  }
}
