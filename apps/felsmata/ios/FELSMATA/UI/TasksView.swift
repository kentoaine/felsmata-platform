import SwiftUI

struct TasksView<CardContent: View>: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filter = TaskListFilter()
    @State private var category: String?
    @State private var openID: UUID?
    @State private var swipe = TaskSwipe.closed
    @State private var scrollPosition = ScrollPosition(idType: UUID.self)
    @State private var retained: TaskListing.CardPosition?
    @State private var showsAddSheet = false
    @State private var reviewing: CaptureNotice?

    private let cardContent: (TaskCard) -> CardContent

    init(@ViewBuilder cardContent: @escaping (TaskCard) -> CardContent = { $0 }) {
        self.cardContent = cardContent
    }

    private var listAnimation: Animation? { reduceMotion ? nil : .easeOut(duration: 0.22) }

    var body: some View {
        let listing = TaskListing(tasks: store.tasks, category: category, state: filter.state, now: .now,
                                  completedPageIsFull: store.completedPageIsFull, retained: retained)
        let displayedCompletion = store.focus == nil ? listing.displayedCompletion : nil
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScreenHeader(title: "タスク")

                HStack(spacing: 4) {
                    CategoryBar(selection: category, includesAll: true) { category = $0?.name }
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

                if let next = store.nextAction, category == nil || category == next.task.category,
                   filter.state == nil || filter.state == next.task.state {
                    NextActionCard(task: next.task, action: next.action) {
                        retained = listing.sections.compactMap { $0.position(of: next.task) }.first
                        store.startFocus(on: next.task.id, nodeID: next.action.id)
                    }
                    .padding(.vertical, 8)
                }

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

                if filter.state == nil, category == nil, let item = store.intake.pending.first {
                    sectionTitle("確認", count: String(store.intake.pending.count))
                    ContextCard(item: item)
                        .id(item.id)
                        .transition(.opacity)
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
                                let undo = task.actionsToReopen(retained: displayedCompletion)
                                let card = TaskCard(task: task, isOpen: openID == task.id, undo: undo, swipe: $swipe) {
                                    withAnimation(listAnimation) {
                                        openID = openID == task.id ? nil : task.id
                                        if retained?.taskID != task.id { retained = nil }
                                    } completion: {
                                        guard openID == task.id else { return }
                                        withAnimation(listAnimation) { scrollPosition.scrollTo(id: task.id, anchor: .top) }
                                    }
                                } retain: {
                                    retained = section.position(of: task)
                                }
                                cardContent(card)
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
        .onScrollPhaseChange { _, phase in
            if phase == .interacting || phase == .animating { swipe.close() }
        }
        .simultaneousGesture(TapGesture().onEnded { swipe.close() })
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .safeAreaInset(edge: .bottom) {
            TaskAddBar(category: category, added: { id in
                filter.state = nil
                withAnimation(listAnimation) { scrollPosition.scrollTo(id: id) }
            }) { showsAddSheet = true }
        }
        .sheet(isPresented: $showsAddSheet) { TaskAddSheet(category: category) { added in
            filter.state = nil
            if category != nil, added != category { category = added }
        } }
        .sheet(item: $reviewing) { WatchCaptureReview(id: $0.id) }
        .onChange(of: filter.state) { resetSelection() }
        .onChange(of: category) { resetSelection() }
        .onChange(of: store.tab) { resetSelection() }
        .onChange(of: store.intake.receipts) {
            filter.state = nil
            category = nil
            scrollPosition.scrollTo(edge: .top)
        }
        .animation(listAnimation, value: store.intake.pending)
        .animation(listAnimation, value: displayedCompletion)
        .task(id: displayedCompletion) {
            guard let position = displayedCompletion else { return }
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            if retained == position { retained = nil }
        }
    }

    private func resetSelection() {
        retained = nil
        swipe.close()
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
            if notice.needsReview {
                Button { reviewing = notice } label: {
                    Text("確認")
                        .font(.subheadline.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("\(date)の文字起こしをこのiPhoneで確認")
            } else if notice.detail == .speechNotDetermined {
                Button {
                    Task { await WatchLink.shared.requestSpeechAccess() }
                } label: {
                    Text("許可する")
                        .font(.subheadline.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("音声認識を許可して再試行")
            } else if notice.detail == .speechDenied {
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                } label: {
                    Text("設定を開く")
                        .font(.subheadline.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("音声認識の設定を開く")
            } else if notice.canRetry {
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
