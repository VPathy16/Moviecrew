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

/// One clip's stretch of a film in which some clip is recoloured.
final class RecolourInstruction: NSObject, AVVideoCompositionInstructionProtocol {
  let timeRange: CMTimeRange
  let enablePostProcessing = false
  let containsTweening = false
  let requiredSourceTrackIDs: [NSValue]?
  let passthroughTrackID = kCMPersistentTrackID_Invalid
  let track: CMPersistentTrackID
  let place: CGAffineTransform
  let colour: [Double]?

  init(timeRange: CMTimeRange, track: CMPersistentTrackID, place: CGAffineTransform, colour: [Double]?) {
    self.timeRange = timeRange
    self.track = track
    self.place = place
    self.colour = colour
    requiredSourceTrackIDs = [NSNumber(value: track)]
  }
}

/// Places and recolours each frame. AVFoundation's own compositor can place a picture but not recolour it.
final class Recolourer: NSObject, AVVideoCompositing {
  let sourcePixelBufferAttributes: [String: Any]? = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
  let requiredPixelBufferAttributesForRenderContext: [String: Any] = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]

  /// Colours are worked on as stored, as CSS filters and Android do.
  private let context = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull()])

  func renderContextChanged(_ newRenderContext: AVVideoCompositionRenderContext) {}

  func startRequest(_ request: AVAsynchronousVideoCompositionRequest) {
    guard let step = request.videoCompositionInstruction as? RecolourInstruction,
          let source = request.sourceFrame(byTrackID: step.track),
          let target = request.renderContext.newPixelBuffer() else {
      request.finish(with: ExportError("Couldn't draw a frame."))
      return
    }
    let frame = CGRect(origin: .zero, size: request.renderContext.size)
    let picture = CIImage(cvPixelBuffer: source, options: [.colorSpace: NSNull()])
    // Core Image counts up from the bottom, so the picture and the frame are both turned over around the placement.
    let place = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: picture.extent.height)
      .concatenating(step.place)
      .concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: frame.height))
    var image = picture.transformed(by: place)
    if let m = step.colour, m.count == 12 {
      func row(_ i: Int) -> CIVector { CIVector(x: m[i], y: m[i + 1], z: m[i + 2], w: 0) }
      image = image.applyingFilter("CIColorMatrix", parameters: [
        "inputRVector": row(0),
        "inputGVector": row(4),
        "inputBVector": row(8),
        "inputBiasVector": CIVector(x: m[3], y: m[7], z: m[11], w: 0)
      ])
    }
    let black = CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: frame)
    context.render(image.composited(over: black), to: target, bounds: frame, colorSpace: nil)
    request.finish(withComposedVideoFrame: target)
  }
}
