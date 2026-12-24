import Foundation

struct WatchCaptureAudio {
    let directory: URL

    func prepare() throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
    }

    func url(for id: UUID) -> URL {
        directory.appending(path: "capture-\(id.uuidString).m4a")
    }

    func captureID(for url: URL) -> UUID? {
        let prefix = "capture-"
        let name = url.deletingPathExtension().lastPathComponent
        guard url.pathExtension == "m4a", name.hasPrefix(prefix) else { return nil }
        return UUID(uuidString: String(name.dropFirst(prefix.count)))
    }

    private func metadataURL(_ id: UUID) -> URL {
        url(for: id).deletingPathExtension().appendingPathExtension("json")
    }

    func enqueue(_ metadata: WatchCaptureMetadata) throws {
        try JSONEncoder().encode(metadata).write(to: metadataURL(metadata.id), options: .atomic)
    }

    private func stored(_ id: UUID) -> WatchCaptureMetadata? {
        guard let data = try? Data(contentsOf: metadataURL(id)),
              let metadata = try? JSONDecoder().decode(WatchCaptureMetadata.self, from: data),
              metadata.id == id else { return nil }
        return metadata
    }

    func pending(_ reference: WatchCaptureReference, at now: Date = .now) -> WatchCaptureMetadata? {
        guard let metadata = stored(reference.id), metadata.reference == reference, metadata.canTransfer(at: now),
              (try? url(for: reference.id).resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
        return metadata
    }

    func pending(for generation: UUID?, at now: Date = .now) -> [WatchCaptureMetadata] {
        guard let generation,
              let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return [] }
        return files.compactMap { file -> WatchCaptureMetadata? in
            guard let id = captureID(for: file) else { return nil }
            return pending(WatchCaptureReference(id: id, generation: generation), at: now)
        }.sorted { $0.finishedAt < $1.finishedAt }
    }

    func acknowledge(_ reference: WatchCaptureReference) {
        guard stored(reference.id)?.reference == reference else { return }
        remove(reference.id)
    }

    func removeIfTerminal(_ reference: WatchCaptureReference, outcome: CaptureOutcome) {
        if !outcome.isRetryable { acknowledge(reference) }
    }

    private func remove(_ id: UUID) {
        let file = url(for: id)
        if (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true {
            try? FileManager.default.removeItem(at: file)
        }
        try? FileManager.default.removeItem(at: metadataURL(id))
    }

    func removeExpired(at now: Date) {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))
        else { return }
        for file in files {
            guard let id = captureID(for: file),
                  let values = try? file.resourceValues(forKeys: keys), values.isRegularFile == true,
                  let finishedAt = stored(id)?.finishedAt ?? values.contentModificationDate,
                  now.timeIntervalSince(finishedAt) >= WatchCaptureMetadata.retentionInterval else { continue }
            remove(id)
        }
    }
}
