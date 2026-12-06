#if os(iOS)
import ActivityKit
import AppIntents
import Foundation

struct FocusActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var endsAt: Date
        var pausedSecondsLeft: Int?
    }

    var taskTitle: String
    var stepTitle: String
}

extension Notification.Name {
    static let focusCompleteRequested = Notification.Name("focusCompleteRequested")
}

/// ロック画面の「できた」。アプリの中で動き、開いている集中画面に完了を伝える。
struct CompleteFocusIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "できた"

    func perform() async throws -> some IntentResult {
        await MainActor.run { NotificationCenter.default.post(name: .focusCompleteRequested, object: nil) }
        return .result()
    }
}
#endif
