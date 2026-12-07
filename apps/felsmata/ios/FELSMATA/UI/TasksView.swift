import SwiftUI

private enum TaskFilter: String, CaseIterable {
    case today = "今日", soon = "近日", done = "完了"
}

struct TasksView: View {
    @Environment(Store.self) private var store
    @State private var filter: TaskFilter?
    @State private var category: String?
    @State private var openID: UUID?
    @State private var draft = ""

    private var visible: [TaskItem] {
        store.tasks.filter { task in
            guard category == nil || task.category == category else { return false }
            return switch filter {
            case nil: true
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

                HStack(spacing: 4) {
                    CategoryBar(selection: category, includesAll: true) { category = $0 }
                    Button {
                        store.startCall()
                    } label: {
                        Image(systemName: "phone.badge.plus")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.text2)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("通話で区分を見直す")
                }
                .padding(.top, 6)

                HStack(spacing: 8) {
                    ForEach(TaskFilter.allCases, id: \.self) { item in
                        Button {
                            filter = filter == item ? nil : item
                        } label: {
                            Text(item.rawValue)
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(filter == item ? .white : Theme.text3)
                                .padding(.horizontal, 10)
                                .frame(height: 30)
                                .background(filter == item ? Theme.surface2 : .clear, in: Capsule())
                        }
                    }
                }
                .padding(.top, 4)
                .padding(.bottom, 6)

                let notices = WatchLink.shared.captures.notices
                if !notices.isEmpty {
                    sectionTitle("Watch の録音", count: nil)
                    VStack(spacing: 0) {
                        ForEach(notices) { notice in
                            if notice.id != notices.first?.id {
                                Divider().overlay(Theme.line)
                            }
                            recordingRow(notice)
                        }
                    }
                    .padding(.horizontal, 12)
                    .card()
                }

                if filter == nil, category == nil, !store.inbox.isEmpty {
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

    private func recordingRow(_ notice: CaptureNotice) -> some View {
        let date = notice.finishedAt.formatted(.dateTime.month().day().hour().minute().second())
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(date)
                    .font(.caption)
                    .foregroundStyle(Theme.text2)
                Text(notice.text)
                    .font(.subheadline)
            }
            .monospacedDigit()
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            if notice.canRetry {
                Button { WatchLink.shared.retry(notice.id) } label: {
                    Text("再試行")
                        .font(.subheadline.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("\(date)の録音を再試行")
            }
            Button(role: .destructive) { WatchLink.shared.deleteRecording(notice.id) } label: {
                Text("削除")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.caution)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("\(date)の録音を削除")
        }
        .padding(.vertical, 4)
    }

    private var addBar: some View {
        HStack(spacing: 8) {
            TextField("タスクを追加", text: $draft)
                .font(.system(size: 15))
                .submitLabel(.done)
                .onSubmit(addDraft)
            Button {
                store.startCall()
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
        store.add(title: title, category: category)
        draft = ""
        filter = nil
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
                        Circle().stroke(Theme.ring, lineWidth: 2.5)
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
                    HStack(spacing: 5) {
                        Circle().fill(store.color(for: task.category)).frame(width: 7, height: 7)
                        Text(task.category)
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Theme.text2)
                    }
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
        .contextMenu {
            Button("削除", systemImage: "trash", role: .destructive) { store.delete(task.id) }
        }
    }

    private var detail: some View {
        VStack(spacing: 0) {
            CategoryBar(selection: task.category) { name in
                if let name { store.setCategory(name, for: task.id) }
            }
            .padding(.vertical, 12)

            ForEach(task.subs) { sub in
                Button {
                    store.toggle(sub: sub.id, in: task.id)
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: sub.done ? "checkmark.square.fill" : "square")
                            .font(.system(size: 22))
                            .foregroundStyle(sub.done ? Theme.fill : Theme.pending)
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

            if !task.goal.isEmpty {
                Label(task.goal, systemImage: "target")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 8)
            }

            HStack {
                if !task.isDone {
                    Button {
                        store.decompose(task.id)
                    } label: {
                        Image(systemName: "wand.and.stars")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.text2)
                            .frame(width: 40, height: 40)
                            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .accessibilityLabel("25分ずつに分ける")
                }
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
