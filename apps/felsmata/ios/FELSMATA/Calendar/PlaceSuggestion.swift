import Foundation
import UserNotifications

struct PlaceSuggestionResponse: Decodable {
    struct Suggestion: Decodable {
        let taskId: UUID
        let nodeId: UUID?
        let notice: PlaceSuggestion.Notice
    }

    let id: UUID?
    let skip: String?
    let suggestion: Suggestion?

    func prompt(owner: UUID) -> PlaceSuggestion? {
        guard skip == nil, let id, let suggestion else { return nil }
        return PlaceSuggestion(id: id, owner: owner,
                               start: .init(taskID: suggestion.taskId, nodeID: suggestion.nodeId), notice: suggestion.notice)
    }
}

struct PlaceSuggestion: Identifiable, Equatable {
    enum Trigger: String, Encodable {
        case arrived, left, eventEnded = "event_ended"
    }

    struct Input: Encodable {
        let now: Date
        let trigger: Trigger
        let place: PlaceTag
        let nextEventAt: Date?
    }

    enum Reaction: String, Encodable { case accepted, declined }

    struct Reply: Encodable {
        let response: Reaction
    }

    struct Notice: Decodable, Equatable {
        let title: String
        let body: String
    }

    let id: UUID
    let owner: UUID
    let start: FocusReminders.Start
    let notice: Notice
}

extension PlaceSuggestion {
    static let categoryID = "place-suggestion"

    static var category: UNNotificationCategory {
        let accept = UNNotificationAction(identifier: Reaction.accepted.rawValue, title: "始める", options: [.foreground])
        let decline = UNNotificationAction(identifier: Reaction.declined.rawValue, title: "今はしない", options: [.authenticationRequired])
        return UNNotificationCategory(identifier: categoryID, actions: [accept, decline], intentIdentifiers: [])
    }

    static func notificationID(owner: UUID) -> String { categoryID + "-" + owner.uuidString }

    var request: UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.categoryIdentifier = Self.categoryID
        content.sound = .default
        content.userInfo = start.userInfo
        content.userInfo["id"] = id.uuidString
        content.userInfo["owner"] = owner.uuidString
        return UNNotificationRequest(identifier: Self.notificationID(owner: owner), content: content, trigger: nil)
    }

    init?(request: UNNotificationRequest) {
        let content = request.content
        let info = content.userInfo
        guard content.categoryIdentifier == Self.categoryID, request.trigger == nil,
              let raw = info["id"] as? String, let id = UUID(uuidString: raw),
              let user = info["owner"] as? String, let owner = UUID(uuidString: user),
              let start = FocusReminders.Start(userInfo: info) else { return nil }
        self.init(id: id, owner: owner, start: start, notice: .init(title: content.title, body: content.body))
        guard Self.notificationID(owner: owner) == request.identifier else { return nil }
    }
}

struct PlaceNotifications {
    var enabled: () async -> Bool = {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus.canDeliverReminders
    }
    var deliver: (PlaceSuggestion) async throws -> Void = { prompt in
        try await UNUserNotificationCenter.current().add(prompt.request)
    }
    var delivered: (UUID) async -> PlaceSuggestion? = { owner in
        let notices = await UNUserNotificationCenter.current().deliveredNotifications()
        return notices.first { $0.request.identifier == PlaceSuggestion.notificationID(owner: owner) }
            .flatMap { PlaceSuggestion(request: $0.request) }
    }
    var remove: (UUID) -> Void = { owner in
        let ids = [PlaceSuggestion.notificationID(owner: owner)]
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }
}
