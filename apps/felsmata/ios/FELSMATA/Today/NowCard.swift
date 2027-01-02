import Foundation

/// ホームの「今やること」1枚に出すもの。どんな状態でも、このどれか1つになる。
enum NowCard: Equatable {
    case start(DayDecision.Piece)
    case wait(DayDecision.Piece)
    case rest(until: Date)
    case windDown
    case clear(hasOpenTasks: Bool)
    case missedApproval
    case failed
    case loading

    /// 予定の時刻より少し早くても、今から始められる。
    static let startLead: TimeInterval = 5 * 60

    var piece: DayDecision.Piece? {
        switch self {
        case .start(let piece), .wait(let piece): piece
        default: nil
        }
    }

    /// 待っているだけで表示が変わる時刻。
    var changesAt: Date? {
        switch self {
        case .wait(let piece): piece.startDate.addingTimeInterval(-Self.startLead)
        case .rest(let until): until
        default: nil
        }
    }

    /// サーバーの結論をそのまま出す。終えた行動と断った行動だけは、返事を待たずに端末で飛ばす。
    static func resolve(_ decision: DayDecision, tasks: [TaskItem], declined: Set<UUID>, now: Date) -> NowCard {
        func canOffer(_ piece: DayDecision.Piece) -> Bool {
            !declined.contains(piece.actionId)
                && tasks.first { $0.id == piece.taskId }?.pendingAction(piece.actionId) != nil
        }
        func card(_ piece: DayDecision.Piece) -> NowCard {
            piece.startDate <= now.addingTimeInterval(startLead) ? .start(piece) : .wait(piece)
        }
        switch decision.next {
        case .start(let piece) where canOffer(piece), .wait(let piece) where canOffer(piece): return card(piece)
        case .rest(let until) where until > now: return .rest(until: until)
        case .windDown: return .windDown
        default: break
        }
        if let piece = decision.blocks.sorted(by: { $0.start < $1.start }).first(where: canOffer) { return card(piece) }
        return .clear(hasOpenTasks: tasks.contains { !$0.isDone })
    }
}
