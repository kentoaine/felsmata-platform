import Foundation

/// 共有シートで受け取った文章の受け箱。拡張が1件を1ファイルで置き、アプリが送り終えたら消す。
struct SharedInbox: Sendable {
    struct Entry: Codable, Equatable, Identifiable, Sendable {
        let id: UUID
        let receivedAt: Date
        let text: String

        /// 共有された文章と URL を1つにまとめる。ほかの部分に含まれるものは重ねない。
        init?(parts: [String], id: UUID = UUID(), receivedAt: Date = .now) {
            var kept: [String] = []
            for part in parts.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) where !part.isEmpty {
                guard !kept.contains(where: { $0.contains(part) }) else { continue }
                kept.removeAll { part.contains($0) }
                kept.append(part)
            }
            guard !kept.isEmpty else { return nil }
            self.id = id
            self.receivedAt = receivedAt
            text = kept.joined(separator: "\n")
        }
    }

    static let standard = FileManager.default
        .containerURL(forSecurityApplicationGroupIdentifier: "group.com.felsmata.app")
        .map { SharedInbox(directory: $0.appending(path: "shared-inbox")) }

    let directory: URL

    func add(_ entry: Entry) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var folder = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        try JSONEncoder().encode(entry).write(to: file(entry.id), options: [.atomic, .completeFileProtection])
    }

    /// 古い順。読めないファイルは飛ばす。
    func entries() -> [Entry] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { file in
            (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Entry.self, from: $0) }
        }.sorted { $0.receivedAt < $1.receivedAt }
    }

    func remove(_ id: UUID) throws { try delete(file(id)) }

    /// 読めなくなったファイルも残さない。
    func removeAll() throws { try delete(directory) }

    private func delete(_ url: URL) throws {
        do {
            try FileManager.default.removeItem(at: url)
        } catch CocoaError.fileNoSuchFile {
            return
        }
    }

    private func file(_ id: UUID) -> URL { directory.appending(path: "\(id.uuidString).json") }
}
