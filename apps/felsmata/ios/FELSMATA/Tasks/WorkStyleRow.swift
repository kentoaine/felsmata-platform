import SwiftUI

/// 通話の確認画面で、「進め方」の変更を類型・工程・変化のチップで出す。
/// 類型の表が読めないときは、サーバーが書いた題名をそのまま出す。
struct WorkStyleRow: View {
    let weight: WeightChangeDTO
    let title: String
    let specs: [TaskKindDTO]

    var body: some View {
        if let kind = WorkStyle.kindLabel(weight.kind, in: specs),
           let phase = WorkStyle.phaseName(kind: weight.kind, phaseKey: weight.phaseKey, in: specs) {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(kind) / \(phase)")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                chip(WorkStyle.chip(skip: weight.skip), color: Theme.blue)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(kind)の\(phase)を\(WorkStyle.chip(skip: weight.skip))")
        } else {
            Text(title).font(.system(size: 15, weight: .semibold))
        }
    }

    private func chip(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.system(size: 13, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(color)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .overlay(Capsule().stroke(Theme.line))
    }
}
