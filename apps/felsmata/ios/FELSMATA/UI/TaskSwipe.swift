import Foundation

enum TaskSwipe: Equatable {
    enum Action {
        case completion, confirmDeletion

        init?(offset: CGFloat) {
            guard offset != 0 else { return nil }
            self = offset > 0 ? .completion : .confirmDeletion
        }
    }

    case closed
    case revealed(UUID, Action)

    static let buttonWidth: CGFloat = 64
    static let revealDistance: CGFloat = 36
    static let fullDistance: CGFloat = 120

    static func isHorizontal(_ movement: CGPoint) -> Bool {
        abs(movement.x) > abs(movement.y)
    }

    func action(for id: UUID) -> Action? {
        guard case .revealed(id, let action) = self else { return nil }
        return action
    }

    func offset(for id: UUID, translation: CGFloat) -> CGFloat {
        switch action(for: id) {
        case .completion: max(0, Self.buttonWidth + translation)
        case .confirmDeletion: min(0, -Self.buttonWidth + translation)
        case nil: translation
        }
    }

    mutating func close(except touchedID: UUID? = nil) {
        guard case .revealed(let id, _) = self, id != touchedID else { return }
        self = .closed
    }

    mutating func finish(on id: UUID, translation: CGPoint, cancelled: Bool) -> Action? {
        let distance = offset(for: id, translation: translation.x)
        self = .closed
        guard !cancelled, Self.isHorizontal(translation), abs(distance) >= Self.revealDistance,
              let action = Action(offset: distance) else { return nil }
        if abs(distance) >= Self.fullDistance { return action }
        self = .revealed(id, action)
        return nil
    }
}
