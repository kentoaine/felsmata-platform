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

/// 通話のまとめに失敗したとき。拾ったものと理由を見せ、同じ内容でやり直せる。
struct CallUnsavedView: View {
    @Environment(Store.self) private var store
    let session: CallSession
    let reason: String
    @State private var confirmsDiscard = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("まだ反映できていない")
                    .font(.system(size: 24, weight: .bold))
                Spacer()
                Button { confirmsDiscard = true } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel("この通話の記録を破棄")
            }
            .padding(.top, 28)
            Text(verbatim: reason)
                .font(.caption.monospaced())
                .foregroundStyle(Theme.text2)
                .padding(.bottom, 16)
                .accessibilityLabel("理由 \(reason)")

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(session.noted.enumerated()), id: \.offset) { index, item in
                        if index > 0 { Divider().overlay(Theme.line) }
                        let group = ReviewGroup(wire: item.group) ?? .task
                        Label {
                            Text(item.title).font(.system(size: 15, weight: .semibold))
                        } icon: {
                            Image(systemName: group.symbol).foregroundStyle(group.color)
                        }
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                    }
                }
                .padding(.horizontal, 16)
                .card()
                .opacity(session.noted.isEmpty ? 0 : 1)
            }
            .scrollIndicators(.hidden)

            Button {
                Task { await session.finish() }
            } label: {
                Label("もう一度", systemImage: "arrow.clockwise")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            }
            .accessibilityLabel("通話のまとめをやり直す")
            Button("あとで") { store.activeCall = nil }
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .frame(maxWidth: .infinity, minHeight: 44)
        }
        .confirmationDialog("この通話の記録を破棄する？", isPresented: $confirmsDiscard, titleVisibility: .visible) {
            Button("破棄", role: .destructive) {
                Task {
                    await session.discard()
                    store.activeCall = nil
                }
            }
        }
    }
}
