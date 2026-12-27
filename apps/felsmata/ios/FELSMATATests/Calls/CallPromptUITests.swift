import SwiftUI
import Testing
import XCTest
@testable import FELSMATA

@MainActor
struct CallPromptUITests {
    private func promptedStore() async throws -> Store {
        let store = try #require(SampleData.store(scene: .firstPlan, demo: .reminder))
        await store.load()
        let piece = try #require(store.nowCard.piece)
        store.askAboutStart(piece.target)
        try #require(store.startPrompt?.target == piece.target)
        return store
    }

    @Test func homeKeepsScrollableContentAboveTheFloatingTabs() async throws {
        let store = try await promptedStore()
        let root = RootView().environment(store).environment(\.accessibilityEnabled, true).environment(\.scenePhase, .active)
        let (window, host) = try mounted(root)
        defer { window.isHidden = true }
        try await waitUntil {
            subview(UITabBar.self, in: host.view)?.bounds.height ?? 0 > 0 &&
            subview(UIScrollView.self, in: host.view)?.contentSize.height ?? 0 > 0
        }
        let bar = try #require(subview(UITabBar.self, in: host.view))
        let scroll = try #require(subview(UIScrollView.self, in: host.view))
        let top = bar.convert(bar.bounds, to: window).minY
        let bottom = scroll.convert(scroll.bounds, to: window).maxY
        #expect(bottom <= top - 8)
        #expect(scroll.contentSize.height > scroll.bounds.height)
        try await waitUntil("通知から開いた理由の選択肢がタブの上に見える") {
            let elements = descendantAccessibilityElements(in: host.view)
            guard let last = elements.first(where: { $0.accessibilityLabel == "割り込み" }) else { return false }
            return last.accessibilityFrame.minY > 0 && last.accessibilityFrame.maxY <= bottom
        }
    }

    @Test(arguments: [AppTab.home, .call])
    func bothEntriesUseTheSameOptInAndRespectOpenSettings(tab: AppTab) async throws {
        let store = try #require(SampleData.store(scene: .usual, demo: .prompts))
        await store.load()
        store.tab = tab
        let view = Group {
            if tab == .home { HomeView() } else { CallView() }
        }
        .environment(store).environment(\.accessibilityEnabled, true).environment(\.scenePhase, .active)
        let (window, host) = try mounted(view, height: 2600)
        defer { window.isHidden = true }
        func noticeCount() -> Int {
            descendantAccessibilityElements(in: host.view).count { $0.accessibilityLabel == "短い電話を使いますか？" }
        }
        try await waitUntil { noticeCount() == 1 }
        store.showsSettings = true
        try await waitUntil { noticeCount() == 0 }
        #expect(store.callPrompts.choice == .undecided)
        #expect(!store.sharesCallPlan)
    }

