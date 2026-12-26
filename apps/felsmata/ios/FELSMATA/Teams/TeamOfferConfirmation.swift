import SwiftUI

struct TeamOfferConfirmation: View {
    @Environment(Store.self) private var store
    @State private var taking = false
    @State private var failed = false
    let offer: TeamTaskDTO

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: offer.groupName)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text2)
            Text(verbatim: offer.title).font(.headline)
            if let due = TeamOffers.dueText(offer.dueAt) {
                Label("締切 \(due)", systemImage: "flag")
                    .font(.subheadline)
                    .monospacedDigit()
            }
            if failed { Text("取り込めませんでした").font(.footnote).foregroundStyle(Theme.text2) }
            Text("計画に入れると、チームでは進行中になります")
                .font(.footnote)
                .foregroundStyle(Theme.text2)
            ConfirmationActions(decline: "今日は見送る", accept: "計画に入れる") {
                store.replies.deferTeamOffer(offer.id, at: store.sources.now())
            } onAccept: {
                taking = true
                Task {
                    do {
                        try await store.takeTeamTask(offer)
                    } catch {
                        failed = true
                        await store.refreshTeamOffers()
                        if !store.teamOffers.contains(where: { $0.id == offer.id }) {
                            await store.refreshPlan(reloadingTasks: true)
                        }
                    }
                    taking = false
                }
            }
            .dimmedWhenDisabled(taking)
        }
        .padding(16)
        .card()
    }
}
