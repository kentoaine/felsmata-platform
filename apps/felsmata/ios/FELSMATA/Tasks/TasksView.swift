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

    private let cardContent: (TaskCard) -> CardContent

    init(@ViewBuilder cardContent: @escaping (TaskCard) -> CardContent = { $0 }) {
        self.cardContent = cardContent
    }

    private var listAnimation: Animation? { reduceMotion ? nil : .easeOut(duration: 0.22) }

    var body: some View {
        let now = store.sources.now()
        let listing = TaskListing(tasks: store.tasks, category: category, state: filter.state, now: now,
                                  completedPageIsFull: store.completedPageIsFull, retained: retained, plan: store.currentPlan(at: now))
        let displayedCompletion = store.focus == nil ? listing.displayedCompletion : nil
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScreenHeader(title: "タスク") {
                    if !store.categories.isEmpty { TaskCategoryFilter(category: $category) }
                }

                TaskStateChips(listing: listing, selection: $filter.state)
                    .padding(.vertical, 4)

                if listing.sections.isEmpty {
                    ContentUnavailableView(filter.state.map { "\($0.label)のタスクはありません" } ?? "タスクはありません",
                                           systemImage: "checklist")
                }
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
        .onChange(of: filter.state) { resetSelection() }
        .onChange(of: category) { resetSelection() }
        .onChange(of: store.categories.map(\.name)) {
            if let category, !store.categories.contains(where: { $0.name == category }) { self.category = nil }
        }
        .onChange(of: store.tab) { resetSelection() }
        .animation(listAnimation, value: displayedCompletion)
        .task(id: displayedCompletion) {
            guard let position = displayedCompletion else { return }
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            if retained == position { retained = nil }
        }
    }

    private func resetSelection() {
        retained = nil
        openID = nil
        swipe.close()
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
                    .padding(.horizontal, 8)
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

struct TaskCategoryFilter: View {
    @Environment(Store.self) private var store
    @Binding var category: String?

    var body: some View {
        Menu {
            Picker("区分", selection: $category) {
                Text("すべて").tag(String?.none)
                ForEach(store.categories) { item in Text(item.name).tag(Optional(item.name)) }
            }
        } label: {
            HStack(spacing: 4) {
                if let category { Text(category).font(.caption).lineLimit(1) }
                Image(systemName: category == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                    .font(.title3)
            }
            .foregroundStyle(category == nil ? Theme.text2 : Theme.action)
            .frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel("区分で絞る")
        .accessibilityValue(category ?? "すべて")
    }
}
