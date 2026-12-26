import Foundation

struct FocusTarget: Codable, Identifiable, Equatable {
    let taskID: UUID
    let nodeID: UUID
    var id: UUID { nodeID }
}
