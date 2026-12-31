import AVFoundation

/// One stretch of a video file. A nil end plays to the end of the file.
struct ExportClip {
  let url: URL
  let start: Double
  let end: Double?
  let mute: Bool
  /// How many times faster it plays. The sound keeps its pitch.
  let speed: Double
  /// A multiple of the clip's own loudness.
  let volume: Float
  let placement: Placement
  /// Three rows of four, for colours from 0 to 1. Nil leaves them alone.
  let colour: [Double]?
}

/// A song under the film, in seconds.
struct ExportMusic {
  let url: URL
  let start: Double
  let length: Double
  let volume: Float
  let fade: Double
}

struct ExportSpec {
  let clips: [ExportClip]
  /// The first is drawn first.
  let layers: [Layer]
  let music: ExportMusic?
  let output: URL
  let size: CGSize
  let videoBitrate: Int
}

struct ExportError: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

/// Joins clips into one H.264 and AAC MP4. The clips are laid end to end in
/// an AVMutableComposition, then read back, scaled to the film's frame and
/// encoded at the bitrate asked for.
final class FilmExporter {
  private let spec: ExportSpec
  private let onProgress: (Double) -> Void
  private let lock = NSLock()
  private var cancelled = false
  private var reader: AVAssetReader?
  private var writer: AVAssetWriter?

  init(spec: ExportSpec, onProgress: @escaping (Double) -> Void) {
    self.spec = spec
    self.onProgress = onProgress
  }

  func cancel() {
    lock.lock()
    defer { lock.unlock() }
    cancelled = true
    reader?.cancelReading()
  }

