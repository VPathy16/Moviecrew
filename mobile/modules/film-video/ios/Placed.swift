import AVFoundation
import CoreImage

/// Where a clip's picture sits in the film's frame. src/lib/edits.ts explains the values and does the same sums for the preview.
struct Placement {
  let cover: Bool
  let turns: Int
  let angle: Double
  let scale: Double
  let x: Double
  let y: Double
  let flip: Bool

  /// Turns the picture upright, then sizes, mirrors, turns and moves it about its middle. Down is positive, so clockwise is too.
  func transform(natural: CGSize, upright: CGAffineTransform, frame: CGSize) -> CGAffineTransform {
    let box = CGRect(origin: .zero, size: natural).applying(upright)
    let sideways = turns % 2 != 0
    let across = frame.width / (sideways ? box.height : box.width)
    let down = frame.height / (sideways ? box.width : box.height)
    let size = (cover ? max(across, down) : min(across, down)) * scale
    return upright
      .concatenating(CGAffineTransform(translationX: -box.midX, y: -box.midY))
      .concatenating(CGAffineTransform(scaleX: flip ? -size : size, y: size))
      .concatenating(CGAffineTransform(rotationAngle: (Double(turns) * 90 + angle) * .pi / 180))
      .concatenating(CGAffineTransform(translationX: frame.width * (0.5 + x), y: frame.height * (0.5 + y)))
  }
}

/// One clip's stretch of a film that needs more than AVFoundation's own compositor, which can only place a picture.
final class FilmInstruction: NSObject, AVVideoCompositionInstructionProtocol {
  let timeRange: CMTimeRange
  let enablePostProcessing = false
  let containsTweening: Bool
  let requiredSourceTrackIDs: [NSValue]?
  let passthroughTrackID = kCMPersistentTrackID_Invalid
  let track: CMPersistentTrackID
  let place: CGAffineTransform
  let colour: [Double]?
  let layers: [ReadyLayer]

  init(timeRange: CMTimeRange, track: CMPersistentTrackID, place: CGAffineTransform, colour: [Double]?, layers: [ReadyLayer]) {
    self.timeRange = timeRange
    self.track = track
    self.place = place
    self.colour = colour
    self.layers = layers
    containsTweening = !layers.isEmpty
    requiredSourceTrackIDs = [NSNumber(value: track)]
  }
}

/// Places and recolours each frame, then draws what lies over the film.
final class FilmCompositor: NSObject, AVVideoCompositing {
  let sourcePixelBufferAttributes: [String: Any]? = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
  let requiredPixelBufferAttributesForRenderContext: [String: Any] = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]

  /// Colours are worked on as stored, as CSS filters and Android do.
  private let context = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull()])

  func renderContextChanged(_ newRenderContext: AVVideoCompositionRenderContext) {}

  func startRequest(_ request: AVAsynchronousVideoCompositionRequest) {
    guard let step = request.videoCompositionInstruction as? FilmInstruction,
          let source = request.sourceFrame(byTrackID: step.track),
          let target = request.renderContext.newPixelBuffer() else {
      request.finish(with: ExportError("Couldn't draw a frame."))
      return
    }
    let frame = CGRect(origin: .zero, size: request.renderContext.size)
    let picture = CIImage(cvPixelBuffer: source, options: [.colorSpace: NSNull()])
    let film = picture.placed(step.place, in: frame).recoloured(step.colour).composited(over: .black(frame))
    let seconds = request.compositionTime.seconds
    let image = step.layers.reduce(film) { $1.draw(over: $0, at: seconds) }
    context.render(image, to: target, bounds: frame, colorSpace: nil)
    request.finish(withComposedVideoFrame: target)
  }
}
