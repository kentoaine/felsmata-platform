import SwiftUI

/// 相手の AI の見た目。各社のロゴや色に寄せず、中立な形・色・目だけで見分ける。
struct AgentAvatar: View {
    let kind: AgentKind
    var size: CGFloat = 48
    var speaking = false

    private var tint: Color {
        switch kind {
        case .claude: Theme.action
        case .dot: Theme.blue
        case .grokBot: Theme.lavender
        case .claudeCode: Theme.blue
        case .codex: Theme.lavender
        case .grokBuild: Theme.action
        case .muse: Theme.magenta
        case .other: Theme.text2
        }
    }

    private var outline: AnyShape {
        switch kind {
        case .claude:
            AnyShape(UnevenRoundedRectangle(topLeadingRadius: size * 0.44, bottomLeadingRadius: size * 0.16,
                                            bottomTrailingRadius: size * 0.16, topTrailingRadius: size * 0.44))
        case .dot:
            AnyShape(UnevenRoundedRectangle(topLeadingRadius: size * 0.4, bottomLeadingRadius: size * 0.4,
                                            bottomTrailingRadius: size * 0.08, topTrailingRadius: size * 0.4))
        case .grokBot:
            AnyShape(UnevenRoundedRectangle(topLeadingRadius: size * 0.12, bottomLeadingRadius: size * 0.4,
                                            bottomTrailingRadius: size * 0.4, topTrailingRadius: size * 0.12))
        case .claudeCode: AnyShape(RoundedRectangle(cornerRadius: size * 0.26))
        case .codex: AnyShape(Circle())
        case .grokBuild:
            AnyShape(UnevenRoundedRectangle(topLeadingRadius: size * 0.42, bottomLeadingRadius: size * 0.12,
                                            bottomTrailingRadius: size * 0.42, topTrailingRadius: size * 0.12))
        case .muse: AnyShape(Capsule())
        case .other: AnyShape(RoundedRectangle(cornerRadius: size * 0.4))
        }
    }

    var body: some View {
        HStack(spacing: size * 0.13) {
            Capsule().frame(width: size * 0.09, height: size * 0.22)
            Capsule().frame(width: size * 0.09, height: size * 0.22)
        }
        .foregroundStyle(tint)
        .frame(width: size * 0.88, height: size * (kind == .muse ? 0.64 : 0.82))
        .background(tint.opacity(0.16), in: outline)
        .overlay(outline.stroke(tint, style: StrokeStyle(lineWidth: max(1.5, size * 0.03), dash: kind == .other ? [size * 0.1] : [])))
        .frame(width: size, height: size)
        .modifier(SpeakingRing(size: size, speaking: speaking))
        .accessibilityHidden(true)
    }
}

struct OwlAvatar: View {
    var face = "face_neutral"
    var size: CGFloat = 48
    var speaking = false

    var body: some View {
        Image(face)
            .resizable().scaledToFit()
            .frame(width: size, height: size)
            .modifier(SpeakingRing(size: size, speaking: speaking))
            .accessibilityHidden(true)
    }
}

private struct SpeakingRing: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let size: CGFloat
    let speaking: Bool

    func body(content: Content) -> some View {
        content
            .padding(4)
            .overlay {
                if speaking { Circle().stroke(Theme.spectrum, lineWidth: 2).transition(.opacity) }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: speaking)
    }
}
