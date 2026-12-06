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
    static let magenta = Color(hex: 0xC94EB9)
    static let blue = Color(hex: 0x7491D0)
    static let spectrum = LinearGradient(colors: [magenta, lavender, blue, action],
                                         startPoint: .leading, endPoint: .trailing)
    static let midnight = LinearGradient(stops: [
        .init(color: Color(hex: 0x0E0B21), location: 0),
        .init(color: Color(hex: 0x12173F), location: 0.42),
        .init(color: Color(hex: 0x312265), location: 0.72),
        .init(color: Color(hex: 0x442B83), location: 1),
    ], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let glow = RadialGradient(colors: [Color(hex: 0x442B83).opacity(0.7), Color(hex: 0x312265).opacity(0.28), .clear],
                                     center: .center, startRadius: 0, endRadius: 170)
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

    func heroCard() -> some View {
        background(Theme.midnight, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
            .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Color.white.opacity(0.1)))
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

struct CategoryBar: View {
    @Environment(Store.self) private var store
    let selection: String?
    var includesAll = false
    let select: (String?) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                if includesAll {
                    chip(name: "すべて", color: nil, isOn: selection == nil) { select(nil) }
                }
                ForEach(store.categories) { category in
                    chip(name: category.name, color: category.color, isOn: selection == category.name) {
                        select(category.name)
                    }
                }
            }
            .padding(.horizontal, 1)
            .padding(.vertical, 1)
        }
        .scrollIndicators(.hidden)
    }

    private func chip(name: String, color: Color?, isOn: Bool, action: @escaping () -> Void) -> some View {
        let tint = color ?? .white
        return Button(action: action) {
            HStack(spacing: 6) {
                if let color {
                    Circle().fill(color).frame(width: 8, height: 8)
                }
                Text(name)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(isOn ? .white : Theme.text2)
            }
            .padding(.horizontal, 13)
            .frame(height: 36)
            .background(isOn ? tint.opacity(0.2) : .clear, in: Capsule())
            .overlay(Capsule().stroke(isOn ? tint.opacity(0.9) : Theme.line))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
