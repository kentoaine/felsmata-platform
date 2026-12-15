import SwiftUI

struct TasksView: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filter = TaskListFilter()
    @State private var category: String?
    @State private var openID: UUID?
    @State private var scrollPosition = ScrollPosition(idType: UUID.self)
    @State private var retained: TaskListing.CardPosition?
    @State private var draft = ""
    @State private var showsAddSheet = false

    private var listAnimation: Animation? { reduceMotion ? nil : .easeOut(duration: 0.22) }

    var body: some View {
        let listing = TaskListing(tasks: store.tasks, category: category, state: filter.state, now: .now,
                                  completedPageIsFull: store.completedPageIsFull, retained: retained)
        let displayedCompletion = store.focus == nil ? listing.displayedCompletion : nil
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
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

                TaskStateChips(listing: listing, selection: $filter.state)
                    .padding(.vertical, 4)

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

                if filter.state == nil, category == nil, !store.inbox.isEmpty {
                    sectionTitle("Inbox", count: String(store.inbox.count))
                    VStack(spacing: 0) {
                        ForEach(Array(store.inbox.enumerated()), id: \.element.id) { index, item in
                            if index > 0 { Divider().overlay(Theme.line) }
                            InboxRow(item: item)
                        }
                    }
                    .padding(.leading, 14)
                    .padding(.trailing, 6)
                    .card()
                }

                if filter.state == nil, category == nil { TeamOffersSection() }

                ForEach(listing.sections) { section in
                    Section {
                        if filter.showsCards(in: section.kind) {
                            ForEach(section.tasks) { task in
                                TaskCard(task: task, isOpen: openID == task.id) {
                                    withAnimation(listAnimation) {
                                        openID = openID == task.id ? nil : task.id
                                        retained = nil
                                    } completion: {
                                        guard openID == task.id else { return }
                                        withAnimation(listAnimation) { scrollPosition.scrollTo(id: task.id, anchor: .top) }
                                    }
                                } beforeEditingSteps: {
                                    retained = section.position(of: task)
                                }
                                .padding(.bottom, 8)
                            }
                        }
                    } header: {
                        switch section.kind {
                        case .today: sectionTitle("今日", count: nil)
                        case .soon: sectionTitle("近日", count: nil)
                        case .done: completedHeader(listing)
                        }
                    }
                }
            }
            .scrollTargetLayout()
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollPosition($scrollPosition)
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .safeAreaInset(edge: .bottom) { TaskAddBar(draft: $draft, submit: addDraft) { showsAddSheet = true } }
        .sheet(isPresented: $showsAddSheet) { TaskAddSheet(category: category) { added in
            filter.state = nil
            if category != nil, added != category { category = added }
        } }
        .onChange(of: filter.state) { retained = nil }
        .onChange(of: category) { retained = nil }
        .onChange(of: store.tab) { retained = nil }
        .animation(listAnimation, value: displayedCompletion)
        .task(id: displayedCompletion) {
            guard let position = displayedCompletion else { return }
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            if retained == position { retained = nil }
        }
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

    private func addDraft() {
        let title = draft.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return }
        store.add(title: title, category: category)
        draft = ""
        filter.state = nil
    }

    private func sectionTitle(_ title: String, count: String?) -> some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.text3)
            if let count {
                Text(count)
                    .font(.system(size: 12, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 20, minHeight: 20)
                    .background(Theme.surface2, in: Capsule())
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .padding(.top, 12)
        .padding(.bottom, 8)
    }

    private func completedHeader(_ listing: TaskListing) -> some View {
        Button {
            withAnimation(listAnimation) { filter.showsCompleted.toggle() }
        } label: {
            HStack(spacing: 8) {
                sectionTitle("完了", count: listing.countText(for: .done))
                Image(systemName: filter.showsCompleted ? "chevron.up" : "chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(TaskState.done.accessibilityLabel(countDescription: listing.countDescription(for: .done)))
        .accessibilityValue(filter.showsCompleted ? "展開中" : "折りたたみ中")
        .accessibilityAddTraits(.isHeader)
    }
}

private struct TaskCard: View {
    @Environment(Store.self) private var store
    let task: TaskItem
    let isOpen: Bool
    let toggle: () -> Void
    let beforeEditingSteps: () -> Void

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
                            if !task.isDone, let start = task.start {
                                Label(start, systemImage: "play.fill")
                                    .foregroundStyle(Theme.action)
                                    .accessibilityLabel("\(start)に始める")
                            }
                            if !task.isDone {
                                Label("\(task.minutesLeft)分", systemImage: "clock")
                            }
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                        if !task.phases.isEmpty && !task.isDone {
                            PhaseBandBar(segments: task.phaseBands)
                                .padding(.top, 3)
                        }
                        if !task.isDone, let spread = store.plan?.spread?.first(where: { $0.taskId == task.id }) {
                            SpreadStrip(spread: spread).padding(.top, 4)
                        }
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

            TaskPhasesView(task: task)

            ForEach(task.subs) { sub in
                Button {
                    beforeEditingSteps()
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

            if let note = task.prepNote {
                PrepNoteView(note: note).padding(.top, 8)
            }

            if !task.isDone && task.decomposeFailed {
                HStack {
                    Text("25分ずつに分けられていません")
                        .font(.caption)
                        .foregroundStyle(Theme.text2)
                    Spacer(minLength: 4)
                    decomposeButton
                }
                .padding(.top, 8)
            }
            HStack {
                if !task.isDone && !task.decomposeFailed { decomposeButton }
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
                        beforeEditingSteps()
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

    private var decomposeButton: some View {
        Button { store.decompose(task.id) } label: {
            HStack(spacing: 4) {
                Image(systemName: "wand.and.stars")
                if task.decomposeFailed { Text("分け直す").fixedSize() }
            }
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(Theme.text2)
            .padding(.horizontal, 8)
            .frame(minWidth: 44, minHeight: 44)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
        }
        .accessibilityLabel(task.decomposeFailed ? "分け直す" : "25分ずつに分ける")
    }
}
