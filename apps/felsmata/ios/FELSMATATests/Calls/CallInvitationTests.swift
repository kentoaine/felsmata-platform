import CallKit
import Foundation
import Testing
@testable import FELSMATA

@MainActor
struct CallInvitationTests {
    private func callBody(_ invitation: CallInvitation) throws -> [String: Any] {
        let store = try #require(SampleData.store())
        let input = store.callStartInput(kind: invitation.kind, invitation: invitation)
        let json = try JSONSerialization.jsonObject(with: APIClient.encoder.encode(input))
        return try #require(json as? [String: Any])
    }

    @Test func aVoipActionIsReportedAndKeepsItsExactSubjectWhenTheCallStarts() throws {
        let example = """
        {"aps":{},"callId":"00000000-0000-4000-8000-000000000001","kind":"nudge","callerName":"FELSMATA",
        "expiresAt":"2026-12-07T23:41:00.000Z","shortCallKind":"action","actionId":"00000000-0000-4000-8000-000000000002"}
        """
        let payload = try #require(JSONSerialization.jsonObject(with: Data(example.utf8)) as? [String: Any])
        var reports: [CallInvitation] = []
        CallKitService.reportIncoming(payload) { call, update in
            reports.append(call)
            #expect(update.localizedCallerName == "取りかかりの確認")
        }
        #expect(reports.count == 1)
        let call = try #require(reports.first)
        #expect(call.callID?.uuidString == payload["callId"] as? String)
        #expect(call.expiresAt == payload["expiresAt"] as? String)
        let body = try callBody(call)
        #expect(body["supportsCallBrain"] as? Bool == true)
        #expect(body["kind"] as? String == "nudge")
        #expect(body["shortCallKind"] as? String == "action")
        #expect(body["actionId"] as? String == payload["actionId"] as? String)
        #expect(body["taskId"] == nil && body["callId"] == nil)
    }

    @Test(arguments: [
        ("before_event", "checkin", "before_event"), ("nudge", "nudge", "action"),
        ("checkin", "checkin", ""), ("at_risk", "checkin", ""), ("morning", "morning", ""), ("evening", "evening", "")
    ])
    func oldPushesDoNotAddAnUnspecifiedID(kind: String, wire: String, subject: String) throws {
        let body = try callBody(CallInvitation(["kind": kind]))
        #expect(body["kind"] as? String == wire)
        if subject.isEmpty { #expect(body["shortCallKind"] == nil) }
        else { #expect(body["shortCallKind"] as? String == subject) }
        #expect(body["taskId"] == nil && body["actionId"] == nil)
    }

    @Test func anExplicitRiskCarriesOnlyThatTaskEvenIfThePlanHasChanged() throws {
        let task = UUID()
        let invitation = CallInvitation(["kind": "checkin", "shortCallKind": "at_risk", "taskId": task.uuidString])
        let body = try callBody(invitation)
        #expect(invitation.shortCall == .atRisk)
        #expect(body["kind"] as? String == "checkin")
        #expect(body["shortCallKind"] as? String == "at_risk")
        #expect((body["taskId"] as? String).flatMap(UUID.init(uuidString:)) == task)
        #expect(body["actionId"] == nil)
    }

    @Test func unknownPushesStillReportOnceAndKeepShortCallsBounded() throws {
        let payloads: [[AnyHashable: Any]] = [
            [:], ["kind": "future"], ["kind": "nudge", "shortCallKind": "future"],
            ["kind": "before_event", "shortCallKind": "future", "actionId": UUID().uuidString], ["kind": "nudge", "shortCallKind": 4],
            ["kind": "checkin", "expiresAt": "2001-01-01T10:00:00.000Z", "callId": "invalid"]
        ]
        for payload in payloads {
            var reports: [CallInvitation] = []
            CallKitService.reportIncoming(payload) { call, update in
                reports.append(call)
                #expect(update.remoteHandle?.type == .generic && !update.hasVideo)
                if payload["shortCallKind"] != nil { #expect(update.localizedCallerName == "短い電話") }
            }
            #expect(reports.count == 1)
            let body = try callBody(#require(reports.first))
            #expect((reports.first?.shortCall != nil) == (payload["shortCallKind"] != nil))
            #expect(body["kind"] as? String == "checkin")
            #expect(body["shortCallKind"] == nil)
            #expect(body["actionId"] == nil && body["taskId"] == nil)
        }
    }

    @Test func theSchedulerReceivesNoResponseUntilShortCallsAreEnabled() async throws {
        let server = SampleServer()
        let store = try #require(SampleData.store(server: server))
        await store.load()
        store.profile?.ringForCalls = true
        let reply = RingResponse(callId: UUID(), response: .missed)
        await store.sendRingResponse(reply)
        store.callPrompts.choose(nil)
        await store.sendRingResponse(reply)
        #expect(await !server.requests.contains("POST /v1/calls/ring-response"))
    }

    @Test(arguments: [RingResponse.Response.answered, .declined, .missed])
    func reportsTheVoipCallIDToTheScheduler(response: RingResponse.Response) async throws {
        let id = UUID()
        let sample = try #require(SampleData.store())
        await confirmation("元の着信に対し応答を1回だけ送る") { sent in
            let api = APIClient(baseURL: sample.api.baseURL, accessToken: { "sample" }) { request in
                let url = try #require(request.url)
                #expect(request.httpMethod == "POST" && url.path == "/v1/calls/ring-response")
                let body = try JSONDecoder().decode([String: String].self, from: #require(request.httpBody))
                #expect(body["response"] == response.rawValue)
                #expect(body["callId"].flatMap(UUID.init(uuidString:)) == id)
                #expect(body.count == 2)
                sent()
                return (Data(), try #require(HTTPURLResponse(url: url, statusCode: 204, httpVersion: nil, headerFields: nil)))
            }
            let store = Store(api: api, database: sample.database, sources: sample.sources)
            store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440,
                                       wakeMinutes: 420, ringForCalls: true, metricSources: MetricSources(),
                                       onboardedAt: Timestamp.format(.now))
            store.callPrompts.choose(.normal)
            await store.sendRingResponse(RingResponse(callId: id, response: response))
        }
    }
}
