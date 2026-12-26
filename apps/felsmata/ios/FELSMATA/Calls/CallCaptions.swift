import SwiftUI

/// 通話中のセリフ。直前の一言と、いまの一言。入りきる大きさを上から順に選び、どれも入らない長さは上から読めるようにスクロールさせる。
struct CallCaptions: View {
    let lines: [CallLine]
    @ScaledMetric(relativeTo: .body) private var scale = 1.0

    var body: some View {
        ViewThatFits(in: .vertical) {
            caption(size: 18 * min(scale, 1.5), showsPrevious: true)
            caption(size: 18 * min(scale, 1.5), showsPrevious: false)
            caption(size: 18, showsPrevious: false)
            caption(size: 16, showsPrevious: false)
            caption(size: 14, showsPrevious: false)
            ScrollView {
                caption(size: 14, showsPrevious: false)
            }
            .scrollIndicators(.visible)
            .scrollBounceBehavior(.basedOnSize)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.horizontal, 8)
    }

    private func caption(size: CGFloat, showsPrevious: Bool) -> some View {
        VStack(spacing: 10) {
            if showsPrevious, lines.count > 1 {
                Text(lines[lines.count - 2].text)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.text3)
                    .lineLimit(2)
            }
            if let line = lines.last {
                Text(line.text)
                    .font(.system(size: size, weight: .semibold))
                    .lineSpacing(size * 0.3)
                    .foregroundStyle(line.fromAI ? .white : Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .id(line.id)
                    .transition(.opacity)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
    }
}
