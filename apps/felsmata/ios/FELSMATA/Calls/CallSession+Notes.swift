import SwiftUI

extension CallSession {
    func keepNote(_ item: NotedItem, group: ReviewGroup) -> Bool {
        if let candidate = item.candidateId, noted.contains(where: { $0.candidateId == candidate }) { return true }
        let existing = noted.firstIndex { $0.group == item.group && $0.title == item.title && $0.candidateId == nil }
        guard existing != nil || noted.count < Self.notedLimit else { return false }
        if group == .plan, let start = item.startAt {
            slotTools.reserve(start: start, rest: item.title == "休息")
        }
        if let existing {
            if item.candidateId != nil {
                noted[existing] = item
                return true
            }
            if let due = item.dueAt { noted[existing].dueAt = due }
            if noted[existing].startAt == nil { noted[existing].startAt = item.startAt }
            return true
        }
        noted.append(item)
        withAnimation(.easeOut(duration: 0.28)) { caught.append(group) }
        return true
    }

    func refreshPauseOption() {
        guard !isApplying, !selectionLocked, let index = items.firstIndex(where: { $0.pause != nil }),
              items[index].pause?.isCurrent(in: store) == false else { return }
        items[index].pause = nil
    }
}
