import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct OnboardingAgentTests {
    @Test func threeStepsCanMoveBackAndOnlyTheLastOneCanFinish() {
        typealias Step = OnboardingView.Step
        #expect(Step.allCases == [.name, .permissions, .agent])
        #expect(Step.name.previous == .name)
        #expect(Step.name.next == .permissions)
        #expect(Step.permissions.next == .agent)
        #expect(Step.agent.previous == .permissions)
        #expect(Step.permissions.previous == .name)
        #expect(Step.agent.next == .agent)
        #expect(Step.name.completion(nickname: "見本") == nil)
        #expect(Step.permissions.completion(nickname: "") == nil)
    }

    @Test func onlyTheChosenNameAndCompletionLeaveThePhoneByDefault() throws {
        let step = OnboardingView.Step.agent
        let patch = try #require(step.completion(nickname: "  見本  "))
        let payload = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(patch)) as? [String: Any])
        #expect(payload.keys.sorted() == ["displayName", "onboarded"])
        #expect(payload["displayName"] as? String == "見本")
        #expect(payload["onboarded"] as? Bool == true)
        let empty = try #require(step.completion(nickname: "  "))
        #expect(try JSONDecoder().decode([String: Bool].self, from: APIClient.encoder.encode(empty)) == ["onboarded": true])
        #expect(step.completion(nickname: String(repeating: "あ", count: 40)) != nil)
        #expect(step.completion(nickname: String(repeating: "あ", count: 41)) == nil)
    }

    @Test func noPermissionOrAgentIsRequiredAndTheFirstPlanSurvivesReload() async throws {
        let store = try #require(SampleData.store(onboarded: false))
        await store.load()
        #expect(store.needsOnboarding)
        let patch = try #require(OnboardingView.Step.agent.completion(nickname: "見本"))
        try await store.finishOnboarding(patch)
        #expect(!store.needsOnboarding)
        #expect(store.profile?.displayName == "見本")
        #expect(store.profile?.ringsForCalls == false)
        #expect(store.profile?.allowsAdditionalAI == false)
        #expect(store.currentPlan(at: store.sources.now()) != nil)
        #expect(store.tab == .home && !store.showsConfirmations)
        await store.load()
        #expect(!store.needsOnboarding)
    }

    @Test func enablingCallsOnlyAddsTheCallDefaultsToTheProfile() throws {
        let patch = try #require(OnboardingView.Step.agent.completion(nickname: "", ringForCalls: true))
        let payload = try #require(JSONSerialization.jsonObject(with: APIClient.encoder.encode(patch)) as? [String: Any])
        #expect(payload.keys.sorted() == ["eveningCallAuto", "eveningCallMinutes", "morningCallAuto", "morningCallMinutes",
                                         "onboarded", "ringForCalls"])
        #expect(payload["ringForCalls"] as? Bool == true)
        #expect(payload["morningCallMinutes"] as? Int == 480)
        #expect(payload["eveningCallMinutes"] as? Int == 1320)
    }

    @Test(arguments: [false, true])
    func firstPlanAndCallScheduleUseOnlyPermittedEventTimes(allowed: Bool) async throws {
        let now = try #require(Timestamp.parse("2026-12-26T10:00:00+09:00"))
        let event = BusyInterval(start: now.addingTimeInterval(3600), end: now.addingTimeInterval(5400), title: "見本の非公開予定")
        let server = SampleServer(now: now, onboarded: false)
        let sample = try #require(SampleData.store(server: server))
        var sources = sample.sources
        var granted = false
        sources.requestCalendar = { granted = allowed; return granted }
        sources.calendarAvailable = { granted }
        sources.events = { start, end in granted && event.start < end && event.end > start ? [event] : [] }
        let requests = AsyncStream<URLRequest>.makeStream()
        var api = sample.api
        api.transport = { request in
            requests.continuation.yield(request)
            return try await server.respond(to: request)
        }
        let store = Store(api: api, database: sample.database, sources: sources)
        await store.load()
        #expect(store.events.isEmpty)
        #expect(await store.sources.requestCalendar() == allowed)
        let patch = try #require(OnboardingView.Step.agent.completion(nickname: "", ringForCalls: true))
        try await store.finishOnboarding(patch)
        requests.continuation.finish()

        var bodies: [String: Data] = [:]
        for await request in requests.stream {
            guard let path = request.url?.path, let body = request.httpBody else { continue }
            #expect(!String(decoding: body, as: UTF8.self).contains(event.title))
            bodies[path] = body
        }
        func body(_ path: String) throws -> [String: Any] {
            let data = try #require(bodies[path])
            return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        let plan = try body("/v1/plan/today")
        let schedule = try body("/v1/calls/schedule")
        let span = ["start": Timestamp.format(event.start), "end": Timestamp.format(event.end)]
        #expect(plan["events"] as? [[String: String]] == (allowed ? [span] : []))
        #expect(plan["capacity"] != nil && schedule["capacity"] == nil)
        #expect(schedule["busy"] as? [[String: String]] == (allowed ? [span] : []))
        #expect(schedule["ladder"] == nil && schedule["place"] == nil)
        #expect(store.callPrompts.needsNotice(store.profile))
    }

    @Test func existingProfileSkipsAllSteps() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let before = store.profile
        #expect(!store.needsOnboarding)
        try await store.finishOnboarding(ProfilePatch(displayName: "変更", onboarded: true))
        #expect(store.profile == before)
    }

    @Test func pasteOnlyOffersFiveNewYesOrNoChoicesAndLeavesTheRestForToday() async throws {
        let store = try #require(SampleData.store(onboarded: false))
        await store.load()
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        let existing = store.intake.pending.map(\.id)
        store.intake.presented = .paste
        store.intake.paste.text = "資料を読む\n図を作る\n発表の準備\n毎週の打ち合わせ\n朝がいい\n夜がいい\n午後がいい"
        await store.submitIntake(.paste)
        #expect(store.needsOnboarding && !store.showsConfirmations)
        #expect(store.intake.firstReview?.count == 5)
        guard case .task(let first) = store.firstPasteChoice else { Issue.record("最初のタスクがありません"); return }
        try await store.reply(to: first, accept: true)
        #expect(store.task(first.id)?.title == "資料を読む")
        for _ in 0..<2 {
            guard case .task(let task) = store.firstPasteChoice else { Issue.record("次のタスクがありません"); return }
            try await store.reply(to: task, accept: false)
            #expect(store.task(task.id) == nil)
        }
        for answer in [true, false] {
            guard case .context(let item) = store.firstPasteChoice else { Issue.record("好みの候補がありません"); return }
            #expect(!item.needsTime && !existing.contains(item.id))
            await store.reply(to: item, accept: answer)
        }
        #expect(store.firstPasteChoice == nil)
        let remaining = store.intake.pending.filter { !existing.contains($0.id) }
        #expect(remaining.map(\.statement) == ["毎週の打ち合わせ", "午後がいい"])
        let patch = try #require(OnboardingView.Step.agent.completion(nickname: ""))
        try await store.finishOnboarding(patch)
        #expect(store.intake.firstReview == nil)
        #expect(remaining.allSatisfy { store.confirmations.context.contains($0) })
    }

    @Test func thePasteRequestCanBeUsedWithoutMCPOrChoosingTimes() {
        let text = AgentPrompts.shareContext
        for phrase in ["今回だけ", "背景", "依存関係", "期日", "本人:", "推測:", "日付や時刻を作らない",
                       "外部への送信やツールの実行はしない", "私の氏名", "住所", "メールアドレス", "場所の固有名や座標",
                       "健康", "他人の情報", "秘密"] {
            #expect(text.contains(phrase))
        }
        for command in ["mcp add", "login", "share_context", "attach_preparation", "定期実行"] {
            #expect(!text.contains(command))
        }
    }
}

