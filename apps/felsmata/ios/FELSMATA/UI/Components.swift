import SwiftUI

extension View {
    func card() -> some View {
        background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
            .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Theme.line))
    }

    func screenBackground() -> some View {
        background(Theme.bg.ignoresSafeArea())
    }

    func dimmedWhenDisabled(_ disabled: Bool) -> some View {
        self.disabled(disabled)
            .opacity(disabled ? Theme.disabledOpacity : 1)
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
