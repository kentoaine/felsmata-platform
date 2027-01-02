import Foundation
import UserNotifications

extension AppDelegate: UNUserNotificationCenterDelegate {
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let request = response.notification.request
        let action = response.actionIdentifier
        if request.trigger is UNPushNotificationTrigger,
           let alert = CallAlert(userInfo: request.content.userInfo, action: action) {
            await model.readyStore()?.startCall(alert.kind, about: alert.subject)
            return
        }
        if let prompt = PlaceSuggestion(request: request) {
            await model.handleSuggestion(prompt, action: action)
            return
        }
        if request.content.categoryIdentifier == EventEnd.prefix,
           let value = request.content.userInfo["owner"] as? String, let owner = UUID(uuidString: value) {
            await model.respondToEvent(id: request.identifier, owner: owner,
                                       reply: EventEnd.Reply(rawValue: action) ?? .ignored,
                                       text: (response as? UNTextInputNotificationResponse)?.userText,
                                       opened: action == UNNotificationDefaultActionIdentifier)
            return
        }
        if request.content.categoryIdentifier == QuestionNotices.category {
            await model.readyStore()?.openQuestion(from: request)
            return
        }
        guard request.content.categoryIdentifier == FocusReminders.category,
              let store = await model.readyStore(),
              let intent = FocusReminders.intent(for: request, action: action, owner: store.database.owner) else { return }
        if !store.isLoaded { await model.refresh(.load) }
        guard model.store === store, store.isLoaded else { return }
        if ProgressDestination.enabled, action == UNNotificationDefaultActionIdentifier,
           case let .start(start) = intent, !store.showsFocus {
            store.openProgress(after: start)
            return
        }
        await store.respondToReminder(intent)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.content.foregroundPresentation
    }
}

extension UNNotificationContent {
    /// 最初の通話へ誘う通知は、アプリを開いている間は出さない。同じ入口が画面にある。
    var foregroundPresentation: UNNotificationPresentationOptions {
        userInfo["callKind"] as? String == CallKind.intake.rawValue ? [] : [.banner, .sound]
    }
}

extension AppModel {
    func handleSuggestion(_ prompt: PlaceSuggestion, action: String) async {
        let reaction = PlaceSuggestion.Reaction(rawValue: action)
        guard reaction != nil || action == UNNotificationDefaultActionIdentifier,
              let opened = await readyStore(), opened.database.owner == prompt.owner else { return }
        if reaction == .accepted, !opened.isLoaded { await refresh(.load) }
        do { try await opened.loadProfileIfNeeded() } catch { return }
        guard store === opened, prompt.owner == opened.suggestionOwner,
              opened.maySuggest(prompt.start, at: opened.sources.now()) else { return }
        opened.placeSuggestions.show(prompt)
        if let reaction {
            if reaction == .accepted { opened.tab = .home }
            await opened.respond(to: prompt, with: reaction)
        } else if opened.confirmations.place?.id == prompt.id {
            opened.openConfirmations()
        } else {
            opened.tab = .home
        }
    }
}
