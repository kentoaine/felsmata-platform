import SwiftUI

enum Theme {
    static let bg = Color(hex: 0x0C0C0E)
    static let surface = Color(hex: 0x17181B)
    static let surface2 = Color(hex: 0x202126)
    static let line = Color.white.opacity(0.08)
    static let text2 = Color(hex: 0xA3A7AE)
    static let text3 = Color(hex: 0x6C7078)
    static let action = Color(hex: 0x3EC5AD)
    static let fill = Color(hex: 0x0F816B)
    static let lavender = Color(hex: 0x887DDD)
    static let caution = Color(hex: 0xE97660)
    static let cardRadius: CGFloat = 20
    static let buttonRadius: CGFloat = 12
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

extension View {
    func card() -> some View {
        background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
            .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Theme.line))
    }

    func screenBackground() -> some View {
        background(Theme.bg.ignoresSafeArea())
    }
}

struct SettingsButton: View {
    @Environment(Store.self) private var store

    var body: some View {
        Button {
            store.showsSettings = true
        } label: {
            Image(systemName: "slider.horizontal.3")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Theme.text2)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("設定")
    }
}

struct ScreenHeader: View {
    let title: String
    var isDate = false

    var body: some View {
        HStack {
            Text(title)
                .font(isDate ? .system(size: 15, weight: .semibold) : .system(size: 28, weight: .bold))
                .foregroundStyle(isDate ? Theme.text2 : .white)
                .monospacedDigit()
            Spacer()
            SettingsButton()
        }
        .frame(height: 44)
    }
}

struct RoundButton: View {
    let symbol: String
    let label: String
    var size: CGFloat = 56
    var background: Color = Theme.surface
    var foreground: Color = Theme.text2
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size * 0.38, weight: .semibold))
                .foregroundStyle(foreground)
                .frame(width: size, height: size)
                .background(background, in: Circle())
                .overlay(Circle().stroke(Theme.line))
        }
        .accessibilityLabel(label)
    }
}

func clock(_ seconds: Int) -> String {
    String(format: "%02d:%02d", seconds / 60, seconds % 60)
}
