#if os(iOS)
import ActivityKit
import AppIntents
import Foundation

struct FocusActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var endsAt: Date
        var pausedSecondsLeft: Int?
        var resting: Bool
    }

    var sessionID: String
    var taskTitle: String
    var actionTitle: String
}

struct CompleteFocusIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "できた"
    @Parameter(title: "集中") var sessionID: String
    @MainActor static var complete: ((UUID, Date) async -> Void)?

    init() {}

    init(sessionID: String) {
        self.sessionID = sessionID
    }

    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: sessionID) {
            await Self.complete?(id, .now)
        }
        return .result()
    }
}
#endif
