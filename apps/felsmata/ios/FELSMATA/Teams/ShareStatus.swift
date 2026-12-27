import Foundation

// チームへの共有の状態。iPhone では範囲を選ばず、見せている先の確認と「すべて非公開」だけを行う。

struct GroupDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var name: String
    var status: String
}

struct GroupsResponse: Codable {
    var groups: [GroupDTO]
}

struct MyShareDTO: Codable, Equatable {
    var groupId: UUID
    var scope: String
    var policyVersion: String?
    var confirmedAt: Date?
    var consentCurrent: Bool

    var isShared: Bool { scope != "hidden" }
}

struct MySharesResponse: Codable {
    var shares: [MyShareDTO]
}

extension Store {
    func shareStatus() async throws -> (groups: [GroupDTO], shares: [MyShareDTO]) {
        let groups: GroupsResponse = try await api.get("/v1/groups")
        let shares: MySharesResponse = try await api.get("/v1/groups/shares")
        return (groups.groups, shares.shares)
    }

    func hideAllShares() async throws {
        try await api.send("POST", "/v1/groups/shares/hide-all", [String: String]())
    }
}
