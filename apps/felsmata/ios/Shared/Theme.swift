import SwiftUI

enum Theme {
    static let bg = Color(hex: 0x0C0C0E)
    static let surface = Color(hex: 0x17181B)
    static let surface2 = Color(hex: 0x202126)
    static let line = Color.white.opacity(0.08)
    static let text2 = Color(hex: 0xA3A7AE)
    static let text3 = Color(hex: 0x6C7078)
    static let track = Color(hex: 0x3A3D45)
    static let ring = Color(hex: 0x33353C)
    static let pending = Color(hex: 0x4A4D55)
    static let action = Color(hex: 0x3EC5AD)
    static let fill = Color(hex: 0x0F816B)
    static let lavender = Color(hex: 0x887DDD)
    static let caution = Color(hex: 0xE97660)
    static let magenta = Color(hex: 0xC94EB9)
    static let blue = Color(hex: 0x7491D0)
    static let spectrum = LinearGradient(colors: [magenta, lavender, blue, action],
                                         startPoint: .leading, endPoint: .trailing)
    static let glow = RadialGradient(colors: [Color(hex: 0x442B83).opacity(0.7), Color(hex: 0x312265).opacity(0.28), .clear],
                                     center: .center, startRadius: 0, endRadius: 170)
    static let cardRadius: CGFloat = 20
    static let buttonRadius: CGFloat = 12
    static let disabledOpacity: Double = 0.4
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}

func clock(_ seconds: Int) -> String {
    String(format: "%02d:%02d", seconds / 60, seconds % 60)
}
