import SwiftUI

/// AI との対話で反映した基礎情報を、見て消す画面。
struct PersonalFactSettings: View {
    @Environment(Store.self) private var store
    @State private var facts: [PersonalFact] = []
    @State private var failed = false

    var body: some View {
        SettingsPage(title: "あなたのこと") {
            Section {
                if facts.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(Introduction.Question.allCases, id: \.self) { question in
                    let rows = facts.filter { $0.question == question }
                    if !rows.isEmpty {
                        DisclosureGroup {
                            ForEach(rows) { fact in row(fact) }
                                .onDelete { offsets in forget(offsets.map { rows[$0] }) }
                        } label: {
                            Label(question.title, systemImage: question.symbol).badge(rows.count)
                        }
                    }
                }
                if failed { Text("変更できませんでした。もう一度お試しください。").foregroundStyle(Theme.text2) }
            } footer: {
                Text("AIとの対話で、あなたが選んだことです。この一覧は、このiPhoneの中だけにあります。左にスワイプで消せます。「やること」はタスクに、「毎週の予定」と「進め方」の時間帯は計画にも入っています。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear(perform: reload)
    }

    private func row(_ fact: PersonalFact) -> some View {
        HStack(spacing: 10) {
            AgentAvatar(kind: fact.source, size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: fact.body).font(.subheadline).privacySensitive()
                Text("\(fact.source.name)・\(fact.basis == .inferred ? "推測" : "本人の話から")・\(fact.at.formatted(date: .numeric, time: .omitted))")
                    .font(.caption).monospacedDigit().foregroundStyle(Theme.text2)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("personal-fact")
    }

    private func reload() {
        do {
            facts = try store.memory.facts()
        } catch {
            failed = true
        }
    }

    private func forget(_ removed: [PersonalFact]) {
        do {
            for fact in removed { try store.memory.forgetFact(fact.id) }
            failed = false
        } catch {
            failed = true
        }
        reload()
    }
}

extension Introduction.Question {
    var title: String {
        switch self {
        case .role: "ふだんのこと"
        case .projects: "進めていること"
        case .people: "関わる人"
        case .tasks: "やること"
        case .routine: "毎週の予定"
        case .rhythm: "進め方"
        case .blockers: "後回しになりがち"
        case .tools: "使う道具"
        }
    }

    var symbol: String {
        switch self {
        case .role: "person"
        case .projects: "square.stack.3d.up"
        case .people: "person.2"
        case .tasks: "checklist"
        case .routine: "calendar"
        case .rhythm: "clock"
        case .blockers: "hourglass"
        case .tools: "wrench.and.screwdriver"
        }
    }
}
