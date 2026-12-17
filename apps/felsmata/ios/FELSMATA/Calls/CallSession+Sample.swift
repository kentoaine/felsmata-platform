#if DEBUG
import Foundation

extension CallSession {
    /// 起動引数 `-sampleCall <場面>` で、通話をつながずに画面だけを出す。場面は short / long / longest / unsaved / rules / rest / oneoff / memory / placement / actions。
    static func sample(_ scene: String, store: Store) -> CallSession {
        let notes = [
            NotedItem(group: "task", title: "水理学の課題を解く（問題二つ）"),
            NotedItem(group: "plan", title: "十八時から水理学の課題を二つ"),
            NotedItem(group: "memory", title: "課題は夜の十八時以降に入れたい"),
        ]
        let long = "わかった、整理するね。今日やるのは水理学の課題、トータルヘルスマネジメント、SDGs研究演習の三つで、木曜までに英語プレゼンのスライド、"
            + "土曜までに京都ミトのコラボのスライド、来週日曜までに実験レポートとその発表スライドだね。まず水理学の課題、何ができたら終わり？"
        switch scene {
        case "actions":
            let call = CallDTO(id: UUID(), kind: "manual", startedAt: .now, endedAt: .now, summary: "")
            let due = Timestamp.format(Date.now.addingTimeInterval(86_400))
            let items = [
                CallItemDTO(id: UUID(), callId: call.id, itemGroup: "task", title: "資料を作る",
                            detail: CallItemDetail(actionCount: 2, dueAt: due)),
                CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "水理学の課題を解く",
                            detail: CallItemDetail(actionCount: 1, dueAt: due, startAt: Timestamp.format(Date.now.addingTimeInterval(3600)), taskId: UUID())),
                CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "図版を作る",
                            detail: CallItemDetail(dueAt: due)),
            ]
            return CallSession(reviewing: PendingReview(call: call, items: items), store: store)
        case "placement":
            let call = CallDTO(id: UUID(), kind: "manual", startedAt: .now, endedAt: .now, summary: "")
            let proposals = [
                PlacementRuleDTO(kind: "weekly", weekdays: [2, 4], startMinute: 540, endMinute: 600),
                PlacementRuleDTO(kind: "before", startMinute: 240, endMinute: 720, minutes: 30),
                PlacementRuleDTO(kind: "after", minutes: 20),
            ]
            let items = proposals.map {
                CallItemDTO(id: UUID(), callId: call.id, itemGroup: "memory", title: "作業を置かない",
                            detail: CallItemDetail(placementRule: $0))
            }
            return CallSession(reviewing: PendingReview(call: call, items: items), store: store)
        case "memory":
            let call = CallDTO(id: UUID(), kind: "morning", startedAt: .now, endedAt: .now, summary: "")
            func proposal(_ action: MemoryChangeDTO.Action, _ title: String, before: String? = nil) -> CallItemDTO {
                let change = MemoryChangeDTO(action: action, id: before == nil ? nil : UUID(), before: before)
                return CallItemDTO(id: UUID(), callId: call.id, itemGroup: "memory", title: title, detail: CallItemDetail(memoryChange: change))
            }
            let items = [
                proposal(.add, "下書きは手書きで始める"),
                proposal(.update, "ゼミは木曜の午後", before: "ゼミは火曜の午後"),
                proposal(.remove, "毎週金曜に実験がある", before: "毎週金曜に実験がある"),
            ]
            return CallSession(reviewing: PendingReview(call: call, items: items), store: store)
        case "rest":
            let call = CallDTO(id: UUID(), kind: "morning", startedAt: .now, endedAt: .now, summary: "")
            let hour = Calendar.current.dateInterval(of: .hour, for: .now)?.start ?? .now
            let detail = CallItemDetail(startAt: Timestamp.format(hour.addingTimeInterval(105 * 60)), restMinutes: 20)
            let item = CallItemDTO(id: call.id, callId: call.id, itemGroup: "plan", title: "休息", detail: detail)
            return CallSession(reviewing: PendingReview(call: call, items: [item]), store: store)
        case "oneoff":
            let call = CallDTO(id: UUID(), kind: "morning", startedAt: .now, endedAt: .now, summary: "")
            let hour = Calendar.current.dateInterval(of: .hour, for: .now)?.start ?? .now
            func plan(_ title: String, after minutes: Double, length: Double? = nil) -> CallItemDTO {
                let start = hour.addingTimeInterval(minutes * 60)
                let end = length.map { Timestamp.format(start.addingTimeInterval($0 * 60)) }
                let detail = CallItemDetail(startAt: Timestamp.format(start), oneOff: OneOffPlanDTO(endAt: end))
                return CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: title, detail: detail)
            }
            let items = [plan("友達とご飯", after: 120), plan("歯医者", after: 300, length: 45)]
            return CallSession(reviewing: PendingReview(call: call, items: items), store: store)
        case "rules":
            let call = CallDTO(id: UUID(), kind: "manual", startedAt: .now, endedAt: .now, summary: "")
            let proposals = [CallRuleDTO(kind: .morning, minutes: 540), CallRuleDTO(kind: .stopEvening),
                             CallRuleDTO(kind: .avoid, weekdays: [4], startMinute: 780, endMinute: 960, blocksTasks: false)]
            let items = proposals.map { rule in
                CallItemDTO(id: UUID(), callId: call.id, itemGroup: "memory", title: "", detail: CallItemDetail(callRule: rule))
            }
            return CallSession(reviewing: PendingReview(call: call, items: items), store: store)
        case "long", "longest":
            let answer = scene == "long" ? long : long + long + long
            let lines = [CallLine(fromAI: false, text: "今日やるべきことをまとめたい"), CallLine(fromAI: true, text: answer)]
            return CallSession(sampleLines: lines, notes: notes, store: store, talking: true)
        case "unsaved":
            let failure = APIClient.Failure.note(for: APIClient.Failure.server(status: 502, code: "model_error"))
            return CallSession(sampleLines: [], notes: notes, store: store, failure: failure)
        default:
            let lines = [CallLine(fromAI: true, text: "テストさん、どないしたん？"), CallLine(fromAI: false, text: "一旦タスクを整理したい")]
            return CallSession(sampleLines: lines, notes: notes, store: store)
        }
    }
}
#endif
