import AppKit

/// The helper's icon, drawn in code so the build needs no image assets:
/// a blue squircle with a white pointer and a click ring at its tip.
enum IconArt {
  static func draw(in context: CGContext, size: CGFloat) {
    let rect = CGRect(x: 0, y: 0, width: size, height: size)
    let inset = size * 0.08
    let tile = rect.insetBy(dx: inset, dy: inset)
    let radius = tile.width * 0.23
    let path = CGPath(roundedRect: tile, cornerWidth: radius, cornerHeight: radius, transform: nil)

    context.saveGState()
    context.setShadow(
      offset: CGSize(width: 0, height: -size * 0.012), blur: size * 0.03,
      color: NSColor.black.withAlphaComponent(0.25).cgColor)
    context.addPath(path)
    context.setFillColor(NSColor(srgbRed: 0.15, green: 0.39, blue: 0.95, alpha: 1).cgColor)
    context.fillPath()
    context.restoreGState()

    context.saveGState()
    context.addPath(path)
    context.clip()
    let colors =
      [
        NSColor(srgbRed: 0.36, green: 0.62, blue: 1.0, alpha: 1).cgColor,
        NSColor(srgbRed: 0.13, green: 0.33, blue: 0.92, alpha: 1).cgColor,
      ] as CFArray
    if let gradient = CGGradient(
      colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: [0, 1])
    {
      context.drawLinearGradient(
        gradient, start: CGPoint(x: tile.minX, y: tile.maxY),
        end: CGPoint(x: tile.maxX, y: tile.minY), options: [])
    }
    context.restoreGState()

    // Click ring behind the pointer tip.
    let tip = CGPoint(x: tile.minX + tile.width * 0.38, y: tile.minY + tile.height * 0.66)
    for (radiusFactor, alpha) in [(0.2, 0.18), (0.13, 0.32)] {
      let r = tile.width * radiusFactor
      context.setStrokeColor(NSColor.white.withAlphaComponent(alpha).cgColor)
      context.setLineWidth(size * 0.022)
      context.strokeEllipse(in: CGRect(x: tip.x - r, y: tip.y - r, width: r * 2, height: r * 2))
    }

    // Pointer (y grows upward in CG; the glyph points up-left).
    let s = tile.width / 100
    let arrow = CGMutablePath()
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: tip.x + x * s, y: tip.y - y * s) }
    arrow.move(to: p(0, 0))
    arrow.addLine(to: p(0, 44))
    arrow.addLine(to: p(11, 34))
    arrow.addLine(to: p(19.5, 52))
    arrow.addLine(to: p(27, 48.6))
    arrow.addLine(to: p(19, 31))
    arrow.addLine(to: p(34, 31))
    arrow.closeSubpath()
    context.saveGState()
    context.setShadow(
      offset: CGSize(width: 0, height: -size * 0.01), blur: size * 0.025,
      color: NSColor.black.withAlphaComponent(0.3).cgColor)
    context.addPath(arrow)
    context.setFillColor(NSColor.white.cgColor)
    context.fillPath()
    context.restoreGState()
  }

  static func image(size: CGFloat) -> NSImage {
    let image = NSImage(size: NSSize(width: size, height: size))
    image.lockFocus()
    if let context = NSGraphicsContext.current?.cgContext { draw(in: context, size: size) }
    image.unlockFocus()
    return image
  }

  static func png(size: Int) -> Data? {
    guard
      let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0)
    else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    if let context = NSGraphicsContext.current?.cgContext {
      draw(in: context, size: CGFloat(size))
    }
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])
  }
}
