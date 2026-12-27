import AVFoundation
import CoreImage

/// A layer at one moment. `x` counts in frame widths; `cut` is how much of its left side is gone.
struct Pose {
  let opacity: Double
  let x: Double
  let scale: Double
  let cut: Double
}

/// A picture over the film. src/lib/layers.ts works out where it is; this only draws it.
struct Layer {
  enum Content {
    case flat(CIColor)
    /// The last frame of a clip, placed and coloured as the clip is.
    case still(URL, Placement, [Double]?)
    /// Sized in the film's pixels, with its middle this far from the frame's in frame widths and heights.
    case picture(URL, size: CGSize, x: Double, y: Double, angle: Double)
  }

  let keys: [(at: Double, pose: Pose)]
  let content: Content

  /// Nil when it isn't showing.
  func pose(at seconds: Double) -> Pose? {
    guard let first = keys.first, let last = keys.last, seconds >= first.at, seconds < last.at,
          let i = keys.lastIndex(where: { $0.at <= seconds }) else { return nil }
    let (from, a) = keys[i]
    let (to, b) = keys[i + 1]
    let p = (seconds - from) / (to - from)
    func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * p }
    return Pose(opacity: mix(a.opacity, b.opacity), x: mix(a.x, b.x), scale: mix(a.scale, b.scale), cut: mix(a.cut, b.cut))
  }
}

/// A layer read once and set in the film's frame, ready to be drawn at any moment.
final class ReadyLayer {
  private let layer: Layer
  private let image: CIImage
  private let frame: CGRect

  init(_ layer: Layer, frame size: CGSize) throws {
    self.layer = layer
    frame = CGRect(origin: .zero, size: size)
    func read(_ url: URL) throws -> CIImage {
      guard let picture = CIImage(contentsOf: url, options: [.colorSpace: NSNull()]) else { throw ExportError("Couldn't read a picture for the film.") }
      return picture
    }
    switch layer.content {
    case .flat(let colour):
      image = CIImage(color: colour).cropped(to: frame)
    case .still(let url, let placement, let colour):
      let picture = try read(url)
      let place = placement.transform(natural: picture.extent.size, upright: .identity, frame: size)
      image = picture.placed(place, in: frame).recoloured(colour).composited(over: .black(frame))
    case .picture(let url, let wanted, let x, let y, let angle):
      let picture = try read(url)
      let place = CGAffineTransform(translationX: -picture.extent.width / 2, y: -picture.extent.height / 2)
        .concatenating(CGAffineTransform(scaleX: wanted.width / picture.extent.width, y: wanted.height / picture.extent.height))
        .concatenating(CGAffineTransform(rotationAngle: angle * .pi / 180))
        .concatenating(CGAffineTransform(translationX: size.width * (0.5 + x), y: size.height * (0.5 + y)))
      image = picture.placed(place, in: frame)
    }
  }

  func draw(over film: CIImage, at seconds: Double) -> CIImage {
    // A frame's time can fall a hair short of the moment it stands for.
    guard let pose = layer.pose(at: seconds + 0.0005) else { return film }
    var picture = image
    if pose.scale != 1 || pose.x != 0 {
      picture = picture.transformed(by: CGAffineTransform(translationX: -frame.midX, y: -frame.midY)
        .concatenating(CGAffineTransform(scaleX: pose.scale, y: pose.scale))
        .concatenating(CGAffineTransform(translationX: frame.midX + pose.x * frame.width, y: frame.midY)))
    }
    if pose.cut > 0 {
      picture = picture.cropped(to: CGRect(x: frame.width * pose.cut, y: 0, width: frame.width * (1 - pose.cut), height: frame.height))
    }
    if pose.opacity < 1 {
      picture = picture.applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: pose.opacity)])
    }
    return picture.composited(over: film)
  }
}

extension CIImage {
  static func black(_ frame: CGRect) -> CIImage {
    CIImage(color: CIColor(red: 0, green: 0, blue: 0)).cropped(to: frame)
  }

  /// Core Image counts up from the bottom, so the picture and the frame are both turned over around the placement.
  func placed(_ place: CGAffineTransform, in frame: CGRect) -> CIImage {
    transformed(by: CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: extent.height)
      .concatenating(place)
      .concatenating(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: frame.height)))
  }

  /// By three rows of four, for colours from 0 to 1.
  func recoloured(_ m: [Double]?) -> CIImage {
    guard let m, m.count == 12 else { return self }
    func row(_ i: Int) -> CIVector { CIVector(x: m[i], y: m[i + 1], z: m[i + 2], w: 0) }
    return applyingFilter("CIColorMatrix", parameters: [
      "inputRVector": row(0),
      "inputGVector": row(4),
      "inputBVector": row(8),
      "inputBiasVector": CIVector(x: m[3], y: m[7], z: m[11], w: 0)
    ])
  }
}
