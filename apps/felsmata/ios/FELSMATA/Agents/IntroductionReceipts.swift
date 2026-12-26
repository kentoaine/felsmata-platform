import Foundation

@MainActor
struct IntroductionReceipts {
    private struct Receipt: Codable {
        let id: UUID
        let expiresAt: Date
    }

    private let defaults: UserDefaults
    private let key: String

    init?(owner: UUID?, defaults: UserDefaults? = .standard) {
        guard let owner, let defaults else { return nil }
        self.defaults = defaults
        key = "introduction.receipts.\(owner.uuidString)"
    }

    func remember(_ id: UUID, connection: UUID, expiresAt: Date) {
        var entries = active()
        entries[connection] = Receipt(id: id, expiresAt: expiresAt)
        write(entries)
    }

    func awaitingReply(for connection: UUID) -> UUID? {
        active()[connection]?.id
    }

    var hasOpenIntroductions: Bool { !active().isEmpty }

    func confirmed(_ id: UUID, connection: UUID) {
        var entries = active()
        guard entries[connection]?.id == id else { return }
        entries.removeValue(forKey: connection)
        write(entries)
    }

    func clear() {
        defaults.removeObject(forKey: key)
    }

    private func active() -> [UUID: Receipt] {
        guard let data = defaults.data(forKey: key) else { return [:] }
        guard let entries = try? JSONDecoder().decode([UUID: Receipt].self, from: data) else {
            clear()
            return [:]
        }
        let now = Date.now
        let valid = entries.filter { $0.value.expiresAt > now }
        if valid.count != entries.count { write(valid) }
        return valid
    }

    private func write(_ entries: [UUID: Receipt]) {
        guard !entries.isEmpty, let encoded = try? JSONEncoder().encode(entries) else {
            clear()
            return
        }
        defaults.set(encoded, forKey: key)
    }
}