  private var isCancelled: Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelled
  }

  func run() async throws -> URL {
    // Written beside the final file and moved at the end, so a broken export never looks finished.
    let partial = spec.output.deletingPathExtension().appendingPathExtension("part.mp4")
    let files = FileManager.default
    try files.createDirectory(at: spec.output.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? files.removeItem(at: partial)
    do {
      try await encode(to: partial)
      if isCancelled { throw CancellationError() }
      try? files.removeItem(at: spec.output)
      try files.moveItem(at: partial, to: spec.output)
      return spec.output
    } catch {
      try? files.removeItem(at: partial)
      throw isCancelled ? CancellationError() : error
    }
  }

  private func encode(to url: URL) async throws {
    let (composition, videoComposition, audioMix) = try await assemble()
    let duration = composition.duration.seconds

    let reader = try AVAssetReader(asset: composition)
    let videoOutput = AVAssetReaderVideoCompositionOutput(
      videoTracks: composition.tracks(withMediaType: .video),
      videoSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
    )
    videoOutput.videoComposition = videoComposition
    videoOutput.alwaysCopiesSampleData = false
    reader.add(videoOutput)

    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    writer.shouldOptimizeForNetworkUse = true
    let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: Int(spec.size.width),
      AVVideoHeightKey: Int(spec.size.height),
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: spec.videoBitrate,
        AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel
      ]
    ])
    videoInput.expectsMediaDataInRealTime = false
    writer.add(videoInput)

    var audio: (AVAssetReaderOutput, AVAssetWriterInput)?
    let audioTracks = composition.tracks(withMediaType: .audio)
    if !audioTracks.isEmpty {
      let output = AVAssetReaderAudioMixOutput(audioTracks: audioTracks, audioSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: 48_000,
        AVNumberOfChannelsKey: 2,
        AVLinearPCMBitDepthKey: 16,
        AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsNonInterleaved: false
      ])
      output.audioMix = audioMix
      output.audioTimePitchAlgorithm = .spectral
      reader.add(output)
      let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 48_000,
        AVNumberOfChannelsKey: 2,
        AVEncoderBitRateKey: 192_000
      ])
      input.expectsMediaDataInRealTime = false
      writer.add(input)
      audio = (output, input)
    }

    lock.lock()
    let stop = cancelled
    self.reader = reader
    self.writer = writer
    lock.unlock()
    if stop { throw CancellationError() }

    guard reader.startReading() else { throw reader.error ?? ExportError("Couldn't read the clips.") }
    guard writer.startWriting() else { throw writer.error ?? ExportError("Couldn't write the film.") }
    writer.startSession(atSourceTime: .zero)

    await withTaskGroup(of: Void.self) { group in
      group.addTask {
        await self.pump(videoOutput, into: videoInput, label: "video") { time in
          if duration > 0 { self.onProgress(min(1, time / duration)) }
        }
      }
      if let (output, input) = audio {
        group.addTask { await self.pump(output, into: input, label: "audio") }
      }
    }

    if isCancelled || reader.status != .completed {
      writer.cancelWriting()
      throw reader.error ?? ExportError("The export stopped before the end.")
    }
    await writer.finishWriting()
    guard writer.status == .completed else { throw writer.error ?? ExportError("Couldn't finish the film.") }
  }

  private func pump(
    _ output: AVAssetReaderOutput,
    into input: AVAssetWriterInput,
    label: String,
    onTime: ((Double) -> Void)? = nil
  ) async {
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
      var ended = false
      input.requestMediaDataWhenReady(on: DispatchQueue(label: "app.moviecrew.export.\(label)")) {
        while !ended && input.isReadyForMoreMediaData {
          if let sample = output.copyNextSampleBuffer(), input.append(sample) {
            onTime?(CMSampleBufferGetPresentationTimeStamp(sample).seconds)
          } else {
            ended = true
            input.markAsFinished()
            done.resume()
          }
        }
      }
    }
  }

  /// Lays the clips end to end. A clip without sound leaves a silent gap of its own length.
  private func assemble() async throws -> (AVMutableComposition, AVMutableVideoComposition, AVMutableAudioMix?) {
    let composition = AVMutableComposition()
    guard let video = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else {
      throw ExportError("Couldn't prepare the film.")
    }
    var sound: AVMutableCompositionTrack?
    var instructions: [any AVVideoCompositionInstructionProtocol] = []
    var loudness: [(CMTime, Float)] = []
    // Worked out here only when a clip is recoloured or something lies over the film.
    let drawn = !spec.layers.isEmpty || spec.clips.contains { $0.colour != nil }
    let layers = try spec.layers.map { try ReadyLayer($0, frame: spec.size) }
    var cursor = CMTime.zero

    for clip in spec.clips {
      let asset = AVURLAsset(url: clip.url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
      guard let source = try await asset.loadTracks(withMediaType: .video).first else {
        throw ExportError("A clip on the timeline has no picture.")
      }
      let (available, natural, transform) = try await source.load(.timeRange, .naturalSize, .preferredTransform)
      let start = CMTime(seconds: clip.start, preferredTimescale: 90_000)
      let end = CMTimeMinimum(clip.end.map { CMTime(seconds: $0, preferredTimescale: 90_000) } ?? available.end, available.end)
      guard end > start else { throw ExportError("A clip on the timeline is empty.") }
      let range = CMTimeRange(start: start, end: end)
      try video.insertTimeRange(range, of: source, at: cursor)

      if !clip.mute, let voice = try await asset.loadTracks(withMediaType: .audio).first {
        if sound == nil { sound = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) }
        let heard = CMTimeRangeGetIntersection(range, otherRange: try await voice.load(.timeRange))
        if heard.duration > .zero {
          try sound?.insertTimeRange(heard, of: voice, at: cursor + (heard.start - range.start))
        }
      }

      var length = range.duration
      if clip.speed != 1 {
        length = CMTimeMultiplyByFloat64(length, multiplier: 1 / clip.speed)
        let filmed = CMTimeRange(start: cursor, duration: range.duration)
        video.scaleTimeRange(filmed, toDuration: length)
        // Sound that ends early leaves the track short, and scaling the rest of the range would fail.
        if let sound {
          let heard = CMTimeRangeGetIntersection(filmed, otherRange: CMTimeRange(start: .zero, end: sound.timeRange.end))
          if heard.duration > .zero {
            sound.scaleTimeRange(heard, toDuration: CMTimeMultiplyByFloat64(heard.duration, multiplier: 1 / clip.speed))
          }
        }
      }
      loudness.append((cursor, clip.volume))

      let time = CMTimeRange(start: cursor, duration: length)
      let place = clip.placement.transform(natural: natural, upright: transform, frame: spec.size)
      if drawn {
        instructions.append(FilmInstruction(timeRange: time, track: video.trackID, place: place, colour: clip.colour, layers: layers))
      } else {
        let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: video)
        layer.setTransform(place, at: cursor)
        let instruction = AVMutableVideoCompositionInstruction()
        instruction.timeRange = time
        instruction.layerInstructions = [layer]
        instructions.append(instruction)
      }
      cursor = cursor + length
    }

    var mixed: [AVAudioMixInputParameters] = []
    if let sound, loudness.contains(where: { $0.1 != 1 }) {
      let levels = AVMutableAudioMixInputParameters(track: sound)
      for (time, volume) in loudness { levels.setVolume(volume, at: time) }
      mixed.append(levels)
    }
    if let music = spec.music { mixed.append(try await lay(music, under: composition)) }
    var audioMix: AVMutableAudioMix?
    if !mixed.isEmpty {
      audioMix = AVMutableAudioMix()
      audioMix?.inputParameters = mixed
    }

    let videoComposition = AVMutableVideoComposition()
    if drawn { videoComposition.customVideoCompositorClass = FilmCompositor.self }
    videoComposition.instructions = instructions
    videoComposition.renderSize = spec.size
    videoComposition.frameDuration = CMTime(value: 1, timescale: 24)
    return (composition, videoComposition, audioMix)
  }

  /// Puts the song on a track of its own, coming and going as asked.
  private func lay(_ music: ExportMusic, under film: AVMutableComposition) async throws -> AVAudioMixInputParameters {
    let asset = AVURLAsset(url: music.url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    guard let song = try await asset.loadTracks(withMediaType: .audio).first,
          let track = film.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
      throw ExportError("The song couldn't be read.")
    }
    func time(_ seconds: Double) -> CMTime { CMTime(seconds: seconds, preferredTimescale: 90_000) }
    let wanted = CMTimeRange(start: time(music.start), duration: CMTimeMinimum(time(music.length), film.duration))
    let heard = CMTimeRangeGetIntersection(wanted, otherRange: try await song.load(.timeRange))
    guard heard.duration > .zero else { throw ExportError("The song ends before it starts.") }
    try track.insertTimeRange(heard, of: song, at: .zero)

    let levels = AVMutableAudioMixInputParameters(track: track)
    let fade = time(min(music.fade, heard.duration.seconds / 2))
    if fade > .zero {
      levels.setVolumeRamp(fromStartVolume: 0, toEndVolume: music.volume, timeRange: CMTimeRange(start: .zero, duration: fade))
      levels.setVolumeRamp(fromStartVolume: music.volume, toEndVolume: 0, timeRange: CMTimeRange(start: heard.duration - fade, duration: fade))
    } else {
      levels.setVolume(music.volume, at: .zero)
    }
    return levels
  }
}
