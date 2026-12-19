import Foundation
import SwiftUI
import Testing
@testable import FELSMATA

@MainActor
struct InboxOriginTests {
    private func inboxItem(origin: [String: String]?) throws -> InboxItem {
        var task: [String: Any] = [
            "id": UUID().uuidString, "title": "資料の確認", "goal": "", "load": "normal",
            "status": "inbox", "source": "mcp", "created_at": "2026-12-01T00:00:00Z",
        ]
        task["origin"] = origin
        let data = try JSONSerialization.data(withJSONObject: ["categories": [], "tasks": [task]])
        let response = try APIClient.decoder.decode(TasksResponse.self, from: data)
        let store = try #require(SampleData.store())
        store.mergeTasks(response.tasks)
        #expect(store.tasks.isEmpty)
        return try #require(store.inbox.first)
    }

    @Test func oldAndPartialResponsesKeepTheSourceSymbol() throws {
        for origin in [nil, [:], ["kind": "mail"], ["label": "資料"], ["kind": "mail", "label": " "]] {
            let item = try inboxItem(origin: origin)
            #expect(item.symbol == "sparkles")
            #expect(item.origin == nil)
        }
    }

    @Test func originKindsUseSpecificSymbolsAndKeepTheLabel() throws {
        let symbols = ["mail": "envelope", "chat": "bubble.left", "calendar": "calendar",
                       "document": "doc.text", "other": "link", "unknown": "link"]
        for (kind, symbol) in symbols {
            let item = try inboxItem(origin: ["kind": kind, "label": "資料"])
            #expect(item.origin?.symbol == symbol)
            #expect(item.origin?.label == "資料")
            #expect(item.origin?.excerpt == nil)
            #expect(item.origin?.link == nil)
        }
    }

    @Test func onlyExplicitHTTPSLinksWithAHostCanOpen() throws {
        let path = "https://example.com/document?id=1#page"
        let item = try inboxItem(origin: ["kind": "document", "label": "資料", "url": path])
        #expect(item.origin?.link?.absoluteString == path)
        for address in ["http://example.com", "javascript:void(0)", "file:///example", "//example.com",
                        "https:/document", "https://", "https://example.org@example.com/", "https://example.com/%0A"] {
            let invalid = try inboxItem(origin: ["kind": "document", "label": "資料", "url": address])
            #expect(invalid.origin?.link == nil)
            #expect(invalid.origin?.label == "資料")
        }
    }

    @Test func sampleKeepsDetailsOnlyOnTheProposal() async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let proposal = try #require(store.inbox.first { $0.origin != nil })
        #expect(proposal.origin?.excerpt?.isEmpty == false)
        #expect(proposal.origin?.link?.host == "example.com")
        #expect(store.inbox.first { $0.symbol == "mic" }?.origin == nil)
        let single: TaskDTO = try await store.api.get("/v1/tasks/\(proposal.id.uuidString)")
        #expect(InboxOrigin(single.origin) == proposal.origin)
    }
}

@MainActor
extension TaskListingTests {
    @Test(arguments: ["追加", "捨てる"])
    func openingTheSourceKeepsBothInboxActionsSeparate(action: String) async throws {
        let store = try #require(SampleData.store())
        await store.load()
        let item = try #require(store.inbox.first { $0.origin != nil })
        let view = InboxRow(item: item).environment(store).environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(view, height: 320)
        defer { window.isHidden = true }
        func elements() -> [NSObject] {
            host.view.layoutIfNeeded()
            return accessibilityElements(in: host.view)
        }
        let link = "元を開く、example.com"
        #expect(!elements().contains { $0.accessibilityLabel == link })
        let heading = try #require(elements().first { $0.accessibilityLabel?.contains(item.title) == true })
        try #require(heading.accessibilityActivate())
        #expect(elements().contains { $0.accessibilityLabel == link })
        #expect(store.inbox.contains { $0.id == item.id })
        let button = try #require(elements().first { $0.accessibilityLabel == action })
        try #require(button.accessibilityActivate())
        #expect(!store.inbox.contains { $0.id == item.id })
    }
}
