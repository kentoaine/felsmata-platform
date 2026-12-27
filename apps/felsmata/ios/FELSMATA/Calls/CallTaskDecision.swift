import SwiftUI

/// 通話で確かめた候補の採否。引き受けるとタスクになり、見送ると候補から消える。
enum CallIntake: String, Codable {
    case adopt, drop
}

/// 通話で話した手順。先頭が最初の一歩。
struct CallOutlineDTO: Codable, Equatable {
    var done: String?
    var steps: [String]
}

extension CallItemDetail {
    /// 採否は候補の ID が、手順はタスクか候補が要る。端末だけに置く項目や進み具合とは混ざらない。
    func acceptsTaskDecision(in group: ReviewGroup) -> Bool {
        guard intake != nil || outline != nil else { return true }
        return group != .memory && candidateId == nil && actionProgress == nil && oneOff == nil && restMinutes == nil
            && (group == .plan ? taskId != nil : intake == nil)
    }
}

/// 確認項目のうち、タスクに入る内容。採否・プロジェクト・手順のどれも無い項目は持たない。
struct CallTaskDecision: Equatable {
    let intake: CallIntake?
    let taskID: UUID?
    let dueAt: Date?
    let noDeadline: Bool
    let project: String?
    let done: String?
    let steps: [String]

    init?(_ detail: CallItemDetail) {
        func filled(_ text: String?) -> String? {
            text.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
        }
        intake = detail.intake
        taskID = detail.taskId
        dueAt = detail.dueAt.flatMap(Timestamp.parse)
        noDeadline = detail.noDeadline == true
        project = filled(detail.project)
        done = filled(detail.outline?.done)
        steps = detail.outline?.steps.compactMap(filled) ?? []
        guard intake != nil || project != nil || done != nil || !steps.isEmpty else { return nil }
    }
}

/// 引き受けたあとのタスクの締切とプロジェクト。
struct CallAdoption: Equatable {
    enum Deadline: Equatable {
        case on(Date)
        case absent
        case undecided
    }

    /// 候補が手元に無くて確かめられないときは `nil`。
    let deadline: Deadline?
    let project: String?
}

extension Store {
    /// 通話で言わなかった締切とプロジェクトは、候補がいま持っている値を保つ。
    func adoption(_ decision: CallTaskDecision) -> CallAdoption {
        let candidate = inbox.first { $0.id == decision.taskID }
        let project = decision.project ?? candidate?.project
        if decision.noDeadline { return CallAdoption(deadline: .absent, project: project) }
        let saved = candidate.map(\.dueAt) ?? decision.taskID.flatMap { task($0) }.map(\.dueAt)
        let due = decision.dueAt ?? saved.flatMap { $0 }
        return CallAdoption(deadline: due.map(CallAdoption.Deadline.on) ?? (saved == nil ? nil : .undecided), project: project)
    }
}

/// 採否・プロジェクト・手順を、図形と数字で見せる行。
struct CallTaskDecisionRow: View {
    @Environment(Store.self) private var store
    let title: String
    let decision: CallTaskDecision
    let selected: Bool

    var body: some View {
        if decision.intake == .drop {
            Label {
                Text(verbatim: title).strikethrough(selected).foregroundStyle(selected ? Theme.text2 : .primary)
            } icon: {
                Image(systemName: selected ? "minus.circle.fill" : "minus.circle").foregroundStyle(Theme.caution)
            }
            .font(.subheadline.weight(.semibold))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("候補から外す、\(title)")
        } else {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: title).font(.subheadline.weight(.semibold))
                facts
                ForEach(Array(decision.steps.enumerated()), id: \.offset) { index, step in
                    fact(step, symbol: index == 0 ? "1.circle.fill" : "\(index + 1).circle",
                         color: index == 0 ? Theme.action : Theme.text2, spoken: index == 0 ? "最初の一歩" : "手順\(index + 1)")
                }
                if let done = decision.done {
                    fact(done, symbol: "flag.checkered", color: Theme.text2, spoken: "できあがり")
                }
            }
            .padding(.vertical, 8)
        }
    }

    @ViewBuilder private var facts: some View {
        let adoption = decision.intake == .adopt ? store.adoption(decision) : nil
        switch adoption?.deadline {
        case .on(let date):
            fact(HomeCopy.deadline(date, now: store.sources.now()), symbol: "calendar", color: Theme.action, spoken: "締切")
        case .absent:
            fact("なし", symbol: "calendar", color: Theme.text2, spoken: "締切")
        case .undecided:
            fact("？", symbol: "calendar", color: Theme.text2, spoken: "締切")
                .accessibilityLabel("締切は決まっていません")
        case nil:
            EmptyView()
        }
        if let project = adoption?.project ?? decision.project {
            fact(project, symbol: "square.stack.3d.up", color: Theme.text2, spoken: "プロジェクト")
        }
    }

    private func fact(_ text: String, symbol: String, color: Color, spoken: String) -> some View {
        Label {
            Text(verbatim: text).foregroundStyle(Color.primary)
        } icon: {
            Image(systemName: symbol).foregroundStyle(color)
        }
        .font(.footnote)
        .monospacedDigit()
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(spoken)、\(text)")
    }
}
