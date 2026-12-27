import Foundation
import Testing
@testable import FELSMATA

struct WorkSessionTests {
    private func preparation(_ session: String) throws -> Preparation {
        try APIClient.decoder.decode(Preparation.self, from: Data(#"{"summary":"要点","links":[],"session":\#(session)}"#.utf8))
    }

    @Test(arguments: [
        "https://claude.ai/code/session_1", "claude://code/session_1", "codex://threads/0a1b-2c",
    ])
    func opensTheWorkWhereItStopped(url: String) throws {
        let session = try #require(try preparation(#"{"title":"発表の下調べ","url":"\#(url)"}"#).session)
        #expect(session.title == "発表の下調べ")
        #expect(session.url?.absoluteString == url)
        #expect(session.command == nil)
    }

    @Test(arguments: ["claude --resume 0a1b-2c", "codex resume 0a1b", "grok --resume 0a1b", "muse resume 0a1b"])
    func offersTheCommandToContinue(command: String) throws {
        #expect(try preparation(#"{"title":"下調べ","command":"\#(command)"}"#).session?.command == command)
    }

    @Test(arguments: [
        #"{"title":"下調べ"}"#, #"{"title":" ","url":"https://work.invalid/"}"#, #"{"title":"下調べ","url":"http://work.invalid/"}"#,
        #"{"title":"下調べ","url":"other://code/1"}"#, #"{"title":"下調べ","command":"claude --resume 1; open ."}"#,
        #"{"title":"下調べ","command":"claude --resume $(id)"}"#, #"{"title":"下調べ","command":"open -a Terminal"}"#, #"{"title":"下調べ","command":"claude --dangerously-skip-permissions"}"#,
        #"{"title":"下調べ","command":"claude --resume 1\nopen ."}"#, "null",
    ])
    func dropsWhatCannotBeOpenedSafelyButKeepsTheSummary(session: String) throws {
        let preparation = try preparation(session)
        #expect(preparation.session == nil)
        #expect(preparation.summary == "要点")
    }
}
