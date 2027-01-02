import Combine
import SwiftUI

struct CallReviewChoices: View {
    @Environment(Store.self) private var store
    @Bindable var session: CallSession
    @State private var kindSpecs: [TaskKindDTO] = []
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ForEach(CallReviewSection.allCases, id: \.self) { section in
                if session.items.contains(where: { $0.section == section }) { reviewSection(section) }
            }
        }
        .task(id: session.items.contains(where: \.isWorkStyle)) {
            guard session.items.contains(where: \.isWorkStyle), kindSpecs.isEmpty else { return }
            kindSpecs = await store.taskKinds() ?? []
        }
    }

    private func reviewSection(_ section: CallReviewSection) -> some View {
        let firstID = session.items.first { $0.section == section }?.id
        return VStack(alignment: .leading, spacing: 8) {
            Label(section.title, systemImage: section.symbol)
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(section.color)
            VStack(spacing: 0) {
                ForEach($session.items) { $item in
                    if item.section == section {
                        if item.id != firstID { Divider().overlay(Theme.line) }
                        Toggle(isOn: $item.on) {
                            VStack(alignment: .leading, spacing: 2) {
                                if CallRemember.enabled {
                                    Text(item.reviewDestination).font(.caption).foregroundStyle(Theme.text2)
                                }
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
                                } else if let decision = item.decision {
                                    CallTaskDecisionRow(title: item.title, decision: decision, selected: item.on)
                                } else {
                                    Text(item.title).font(.subheadline.weight(.semibold))
                                }
                                if !item.note.isEmpty {
                                    Text(item.note)
                                        .font(.caption.weight(.semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(item.plannedStart == nil ? Theme.text2 : section.color)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            .padding(.vertical, 8)
                        }
                        .tint(section == .drop ? Theme.caution : Theme.fill)
                        .disabled(session.selectionLocked || !item.canApply)
                        .frame(minHeight: 56)
                        if CallRemember.enabled, item.canRenameBlock, !session.selectionLocked {
                            CallBlockCorrection(item: $item)
                        }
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
