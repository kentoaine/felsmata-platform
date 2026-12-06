import SwiftUI

private enum TaskFilter: String, CaseIterable {
    case all = "すべて", today = "今日", soon = "近日", done = "完了"
}

struct TasksView: View {
    @Environment(Store.self) private var store
    @State private var filter: TaskFilter = .all
    @State private var openID: UUID?
    @State private var draft = ""

    private var visible: [TaskItem] {
        store.tasks.filter { task in
            switch filter {
            case .all: true
            case .done: task.isDone
            case .today: !task.isDone && task.when == .today
            case .soon: !task.isDone && task.when == .soon
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ScreenHeader(title: "タスク")

                HStack(spacing: 8) {
                    ForEach(TaskFilter.allCases, id: \.self) { item in
                        Button {
                            filter = item
                        } label: {
                            Text(item.rawValue)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(filter == item ? .black : Theme.text2)
                                .padding(.horizontal, 14)
                                .frame(height: 34)
                                .background(filter == item ? Color.white : .clear, in: Capsule())
                                .overlay(Capsule().stroke(filter == item ? .clear : Theme.line))
                        }
                    }
                }
                .padding(.top, 10)
                .padding(.bottom, 8)

                if filter == .all, !store.inbox.isEmpty {
                    sectionTitle("Inbox", count: store.inbox.count)
                    VStack(spacing: 0) {
                        ForEach(Array(store.inbox.enumerated()), id: \.element.id) { index, item in
                            if index > 0 { Divider().overlay(Theme.line) }
                            InboxRow(item: item)
                        }
                    }
                    .padding(.leading, 14)
                    .padding(.trailing, 6)
                    .card()
                    sectionTitle("タスク", count: nil)
                }

                VStack(spacing: 10) {
                    ForEach(visible) { task in
                        TaskCard(task: task, isOpen: openID == task.id) {
                            withAnimation(.easeOut(duration: 0.22)) {
                                openID = openID == task.id ? nil : task.id
                            }
                        }
                    }
                }
                .padding(.top, 10)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .safeAreaInset(edge: .bottom) { addBar }
    }

    private var addBar: some View {
        HStack(spacing: 8) {
            TextField("タスクを追加", text: $draft)
                .font(.system(size: 15))
                .submitLabel(.done)
                .onSubmit(addDraft)
            Button {
                store.tab = .call
            } label: {
                Image(systemName: "mic.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(Theme.fill, in: Circle())
            }
            .accessibilityLabel("話して登録")
        }
        .padding(.leading, 16)
        .padding(.trailing, 6)
        .frame(height: 50)
        .background(Theme.surface2, in: Capsule())
        .overlay(Capsule().stroke(Theme.line))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    private func addDraft() {
        let title = draft.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return }
        store.add(title: title)
        draft = ""
        filter = .all
    }

    private func sectionTitle(_ title: String, count: Int?) -> some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.text3)
            if let count {
                Text("\(count)")
                    .font(.system(size: 12, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 20, minHeight: 20)
                    .background(Theme.surface2, in: Capsule())
            }
        }
        .padding(.top, 14)
        .padding(.bottom, 8)
    }
}

private struct InboxRow: View {
    @Environment(Store.self) private var store
    let item: InboxItem

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: item.symbol)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .frame(width: 20)
            Text(item.title)
                .font(.system(size: 15, weight: .semibold))
                .lineLimit(1)
            Spacer(minLength: 0)
            Button {
                withAnimation { store.drop(item) }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text3)
                    .frame(width: 40, height: 44)
            }
            .accessibilityLabel("捨てる")
            Button {
                withAnimation { store.accept(item) }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: 10))
            }
            .accessibilityLabel("追加")
        }
        .frame(height: 52)
    }
}

private struct TaskCard: View {
    @Environment(Store.self) private var store
    let task: TaskItem
    let isOpen: Bool
    let toggle: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Button(action: toggle) {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().stroke(Color(hex: 0x33353C), lineWidth: 2.5)
                        Circle()
                            .trim(from: 0, to: CGFloat(task.doneCount) / CGFloat(max(task.subs.count, 1)))
                            .stroke(Theme.action, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        if task.isDone {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(Theme.action)
                        } else {
                            Text("\(task.doneCount)/\(task.subs.count)")
                                .font(.system(size: 10, weight: .bold))
                                .monospacedDigit()
                                .foregroundStyle(Theme.text2)
                        }
                    }
                    .frame(width: 30, height: 30)

                    VStack(alignment: .leading, spacing: 3) {
                        Text(task.title)
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(task.isDone ? Theme.text3 : .white)
                            .strikethrough(task.isDone)
                        HStack(spacing: 10) {
                            Label(task.due, systemImage: "flag")
                            if !task.isDone {
                                Label("\(task.minutesLeft)分", systemImage: "clock")
                            }
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                    }
                    Spacer(minLength: 0)
                    Text(task.category)
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Theme.text2)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
                    Image(systemName: "chevron.down")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .padding(.leading, 16)
                .padding([.vertical, .trailing], 14)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isOpen {
                Divider().overlay(Theme.line)
                detail
            }
        }
        .card()
    }

    private var detail: some View {
        VStack(spacing: 0) {
            Picker("区分", selection: Binding(
                get: { task.category },
                set: { store.setCategory($0, for: task.id) }
            )) {
                ForEach(Store.categories, id: \.self) { Text($0) }
            }
            .pickerStyle(.segmented)
            .padding(.vertical, 12)

            ForEach(task.subs) { sub in
                Button {
                    store.toggle(sub: sub.id, in: task.id)
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: sub.done ? "checkmark.square.fill" : "square")
                            .font(.system(size: 22))
                            .foregroundStyle(sub.done ? Theme.fill : Color(hex: 0x4A4D55))
                        Text(sub.title)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(sub.done ? Theme.text3 : .white)
                            .strikethrough(sub.done)
                        Spacer(minLength: 0)
                        Text("\(sub.minutes)分")
                            .font(.system(size: 13, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.text3)
                    }
                    .frame(height: 46)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }

            HStack {
                if task.prepared > 0 {
                    HStack(spacing: 5) {
                        Image(systemName: "sparkles")
                        Image(systemName: "doc")
                        Text("\(task.prepared)").monospacedDigit()
                    }
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Theme.lavender)
                    .padding(.horizontal, 10)
                    .frame(height: 32)
                    .background(Theme.lavender.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("AIが準備した資料 \(task.prepared)件")
                }
                Spacer()
                if let next = task.nextSub {
                    Button {
                        store.startFocus(on: task.id)
                    } label: {
                        Label("\(next.minutes)分", systemImage: "play.fill")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 16)
                            .frame(height: 40)
                            .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    }
                }
            }
            .padding(.top, 8)
        }
        .padding(.leading, 16)
        .padding(.trailing, 14)
        .padding(.bottom, 14)
    }
}