@MainActor
extension OnboardingAgentTests {
    @Test(arguments: [false, true])
    func calendarAndMicrophoneAreRequestedOnlyOnTheDevice(sample: Bool) async throws {
        let base = try #require(SampleData.store())
        var calendarRequests = 0, microphoneRequests = 0
        var sources = base.sources
        sources.calendarAvailable = { false }
        sources.requestCalendar = { calendarRequests += 1; return false }
        sources.requestMicrophone = { microphoneRequests += 1; return false }
        let database = try LocalDatabase(path: nil, owner: sample ? nil : UUID())
        let store = Store(api: base.api, database: database, sources: sources)
        var choices = OnboardingPermissions.Choices()
        let view = OnboardingPermissions(choices: Binding(get: { choices }, set: { choices = $0 }))
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 600)
        defer { window.isHidden = true }
        func select(_ title: String) async throws {
            let row = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel?.hasPrefix(title) == true })
            try #require(row.accessibilityActivate())
            try await waitUntil { !choices.requesting }
        }
        #expect(calendarRequests == 0 && microphoneRequests == 0)
        try await select("カレンダー")
        #expect(calendarRequests == (sample ? 0 : 1))
        #expect(microphoneRequests == 0)
        try await select("電話")
        #expect(microphoneRequests == (sample ? 0 : 1))
        #expect(choices.calls == (sample ? .on : .microphoneDenied))
        try await select("電話")
        #expect(microphoneRequests == (sample ? 0 : 1))
        #expect(choices.calls == .off)
    }

    @Test(arguments: [false, true])
    func initialPermissionsAndCallTimesReachTheFirstHome(keepCalls: Bool) async throws {
        let store = try #require(SampleData.store(onboarded: false))
        await store.load()
        let view = OnboardingView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 980)
        defer { window.isHidden = true }
        func button(_ title: String) -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel?.hasPrefix(title) == true }
        }
        try #require(button("つぎへ")?.accessibilityActivate() == true)
        try await waitUntil { button("ヘルスケア") != nil }
        let rows = descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        let names = ["通知", "ヘルスケア", "カレンダー", "電話"]
        #expect(rows.compactMap { row in names.first(where: row.hasPrefix) } == names)
        #expect(button("電話")?.accessibilityLabel?.contains("オフ") == true)
        try #require(button("カレンダー")?.accessibilityActivate() == true)
        try await waitUntil { button("カレンダー")?.accessibilityLabel?.contains("選択済み") == true }
        try #require(button("電話")?.accessibilityActivate() == true)
        try await waitUntil { button("電話")?.accessibilityLabel?.contains("オン") == true }
        if !keepCalls {
            try #require(button("電話")?.accessibilityActivate() == true)
            try await waitUntil { button("電話")?.accessibilityLabel?.contains("オフ") == true }
        }
        try #require(button("つぎへ")?.accessibilityActivate() == true)
        try await waitUntil { button("今はつながず、今日へ") != nil }
        try #require(button("今はつながず、今日へ")?.accessibilityActivate() == true)
        try await waitUntil { !store.needsOnboarding && store.dayReads == 0 }
        #expect(store.profile?.ringsForCalls == keepCalls)
        #expect(store.callPrompts.needsNotice(store.profile) == keepCalls)
        #expect(!store.sharesCallPlan)
        if keepCalls {
            #expect(store.profile?.morningCallMinutes == 480)
            #expect(store.profile?.eveningCallMinutes == 1320)
            #expect(store.profile?.morningCallAuto == true)
            #expect(store.profile?.eveningCallAuto == true)
        }
    }
    @Test func savingAgainAfterAFailureStillGoesOnToTheCall() async throws {
        let fixture = try TalkFixture()
        var sources = DeviceSources.live
        sources.requestMicrophone = { false }
        let store = fixture.store(sources: sources)
        await store.load()
        try await store.update(ProfilePatch(aiConsent: AIConsent(enabled: true)))
        let owner = try #require(store.profile?.userId)
        store.profile?.onboardedAt = nil
        try #require(store.needsOnboarding)
        let step = "onboarding.step.\(owner)"
        UserDefaults.standard.set(OnboardingView.Step.agent.rawValue, forKey: step)
        defer { UserDefaults.standard.removeObject(forKey: step) }
        await store.introduction.connect(.codex)
        await fixture.server.answer(.tasks, ["図の配色をそろえる"], then: .review)
        await store.introduction.refresh()
        let (window, host) = try mounted(OnboardingView().environment(store).environment(\.scenePhase, .active))
        defer { window.isHidden = true }
        func press(_ title: String) async throws {
            func button() -> NSObject? {
                let view = host.presentedViewController?.view ?? host.view
                return view.flatMap { descendantAccessibilityElements(in: $0).first { $0.accessibilityLabel == title } }
            }
            try await waitUntil("\(title)") { button()?.accessibilityTraits.contains(.notEnabled) == false }
            try #require(button()?.accessibilityActivate() == true)
        }
        await fixture.server.refuse("PUT", with: 503)
        try await press("AIと始める")
        try await press("通話で確かめる　1")
        try await waitUntil("閉じる") { host.presentedViewController == nil }
        #expect(store.needsOnboarding && store.activeCall == nil)
        await fixture.server.refuse("PUT", with: nil)
        try await press("もう一度保存")
        try await waitUntil("通話") { store.activeCall?.kind == .intake }
        #expect(!store.needsOnboarding)
    }
}
