import CoreText
import UIKit

/// Sizes are in units of the film's frame when its shorter side is 1080.
struct TitleSpec {
  let text: String
  /// Nil for the phone's own typeface.
  let font: URL?
  let size: CGFloat
  /// The space between lines, by type size.
  let pitch: CGFloat
  let ink: UIColor
  let ground: UIColor?
  let shadow: Bool
  let maxWidth: CGFloat
  /// Pixels to a unit.
  let detail: CGFloat
}

extension UIColor {
  /// CSS colours, #RRGGBB or #RRGGBBAA.
  convenience init(css: String) {
    let digits = css.hasPrefix("#") ? String(css.dropFirst()) : css
    let value = UInt64(digits, radix: 16) ?? 0
    let rgba = digits.count == 8 ? value : value << 8 | 0xFF
    func part(_ shift: UInt64) -> CGFloat { CGFloat(rgba >> shift & 0xFF) / 255 }
    self.init(red: part(24), green: part(16), blue: part(8), alpha: part(0))
  }
}

/// Words as a see-through picture, for the preview and the saved film alike. Titles.kt and titles.web.ts lay them out the same way.
enum Titles {
  /// The picture, and its size in units.
  static func draw(_ title: TitleSpec) -> (png: Data, size: CGSize) {
    let font = face(title)
    let words = NSAttributedString(string: title.text, attributes: [.font: font, .foregroundColor: title.ink])
    let lines = wrap(words, width: title.maxWidth)
    let widths = lines.map { $0.size().width }
    let pitch = title.size * title.pitch
    let side = title.size * 0.35
    let over = title.size * 0.2
    let size = CGSize(width: ceil((widths.max() ?? 0) + side * 2), height: ceil(pitch * CGFloat(lines.count) + over * 2))

    let format = UIGraphicsImageRendererFormat()
    format.scale = title.detail
    format.opaque = false
    format.preferredRange = .standard
    let png = UIGraphicsImageRenderer(size: size, format: format).pngData { drawing in
      if let ground = title.ground {
        ground.setFill()
        drawing.fill(CGRect(origin: .zero, size: size))
      }
      if title.shadow {
        // A shadow isn't scaled with what casts it.
        drawing.cgContext.setShadow(
          offset: CGSize(width: 0, height: title.size * 0.03 * title.detail),
          blur: title.size * 0.12 * title.detail,
          color: UIColor.black.withAlphaComponent(0.6).cgColor
        )
      }
      for (i, line) in lines.enumerated() {
        // UIKit draws from the top of the line, which is the ascent above its baseline.
        let middle = over + pitch * (CGFloat(i) + 0.5)
        let top = middle - (font.ascender - font.descender) / 2
        line.draw(at: CGPoint(x: (size.width - widths[i]) / 2, y: top))
      }
    }
    return (png, size)
  }

  private static func face(_ title: TitleSpec) -> UIFont {
    if let url = title.font,
       let found = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
       let first = found.first {
      return CTFontCreateWithFontDescriptor(first, title.size, nil) as UIFont
    }
    return .systemFont(ofSize: title.size, weight: .black)
  }

  private static func wrap(_ words: NSAttributedString, width: CGFloat) -> [NSAttributedString] {
    let setter = CTTypesetterCreateWithAttributedString(words)
    var lines: [NSAttributedString] = []
    var start = 0
    while start < words.length {
      let count = max(1, CTTypesetterSuggestLineBreak(setter, start, Double(width)))
      let line = NSMutableAttributedString(attributedString: words.attributedSubstring(from: NSRange(location: start, length: count)))
      while let last = line.string.last, last.isWhitespace {
        let end = String(last).utf16.count
        line.deleteCharacters(in: NSRange(location: line.length - end, length: end))
      }
      lines.append(line)
      start += count
    }
    return lines
  }
}
