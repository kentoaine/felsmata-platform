import Foundation

/// 集中の前に外部 AI がそろえた要点と資料。外から来た文なので、長さを切り、リンクは https のものだけ残す。
struct PrepNote: Equatable {
    struct Link: Equatable, Identifiable {
        let title: String
        let url: URL
        var id: URL { url }
    }

    let step: String
    let summary: String
    let links: [Link]
    let nextStep: String?

    init?(_ dto: PrepDTO) {
        let result = dto.result?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard dto.status == "done", !result.isEmpty else { return nil }
        step = dto.stepTitle ?? ""
        summary = String(result.prefix(800))
        links = (dto.resultLinks ?? []).prefix(5).compactMap { link in
            guard let url = URL(string: link.url), url.scheme?.lowercased() == "https", url.host() != nil else { return nil }
            let title = link.title.trimmingCharacters(in: .whitespacesAndNewlines)
            return Link(title: String((title.isEmpty ? url.host() ?? "" : title).prefix(80)), url: url)
        }
        let next = dto.resultNextStep?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        nextStep = next.isEmpty ? nil : String(next.prefix(120))
    }

    /// いちばん新しく返ってきたもの。
    static func latest(_ requests: [PrepDTO]?) -> PrepNote? {
        (requests ?? [])
            .sorted { ($0.completedAt ?? .distantPast) > ($1.completedAt ?? .distantPast) }
            .lazy.compactMap(PrepNote.init).first
    }
}
