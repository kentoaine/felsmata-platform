import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

@MainActor
struct RingDecisionTests {
    @Test func automaticByDefaultAndOnlyAnExplicitTimeOverridesIt() async throws {
        let store = try #require(SampleData.store())
        let old: MeResponse = try await store.api.get("/v1/me")
        #expect(old.profile.morningCallAuto == nil)
        var morning = MorningCallSetting(profile: old.profile)
        #expect(morning.automatic && morning.summary == "おまかせ")
        #expect(MorningCallSetting().automatic)

        morning.automatic = false
        morning.time = ClockTime.date(minutes: 505)
        try await store.update(morning.patch)
        let fixed: MeResponse = try await store.api.get("/v1/me")
        #expect(fixed.profile.morningCallAuto == false)
        #expect(fixed.profile.morningCallMinutes == 505)
        #expect(MorningCallSetting(profile: fixed.profile).summary == "8:25")

        morning.automatic = true
        try await store.update(morning.patch)
        #expect(store.profile?.morningCallAuto == true)
        #expect(store.profile?.morningCallMinutes == 505)
        morning.enabled = false
        try await store.update(morning.patch)
        let stopped: MeResponse = try await store.api.get("/v1/me")
        #expect(stopped.profile.morningCallMinutes == nil)
        #expect(MorningCallSetting(profile: stopped.profile).summary == nil)
        #expect(stopped.profile.eveningCallMinutes == old.profile.eveningCallMinutes)
    }

    @Test func approvingATimeChangesModeButStoppingDoesNot() async throws {
        let store = try #require(SampleData.store())
        try await store.update(MorningCallSetting().patch)
        try await store.applyCallPreferences([.morning(nil)], localBlocks: [])
        #expect(store.profile?.morningCallMinutes == nil)
        #expect(store.profile?.morningCallAuto == true)
        try await store.applyCallPreferences([.morning(540)], localBlocks: [])
        #expect(store.profile?.morningCallMinutes == 540)
        #expect(store.profile?.morningCallAuto == false)
    }

    @Test func alertTapSelectsOnlyTheSuggestedMorningOrEveningCall() {
        let tap = UNNotificationDefaultActionIdentifier
        for kind in [CallKind.morning, .evening] {
            let payload = ["callKind": kind.rawValue]
            #expect(CallAlert.kind(userInfo: payload, action: tap) == kind)
            #expect(CallAlert.kind(userInfo: payload, action: UNNotificationDismissActionIdentifier) == nil)
        }
        for value in ["manual", "checkin", "nudge", "unknown", ""] {
            #expect(CallAlert.kind(userInfo: ["callKind": value], action: tap) == nil)
        }
        #expect(CallAlert.kind(userInfo: ["kind": "morning"], action: tap) == nil)
        #expect(CallAlert.kind(userInfo: [:], action: tap) == nil)
    }

    @Test func missedCallIsOffByDefaultAndNeverBecomesALocalMemoryOrAFixedTime() async throws {
        let store = try #require(SampleData.store())
        try await store.update(MorningCallSetting().patch)
        let data = Data("""
        {"callRule":{"kind":"missed","callKind":"morning","weekday":3,"at":1796684400000,
          "reason":"sleeping","preferredMinutes":510}}
        """.utf8)
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: data)
        var row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "memory", title: "火曜の朝の電話を8:30ごろにする", detail: detail)
        var item = try #require(ReviewItem(row))
        #expect(item.callRule == .missed(.morning, adjustsMorning: true))
        #expect(item.title == row.title && item.note == "おまかせのときに反映")
        #expect(!item.on && ReviewSelection([item]).ids.isEmpty)
        item.on = true
        let selection = ReviewSelection([item])
        #expect(selection.ids == [row.id])
        #expect(selection.memories.isEmpty && selection.memoryChanges.isEmpty)
        let session = CallSession.sample("rules", store: store)
        session.items = [item]
        #expect(await session.apply())
        #expect(store.profile?.morningCallAuto == true)
        #expect(store.profile?.morningCallMinutes == 480)
        #expect(try store.memory.all().isEmpty)

        row.detail.callRule?.weekday = 8
        #expect(ReviewItem(row) == nil)
        row.detail.callRule = .init(kind: .missed, callKind: .evening, weekday: 3, at: 1796684400000, reason: .other)
        row.title = "火曜の夜はその他の理由（記録だけ）"
        #expect(ReviewItem(row)?.note == "")
        #expect(ReviewItem(row)?.on == false)
        row.detail.callRule = .init(kind: .morning, minutes: 540)
        #expect(ReviewItem(row)?.callRule == .morning(540))
    }

    @Test func ringStatusShowsTheDecisionAndSourceEvenAfterARetry() throws {
        let data = Data("""
        {"device":true,
         "last":{"at":"2026-12-08T03:10:00Z","kind":"morning","test":false,"outcome":"sent"},
         "rings":[
           {"at":"2026-12-08T03:00:00Z","kind":"morning","test":false,"outcome":"sent","decision":"ring","decisionSource":"default"},
           {"at":"2026-12-08T02:30:00Z","kind":"morning","test":false,"outcome":"skipped","decision":"skip","decisionSource":"jev"},
           {"at":"2026-12-07T12:30:00Z","kind":"evening","test":false,"outcome":"sent","decision":"notify","decisionSource":"jev"}]}
        """.utf8)
        var status = try APIClient.decoder.decode(RingStatus.self, from: data)
        let clock: (Date) -> String = { _ in "8:00" }
        #expect(status.last?.decision == nil)
        #expect(status.lastNote(clock: clock) == "8:00 送信済み")
        #expect(status.previousDecisionNote(clock: clock) == "8:00 電話・既定")
        let history = try #require(status.rings)
        try #require(history.count == 3)
        status.last = history[1]
        #expect(status.lastNote(clock: clock) == "8:00 見送り・Jev")
        #expect(status.previousDecisionNote(clock: clock) == nil)
        status.last = history[2]
        #expect(status.lastNote(clock: clock) == "8:00 通知・Jev 送信済み")
    }
}
