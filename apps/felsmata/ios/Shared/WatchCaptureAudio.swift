import Foundation

struct WatchCaptureAudio {
    let directory: URL

    func url(for id: UUID) -> URL {
        directory.appending(path: "capture-\(id.uuidString).m4a")
    }

    func captureID(for url: URL) -> UUID? {
        let prefix = "capture-"
        let name = url.deletingPathExtension().lastPathComponent
        guard url.pathExtension == "m4a", name.hasPrefix(prefix) else { return nil }
        return UUID(uuidString: String(name.dropFirst(prefix.count)))
    }

    func removeIfTerminal(_ id: UUID, outcome: CaptureOutcome) {
        guard !outcome.isRetryable else { return }
        let file = url(for: id)
        guard (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return }
        try? FileManager.default.removeItem(at: file)
    }

    func removeExpired(at now: Date) {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))
        else { return }
        for file in files where captureID(for: file) != nil {
            guard let values = try? file.resourceValues(forKeys: keys), values.isRegularFile == true,
                  let modified = values.contentModificationDate,
                  now.timeIntervalSince(modified) >= WatchCaptureMetadata.retentionInterval else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }
}
