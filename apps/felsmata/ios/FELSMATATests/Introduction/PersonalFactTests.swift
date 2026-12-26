import Foundation
import Testing
@testable import FELSMATA

struct PersonalFactTests {
    private struct OtherEmbedder: TextEmbedder {
        let model = "other"
        func vector(for text: String) -> [Float]? { [1, 0] }
    }

    private func item(_ text: String, id: UUID = UUID(), basis: Introduction.Item.Basis = .userSaid) -> Introduction.Item {
        .init(id: id, text: text, basis: basis, evidence: nil, dueOn: nil, answer: .accepted, masked: false, createdTask: nil)
    }

    @Test func keepsWhatWasChosenAndCountsTheMissingSlots() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        #expect(try index.missingQuestions() == Introduction.Question.allCases)
        try index.keep(item("短い動画を作っている", basis: .inferred), for: .projects, from: .codex)
        try index.keep(item("大学で研究をしている"), for: .role, from: .claudeCode)
        try index.keep(item("大学で研究をしている"), for: .role, from: .codex)
        let facts = try index.facts()
        #expect(facts.map(\.question) == [.role, .projects])
        #expect(facts.map(\.source) == [.claudeCode, .codex])
        #expect(facts.map(\.basis) == [.userSaid, .inferred])
        #expect(facts.allSatisfy { !$0.vector.isEmpty })
        #expect(try index.missingQuestions() == [.tasks, .routine, .rhythm, .blockers, .tools])
        try index.forgetFact(facts[0].id)
        #expect(try index.missingQuestions().first == .role)
    }

    @Test func staysOutOfTheSearchUsedInCalls() throws {
        let index = MemoryIndex(database: try LocalDatabase(path: nil), embedder: BigramEmbedder())
        try index.keep(item("水曜の午後はゼミがある"), for: .routine, from: .codex)
        #expect(try index.search("水曜の午後はゼミがある").isEmpty)
        #expect(try index.all().isEmpty)
    }

    @Test func followsANewEmbeddingAndDisappearsWithTheOtherRecords() throws {
        let database = try LocalDatabase(path: nil)
        try MemoryIndex(database: database, embedder: BigramEmbedder()).keep(item("朝は文章が進みやすい"), for: .rhythm, from: .muse)
        let index = MemoryIndex(database: database, embedder: OtherEmbedder())
        try index.reindex()
        #expect(try index.facts().map(\.model) == ["other"])
        try database.save(IntroductionProgress(introduction: UUID(), connection: UUID(), entry: .codex, link: nil, followUp: false))
        try database.eraseAll()
        #expect(try index.facts().isEmpty)
        #expect(try database.introductionProgress() == nil)
    }

    @Test func remembersOneTalkInProgressAcrossALaunch() throws {
        let path = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).sqlite").path
        defer { try? FileManager.default.removeItem(atPath: path) }
        var progress = IntroductionProgress(introduction: UUID(), connection: UUID(), entry: .claudeCode,
                                            link: AgentLink(connectionId: UUID(), url: "https://work.invalid/mcp", expiresAt: Date(timeIntervalSince1970: 1000)),
                                            followUp: false)
        try LocalDatabase(path: path).save(progress)
        progress = IntroductionProgress(introduction: UUID(), connection: progress.connection, entry: .codex, link: progress.link,
                                        followUp: true, shown: 4, kept: [UUID()])
        try LocalDatabase(path: path).save(progress)
        #expect(try LocalDatabase(path: path).introductionProgress() == progress)
    }
}
