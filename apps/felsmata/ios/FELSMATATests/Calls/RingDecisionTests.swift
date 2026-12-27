import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

@MainActor
struct RingDecisionTests {
    private func patch(_ setting: CallTimeSetting, from profile: ProfileDTO? = nil) -> ProfilePatch {
        var patch = ProfilePatch()
        setting.write(to: &patch, changedFrom: profile)
        return patch
    }

    @Test func automaticByDefaultAndOnlyAnExplicitTimeOverridesIt() async throws {
        let store = try #require(SampleData.store())
        let old: MeResponse = try await store.api.get("/v1/me")
        #expect(old.profile.morningCallAuto == nil)
        var morning = CallTimeSetting(.morning, profile: old.profile)
        #expect(morning.automatic && morning.summary == "朝 おまかせ")
        #expect(CallTimeSetting(.morning).automatic)

        morning.automatic = false
        morning.time = ClockTime.date(minutes: 505)
        try await store.update(patch(morning))
        let fixed: MeResponse = try await store.api.get("/v1/me")
        #expect(fixed.profile.morningCallAuto == false)
        #expect(fixed.profile.morningCallMinutes == 505)
        #expect(CallTimeSetting(.morning, profile: fixed.profile).summary == "朝 8:25")

        morning.automatic = true
        try await store.update(patch(morning))
        #expect(store.profile?.morningCallAuto == true)
        #expect(store.profile?.morningCallMinutes == 505)
        morning.enabled = false
        try await store.update(patch(morning))
        let stopped: MeResponse = try await store.api.get("/v1/me")
        #expect(stopped.profile.morningCallMinutes == nil)
        #expect(CallTimeSetting(.morning, profile: stopped.profile).summary == nil)
        #expect(stopped.profile.eveningCallMinutes == old.profile.eveningCallMinutes)
    }

    @Test func eveningStartsAtTenButPreservesAnExistingTimeAndExplicitStop() async throws {
        let store = try #require(SampleData.store())
        let old: MeResponse = try await store.api.get("/v1/me")
        let initial = CallTimeSetting(.evening)
        #expect(initial.automatic && initial.minutes == 1320)
        var evening = CallTimeSetting(.evening, profile: old.profile)
        #expect(!evening.automatic && evening.summary == "夜 22:00")
        let unchanged = try JSONEncoder().encode(patch(evening, from: old.profile))
        #expect(unchanged == Data("{}".utf8))
        evening.automatic = true
        let change = patch(evening, from: old.profile)
        #expect(change.morningCallMinutes == nil && change.morningCallAuto == nil)
        try await store.update(change)
        #expect(store.profile?.eveningCallAuto == true)
        #expect(store.profile?.eveningCallMinutes == 1320)
        #expect(evening.summary == "夜 おまかせ")
        evening.enabled = false
        try await store.update(patch(evening))
        let stopped: MeResponse = try await store.api.get("/v1/me")
        #expect(stopped.profile.eveningCallMinutes == nil)
        #expect(stopped.profile.eveningCallAuto == true)
        #expect(CallTimeSetting(.evening, profile: stopped.profile).summary == nil)
        evening.enabled = true
        evening.automatic = false
        evening.time = ClockTime.date(minutes: 1500)
        try await store.update(patch(evening))
        #expect(store.profile?.eveningCallMinutes == 1500 && store.profile?.eveningCallAuto == false)
    }

    @Test func approvingATimeChangesModeButStoppingDoesNot() async throws {
        let store = try #require(SampleData.store())
        try await store.update(patch(CallTimeSetting(.morning)))
        try await store.update(patch(CallTimeSetting(.evening)))
        try await store.applyCallPreferences([.morning(nil)], localBlocks: [])
        #expect(store.profile?.morningCallMinutes == nil)
        #expect(store.profile?.morningCallAuto == true)
        try await store.applyCallPreferences([.morning(540)], localBlocks: [])
        #expect(store.profile?.morningCallMinutes == 540)
        #expect(store.profile?.morningCallAuto == false)
        try await store.applyCallPreferences([.evening(nil)], localBlocks: [])
        #expect(store.profile?.eveningCallMinutes == nil && store.profile?.eveningCallAuto == true)
        try await store.applyCallPreferences([.evening(1320)], localBlocks: [])
        #expect(store.profile?.eveningCallMinutes == 1320 && store.profile?.eveningCallAuto == false)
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
        try await store.update(patch(CallTimeSetting(.morning)))
        let data = Data("""
        {"callRule":{"kind":"missed","callKind":"morning","weekday":3,"at":1796684400000,
          "reason":"sleeping","preferredMinutes":510}}
        """.utf8)
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: data)
        var row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "memory", title: "火曜の朝の電話を8:30ごろにする", detail: detail)
        var item = try #require(ReviewItem(row))
        #expect(item.callRule == .missed(.morning, adjustsTime: true))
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

    @Test func eveningAdjustmentNeedsSelectionAndDoesNotChangeTheBaseTime() async throws {
        let store = try #require(SampleData.store())
        try await store.update(patch(CallTimeSetting(.evening)))
        let data = Data("""
        {"callRule":{"kind":"missed","callKind":"evening","weekday":3,"at":1796684400000,
          "reason":"busy","preferredMinutes":1290,"adjustsTime":true}}
        """.utf8)
        let detail = try APIClient.decoder.decode(CallItemDetail.self, from: data)
        var row = CallItemDTO(id: UUID(), callId: UUID(), itemGroup: "memory", title: "火曜の夜の電話を21:30に近づける", detail: detail)
        var item = try #require(ReviewItem(row))
        #expect(item.callRule == .missed(.evening, adjustsTime: true))
        #expect(item.title == row.title && item.note == "おまかせのときに反映")
        #expect(!item.on && ReviewSelection([item]).ids.isEmpty)
        item.on = true
        #expect(ReviewSelection([item]).ids == [row.id])
        let session = CallSession.sample("rules", store: store)
        session.items = [item]
        #expect(await session.apply())
        #expect(store.profile?.eveningCallAuto == true && store.profile?.eveningCallMinutes == 1320)
        #expect(try store.memory.all().isEmpty)
        row.detail.callRule?.adjustsTime = nil
        row.title = "火曜の夜は手が離せなかった（記録だけ）"
        #expect(ReviewItem(row)?.note.isEmpty == true)
        row.detail.callRule?.preferredMinutes = nil
        row.detail.callRule?.reason = .sleeping
        row.title = "火曜の夜は寝ていた（記録だけ）"
        #expect(ReviewItem(row)?.callRule == .missed(.evening, adjustsTime: false))
        #expect(ReviewItem(row)?.on == false)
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

    @MainActor @Test func ringingStaysOffUntilTheOwnerTurnsItOn() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let before = try #require(store.profile)
        #expect(!before.ringsForCalls && CallTimeSetting.summary(before) == "鳴らさない")

        try await store.update(ProfilePatch(ringForCalls: true))
        let on = try #require(store.profile)
        #expect(on.ringsForCalls)
        #expect(on.morningCallMinutes == before.morningCallMinutes && on.eveningCallMinutes == before.eveningCallMinutes)
        #expect(CallTimeSetting.summary(on).hasPrefix("朝 "))
        let sent = try JSONSerialization.jsonObject(with: APIClient.encoder.encode(ProfilePatch(ringForCalls: false))) as? [String: Bool]
        #expect(sent == ["ringForCalls": false])
    }
}
