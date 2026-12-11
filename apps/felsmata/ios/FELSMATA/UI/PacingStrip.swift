import SwiftUI

/// 今日の進め方の図。集中の回数を点、休憩を細い線で並べる。理由は出さず、文は短く保つ。
struct PacingStrip: View {
    let pacing: PacingDTO

    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                ForEach(0..<max(pacing.maxFocusBlocks, 0), id: \.self) { index in
                    if index > 0 {
                        Capsule()
                            .fill(Theme.pending)
                            .frame(width: Self.breakWidth(after: index, pacing: pacing), height: 4)
                    }
                    Circle().fill(Theme.action).frame(width: 10, height: 10)
                }
            }
            .accessibilityHidden(true)
            Text("今日はゆっくりめ")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text2)
            Spacer(minLength: 0)
        }
        .padding(.bottom, 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("今日はゆっくりめ。集中は\(pacing.maxFocusBlocks)回まで、休憩は\(pacing.breakMinutes)分、\(pacing.longBreakEvery)回ごとに\(pacing.longBreakMinutes)分")
    }

    /// 休憩の線の長さ。分数に比例させ、長い休憩は長く見せる。
    static func breakWidth(after focusCount: Int, pacing: PacingDTO) -> CGFloat {
        let isLong = pacing.longBreakEvery > 0 && focusCount % pacing.longBreakEvery == 0
        return CGFloat(isLong ? pacing.longBreakMinutes : pacing.breakMinutes)
    }
}
