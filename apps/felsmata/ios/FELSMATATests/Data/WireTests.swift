import Foundation
import Testing
@testable import FELSMATA

struct WireTests {
    @Test func metricSourcesUseSnakeCaseOnTheWire() throws {
        let json = Data(#"{"sleep":"oura","hrv":"apple","resting_heart_rate":"oura"}"#.utf8)
        let sources = try APIClient.decoder.decode(MetricSources.self, from: json)
        #expect(sources.restingHeartRate == "oura")
        #expect(sources.sleep == "oura")
        let encoded = String(decoding: try APIClient.encoder.encode(sources), as: UTF8.self)
        #expect(encoded.contains("resting_heart_rate"))
    }

    @Test func readsTheProfileRowAsTheServerSendsIt() throws {
        let json = Data(#"""
        {"profile":{"user_id":"0b9f6c0e-1a2b-4c3d-8e4f-5a6b7c8d9e0f","display_name":"","life_context":"",
        "bedtime_minutes":1440,"wake_minutes":450,"morning_call_minutes":null,"evening_call_minutes":null,
        "metric_sources":{"sleep":"oura","hrv":"apple","resting_heart_rate":"apple"},"onboarded_at":null},"categories":[]}
        """#.utf8)
        let me = try APIClient.decoder.decode(MeResponse.self, from: json)
        #expect(me.profile.bedtimeMinutes == 1440)
        #expect(me.profile.onboardedAt == nil)
        #expect(me.profile.metricSources.restingHeartRate == "apple")
    }

    @Test func failureNotesNameWhereItStopped() {
        #expect(APIClient.Failure.note(for: APIClient.Failure.server(status: 502, code: "database_error")) == "サーバー 502 database_error")
        #expect(APIClient.Failure.note(for: APIClient.Failure.signedOut(response: .invalidToken)) == "サインインの確認に失敗（401）")
        #expect(APIClient.Failure.note(for: APIClient.Failure.offline) == "通信できない")
    }

    @Test func timestampsAcceptFractionalSeconds() {
        #expect(Timestamp.parse("2026-12-07T01:02:03.456789+00:00") == Timestamp.parse("2026-12-07T01:02:03Z"))
        #expect(Timestamp.parse("なし") == nil)
    }
}
