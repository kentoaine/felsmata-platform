import Foundation

struct MemoryContextDTO: Codable, Equatable {
    var stance: String
    var load: String
    var place: String?
    var startMinute: Int?
    var endMinute: Int?
    var weekdays: [Int]?
}

struct MemoryDTO: Codable, Equatable, Identifiable {
    var id: UUID
    var kind: String
    var body: String
    var expiresAt: Date?
    var contextKind: String?
    var context: MemoryContextDTO?

    var contextLabel: String? {
        switch contextKind {
        case "place": "場所"
        case "time": "時間帯"
        case "way": "進め方"
        case "fact": "事実"
        default: nil
        }
    }
}

struct MemoriesResponse: Codable {
    var memories: [MemoryDTO]
}
