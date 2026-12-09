import SwiftUI

/// 下ごしらえの要点と資料。外部 AI の文は Markdown として解釈させず、素の文字で出す。
struct PrepNoteView: View {
    let note: PrepNote
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("下ごしらえ", systemImage: "sparkles")
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.lavender)
            Text(verbatim: note.summary)
                .font(.system(size: 14))
                .foregroundStyle(Theme.text2)
                .lineLimit(compact ? 3 : 5)
            if let next = note.nextStep {
                Label {
                    Text(verbatim: next).lineLimit(2)
                } icon: {
                    Image(systemName: "arrow.right.circle")
                }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white)
            }
            ForEach(note.links.prefix(compact ? 2 : 5)) { link in
                Link(destination: link.url) {
                    Label {
                        Text(verbatim: link.title).lineLimit(1)
                    } icon: {
                        Image(systemName: "link")
                    }
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.lavender)
                    .frame(minHeight: 32)
                }
                .accessibilityHint(link.url.host() ?? "")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 12))
    }
}
