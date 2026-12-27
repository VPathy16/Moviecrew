import AVFoundation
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

struct ExportRecord: Record {
  @Field var clips: [ClipRecord] = []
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
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent("film-video", isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let file = folder.appendingPathComponent("\(UUID().uuidString).jpg")
      try data.write(to: file, options: .atomic)
      return file.absoluteString
    }

    AsyncFunction("cutOut") { (uri: URL, output: URL, ground: String) throws -> Bool in
      try CutOut.cut(input: uri, output: output, green: ground == "green")
    }

    AsyncFunction("exportFilm") { (request: ExportRecord) async throws -> String in
      let spec = ExportSpec(
        clips: request.clips.map {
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
        },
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
