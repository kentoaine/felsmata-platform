import SwiftUI

struct SpreadStrip: View {
    let spread: SpreadDTO

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !spread.days.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .bottom, spacing: 4) {
                        ForEach(spread.days, id: \.date) { day in
                            if let count = day.actionCount, count > 0 {
                                VStack(spacing: 2) {
                                    if count <= 8 {
                                        ForEach(0..<count, id: \.self) { _ in
                                            Circle().fill(Theme.action).frame(width: 5, height: 5)
                                        }
                                    } else {
                                        Text("\(count)").font(.caption2.bold()).monospacedDigit()
                                    }
                                    Capsule().fill(Theme.ring).frame(width: 5, height: 2)
                                }
                            }
                        }
                    }
                    .fixedSize()
                    if let count = spread.todayActions {
                        Text("今日\(count)個").font(.caption.bold()).monospacedDigit()
                    }
                }
            }
            if let count = spread.unplacedActions, count > 0 {
                Label(Self.unplaced(count, complete: spread.horizonComplete), systemImage: "tray")
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.summary(spread))
    }

    static func unplaced(_ count: Int, complete: Bool) -> String {
        complete ? "入りきらない行動 \(count)個" : "未配置 \(count)個"
    }

    static func summary(_ spread: SpreadDTO) -> String {
        var parts: [String] = []
        if let count = spread.remainingActions { parts.append(TaskCopy.remaining(count)) }
        if let today = spread.todayActions { parts.append("今日\(today)個") }
        for day in spread.days {
            if let count = day.actionCount { parts.append("\(day.date)は\(count)個") }
        }
        if let count = spread.unplacedActions, count > 0 {
            parts.append(unplaced(count, complete: spread.horizonComplete))
        }
        return parts.joined(separator: "、")
    }
}
