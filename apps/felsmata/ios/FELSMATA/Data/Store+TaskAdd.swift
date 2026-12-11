import Foundation

/// 追加シートの操作。類型の表が読めないときは、呼ぶ側がタイトルだけの追加に戻す。
extension Store {
    func taskKinds() async -> [TaskKindDTO]? {
        let response: TaskKindsResponse? = try? await api.get("/v1/task-kinds")
        guard let kinds = response?.kinds, !kinds.isEmpty else { return nil }
        return kinds
    }

    /// 本人の重みを掛けた見込み。保存はしない。端末では計算せず、サーバーの値をそのまま出す。
    func estimate(kind: String, quantity: Int?) async -> TaskEstimateDTO? {
        try? await api.send("POST", "/v1/tasks/estimate", TaskEstimateInput(kind: kind, quantity: quantity))
    }

    /// タスクを作り、返った行で置き換える。題名の具体化は裏で続け、失敗しても骨組みは残す。具体化の間は歩の id が入れ替わるので、そのタスクの歩の操作を止める。
    /// 戻り値の Task は、裏の仕事が終わるまで待ちたいテスト用。
    @discardableResult
    func addTask(_ input: NewTaskInput) async throws -> Task<Void, Never> {
        let created: TaskDTO = try await api.send("POST", "/v1/tasks", input)
        mergeTasks([created])
        let refines = input.kind != nil
        if refines { redecomposing.insert(created.id) }
        return Task { [self] in
            if refines {
                await refreshPlan()
                if let refined: TaskDTO = try? await api.send("POST", "/v1/tasks/\(created.id.uuidString)/decompose", [String: String]()) {
                    mergeTasks([refined])
                }
                redecomposing.remove(created.id)
            }
            await refreshPlan()
        }
    }
}
