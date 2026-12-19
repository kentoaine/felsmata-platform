import os
import SwiftUI

private enum NotionSelection: Equatable {
    case all
    case source(NotionSource)
}

struct TaskImportView: View {
    @Environment(Store.self) private var store
    @Environment(Auth.self) private var auth
    @State private var candidates: [ImportCandidate] = []
    @State private var notion: NotionStatus?
    @State private var web = WebAuthorization()
    @State private var sources: [NotionSource] = []
    @State private var chosenSource: NotionSelection?
    @State private var busy = false
    @State private var truncated = false
    @State private var notice: ImportNotice?
    private static let logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "com.felsmata.app", category: "import")

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                sourceButton("Google タスク", symbol: "checklist") {
                    sources = []
                    chosenSource = nil
                    truncated = false
                    await loadCandidates {
                        NotionCandidateLoad(candidates: try await TaskImport.googleTasks(accessToken: try await auth.googleTasksToken()), truncated: false)
                    }
                }
                .dimmedWhenDisabled(busy)
                sourceButton("Notion", symbol: "doc.text") { await openNotion(forceReconnect: false) }
                    .dimmedWhenDisabled(busy || notion?.configured == false)
            }

            if !sources.isEmpty {
                sourceStrip
            }

            if busy { SkeletonRows(count: 3) }
            if let notice { noticeView(notice) }

            if !candidates.isEmpty {
                candidateList
            }
        }
        .task { await loadInitialNotionStatus() }
    }

    private var sourceStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                if sources.count > 1 {
                    sourceChip(title: "すべて", symbol: "square.grid.2x2", selected: chosenSource == .all) {
                        chosenSource = .all
                        Task { await loadAllNotionCandidates() }
                    }
                }
                ForEach(sources) { item in
                    sourceChip(
                        title: item.displayTitle,
                        symbol: item.kind == .database ? "tablecells" : "doc.text",
                        selected: chosenSource == .source(item)
                    ) {
                        chosenSource = .source(item)
                        Task { await loadCandidates { try await TaskImport.notionCandidates(api: store.api, source: item) } }
                    }
                }
                Button {
                    Task { await disconnectNotion() }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Theme.text3)
                        .frame(width: 36, height: 36)
                }
                .accessibilityLabel("Notion の接続を解除")
            }
        }
        .scrollIndicators(.hidden)
    }

    private func sourceChip(title: String, symbol: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 13)
                .frame(height: 36)
                .overlay(Capsule().stroke(selected ? Theme.action : Theme.line))
        }
        .disabled(busy)
    }

    @ViewBuilder
    private func noticeView(_ notice: ImportNotice) -> some View {
        switch notice {
        case .notionNotConfigured:
            Text("Notion は未設定です")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text3)
        case .notionNeedsReconnect:
            VStack(alignment: .leading, spacing: 8) {
                Text("Notion の再接続が必要です")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                secondaryAction("Notion につなぎ直す") { await openNotion(forceReconnect: true) }
            }
        case .notionNoSharedSources:
            VStack(alignment: .leading, spacing: 8) {
                Text("共有されたページやデータベースがありません")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
                Text("Notion で対象を開き、右上の「…」の「接続」から FELSMATA を追加するか、つなぎ直して選んでください。")
                    .font(.system(size: 13, weight: .regular))
                    .foregroundStyle(Theme.text2)
                HStack(spacing: 8) {
                    secondaryAction("再読み込み") { await openNotion(forceReconnect: false) }
                    secondaryAction("つなぎ直して選ぶ") { await openNotion(forceReconnect: true) }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
        case .notionRateLimited:
            Text("Notion の読み込みが混み合っています。少し待ってから試してください")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text2)
        case .noCandidates:
            Text("取り込める新しい候補はありません")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text2)
        case .loadFailed(let detail):
            Label("読み込めませんでした（\(detail)）", systemImage: "exclamationmark.triangle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text3)
        case .disconnectFailed(let detail):
            Label("接続を解除できませんでした（\(detail)）", systemImage: "exclamationmark.triangle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text3)
        case .importDone(let imported, let skipped):
            if imported > 0 {
                let suffix = skipped > 0 ? "（\(skipped)件は登録済み）" : ""
                Label("\(imported)件を Inbox に入れました\(suffix)", systemImage: "checkmark")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Theme.action)
            } else if skipped > 0 {
                Text("すでに登録済みです")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
            }
        case .importPartial(let imported, let failed, let detail):
            Label("\(imported)件を Inbox に入れ、\(failed)件は失敗しました（\(detail)）", systemImage: "exclamationmark.triangle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text2)
        case .importFailed(let detail):
            Label("取り込めませんでした（\(detail)）", systemImage: "exclamationmark.triangle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text2)
        }
    }

    private var candidateList: some View {
        VStack(alignment: .leading, spacing: 10) {
            if truncated {
                Text("一部の上限まで読み込みました。対象を選ぶと絞れます")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.text3)
            }
            VStack(spacing: 0) {
                ForEach($candidates) { $candidate in
                    Toggle(isOn: $candidate.on) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(candidate.title).font(.system(size: 15, weight: .semibold)).lineLimit(2)
                            let detail = candidateDetail(candidate)
                            if !detail.isEmpty {
                                Text(detail.joined(separator: " · "))
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(Theme.text3)
                                    .lineLimit(1)
                            }
                        }
                    }
                    .tint(Theme.fill)
                    .frame(minHeight: 52)
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 10)
            .card()

            let count = candidates.filter(\.on).count
            Button {
                Task { await importSelected() }
            } label: {
                Label("\(count)件を Inbox に入れる", systemImage: "tray.and.arrow.down")
                    .font(.system(size: 16, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            }
            .dimmedWhenDisabled(count == 0 || busy)
            .accessibilityLabel("\(count)件を取り込む")
        }
    }

    private func candidateDetail(_ candidate: ImportCandidate) -> [String] {
        var parts: [String] = []
        if let sourceTitle = candidate.sourceTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !sourceTitle.isEmpty {
            parts.append(sourceTitle)
        }
        if let dueAt = candidate.dueAt {
            parts.append(TaskMapping.dueText(dueAt, now: .now))
        }
        parts.append(contentsOf: candidate.labels.prefix(2))
        return parts
    }

    private func sourceButton(_ name: String, symbol: String, action: @escaping () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            Label(name, systemImage: symbol)
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius).stroke(Theme.line))
        }
    }

    private func secondaryAction(_ title: String, action: @escaping () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            Text(title)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .frame(minHeight: 36)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius).stroke(Theme.line))
        }
        .dimmedWhenDisabled(busy)
    }

    private func loadInitialNotionStatus() async {
        do {
            let status = try await TaskImport.notionStatus(api: store.api)
            notion = status
            if !status.configured { notice = .notionNotConfigured }
        } catch {
            Self.logger.error("notion_status_failed")
        }
    }

    private func openNotion(forceReconnect: Bool) async {
        notice = nil
        let status: NotionStatus
        if let current = notion {
            status = current
        } else {
            busy = true
            do {
                let fetched = try await TaskImport.notionStatus(api: store.api)
                notion = fetched
                status = fetched
                busy = false
            } catch {
                busy = false
                Self.logger.error("notion_status_retry_failed")
                notice = TaskImport.notice(for: error)
                return
            }
        }
        guard status.configured else {
            notice = .notionNotConfigured
            return
        }
        if forceReconnect || !status.connected {
            do {
                try await TaskImport.connectNotion(api: store.api, web: web)
                notion?.connected = true
            } catch AuthFailure.cancelled {
                return
            } catch {
                Self.logger.error("notion_connect_failed")
                notice = TaskImport.notice(for: error)
                return
            }
        }
        await loadNotionSourcesAndInitialCandidates()
    }

    private func loadNotionSourcesAndInitialCandidates() async {
        busy = true
        candidates = []
        truncated = false
        do {
            let bundle = try await TaskImport.notionAllCandidates(api: store.api)
            sources = bundle.sources
            if bundle.sources.isEmpty {
                chosenSource = nil
                busy = false
                notice = .notionNoSharedSources
                return
            }
            chosenSource = bundle.sources.count == 1 ? bundle.sources.first.map(NotionSelection.source) : .all
            applyLoadedCandidates(bundle.load)
            busy = false
        } catch {
            busy = false
            handleNotionError(error)
        }
    }

    private func loadAllNotionCandidates() async {
        busy = true
        defer { busy = false }
        do {
            let bundle = try await TaskImport.notionAllCandidates(api: store.api)
            sources = bundle.sources
            applyLoadedCandidates(bundle.load)
        } catch {
            handleNotionError(error)
        }
    }

    private func loadCandidates(_ fetch: () async throws -> NotionCandidateLoad) async {
        busy = true
        defer { busy = false }
        do {
            applyLoadedCandidates(try await fetch())
        } catch {
            handleNotionError(error)
        }
    }

    private func applyLoadedCandidates(_ load: NotionCandidateLoad) {
        let existing = Set(store.tasks.map(\.title) + store.inbox.map(\.title))
        let filtered = TaskImport.filterNew(load.candidates, existingTitles: existing)
        candidates = filtered
        truncated = load.truncated
        notice = filtered.isEmpty ? .noCandidates : nil
    }

    private func handleNotionError(_ error: Error) {
        let mapped = TaskImport.notice(for: error)
        if mapped.requiresReconnect {
            notion?.connected = false
            sources = []
            chosenSource = nil
            candidates = []
            truncated = false
        }
        Self.logger.error("notion_load_failed")
        notice = mapped
    }

    private func disconnectNotion() async {
        busy = true
        defer { busy = false }
        do {
            try await store.api.delete("/v1/notion")
            notion?.connected = false
            sources = []
            chosenSource = nil
            candidates = []
            truncated = false
            notice = nil
        } catch {
            Self.logger.error("notion_disconnect_failed")
            notice = .disconnectFailed(detail: APIClient.Failure.note(for: error))
        }
    }

    private func importSelected() async {
        busy = true
        defer { busy = false }
        let result = await TaskImport.importCandidates(candidates, categories: store.categories) { input in
            let _: TaskDTO = try await store.api.send("POST", "/v1/tasks", input)
        }
        candidates = result.remaining
        truncated = false
        notice = TaskImport.notice(for: result)
        if result.failedCount > 0 {
            Self.logger.error("task_import_failed count=\(result.failedCount, privacy: .public)")
        }
        if result.imported > 0 {
            await store.load()
        }
    }
}
