import SwiftUI

/// 通話のあとの確認の区切り。1 つの項目は、どれか 1 つだけに入る。
enum CallReviewSection: CaseIterable {
    case unsure, verified, start, adopt, drop, outline, task, plan, memory, workStyle, placement, call

    var title: String {
        switch self {
        case .unsure: "確かめたい項目"
        case .verified: "検査済みの案"
        case .start: "決めた時刻"
        case .adopt: "タスクにする"
        case .drop: "候補から外す"
        case .outline: "手順"
        case .task: ReviewGroup.task.rawValue
        case .plan: ReviewGroup.plan.rawValue
        case .memory: ReviewGroup.memory.rawValue
        case .workStyle: "進め方"
        case .placement: "作業を置かない"
        case .call: "電話"
        }
    }

    var symbol: String {
        switch self {
        case .unsure: "questionmark.circle"
        case .verified: "checkmark.seal"
        case .start: "checkmark.circle.fill"
        case .adopt: "plus.square"
        case .drop: "minus.circle"
        case .outline: "list.number"
        case .task: ReviewGroup.task.symbol
        case .plan: ReviewGroup.plan.symbol
        case .memory: ReviewGroup.memory.symbol
        case .workStyle: "slider.horizontal.3"
        case .placement: "calendar.badge.minus"
        case .call: "phone"
        }
    }

    var color: Color {
        switch self {
        case .verified, .start, .adopt: Theme.action
        case .drop: Theme.caution
        case .task: ReviewGroup.task.color
        case .memory: ReviewGroup.memory.color
        case .plan, .unsure, .outline, .workStyle, .placement, .call: Theme.blue
        }
    }
}

extension ReviewItem {
    var section: CallReviewSection {
        if needsConfirmation { return .unsure }
        if candidateID != nil { return .verified }
        if callRule != nil { return .call }
        if isWorkStyle { return .workStyle }
        if isPlacement { return .placement }
        switch group {
        case .task: return .task
        case .memory: return .memory
        case .plan:
            switch decision?.intake {
            case .adopt: return .adopt
            case .drop: return .drop
            case nil:
                if plannedStart != nil { return .start }
                return decision == nil ? .plan : .outline
            }
        }
    }
}
