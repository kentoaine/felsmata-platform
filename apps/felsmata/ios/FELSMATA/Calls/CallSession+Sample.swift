#if DEBUG
import Foundation

extension CallSession {
    /// 起動引数 `-sampleCall <場面>` で、通話をつながずに画面だけを出す。場面は short / long / longest / unsaved / rules / rest。
    static func sample(_ scene: String, store: Store) -> CallSession {
        let notes = [
            NotedItem(group: "task", title: "水理学の課題を解く（問題二つ）"),
            NotedItem(group: "plan", title: "十八時から二十五分、水理学の課題"),
            NotedItem(group: "memory", title: "夜は十八時以降に二十五分単位で課題を入れるのが合っている"),
        ]
        let long = "わかった、整理するね。今日やるのは水理学の課題、トータルヘルスマネジメント、SDGs研究演習の三つで、木曜までに英語プレゼンのスライド、"
            + "土曜までに京都ミトのコラボのスライド、来週日曜までに実験レポートとその発表スライドだね。まず水理学の課題、何ができたら終わり？"
        switch scene {
        case "rest":
            let call = CallDTO(id: UUID(), kind: "morning", startedAt: .now, endedAt: .now, summary: "")
            let hour = Calendar.current.dateInterval(of: .hour, for: .now)?.start ?? .now
            let detail = CallItemDetail(startAt: Timestamp.format(hour.addingTimeInterval(105 * 60)), restMinutes: 20)
            let item = CallItemDTO(id: call.id, callId: call.id, itemGroup: "plan", title: "休息", detail: detail)
            return CallSession(reviewing: PendingReview(call: call, items: [item]), store: store)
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
