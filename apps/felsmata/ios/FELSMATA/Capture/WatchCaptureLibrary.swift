import Foundation
import Observation

struct CaptureNotice: Identifiable {
    let id: UUID
    let finishedAt: Date
    let text: String
    let canRetry: Bool
}

struct CaptureEntry: Codable, Identifiable {
    let id: UUID
    let finishedAt: Date
    let receivedAt: Date
    var owner: UUID?
    var attempt = 0
    var outcome: CaptureOutcome?
    var needsReply = false
}

@Observable
final class WatchCaptureLibrary {
    var owner: UUID?
    private let directory: URL
    private var entries: [UUID: CaptureEntry] = [:]
    private var active: Set<UUID> = []

    init(directory: URL) {
        self.directory = directory
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "json" {
            if let data = try? Data(contentsOf: file),
               let entry = try? JSONDecoder().decode(CaptureEntry.self, from: data) {
                let audio = audioURL(entry.id)
                if entry.outcome?.isRetryable == false {
                    // 結果の保存直後にプロセスが終了した場合も音声を片付ける。
                    if FileManager.default.fileExists(atPath: audio.path) { try? FileManager.default.removeItem(at: audio) }
                } else if !FileManager.default.fileExists(atPath: audio.path) {
                    continue
                }
                entries[entry.id] = entry
            }
        }
    }

    var notices: [CaptureNotice] {
        guard let owner else { return [] }
        let visible = entries.values.filter { $0.owner == nil || $0.owner == owner }
            .sorted { $0.receivedAt > $1.receivedAt }
        return visible.map { entry in
            let processing = active.contains(entry.id)
            return CaptureNotice(id: entry.id, finishedAt: entry.finishedAt,
                                 text: processing ? "タスクを探しています" : entry.outcome?.text ?? "録音を受信しました",
                                 canRetry: !processing && entry.outcome?.isRetryable != false)
        }
    }

    var pendingReplies: [CaptureEntry] {
        entries.values.filter { $0.needsReply && ($0.owner == nil || $0.owner == owner) }
    }

    func audioURL(_ id: UUID) -> URL { directory.appending(path: "\(id.uuidString).m4a") }

    private func metadataURL(_ id: UUID) -> URL { directory.appending(path: "\(id.uuidString).json") }

    private func save(_ entry: CaptureEntry) throws {
        try JSONEncoder().encode(entry).write(to: metadataURL(entry.id), options: .atomic)
        entries[entry.id] = entry
    }

    @discardableResult
    func receive(file: URL, metadata: WatchCaptureMetadata, receivedAt: Date) throws -> Bool {
        guard entries[metadata.id] == nil else { return false }
        let manager = FileManager.default
        var folder = directory
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        let entry = CaptureEntry(id: metadata.id, finishedAt: metadata.finishedAt, receivedAt: receivedAt, owner: owner)
        // 音声を引き取った瞬間に、再起動しても所有者と録音を復元できるようにする。
        try JSONEncoder().encode(entry).write(to: metadataURL(entry.id), options: .atomic)
        try manager.moveItem(at: file, to: audioURL(entry.id))
        entries[entry.id] = entry
        return true
    }

    func begin(_ id: UUID) throws -> CaptureEntry? {
        guard let owner, var entry = entries[id], entry.owner == nil || entry.owner == owner,
              !active.contains(id), entry.outcome?.isRetryable != false else { return nil }
        entry.owner = owner
        entry.attempt += 1
        entry.outcome = nil
        entry.needsReply = false
        try save(entry)
        active.insert(id)
        return entry
    }

    func finish(_ id: UUID, outcome: CaptureOutcome) throws {
        defer { active.remove(id) }
        guard var entry = entries[id] else { return }
        // 未ログインで受け取った場合も、次の手動再試行より前の返信として識別する。
        entry.attempt = max(1, entry.attempt)
        entry.outcome = outcome
        entry.needsReply = true
        try save(entry)
        if !outcome.isRetryable { try FileManager.default.removeItem(at: audioURL(id)) }
    }

    func didQueueReply(_ id: UUID) throws {
        guard var entry = entries[id], entry.needsReply else { return }
        entry.needsReply = false
        try save(entry)

        let queuedSuccesses = entries.values.filter {
            $0.owner == entry.owner && !$0.needsReply && $0.outcome?.isRetryable == false
        }.sorted { $0.receivedAt > $1.receivedAt }
        for previous in queuedSuccesses.dropFirst() {
            try FileManager.default.removeItem(at: metadataURL(previous.id))
            entries.removeValue(forKey: previous.id)
        }
    }
}
