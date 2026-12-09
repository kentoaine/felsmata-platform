import SwiftUI

enum ReviewGroup: String, CaseIterable {
    case task = "タスク候補", plan = "計画の変更案", memory = "覚えておくこと"

    init?(wire: String) {
        switch wire {
        case "task": self = .task
        case "plan": self = .plan
        case "memory": self = .memory
        default: return nil
        }
    }

    var wire: String {
        switch self {
        case .task: "task"
        case .plan: "plan"
        case .memory: "memory"
        }
    }

    var symbol: String {
        switch self {
        case .task: "checkmark.square"
        case .plan: "arrow.left.arrow.right"
        case .memory: "lock"
        }
    }

    var color: Color {
        switch self {
        case .task: Theme.action
        case .plan: Theme.blue
        case .memory: Theme.lavender
        }
    }
}

struct ReviewItem: Identifiable, Equatable {
    let id: UUID
    let group: ReviewGroup
    let title: String
    let note: String
    var on = true

    init?(_ item: CallItemDTO, calendar: Calendar = .current) {
        guard let group = ReviewGroup(wire: item.itemGroup) else { return nil }
        id = item.id
        self.group = group
        title = item.title
        let stamp = { (text: String?) in
            text.flatMap(Timestamp.parse).map { date in
                let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
                return String(format: "%d/%d %d:%02d", parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0)
            }
        }
        let due = stamp(item.detail.dueAt)
        let start = stamp(item.detail.startAt).map { "▶ \($0)" }
        switch group {
        case .task: note = [item.detail.minutes.map { "\($0)分" }, start, due, item.detail.category].compactMap { $0 }.joined(separator: "・")
        case .plan: note = [start, due.map { "→ \($0)" }].compactMap { $0 }.joined(separator: "・")
        case .memory: note = ""
        }
    }
}

struct CallLine: Identifiable, Equatable {
    let id = UUID()
    let fromAI: Bool
    let text: String
}
