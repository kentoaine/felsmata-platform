import SwiftUI
import Testing
@testable import FELSMATA

struct TaskFilterTests {
    @Test(arguments: [0, 25, 50, 75])
    func partialProgressCountsEvenBeforeTheFirstCompletion(percent: Int) {
        let node = TaskNode(id: UUID(), title: "図を描く", isAction: true, position: 0, progressPercent: percent)
        var task = TaskItem(id: UUID(), title: "発表", isPlannedToday: false, category: "",
                            statusIsDone: false, tree: TaskTree([node]))
        #expect(task.state == (percent == 0 ? .notStarted : .inProgress))
        #expect(!task.isDone)
        let listing = TaskListing(tasks: [task], category: nil, state: .inProgress, now: .now)
        #expect(listing.sections.flatMap(\.tasks).count == (percent == 0 ? 0 : 1))
        task.setAction(node.id, done: true)
        #expect(task.state == .done)
    }
}

@MainActor
extension TaskListingTests {
    @Test(arguments: [false, true])
    func eachFilterIsNamedAndCanBeClearedWithASecondTap(largeText: Bool) throws {
        let item = TaskItem(id: UUID(), title: "確認", isPlannedToday: false, category: "", statusIsDone: false)
        let listing = TaskListing(tasks: [item], category: nil, state: nil, now: .now)
        var selected: TaskState?
        let content = TaskStateChips(listing: listing, selection: Binding(get: { selected }, set: { selected = $0 }))
            .environment(\.accessibilityEnabled, true)
            .dynamicTypeSize(largeText ? .accessibility5 : .large)
        let (window, host) = try mounted(content, height: 420)
        defer { window.isHidden = true }
        let buttons = accessibilityElements(in: host.view)
        #expect(buttons.compactMap(\.accessibilityLabel) == ["未着手、1件", "実施中、0件", "完了、0件"])
        for (button, state) in zip(buttons, TaskState.allCases) {
            #expect(button.accessibilityFrame.height >= 44 && button.accessibilityFrame.width >= 44)
            #expect(!button.accessibilityTraits.contains(.selected))
            try #require(button.accessibilityActivate())
            #expect(selected == state)
        }
        let last = try #require(buttons.last)
        try #require(last.accessibilityActivate())
        #expect(selected == nil)
    }

    @Test func voiceOverOnlyAnnouncesTheActiveFilterAsSelected() throws {
        let listing = TaskListing(tasks: [], category: nil, state: .inProgress, now: .now)
        let content = TaskStateChips(listing: listing, selection: .constant(.inProgress))
            .environment(\.accessibilityEnabled, true)
        let (window, host) = try mounted(content, height: 200)
        defer { window.isHidden = true }
        let selected = accessibilityElements(in: host.view).filter { $0.accessibilityTraits.contains(.selected) }
        #expect(selected.compactMap(\.accessibilityLabel) == ["実施中、0件"])
    }
}
