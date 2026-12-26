import Combine
import SwiftUI

struct CallReviewChoices: View {
    @Environment(Store.self) private var store
    @Bindable var session: CallSession
    @State private var kindSpecs: [TaskKindDTO] = []
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            if session.items.contains(where: \.needsConfirmation) {
                reviewSection("確かめたい項目", symbol: "questionmark.circle", color: Theme.blue, belongs: \.needsConfirmation)
            }
            if session.items.contains(where: \.verifiedProposal) {
                reviewSection("検査済みの案", symbol: "checkmark.seal", color: Theme.action, belongs: \.verifiedProposal)
            }
            ForEach(ReviewGroup.allCases, id: \.self) { group in
                let belongs = { (item: ReviewItem) in
                    item.group == group && !item.needsConfirmation && item.candidateID == nil
                        && !item.isWorkStyle && item.callRule == nil && !item.isPlacement
                }
                if session.items.contains(where: belongs) {
                    reviewSection(group.rawValue, symbol: group.symbol, color: group.color, belongs: belongs)
                }
            }
            if session.items.contains(where: \.isWorkStyle) {
                reviewSection("進め方", symbol: "slider.horizontal.3", color: Theme.blue, belongs: \.isWorkStyle)
            }
            if session.items.contains(where: \.isPlacement) {
                reviewSection("作業を置かない", symbol: "calendar.badge.minus", color: Theme.blue, belongs: \.isPlacement)
            }
            if session.items.contains(where: { $0.callRule != nil }) {
                reviewSection("電話", symbol: "phone", color: Theme.blue) { $0.callRule != nil }
            }
        }
        .task(id: session.items.contains(where: \.isWorkStyle)) {
            guard session.items.contains(where: \.isWorkStyle), kindSpecs.isEmpty else { return }
            kindSpecs = await store.taskKinds() ?? []
        }
    }

    private func reviewSection(_ title: String, symbol: String, color: Color, belongs: @escaping (ReviewItem) -> Bool) -> some View {
        let firstID = session.items.first(where: belongs)?.id
        return VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: symbol)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(color)
            VStack(spacing: 0) {
                ForEach($session.items) { $item in
                    if belongs(item) {
                        if item.id != firstID { Divider().overlay(Theme.line) }
                        Toggle(isOn: $item.on) {
                            VStack(alignment: .leading, spacing: 2) {
                                if let weight = item.weight {
                                    WorkStyleRow(weight: weight, title: item.title, specs: kindSpecs)
                                } else if let change = item.memoryChange {
                                    MemoryChangeRow(change: change, title: item.title, question: item.memoryQuestion)
                                } else if item.isPlacement {
                                    Label(item.title, systemImage: item.placementSymbol)
                                        .font(.subheadline.weight(.semibold)).monospacedDigit()
                                        .accessibilityLabel("作業を置かない、\(item.title)")
                                } else if item.isRest, let rest = item.localBlock {
                                    Label(item.title, systemImage: "cup.and.saucer.fill")
                                        .font(.subheadline.weight(.semibold)).monospacedDigit()
                                        .accessibilityLabel("\(rest.name) \(item.title)")
                                } else if let rule = item.callRule {
                                    Label(item.title, systemImage: rule.symbol)
                                        .font(.system(size: 15, weight: .semibold)).monospacedDigit()
                                } else {
                                    Text(item.title).font(.subheadline.weight(.semibold))
                                }
                                if !item.note.isEmpty {
                                    Text(item.note)
                                        .font(.caption.weight(.semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.text2)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .tint(Theme.fill)
                        .disabled(session.selectionLocked || !item.canApply)
                        .frame(minHeight: 56)
                        if let pause = Binding($item.pause) {
                            CallProgressPauseRow(pause: pause)
                                .disabled(session.selectionLocked || !item.on)
                                .onReceive(tick) { _ in session.refreshPauseOption() }
                        }
                    }
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 12)
            .card()
        }
    }
}
