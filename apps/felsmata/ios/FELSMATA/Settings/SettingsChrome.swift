import SwiftUI

/// 設定の一行。色つきのアイコン・項目名・今の状態。
struct SettingsLabel: View {
    let title: String
    let symbol: String
    let tint: Color
    var value: String?
    var isDestructive = false

    init(_ title: String, symbol: String, tint: Color, value: String? = nil, isDestructive: Bool = false) {
        self.title = title
        self.symbol = symbol
        self.tint = tint
        self.value = value
        self.isDestructive = isDestructive
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(tint, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityHidden(true)
            Text(title)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(isDestructive ? Theme.caution : .white)
            Spacer(minLength: 8)
            if let value {
                Text(value).font(.subheadline).monospacedDigit().foregroundStyle(Theme.text3).lineLimit(1)
            }
        }
        .frame(minHeight: 30)
    }
}

struct SettingsPage<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        Form { content }
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
    }
}
