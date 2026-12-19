import Foundation
import Observation

struct CaptureNotice: Identifiable {
    let id: UUID
    let finishedAt: Date
    let text: String
    let canRetry: Bool
    let detail: CaptureFailureDetail?
    let isDeferred: Bool
}

struct CaptureEntry: Codable, Identifiable {
    let id: UUID
    let finishedAt: Date
    let receivedAt: Date?
    let owner: UUID?
    var attempt = 0
    var outcome: CaptureOutcome?
    var detail: CaptureFailureDetail?
    var deferred: Bool?
    var savedTranscript: String?
    var needsReply = false

    var retainedSince: Date { receivedAt ?? finishedAt }
    var hasSavedTranscript: Bool { savedTranscript?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false }

    var isQueuedSuccess: Bool {
        guard case .success = outcome else { return false }
        return !needsReply
    }

    mutating func finish(with result: CaptureOutcome, detail: CaptureFailureDetail? = nil) {
        attempt = max(1, attempt)
        outcome = result
        self.detail = result.isRetryable ? detail : nil
        deferred = false
        if !result.isRetryable { savedTranscript = nil }
        needsReply = true
    }

    func recoveringInterruptedAttempt() -> Self? {
        guard outcome == nil, deferred != true else { return nil }
        var recovered = self
        recovered.finish(with: .apiFailed)
        return recovered
    }
}

@Observable
final class WatchCaptureLibrary {
    private(set) var owner: UUID?
    private var lastOwner: UUID?
    private let directory: URL
    private var lastOwnerURL: URL { directory.appending(path: "last-owner") }
    private var entries: [UUID: CaptureEntry] = [:]
    private var active: Set<UUID> = []

    init(directory: URL, now: Date = .now) {
        self.directory = directory
        if let data = try? Data(contentsOf: lastOwnerURL) {
            lastOwner = try? JSONDecoder().decode(UUID.self, from: data)
        }
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            if let data = try? Data(contentsOf: file),
               let entry = try? JSONDecoder().decode(CaptureEntry.self, from: data) {
                do {
                    try restore(entry, now: now)
                } catch {
                    WatchCaptureProcessor.log.error("capture_restore_failed")
                }
            }
        }
    }

    private func restore(_ entry: CaptureEntry, now: Date) throws {
        guard entry.owner != nil,
              now.timeIntervalSince(entry.retainedSince) < WatchCaptureMetadata.retentionInterval else {
            try remove(entry.id)
            return
        }
        switch entry.outcome {
        case .noTasks where !entry.needsReply:
            try remove(entry.id)
            return
        case .noTasks, .success:
            try removeIfPresent(audioURL(entry.id))
        default:
            if entry.hasSavedTranscript {
                try removeIfPresent(audioURL(entry.id))
            } else if !FileManager.default.fileExists(atPath: audioURL(entry.id).path) {
                try remove(entry.id)
                return
            }
        }

        if let interrupted = entry.recoveringInterruptedAttempt() {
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

        if (lastOwner != nil && lastOwner != newOwner) || entries.values.contains(where: { $0.owner != newOwner }) {
            try removeAll()
        }
        if lastOwner != newOwner {
            var folder = directory
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            try JSONEncoder().encode(newOwner).write(to: lastOwnerURL, options: .atomic)
            lastOwner = newOwner
        }
        owner = newOwner
    }

    func entry(_ id: UUID) -> CaptureEntry? {
        entries[id]
    }

    var notices: [CaptureNotice] {
        guard let owner else { return [] }
        let visible = entries.values.filter { $0.owner == owner }
            .sorted { $0.retainedSince > $1.retainedSince }
        return visible.map { entry in
            let processing = active.contains(entry.id)
            let isDeferred = !processing && entry.outcome == nil && entry.deferred == true
            let text: String
            if processing {
                text = "タスクを探しています"
            } else if isDeferred {
                text = "あとで続きを処理します"
            } else if let detail = entry.detail, entry.outcome?.isRetryable == true {
                text = detail.text
            } else {
                text = entry.outcome?.text ?? "録音を受信しました"
            }
            return CaptureNotice(id: entry.id, finishedAt: entry.finishedAt, text: text,
                                 canRetry: !processing && entry.outcome?.isRetryable != false,
                                 detail: entry.detail, isDeferred: isDeferred)
        }
    }

    func resumableIDs(speechAuthorized: Bool) -> [UUID] {
        guard let owner else { return [] }
        return entries.values
            .filter { entry in
                guard entry.owner == owner, !active.contains(entry.id) else { return false }
                if entry.outcome == nil && entry.deferred == true { return true }
                if speechAuthorized && entry.detail?.requiresSpeechPermission == true { return true }
                return false
            }
            .sorted { $0.retainedSince < $1.retainedSince }
            .map(\.id)
    }

    var pendingReplies: [CaptureEntry] {
        guard let owner else { return [] }
        return entries.values.filter { $0.needsReply && $0.owner == owner }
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
        try removeIfPresent(audioURL(id))
        try removeIfPresent(metadataURL(id))
        entries.removeValue(forKey: id)
        active.remove(id)
    }

    func removeAll() throws {
        owner = nil
        lastOwner = nil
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
        guard let lastOwner else {
            try removeIfPresent(file)
            return false
        }
        guard entries[metadata.id] == nil else { return false }
        let entry = CaptureEntry(id: metadata.id, finishedAt: metadata.finishedAt, receivedAt: receivedAt, owner: lastOwner)
        try JSONEncoder().encode(entry).write(to: metadataURL(entry.id), options: .atomic)
        try FileManager.default.moveItem(at: file, to: audioURL(entry.id))
        entries[entry.id] = entry
        return true
    }

    func saveTranscript(_ id: UUID, transcript: String) throws {
        guard var entry = entries[id] else { return }
        entry.savedTranscript = transcript
        try save(entry)
    }

    func deferProcessing(_ id: UUID, transcript: String? = nil) throws {
        active.remove(id)
        guard var entry = entries[id] else { return }
        entry.outcome = nil
        entry.detail = nil
        entry.deferred = true
        entry.needsReply = false
        if let transcript { entry.savedTranscript = transcript }
        try save(entry)
    }

    func begin(_ id: UUID) throws -> CaptureEntry? {
        guard let owner, var entry = entries[id], entry.owner == owner,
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
        guard var entry = entries[id] else { return }
        entry.finish(with: outcome, detail: detail)
        try save(entry)
        if !outcome.isRetryable { try removeIfPresent(audioURL(id)) }
    }

    func didQueueReply(_ id: UUID) throws {
        guard var entry = entries[id], entry.needsReply else { return }
        if entry.outcome == .noTasks {
            try remove(id)
            return
        }
        entry.needsReply = false
        try save(entry)
        let successes = entries.values.filter { $0.owner == entry.owner && $0.isQueuedSuccess }
            .sorted { $0.retainedSince > $1.retainedSince }
        for previous in successes.dropFirst() {
            try remove(previous.id)
        }
    }
}
