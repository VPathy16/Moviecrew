import UIKit

/// Cuts poster figures off the flat green or magenta ground they were drawn
/// on. The ground's strength is read from the top corners, so a slightly
/// different green still works. CutOut.kt and media.web.ts do the same.
enum CutOut {
  /// Weaker than this in a corner and the picture has no such ground.
  private static let faintest = 70

  /// Writes the PNG and returns true, or returns false when there is no flat ground to remove.
  static func cut(input: URL, output: URL, green: Bool) throws -> Bool {
    guard let image = UIImage(contentsOfFile: input.path)?.cgImage else { throw ExportError("Couldn't open the picture.") }
    let (width, height) = (image.width, image.height)
    guard width > 10, height > 10,
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
      )
    else { throw ExportError("Couldn't prepare the picture.") }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let data = context.data else { throw ExportError("Couldn't read the picture.") }
    let pixels = data.bindMemory(to: UInt8.self, capacity: width * height * 4)

    func excess(_ at: Int) -> Int {
      let (r, g, b) = (Int(pixels[at]), Int(pixels[at + 1]), Int(pixels[at + 2]))
      return green ? g - max(r, b) : min(r, b) - g
    }

    let corner = min(excess((4 * width + 4) * 4), excess((4 * width + width - 5) * 4))
    if corner < faintest { return false }
    let low = Double(corner) * 0.15
    let high = Double(corner) * 0.6
    for at in stride(from: 0, to: width * height * 4, by: 4) {
      let over = excess(at)
      if Double(over) <= low { continue }
      let solid = min(1, max(0, 1 - (Double(over) - low) / (high - low)))
      // The ground's colour is taken out of the edge, so no green or pink line is left around hair.
      let red = Int(pixels[at]) - (green ? 0 : over)
      let middle = Int(pixels[at + 1]) - (green ? over : 0)
      let blue = Int(pixels[at + 2]) - (green ? 0 : over)
      // The bitmap holds colours already multiplied by their alpha.
      pixels[at] = UInt8(Double(red) * solid)
      pixels[at + 1] = UInt8(Double(middle) * solid)
      pixels[at + 2] = UInt8(Double(blue) * solid)
      pixels[at + 3] = UInt8(solid * 255)
    }
    guard let cut = context.makeImage(), let png = UIImage(cgImage: cut).pngData() else { throw ExportError("Couldn't save the picture.") }
    try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
    try png.write(to: output, options: .atomic)
    return true
  }
}