    @Test func quietTodayIsAvailableFromTheCallTabWhenRingingIsEnabled() async throws {
        let store = try #require(SampleData.store())
        store.tab = .call
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                   wakeMinutes: 450, ringForCalls: true, metricSources: MetricSources())
        let view = CallView().environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 1400)
        defer { window.isHidden = true }
        func button(_ label: String) -> NSObject? {
            descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == label }
        }
        try #require(button("今日は電話しないで")?.accessibilityActivate() == true)
        try await waitUntil { button("今日は電話を再開") != nil }
        #expect(store.callPrompts.isQuiet(at: store.sources.now()))
        #expect(store.activeCall == nil && store.tab == .call)
    }

    @Test(arguments: [1, 3])
    func upcomingShowsAtMostThreeDaysAndFiveEntriesUntilExpanded(perDay: Int) async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        let now = store.sources.now()
        let total = 4 * perDay
        store.tasks = (0..<total).map { index in
            let due = now.addingTimeInterval(Double((index / perDay + 1) * 86_400 + index * 60))
            return TaskItem(id: UUID(), title: "項目\(index + 1)", dueAt: due, isPlannedToday: false, category: "", statusIsDone: false)
        }
        let limit = perDay == 1 ? 3 : 5
        let view = NavigationStack { ScrollView { UpcomingView() } }
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 1800)
        defer { window.isHidden = true }
        func visible() -> [String] {
            descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel).filter { $0.contains("項目") }
        }
        try await waitUntil { !visible().isEmpty }
        #expect(visible().count == limit)
        #expect(visible().last?.hasSuffix("項目\(limit)") == true)
        let more = try #require(descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "あと\(total - limit)件を見る" })
        try #require(more.accessibilityActivate())
        try await waitUntil { visible().count == total }
        let less = try #require(descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "折りたたむ" })
        try #require(less.accessibilityActivate())
        try await waitUntil { visible().count == limit }
    }

    @Test(arguments: [false, true])
    func eitherDeclineShowsFiveOptionalReasonsWithoutEnablingShortCalls(reminder: Bool) async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        let piece = try #require(store.nowCard.piece)
        let start = FocusReminders.Start(taskID: piece.taskId, nodeID: piece.actionId, minutes: piece.minutes)
        if reminder { await store.respondToReminder(.decline(start)) } else { await store.declineNow(piece) }
        let prompt = try #require(store.startPrompt)
        let view = ScrollView { StartPromptCard(prompt: prompt) }
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        try await waitUntil { descendantAccessibilityElements(in: host.view).contains { $0.accessibilityLabel == "大きすぎた" } }
        let buttons = descendantAccessibilityElements(in: host.view)
        let labels = buttons.compactMap(\.accessibilityLabel)
        for label in ["大きすぎた", "場所が合わない", "何をするか曖昧", "余力が無い", "割り込み"] {
            #expect(labels.contains(label))
        }
        let close = try #require(buttons.first { $0.accessibilityLabel == "閉じる" })
        try #require(close.accessibilityActivate())
        #expect(store.startPrompt == nil && store.replies.awaitingReason == nil)
        #expect(!store.sharesCallPlan)
    }

    @Test func theReasonCardHidesTheReplyRowUntilClosed() async throws {
        let store = try await promptedStore()
        let prompt = try #require(store.startPrompt)
        let view = NowCardView(card: store.nowCard).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        func labels() -> [String] { descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel) }
        #expect(!labels().contains(HomeCopy.notNow))
        #expect(!labels().contains(HomeCopy.lighter))
        #expect(!labels().contains("今日はここまで・休憩"))
        #expect(labels().contains(HomeCopy.start))
        await store.answerStartPrompt(prompt, reason: .tooBig)
        try await waitUntil { !labels().contains(HomeCopy.start) }
        store.replies.startPrompt = nil
        try await waitUntil { labels().contains(HomeCopy.notNow) && labels().contains(HomeCopy.lighter) }
    }

    @Test(arguments: [false, true])
    func tooBigAlwaysOpensTheStepEditor(withBrief: Bool) async throws {
        let store = try await promptedStore()
        let asked = try #require(store.startPrompt)
        let index = try #require(store.tasks.firstIndex { $0.id == asked.target.taskID })
        if !withBrief { store.tasks[index].brief = nil }
        try #require((ConfirmationQueue.BriefPrompt(store.tasks[index]) != nil) == withBrief)
        await store.answerStartPrompt(asked, reason: .tooBig)
        let prompt = try #require(store.startPrompt)
        let (window, host) = try mounted(StartPromptCard(prompt: prompt).environment(store).environment(\.accessibilityEnabled, true))
        defer { window.isHidden = true }
        let controls = descendantAccessibilityElements(in: host.view)
        #expect(!controls.contains { $0.accessibilityLabel == "この前提で合ってる？" })
        let split = try #require(controls.first { $0.accessibilityLabel == "一歩を分ける" })
        try #require(split.accessibilityActivate())
        try await waitUntil { host.presentedViewController != nil }
        let sheet = try #require(host.presentedViewController?.view)
        try await waitUntil { descendantAccessibilityElements(in: sheet).contains { $0.accessibilityLabel?.contains("から分けて追加する一歩") == true } }
    }

    @Test func agreeingAgainClosesTheUnclearActionCard() async throws {
        let store = try await promptedStore()
        let asked = try #require(store.startPrompt)
        let brief = try #require(store.task(asked.target.taskID).flatMap(ConfirmationQueue.BriefPrompt.init))
        store.acceptBrief(brief)
        await store.answerStartPrompt(asked, reason: .unclear)
        let prompt = try #require(store.startPrompt)
        let card = StartPromptCard(prompt: prompt).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(card, height: 480)
        defer { window.isHidden = true }
        let button = try #require(descendantAccessibilityElements(in: host.view).first { $0.accessibilityLabel == "合ってる" })
        try #require(button.accessibilityActivate())
        host.view.layoutIfNeeded()
        #expect(store.replies.confirmedBriefs[brief.taskID] == brief.id)
        #expect(store.startPrompt == nil)
    }

    @Test func aMissingAgreementAndItsRecoveredPlanCanShareOneList() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan, demo: .recovered))
        await store.load()
        SampleCalls.recovered.present(in: store)
        let view = NavigationStack { ConfirmationsView() }
            .environment(store).environment(\.accessibilityEnabled, true).environment(\.scenePhase, .active)
        let (window, host) = try mounted(view)
        defer { window.isHidden = true }
        func controls() -> [NSObject] { descendantAccessibilityElements(in: host.view) }
        let message = "合意した1件を確認できませんでした"
        try await waitUntil("未照合の題名が表示される") { controls().contains { $0.accessibilityLabel == message } }
        try await waitUntil("同じ通話の案も表示される") { controls().contains { $0.accessibilityLabel == "確かめたい項目" } }
        let close = try #require(controls().first { $0.accessibilityLabel == "確認した" })
        try #require(close.accessibilityActivate())
        try await waitUntil("確認した案内が閉じる") { !controls().contains { $0.accessibilityLabel == message } }
        #expect(controls().contains { $0.accessibilityLabel == "確かめたい項目" })
    }

    @Test(arguments: [false, true])
    func aRecoveredOrAmbiguousPlanWaitsForAnExplicitChoice(hasID: Bool) async throws {
        let call = CallHandoffTests().call
        var response: [String: Any] = ["needsConfirmation": true, "taskId": UUID().uuidString, "startAt": Timestamp.format(.now)]
        if hasID { response["candidateId"] = UUID().uuidString }
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: JSONSerialization.data(withJSONObject: response))
        let plan = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "図の案", detail: detail)
        let state = try #require(SampleData.store())
        let session = CallSession(reviewing: PendingReview(call: call, items: [plan]), store: state)
        let view = CallReviewChoices(session: session).environment(state).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 480)
        defer { window.isHidden = true }
        let labels = descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(labels.contains("確かめたい項目"))
        #expect(!labels.contains("検査済みの案"))
        #expect(ReviewSelection(session.items).ids.isEmpty)
        #expect(session.requiresPhoneReview)
        try #require(session.items.count == 1)
        session.items[0].on = true
        #expect(ReviewSelection(session.items).ids == [plan.id])
    }

    @Test(arguments: [false, true])
    func aMissingAgreementKeepsOnlyItsOwnTitleEvenAfterResending(resending: Bool) async throws {
        let fixture = CallHandoffTests()
        let call = fixture.call
        let returned = UUID(), missing = UUID()
        let item = CallItemDTO(id: UUID(), callId: call.id, itemGroup: "plan", title: "図を描く",
                               detail: .init(candidateId: returned, startAt: Timestamp.format(.now), taskId: UUID()))
        let state = try fixture.store(for: PendingReview(call: call, items: [item]))
        let notes = [
            NotedItem(group: "plan", title: "図の案", candidateId: returned),
            NotedItem(group: "plan", title: "表を整える", candidateId: missing),
            NotedItem(group: "task", title: "明日の準備")
        ]
        let session: CallSession
        if resending {
            let record = TranscriptRecord(callId: call.id.uuidString, at: .now, text: "", conversationId: nil, noted: notes)
            try state.database.save(record)
            session = CallSession(resuming: record, store: state)
            await session.finish()
        } else {
            session = CallSession(sampleLines: [], notes: notes, store: state)
            session.prepareCall(.init(callId: call.id, conversationToken: "sample", variables: [:]))
            await session.hangUp()
        }
        let review = CallSessionView(session: session).environment(state).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(review, height: 800)
        defer { window.isHidden = true }
        let text = descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(text.contains("合意した1件を確認できませんでした"))
        #expect(text.contains("表を整える"))
        #expect(!text.contains("図の案") && !text.contains("明日の準備"))
        #expect(ReviewSelection(session.items).ids == [item.id])
        #expect(try state.database.transcripts(callIds: [call.id]).isEmpty)
        let reopened = Store(api: state.api, database: state.database, sources: state.sources)
        await reopened.refreshCalls()
        #expect(reopened.confirmations.agreements.map(\.titles) == [["表を整える"]])
        reopened.dismissAgreements(call.id)
        await reopened.refreshCalls()
        #expect(reopened.confirmations.agreements.isEmpty)
        #expect(reopened.confirmations.calls.first?.items.map(\.id) == [item.id])
    }

    @Test func anotherStartExplainsWhyTheCurrentTimerIsStillRunning() async throws {
        let store = try #require(SampleData.store(scene: .firstPlan))
        await store.load()
        let first = try #require(store.nowCard.piece)
        let other = try #require(store.plan?.decision?.blocks.first { $0.actionId != first.actionId })
        store.startNow(first)
        defer { store.handleFocus(.stop) }
        await store.respondToReminder(.start(.init(taskID: other.taskId, nodeID: other.actionId)))
        #expect(store.focus == first.target)
        let (window, host) = try mounted(FocusView().environment(store).environment(\.accessibilityEnabled, true), height: 800)
        defer { window.isHidden = true }
        let text = descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(text.contains("今の集中を終えてから始められます。"))
        store.handleFocus(.pause)
        #expect(store.focusStartNotice == nil)
    }

    @Test func permissionsLeaveTheFirstHomeChoiceOpen() async throws {
        let store = try #require(SampleData.store(scene: .usual, onboarded: false, demo: .prompts))
        await store.load()
        let permissions = OnboardingPermissions(choices: .constant(.init()))
            .environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(permissions, height: 600)
        defer { window.isHidden = true }
        let labels = accessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        #expect(labels.contains { $0.contains("ヘルスケア") })
        #expect(!labels.contains(SettingsCopy.ladderSharing))
        #expect(!store.callPrompts.needsNotice(store.profile))
        store.profile?.onboardedAt = Timestamp.format(store.sources.now())
        #expect(store.callPrompts.needsNotice(store.profile))
        #expect(!store.sharesCallPlan)
    }

    @Test func readingTheNoticeDoesNotChooseAnAnswer() async throws {
        let store = try #require(SampleData.store(scene: .usual, demo: .prompts))
        await store.load()
        var visible = false
        let notice = ScrollView {
            CallPromptNotice(canRead: true).onScrollVisibilityChange { visible = $0 }
        }
        .environment(store).environment(\.accessibilityEnabled, true)
        let (window, _) = try mounted(notice)
        defer { window.isHidden = true }
        let shown = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in visible }, object: nil)
        try #require(await XCTWaiter.fulfillment(of: [shown], timeout: 3) == .completed)
        #expect(store.callPrompts.choice == .undecided)
        #expect(store.callPrompts.needsNotice(store.profile))
        #expect(!store.sharesCallPlan)
    }

    @Test func theNoticeNamesWhatThePhoneSchedulerReceives() async throws {
        let store = try #require(SampleData.store(scene: .usual, demo: .prompts))
        await store.load()
        let notice = CallPromptNotice(canRead: true).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(notice, height: 600)
        defer { window.isHidden = true }
        let labels = descendantAccessibilityElements(in: host.view).compactMap(\.accessibilityLabel)
        let copy = try #require(labels.first { $0.contains("行動とタスクのID") })
        for field in ["開始時刻", "今日の作業分数", "締切", "中間期限", "見通し", "準備を始める時刻",
                      "始められなかった理由の区分", "余力が無い", "声かけの設定", "電話への応答", "この端末の識別子",
                      "健康の実測値", "サーバー"] {
            #expect(copy.contains(field))
        }
        #expect(!copy.contains("体調を含めず"))
    }

    @Test(arguments: ["ふつう", "控えめ", "使わない", "閉じる"])
    func onlyAnExplicitAnswerDismissesTheNotice(button: String) async throws {
        let store = try #require(SampleData.store(scene: .usual, demo: .prompts))
        await store.load()
        let notice = CallPromptNotice(canRead: true).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(notice, height: 600)
        defer { window.isHidden = true }
        let option = try #require(accessibilityElements(in: host.view).first { $0.accessibilityLabel == button })
        try #require(option.accessibilityActivate())
        let expected: CallPrompts.Choice = switch button {
        case "ふつう": .on(.normal)
        case "控えめ": .on(.gentle)
        default: .off
        }
        #expect(store.callPrompts.choice == expected)
        #expect(!store.callPrompts.needsNotice(store.profile))
        #expect(store.sharesCallPlan == (expected != .off))
    }
}
