import SwiftUI

/// チームで自分に割り当てられ、まだ計画に入れていないタスク。＋で自分のタスクになり、チームでは進行中になる。
struct TeamOffersSection: View {
    @Environment(Store.self) private var store
    @State private var taking: Set<UUID> = []
    @State private var failedID: UUID?

    var body: some View {
        if !store.teamOffers.isEmpty {
            HStack(spacing: 8) {
                Label("チームから", systemImage: "person.2")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(Theme.text3)
                Text(String(store.teamOffers.count))
                    .font(.system(size: 12, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.text2)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 20, minHeight: 20)
                    .background(Theme.surface2, in: Capsule())
                Spacer()
            }
            .padding(.top, 10)
            .padding(.bottom, 8)
            VStack(spacing: 0) {
                ForEach(Array(store.teamOffers.enumerated()), id: \.element.id) { index, offer in
                    if index > 0 { Divider().overlay(Theme.line) }
                    row(offer)
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .card()
        }
    }

    private func row(_ offer: TeamTaskDTO) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(offer.title)
                    .font(.system(size: 15, weight: .semibold))
                    .lineLimit(1)
                HStack(spacing: 8) {
                    Text(offer.groupName)
                    if let due = TeamOffers.dueText(offer.dueAt) {
                        Label(due, systemImage: "flag")
                    }
                    if failedID == offer.id {
                        Image(systemName: "exclamationmark.triangle")
                            .foregroundStyle(Theme.caution)
                            .accessibilityLabel("受け取れませんでした")
                    }
                }
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .lineLimit(1)
            }
            Spacer(minLength: 0)
            Button {
                take(offer)
            } label: {
                Image(systemName: taking.contains(offer.id) ? "hourglass" : "plus")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: 10))
            }
            .disabled(taking.contains(offer.id))
            .accessibilityLabel("自分のタスクにする")
        }
        .frame(minHeight: 56)
        .accessibilityElement(children: .combine)
    }

    private func take(_ offer: TeamTaskDTO) {
        taking.insert(offer.id)
        failedID = nil
        Task {
            do {
                try await store.takeTeamTask(offer)
            } catch {
                failedID = offer.id
                await store.refreshTeamOffers()
            }
            taking.remove(offer.id)
        }
    }
}
