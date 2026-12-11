import SwiftUI

/// 締切までの日ごとの配分。1つの点が歩1つ(25分)で、左端が今日。
struct SpreadStrip: View {
    static let stepMinutes = 25
    static let maxDots = 4

    let spread: SpreadDTO

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .bottom, spacing: 5) {
                ForEach(Array(spread.days.enumerated()), id: \.offset) { _, day in
                    VStack(spacing: 2) {
                        ForEach(0..<Self.dots(for: day.minutes), id: \.self) { _ in
                            Circle().fill(Theme.action).frame(width: 5, height: 5)
                        }
                        Capsule().fill(Theme.ring).frame(width: 5, height: 2)
                    }
                }
            }
            if spread.unplacedMinutes > 0 {
                Label("入りきらない分 \(spread.unplacedMinutes)分", systemImage: "tray")
                    .font(.system(size: 12, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.summary(spread))
    }

    static func dots(for minutes: Int) -> Int {
        min(maxDots, (max(minutes, 0) + stepMinutes - 1) / stepMinutes)
    }

    static func summary(_ spread: SpreadDTO) -> String {
        let worked = spread.days.filter { $0.minutes > 0 }.count
        let tail = spread.unplacedMinutes > 0 ? "、入りきらない分は\(spread.unplacedMinutes)分" : ""
        return "締切まで\(spread.days.count)日のうち\(worked)日に配分\(tail)"
    }
}
