import Foundation
import NaturalLanguage

/// 人の名前と連絡先を、画面に出す前・残す前・送る前に、このiPhoneの中で印に置き換える。
/// iOS の言語の判定は日本語の人名を見分けないので、日本語は敬称と姓の一覧で探す。
struct NameMask {
    /// サーバーが使う印と同じ。サーバーは「元の文の一部をこの印にしただけの文」だけを受け取る。
    static let symbol = "＊＊＊"

    /// この人自身の呼び名。
    var ownNames: [String] = []

    func masked(_ text: String) -> String {
        var hidden: [Range<String.Index>] = ownNames.flatMap { Self.occurrences(of: $0, in: text) }
        hidden += Self.contacts(in: text)
        hidden += Self.latinNames(in: text)
        hidden += Self.japaneseNames(in: text)
        return Self.replace(hidden, in: text)
    }

    private static func replace(_ ranges: [Range<String.Index>], in text: String) -> String {
        var merged: [Range<String.Index>] = []
        for range in ranges.sorted(by: { $0.lowerBound < $1.lowerBound }) {
            if let last = merged.last, range.lowerBound <= last.upperBound {
                merged[merged.count - 1] = last.lowerBound..<max(last.upperBound, range.upperBound)
            } else {
                merged.append(range)
            }
        }
        var result = text
        for range in merged.reversed() { result.replaceSubrange(range, with: symbol) }
        return result
    }

    private static func occurrences(of name: String, in text: String) -> [Range<String.Index>] {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.count >= 2 else { return [] }
        var found: [Range<String.Index>] = []
        var from = text.startIndex
        while let range = text.range(of: name, options: [.caseInsensitive, .widthInsensitive], range: from..<text.endIndex) {
            found.append(range)
            from = range.upperBound
        }
        return found
    }

    private static func contacts(in text: String) -> [Range<String.Index>] {
        let kinds: NSTextCheckingResult.CheckingType = [.link, .phoneNumber, .address]
        guard let detector = try? NSDataDetector(types: kinds.rawValue) else { return [] }
        return detector.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { Range($0.range, in: text) }
    }

    /// 姓と名がそろったローマ字の名前だけを伏せる。1 語だけだと、道具の名前と見分けられない。
    private static func latinNames(in text: String) -> [Range<String.Index>] {
        text.ranges(of: /[A-Z][a-z]+(?:[ ・][A-Z][a-z]+)+/).filter { range in
            let name = String(text[range])
            guard !products.contains(where: name.contains) else { return false }
            let tagger = NLTagger(tagSchemes: [.nameType])
            tagger.string = name
            tagger.setLanguage(.english, range: name.startIndex..<name.endIndex)
            return tagger.tag(at: name.startIndex, unit: .word, scheme: .nameType).0 == .personalName
        }
    }

    private static func japaneseNames(in text: String) -> [Range<String.Index>] {
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.setLanguage(.japanese)
        tokenizer.string = text
        let tokens = tokenizer.tokens(for: text.startIndex..<text.endIndex)
        let words = tokens.map { String(text[$0]) }

        func touches(_ index: Int) -> Bool {
            tokens.indices.contains(index) && tokens.indices.contains(index + 1) && tokens[index].upperBound == tokens[index + 1].lowerBound
        }
        func couldBeName(_ index: Int) -> Bool {
            words.indices.contains(index) && !commonWords.contains(words[index])
                && words[index].wholeMatch(of: /[\p{Han}々ァ-ヶー]{1,8}|[A-Za-z]{2,20}/) != nil
        }

        var found: [Range<String.Index>] = []
        for index in tokens.indices {
            let word = words[index]
            if clearSurnames.contains(word) { found.append(tokens[index]) }
            if clearSurnames.contains(word) || sharedSurnames.contains(word), touches(index),
               couldBeName(index + 1), let last = words[index + 1].last, givenNameEndings.contains(last) {
                found += [tokens[index], tokens[index + 1]]
            }
            guard touches(index - 1), couldBeName(index - 1) else { continue }
            let before = words[index - 1]
            if honorifics.contains(word) {
                found.append(tokens[index - 1])
                if touches(index - 2), clearSurnames.contains(words[index - 2]) || sharedSurnames.contains(words[index - 2]) {
                    found.append(tokens[index - 2])
                }
            } else if titles.contains(word), sharedSurnames.contains(before) {
                found.append(tokens[index - 1])
            }
        }
        return found
    }
}
