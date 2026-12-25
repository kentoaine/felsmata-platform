import SwiftUI

struct UnconfirmedAgreementNotice: View {
    @Environment(Store.self) private var store
    let notice: UnconfirmedAgreements

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("合意した\(notice.titles.count)件を確認できませんでした")
                .font(.headline)
            ForEach(Array(notice.titles.enumerated()), id: \.offset) { _, title in
                Text(verbatim: title).font(.body)
            }
            Button("確認した") { store.dismissAgreements(notice.id) }
                .frame(minHeight: 44)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .card()
        .privacySensitive()
    }
}

struct PendingCallConfirmation: View {
    @Environment(Store.self) private var store
    @State private var session: CallSession?
    let pending: PendingReview
    let reportFailures: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(pending.call.startedAt.formatted(.dateTime.month().day().hour().minute()) + " の通話", systemImage: "phone")
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(Theme.text2)
                .accessibilityAddTraits(.isHeader)
            if let session {
                CallReviewChoices(session: session)
                if let failure = session.applyFailure {
                    Text(verbatim: failure).font(.footnote).foregroundStyle(Theme.text2)
                }
                let count = session.items.count { $0.canApply && $0.on }
                if session.items.isEmpty {
                    Text("この通話の候補は読み込めませんでした").font(.subheadline)
                } else {
                    ConfirmationActions(decline: "見送る", accept: session.selectionLocked ? "もう一度保存" : "\(count)件を反映",
                                        canDecline: !session.selectionLocked, canAccept: count > 0) {
                        Task { await session.skipAll() }
                    } onAccept: {
                        Task {
                            if await session.apply() { reportFailures(session.decomposeFailedCount) }
                        }
                    }
                }
            }
        }
        .dimmedWhenDisabled(session?.isApplying == true)
        .onChange(of: pending, initial: true) {
            guard session?.isApplying != true, session?.selectionLocked != true else { return }
            session = CallSession(reviewing: pending, store: store)
        }
    }
}

struct UnsentCallConfirmation: View {
    @Environment(Store.self) private var store
    @State private var confirmsDiscard = false
    @State private var discarding = false
    @State private var failed = false
    let record: TranscriptRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(record.at.formatted(.dateTime.month().day().hour().minute()))
                .font(.headline)
                .monospacedDigit()
            Text("文字起こしを送って、通話をまとめます")
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            ConfirmationActions(decline: "削除", accept: "再送する", symbol: "arrow.clockwise") {
                confirmsDiscard = true
            } onAccept: {
                store.resumeCall(record)
            }
            .dimmedWhenDisabled(discarding || store.activeCall != nil)
            if failed { Text("削除できませんでした").font(.footnote).foregroundStyle(Theme.text2) }
        }
        .padding(16)
        .card()
        .alert("この通話の文字起こしを削除しますか？", isPresented: $confirmsDiscard) {
            Button("キャンセル", role: .cancel) {}
            Button("削除", role: .destructive) {
                discarding = true
                Task {
                    await CallSession(resuming: record, store: store).discard()
                    failed = store.unfinishedCalls.contains { $0.callId == record.callId }
                    discarding = false
                }
            }
        } message: {
            Text("このiPhoneから削除すると再送できません。")
        }
    }
}
