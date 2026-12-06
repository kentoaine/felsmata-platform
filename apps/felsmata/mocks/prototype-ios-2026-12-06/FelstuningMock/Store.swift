import SwiftUI

enum AppTab: Hashable {
    case home, condition, tasks, call
}

enum TaskWhen {
    case today, soon
}

struct SubTask: Identifiable {
    let id = UUID()
    var title: String
    var minutes: Int
    var done = false
}

struct TaskItem: Identifiable {
    let id = UUID()
    var title: String
    var due: String
    var when: TaskWhen
    var category: String
    var prepared = 0
    var subs: [SubTask]

    var doneCount: Int { subs.filter(\.done).count }
    var isDone: Bool { doneCount == subs.count }
    var minutesLeft: Int { subs.filter { !$0.done }.reduce(0) { $0 + $1.minutes } }
    var nextSub: SubTask? { subs.first { !$0.done } }
}

struct TaskCategory: Identifiable {
    let name: String
    let color: Color
    var id: String { name }
}

struct InboxItem: Identifiable {
    let id = UUID()
    var title: String
    var symbol: String
}

enum SlotKind {
    case fixed, task, rest, sleep

    var symbol: String {
        switch self {
        case .fixed: "calendar"
        case .task: "checkmark.square"
        case .rest: "cup.and.saucer"
        case .sleep: "moon"
        }
    }
}

enum SlotState {
    case past, current, upcoming
}

struct Slot: Identifiable {
    let id = UUID()
    var time: String
    var kind: SlotKind
    var name: String
    var state: SlotState = .upcoming
}

struct FocusTarget: Identifiable {
    let taskID: UUID
    let subID: UUID
    var id: UUID { subID }
}

@Observable
final class Store {
    private static let palette = [Theme.action, Theme.lavender, Theme.blue, Theme.magenta]

    var categories = [
        TaskCategory(name: "FELSMATA", color: Theme.action),
        TaskCategory(name: "Lab", color: Theme.lavender),
        TaskCategory(name: "Home work", color: Theme.blue),
    ]

    var tab: AppTab = .home
    var focus: FocusTarget?
    var showsSettings = false
    var cheerCount = 0
    var nowIndex = 0

    var tasks: [TaskItem] = [
        TaskItem(title: "発表資料の作成", due: "明日", when: .soon, category: "FELSMATA", prepared: 3, subs: [
            SubTask(title: "発表目的の整理", minutes: 15, done: true),
            SubTask(title: "スライドの見出しを3つ", minutes: 15),
            SubTask(title: "各スライドの執筆", minutes: 60),
            SubTask(title: "全体の確認", minutes: 15),
        ]),
        TaskItem(title: "実験レポート", due: "12/9", when: .soon, category: "Lab", prepared: 2, subs: [
            SubTask(title: "データの整理", minutes: 30),
            SubTask(title: "考察", minutes: 60),
            SubTask(title: "体裁", minutes: 30),
        ]),
        TaskItem(title: "メールの返信", due: "今日", when: .today, category: "Home work", subs: [
            SubTask(title: "返信", minutes: 5),
        ]),
    ]

    var inbox: [InboxItem] = [
        InboxItem(title: "研究室の資料を確認する", symbol: "phone"),
        InboxItem(title: "ミーティングの日程を返信する", symbol: "mic"),
    ]

    let timeline: [Slot] = [
        Slot(time: "9:00", kind: .fixed, name: "講義", state: .past),
        Slot(time: "10:00", kind: .task, name: "発表資料", state: .current),
        Slot(time: "10:30", kind: .fixed, name: "チームMTG"),
        Slot(time: "12:00", kind: .rest, name: "昼"),
        Slot(time: "13:00", kind: .task, name: "実験レポート"),
        Slot(time: "15:00", kind: .fixed, name: "実験"),
        Slot(time: "19:00", kind: .rest, name: "夕食"),
        Slot(time: "0:00", kind: .sleep, name: "就寝"),
    ]

    var openTasks: [TaskItem] { tasks.filter { !$0.isDone } }

    var nowTask: TaskItem? {
        let list = openTasks
        return list.isEmpty ? nil : list[nowIndex % list.count]
    }

    func task(_ id: UUID) -> TaskItem? {
        tasks.first { $0.id == id }
    }

    func startFocus(on taskID: UUID) {
        guard let task = task(taskID), let sub = task.nextSub else { return }
        focus = FocusTarget(taskID: task.id, subID: sub.id)
    }

    func toggle(sub subID: UUID, in taskID: UUID) {
        guard let t = tasks.firstIndex(where: { $0.id == taskID }),
              let s = tasks[t].subs.firstIndex(where: { $0.id == subID }) else { return }
        tasks[t].subs[s].done.toggle()
        if tasks[t].subs[s].done { cheerCount += 1 }
    }

    func setCategory(_ category: String, for taskID: UUID) {
        guard let t = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        tasks[t].category = category
    }

    func color(for category: String) -> Color {
        categories.first { $0.name == category }?.color ?? Theme.text3
    }

    func addCategory(_ name: String) {
        guard !categories.contains(where: { $0.name == name }) else { return }
        categories.append(TaskCategory(name: name, color: Self.palette[categories.count % Self.palette.count]))
    }

    func add(title: String, minutes: Int = 15, category: String? = nil) {
        tasks.append(TaskItem(title: title, due: "今日", when: .today,
                              category: category ?? categories.last?.name ?? "",
                              subs: [SubTask(title: title, minutes: minutes)]))
    }

    func accept(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
        add(title: item.title)
    }

    func drop(_ item: InboxItem) {
        inbox.removeAll { $0.id == item.id }
    }
}
