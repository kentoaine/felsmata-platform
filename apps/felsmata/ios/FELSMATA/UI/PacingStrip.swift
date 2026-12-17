import SwiftUI

struct PacingStrip: View {
    let count: Int

    var body: some View {
        HStack(spacing: 8) {
            Text(TaskCopy.remaining(count))
                .font(.subheadline.bold()).monospacedDigit()
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) {
                    ForEach(0..<count, id: \.self) { _ in
                        Circle().fill(Theme.action).frame(width: 6, height: 6)
                    }
                }
                .fixedSize()
                Image(systemName: "checklist").foregroundStyle(Theme.action)
            }
            .accessibilityHidden(true)
            Spacer(minLength: 0)
        }
        .accessibilityLabel("今日の行動、\(TaskCopy.remaining(count))")
        .padding(.bottom, 8)
    }
}
