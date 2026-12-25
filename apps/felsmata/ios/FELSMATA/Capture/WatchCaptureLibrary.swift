import Foundation
import Observation

@Observable
final class WatchCaptureLibrary {
    private(set) var owner: UUID?
    private var account: WatchCaptureAccount?
    private let directory: URL
    private var lastOwnerURL: URL { directory.appending(path: "last-owner") }
    private let fixedTime: Date?
    private var currentTime: Date { fixedTime ?? .now }
    private var entries: [UUID: CaptureEntry] = [:]
    private var active: Set<UUID> = []

    init(directory: URL, now: Date? = nil) {
        self.directory = directory
        fixedTime = now
        account = WatchCaptureAccount.load(from: lastOwnerURL)
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            if let data = try? Data(contentsOf: file),
               let entry = try? JSONDecoder().decode(CaptureEntry.self, from: data) {
                do {
                    try restore(entry, now: currentTime)
                } catch {
                    WatchCaptureProcessor.log.error("capture_restore_failed")
                }
            }
        }
    }

    private func restore(_ entry: CaptureEntry, now: Date) throws {
        guard entry.owner != nil, !entry.isExpired(at: now), account?.closed[entry.id] == nil else {
            try purge(entry.id)
            return
        }
        switch entry.outcome {
        case .noTasks where !entry.needsReply:
            try purge(entry.id)
            return
        case .noTasks, .success:
            try removeIfPresent(audioURL(entry.id))
        default:
            if entry.hasSavedTranscript {
                try removeIfPresent(audioURL(entry.id))
            } else if !FileManager.default.fileExists(atPath: audioURL(entry.id).path) {
                try purge(entry.id)
                return
            }
        }

        if let account, entry.belongs(to: account), let interrupted = entry.recoveringInterruptedAttempt() {
            try save(interrupted)
        } else {
            entries[entry.id] = entry
        }
    }

    func attach(owner newOwner: UUID?, signingOut: Bool = false) throws {
        if signingOut {
            try removeAll()
            return
        }
        guard let newOwner else {
            owner = nil
            defer { active.removeAll() }
            for id in active { try finish(id, outcome: .apiFailed) }
            return
        }

        if let account {
            if account.owner != newOwner { try removeAll() }
        } else if entries.values.contains(where: { $0.owner != newOwner }) {
            try removeAll()
        }
        if account == nil {
            var folder = directory
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
        }
        try saveAccount(account ?? WatchCaptureAccount(owner: newOwner))
        owner = newOwner
    }

    private func saveAccount(_ updated: WatchCaptureAccount) throws {
        try JSONEncoder().encode(updated).write(to: lastOwnerURL, options: .atomic)
        account = updated
    }

    var captureGeneration: UUID? {
        guard let account, owner == account.owner else { return nil }
        return account.generation
    }

    func entry(_ id: UUID, now: Date? = nil) -> CaptureEntry? {
        guard let account, owner == account.owner, let entry = entries[id], entry.belongs(to: account),
              !entry.isExpired(at: now ?? currentTime) else { return nil }
        return entry
    }

    var automaticExtraction: Bool { captureGeneration != nil && account?.automaticSince != nil }

    func setAutomaticExtraction(_ enabled: Bool, now: Date = .now) throws {
        guard var account, owner == account.owner, enabled != automaticExtraction else { return }
        account.automaticSince = enabled ? now : nil
        if !enabled { self.account = account }
        try saveAccount(account)
    }

    func mayExtract(_ id: UUID, approved: CaptureReview? = nil, now: Date? = nil) -> Bool {
        let at = now ?? currentTime
        guard let entry = entry(id, now: at), let start = entry.start, entry.finishedAt <= at,
              entry.outcome?.isRetryable != false else { return false }
        if let approved {
            let attempt = active.contains(id) ? entry.attempt : entry.attempt + 1
            return approved.owner == entry.owner && approved.generation == start.generation
                && approved.id == id && approved.attempt == attempt && approved.text == entry.savedTranscript
                && approved.recordedOn == entry.recordedOn && approved.expiresAt == entry.expiresAt && entry.hasSavedTranscript
        }
        guard let since = account?.automaticSince else { return false }
        return start.startedAt >= since
    }

    func review(_ id: UUID) -> CaptureReview? {
        guard let owner, let entry = entry(id), let start = entry.start, !active.contains(id),
              entry.outcome?.isRetryable != false, entry.hasSavedTranscript, let saved = entry.savedTranscript,
              !mayExtract(id) else { return nil }
        return CaptureReview(id: id, owner: owner, generation: start.generation, attempt: entry.attempt + 1,
                             text: saved, recordedOn: entry.recordedOn, expiresAt: entry.expiresAt)
    }

    func removeExpired(now: Date = .now) throws {
        for entry in entries.values where !active.contains(entry.id) && entry.isExpired(at: now) {
            try purge(entry.id)
        }
        if var account, account.closed.values.contains(where: { $0 <= now }) {
            account.closed = account.closed.filter { $0.value > now }
            try saveAccount(account)
        }
    }

    var notices: [CaptureNotice] {
        let visible = entries.keys.compactMap { entry($0) }
            .sorted { $0.retainedSince > $1.retainedSince }
        return visible.map { entry in
            let processing = active.contains(entry.id)
            let isDeferred = !processing && entry.outcome == nil && entry.deferred == true
            let needsReview = review(entry.id) != nil
            let text: String
            if processing {
                text = entry.hasSavedTranscript ? "タスクを探しています" : "文字にしています"
            } else if needsReview {
                text = entry.detail?.text ?? "iPhone で文字にしました"
            } else if isDeferred {
                text = "あとで続きを処理します"
            } else if let detail = entry.detail, entry.outcome?.isRetryable == true {
                text = detail.text
            } else {
                text = entry.outcome?.text ?? "録音を受信しました"
            }
            return CaptureNotice(id: entry.id, finishedAt: entry.finishedAt, text: text,
                                 canRetry: !processing && entry.outcome?.isRetryable != false,
                                 detail: entry.detail, isDeferred: isDeferred, needsReview: needsReview)
        }
    }

    func resumableIDs(speechAuthorized: Bool) -> [UUID] {
        entries.keys.compactMap { entry($0) }
            .filter { entry in
                guard !active.contains(entry.id) else { return false }
                if entry.hasSavedTranscript && !mayExtract(entry.id) { return false }
                if entry.outcome == nil && entry.deferred == true { return true }
                if speechAuthorized && entry.detail?.requiresSpeechPermission == true { return true }
                return false
            }
            .sorted { $0.retainedSince < $1.retainedSince }
            .map(\.id)
    }

    var pendingReplies: [CaptureEntry] {
        entries.keys.compactMap { entry($0) }.filter(\.needsReply)
    }

    func sync(_ reference: WatchCaptureReference) -> WatchMessage? {
        guard captureGeneration == reference.generation else { return nil }
        guard let entry = entry(reference.id) else {
            if account?.closed[reference.id] != nil { return .captureReceived(reference) }
            return entries[reference.id] == nil ? .sendCapture(reference) : nil
        }
        if let outcome = entry.outcome {
            return .captureResult(WatchCaptureReply(capture: reference, attempt: entry.attempt,
                                                     outcome: outcome, detail: entry.detail))
        }
        return review(entry.id) == nil ? .captureReceived(reference) : .reviewCapture(reference)
    }

    func canDrop(_ dropped: [UUID], from reference: WatchCaptureReference) -> Bool {
        guard let entry = entry(reference.id), entry.reference == reference,
              case .success(let tasks) = entry.outcome, !dropped.isEmpty else { return false }
        let selected = Set(dropped)
        return selected.count == dropped.count && selected.isSubset(of: tasks.map(\.id))
    }

    func audioURL(_ id: UUID) -> URL { directory.appending(path: "\(id.uuidString).m4a") }

    private func metadataURL(_ id: UUID) -> URL { directory.appending(path: "\(id.uuidString).json") }

    private func removeIfPresent(_ url: URL) throws {
        do {
            try FileManager.default.removeItem(at: url)
        } catch CocoaError.fileNoSuchFile {
            return
        }
    }

    func remove(_ id: UUID) throws {
        guard var account, let entry = entry(id) else { return }
        account.closed[id] = entry.expiresAt
        try saveAccount(account)
        try purge(id)
    }

    private func purge(_ id: UUID) throws {
        try removeIfPresent(audioURL(id))
        try removeIfPresent(metadataURL(id))
        entries.removeValue(forKey: id)
        active.remove(id)
    }

    func removeAll() throws {
        owner = nil
        account = nil
        try removeIfPresent(lastOwnerURL)
        try removeIfPresent(directory)
        entries.removeAll()
        active.removeAll()
    }

    private func save(_ entry: CaptureEntry) throws {
        try JSONEncoder().encode(entry).write(to: metadataURL(entry.id), options: .atomic)
        entries[entry.id] = entry
        if entry.hasSavedTranscript { try removeIfPresent(audioURL(entry.id)) }
    }

    @discardableResult
    func receive(file: URL, metadata: WatchCaptureMetadata, receivedAt: Date) throws -> Bool {
        guard let account else {
            try removeIfPresent(file)
            return false
        }
        guard metadata.start.generation == account.generation, metadata.canTransfer(at: receivedAt),
              entries[metadata.id] == nil, account.closed[metadata.id] == nil else { return false }
        let entry = CaptureEntry(id: metadata.id, finishedAt: metadata.finishedAt, receivedAt: receivedAt,
                                 owner: account.owner, start: metadata.start)
        try JSONEncoder().encode(entry).write(to: metadataURL(entry.id), options: .atomic)
        try FileManager.default.moveItem(at: file, to: audioURL(entry.id))
        entries[entry.id] = entry
        return true
    }

    func saveTranscript(_ id: UUID, transcript: String) throws {
        guard var entry = entry(id) else { return }
        entry.savedTranscript = transcript
        try save(entry)
    }

    func deferProcessing(_ id: UUID, transcript: String? = nil) throws {
        active.remove(id)
        guard let account, var entry = entries[id], entry.belongs(to: account) else { return }
        guard !entry.isExpired(at: currentTime) else { try purge(id); return }
        entry.outcome = nil
        entry.detail = nil
        entry.deferred = true
        entry.needsReply = false
        if let transcript { entry.savedTranscript = transcript }
        try save(entry)
    }

    func begin(_ id: UUID) throws -> CaptureEntry? {
        guard var entry = entry(id),
              !active.contains(id), entry.outcome?.isRetryable != false else { return nil }
        entry.attempt += 1
        entry.outcome = nil
        entry.detail = nil
        entry.deferred = false
        entry.needsReply = false
        try save(entry)
        active.insert(id)
        return entry
    }

    func finish(_ id: UUID, outcome: CaptureOutcome, detail: CaptureFailureDetail? = nil) throws {
        defer { active.remove(id) }
        guard let account, var entry = entries[id], entry.belongs(to: account) else { return }
        guard !entry.isExpired(at: currentTime) else { try purge(id); return }
        entry.finish(with: outcome, detail: detail)
        try save(entry)
        if !outcome.isRetryable { try removeIfPresent(audioURL(id)) }
    }

    func didQueueReply(_ id: UUID) throws {
        guard var entry = entry(id), entry.needsReply else { return }
        if entry.outcome == .noTasks {
            try remove(id)
            return
        }
        entry.needsReply = false
        try save(entry)
        let successes = entries.values.filter { $0.reference?.generation == entry.start?.generation && $0.isQueuedSuccess }
            .sorted { $0.retainedSince > $1.retainedSince }
        for previous in successes.dropFirst() {
            try remove(previous.id)
        }
    }
}
