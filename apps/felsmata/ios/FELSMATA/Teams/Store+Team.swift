import Foundation

/// チームで自分に割り当てられた、まだ終わっていないタスク（`GET /v1/groups/my-tasks`）。
struct TeamTaskDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var groupId: UUID
    var groupName: String
    var title: String
    var status: String
    /// 締切の日付（`2026-12-15`）。時刻は持たない。
    var dueAt: String?
    /// 自分の計画に入れた個人タスク。まだなら nil。
    var fmTaskId: UUID?
}

struct TeamTasksResponse: Codable {
    var tasks: [TeamTaskDTO]
}

struct PlannedTeamTask: Codable {
    var fmTaskId: UUID
}

enum TeamOffers {
    /// まだ自分の計画に入れていないものだけを、締切の近い順に。
    static func pending(_ tasks: [TeamTaskDTO]) -> [TeamTaskDTO] {
        tasks.filter { $0.fmTaskId == nil }
            .sorted { ($0.dueAt ?? "9999") < ($1.dueAt ?? "9999") }
    }

    /// 締切の表示。「12/15」。無ければ nil。
    static func dueText(_ dueAt: String?) -> String? {
        guard let dueAt else { return nil }
        let parts = dueAt.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return "\(parts[1])/\(parts[2])"
    }
}

extension Store {
    /// チームから届いている自分の担当を読み直す。読めなければ前の一覧のまま（チームに入っていない人も多い）。
    func refreshTeamOffers() async {
        guard let response: TeamTasksResponse = try? await api.get("/v1/groups/my-tasks") else { return }
        teamOffers = TeamOffers.pending(response.tasks)
    }

    /// チームの担当を自分の計画に入れる。Inbox を通さずそのまま受け入れ、チーム側は進行中になる。
    func takeTeamTask(_ offer: TeamTaskDTO) async throws {
        let planned: PlannedTeamTask = try await api.send(
            "POST", "/v1/groups/\(offer.groupId.uuidString)/tasks/\(offer.id.uuidString)/plan", [String: String]())
        let accepted: TaskDTO = try await api.send(
            "PATCH", "/v1/tasks/\(planned.fmTaskId.uuidString)", TaskPatch(status: "open"))
        teamOffers.removeAll { $0.id == offer.id }
        mergeTasks([accepted])
        await refreshPlan()
    }
}
