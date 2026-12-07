import AuthenticationServices
import SwiftUI
#if FELSMATA_SCREEN_TIME
import FamilyControls
#endif

/// 設定は「短い一覧 → くわしい画面」の二段。一覧には項目名と今の状態だけを置く。
struct SettingsView: View {
    @Environment(Store.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(Auth.self) private var auth
    @Environment(\.dismiss) private var dismiss
    @State private var confirmErase = false

    private var email: String? {
        if case .signedIn(let user) = auth.state { return user.email }
        return nil
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        Image("face_happy")
                            .resizable()
                            .scaledToFit()
                            .frame(width: 64, height: 64)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("FELSMATA").font(.system(size: 20, weight: .bold))
                            if let email {
                                Text(email).font(.footnote).foregroundStyle(Theme.text2).lineLimit(1).truncationMode(.middle)
                            }
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                Section("会話") {
                    link("電話の時刻", "phone.fill", Theme.fill, value: callTimes) { CallTimesSettings() }
                    link("会話のメモリ", "brain.head.profile", Theme.lavender) { MemorySettings() }
                }
                Section("生活") {
                    link("起床・就寝", "bed.double.fill", Theme.lavender, value: sleepTimes) { SleepSettings() }
                    link("集中", "timer", Theme.blue, value: FocusShield.isOn ? "制限あり" : nil) { FocusSettings() }
                }
                Section("連携") {
                    link("ヘルスケアと Oura", "heart.fill", Theme.magenta) { HealthSettings() }
                    link("カレンダー", "calendar", Theme.blue, value: CalendarReader.isAuthorized ? "接続済み" : "未接続") { CalendarSettings() }
                    link("タスクの取り込み", "tray.and.arrow.down.fill", Theme.fill) {
                        ScrollView { TaskImportView().padding(20) }
                            .background(Theme.surface)
                            .navigationTitle("タスクの取り込み")
                    }
                    link("AIエージェント", "sparkles", Theme.lavender) { AgentSettings() }
                }
                Section {
                    Button(role: .destructive) { confirmErase = true } label: {
                        SettingsLabel("このiPhoneの記録を消す", symbol: "trash.fill", tint: Theme.text3, isDestructive: true)
                    }
                    Button(role: .destructive) {
                        Task {
                            await model.signOut()
                            dismiss()
                        }
                    } label: {
                        SettingsLabel("ログアウト", symbol: "rectangle.portrait.and.arrow.right", tint: Theme.text3, isDestructive: true)
                    }
                } header: {
                    Text("データ")
                } footer: {
                    Text("健康の数値と通話の文字起こしは、このiPhoneの中にだけあります。")
                }
                .listRowBackground(Theme.surface2)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .navigationTitle("設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("閉じる")
                        .accessibilityIdentifier("settings-close")
                }
            }
            .confirmationDialog("健康の数値・通話の文字起こし・会話のメモリを消しますか？", isPresented: $confirmErase, titleVisibility: .visible) {
                Button("消す", role: .destructive) {
                    try? store.database.eraseAll()
                    Task { await store.refreshDay() }
                }
                Button("キャンセル", role: .cancel) {}
            }
        }
    }

    private var callTimes: String {
        [store.profile?.morningCallMinutes, store.profile?.eveningCallMinutes].compactMap { $0 }.map(ClockTime.text(minutes:)).joined(separator: "・")
    }

    private var sleepTimes: String {
        guard let profile = store.profile else { return "" }
        return "\(ClockTime.text(minutes: profile.bedtimeMinutes)) – \(ClockTime.text(minutes: profile.wakeMinutes))"
    }

    private func link<Destination: View>(_ title: String, _ symbol: String, _ tint: Color, value: String? = nil,
                                         @ViewBuilder destination: @escaping () -> Destination) -> some View {
        NavigationLink {
            destination().environment(store)
        } label: {
            SettingsLabel(title, symbol: symbol, tint: tint, value: value)
        }
        .listRowBackground(Theme.surface2)
    }
}

/// 設定の一行。色つきのアイコン・項目名・今の状態。
struct SettingsLabel: View {
    let title: String
    let symbol: String
    let tint: Color
    var value: String?
    var isDestructive = false

    init(_ title: String, symbol: String, tint: Color, value: String? = nil, isDestructive: Bool = false) {
        self.title = title
        self.symbol = symbol
        self.tint = tint
        self.value = value
        self.isDestructive = isDestructive
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(tint, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityHidden(true)
            Text(title)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(isDestructive ? Theme.caution : .white)
            Spacer(minLength: 8)
            if let value {
                Text(value).font(.subheadline).monospacedDigit().foregroundStyle(Theme.text3).lineLimit(1)
            }
        }
        .frame(minHeight: 30)
    }
}

private struct SettingsPage<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        Form { content }
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
    }
}

private struct CallTimesSettings: View {
    @Environment(Store.self) private var store
    @State private var morningOn = true
    @State private var morning = ClockTime.date(minutes: 480)
    @State private var eveningOn = true
    @State private var evening = ClockTime.date(minutes: 1320)
    @State private var placeOn = PlaceReader.shared.isEnabled

    var body: some View {
        SettingsPage(title: "電話の時刻") {
            Section {
                Toggle("朝の電話", isOn: $morningOn).tint(Theme.fill)
                if morningOn { DatePicker("時刻", selection: $morning, displayedComponents: .hourAndMinute) }
            } footer: {
                Text("今日の予定と進め方の案を伝えます。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Toggle("夜の電話", isOn: $eveningOn).tint(Theme.fill)
                if eveningOn { DatePicker("時刻", selection: $evening, displayedComponents: .hourAndMinute) }
            } footer: {
                Text("今日のふりかえりと、明日の置き場所を決めます。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                Toggle("出やすい場所を覚える", isOn: $placeOn)
                    .tint(Theme.fill)
                    .onChange(of: placeOn) { _, isOn in if isOn { PlaceReader.shared.enable() } }
            } footer: {
                Text("予定が終わった5分後にも声をかけます。出なかった時間帯と場所はこのiPhoneの中で覚え、同じ場面では控えます。位置はサーバーに送りません。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear {
            guard let profile = store.profile else { return }
            morningOn = profile.morningCallMinutes != nil
            eveningOn = profile.eveningCallMinutes != nil
            if let minutes = profile.morningCallMinutes { morning = ClockTime.date(minutes: minutes) }
            if let minutes = profile.eveningCallMinutes { evening = ClockTime.date(minutes: minutes) }
        }
        .onDisappear {
            let patch = ProfilePatch(morningCallMinutes: .some(morningOn ? min(780, max(240, ClockTime.minutes(morning))) : nil),
                                     eveningCallMinutes: .some(eveningOn ? ClockTime.eveningMinutes(evening) : nil))
            Task {
                try? await store.update(patch)
                await store.refreshDay()
            }
        }
    }
}

private struct SleepSettings: View {
    @Environment(Store.self) private var store
    @State private var wake = ClockTime.date(minutes: 450)
    @State private var bed = ClockTime.date(minutes: 0)

    private var sleepMinutes: Int { (ClockTime.minutes(wake) - ClockTime.bedtimeMinutes(bed) + 2880) % 1440 }

    var body: some View {
        SettingsPage(title: "起床・就寝") {
            Section {
                DatePicker("寝る", selection: $bed, displayedComponents: .hourAndMinute)
                DatePicker("起きる", selection: $wake, displayedComponents: .hourAndMinute)
            } footer: {
                Text(sleepMinutes < 360 ? "6時間より短くなります。計画はこの時刻で作ります。" : "この時刻までに終わるように、今日の計画を組みます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear {
            guard let profile = store.profile else { return }
            wake = ClockTime.date(minutes: profile.wakeMinutes)
            bed = ClockTime.date(minutes: profile.bedtimeMinutes)
        }
        .onDisappear {
            let patch = ProfilePatch(bedtimeMinutes: ClockTime.bedtimeMinutes(bed), wakeMinutes: min(720, max(240, ClockTime.minutes(wake))))
            Task {
                try? await store.update(patch)
                await store.refreshDay()
            }
        }
    }
}

private struct FocusSettings: View {
    #if FELSMATA_SCREEN_TIME
    @State private var selection = FocusShield.selection
    @State private var picking = false
    @State private var authorized = FocusShield.isAuthorized
    #endif

    var body: some View {
        SettingsPage(title: "集中") {
            Section {
                LabeledContent("1回の長さ", value: "25分")
                LabeledContent("休憩", value: "5分")
            } footer: {
                Text("余裕が少なめの日は、休憩を長めにします。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                #if FELSMATA_SCREEN_TIME
                if authorized {
                    Button("制限するアプリを選ぶ") { picking = true }
                        .familyActivityPicker(isPresented: $picking, selection: $selection)
                        .onChange(of: selection) { _, chosen in FocusShield.selection = chosen }
                } else {
                    Button("スクリーンタイムを許可する") {
                        Task { authorized = await FocusShield.requestAccess() }
                    }
                }
                #else
                LabeledContent("SNSの制限", value: "この配布版では未対応")
                #endif
            } footer: {
                Text("集中のあいだだけ、選んだアプリを開けなくします。")
            }
            .listRowBackground(Theme.surface2)
        }
    }
}

private struct HealthSettings: View {
    @Environment(Store.self) private var store
    @State private var sources = MetricSources()
    @State private var oura: OuraStatus?
    @State private var connector = OuraConnector()
    @State private var failed = false

    var body: some View {
        SettingsPage(title: "ヘルスケアと Oura") {
            Section {
                Button("ヘルスケアの読み取りを許可する") {
                    Task {
                        try? await HealthReader().requestAccess()
                        await store.refreshDay()
                    }
                }
            } footer: {
                Text("睡眠・心拍変動・安静時心拍・呼吸数を読みます。数値はこのiPhoneの中に置き、サーバーには目安の点数だけを送ります。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                if oura?.connected == true {
                    Button("Oura の接続を解除", role: .destructive) {
                        Task {
                            try? await store.api.delete("/v1/oura")
                            await reload()
                        }
                    }
                } else {
                    Button("Oura をつなぐ") {
                        Task {
                            guard let clientID = oura?.clientId else { return }
                            do {
                                let code = try await connector.authorize(clientID: clientID)
                                try await store.api.send("POST", "/v1/oura/connect", ["code": code, "redirectUri": OuraConnector.redirect])
                                failed = false
                            } catch OuraConnector.Failure.cancelled {
                                failed = false
                            } catch {
                                failed = true
                            }
                            await reload()
                        }
                    }
                    .disabled(oura == nil)
                }
                if failed { Text("つなげませんでした").foregroundStyle(Theme.text3) }
            } header: {
                Text("Oura")
            }
            .listRowBackground(Theme.surface2)
            Section {
                sourcePicker("睡眠", $sources.sleep)
                sourcePicker("心拍変動（HRV）", $sources.hrv)
                sourcePicker("安静時心拍", $sources.restingHeartRate)
            } header: {
                Text("どちらの値を使うか")
            } footer: {
                Text("HRV は機器によって測り方が違うため、途中で切り替えると「ふだん」との比較が数日ずれます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
        .onChange(of: sources) { _, chosen in
            guard chosen != store.profile?.metricSources else { return }
            Task {
                try? await store.update(ProfilePatch(metricSources: chosen))
                await store.refreshDay()
            }
        }
    }

    private func sourcePicker(_ title: String, _ selection: Binding<String>) -> some View {
        Picker(title, selection: selection) {
            Text("Apple ヘルスケア").tag("apple")
            if oura?.connected == true { Text("Oura").tag("oura") }
        }
    }

    private func reload() async {
        sources = store.profile?.metricSources ?? MetricSources()
        oura = try? await store.api.get("/v1/oura")
    }
}

@MainActor
final class OuraConnector: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum Failure: Error { case cancelled, failed }

    static let redirect = "felstuning-oura://oauth"
    private var session: ASWebAuthenticationSession?

    func authorize(clientID: String) async throws -> String {
        let state = UUID().uuidString
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = "developer.ouraring.com"
        parts.path = "/authorize"
        parts.queryItems = [.init(name: "response_type", value: "code"), .init(name: "client_id", value: clientID),
                            .init(name: "redirect_uri", value: Self.redirect), .init(name: "scope", value: "daily heartrate"),
                            .init(name: "state", value: state)]
        guard let url = parts.url else { throw Failure.failed }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "felstuning-oura") { callback, error in
                let items = callback.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
                if let code = items.first(where: { $0.name == "code" })?.value, items.first(where: { $0.name == "state" })?.value == state {
                    continuation.resume(returning: code)
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    continuation.resume(throwing: Failure.cancelled)
                } else {
                    continuation.resume(throwing: Failure.failed)
                }
            }
            self.session = session
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            if !session.start() { continuation.resume(throwing: Failure.failed) }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
}

private struct CalendarSettings: View {
    @Environment(Store.self) private var store
    @State private var authorized = CalendarReader.isAuthorized

    var body: some View {
        SettingsPage(title: "カレンダー") {
            Section {
                if authorized {
                    LabeledContent("iPhone のカレンダー", value: "接続済み")
                } else {
                    Button("カレンダーの読み取りを許可する") {
                        Task {
                            authorized = await CalendarReader().requestAccess()
                            await store.refreshDay()
                        }
                    }
                }
            } footer: {
                Text("Google カレンダーは、iPhone の「設定 › アプリ › カレンダー › カレンダーアカウント」に Google アカウントを追加すると読めます。予定の時間帯と名前だけを計画に使い、書き込みはしません。")
            }
            .listRowBackground(Theme.surface2)
        }
    }
}

private struct MemorySettings: View {
    @Environment(Store.self) private var store
    @State private var records: [MemoryRecord] = []

    var body: some View {
        SettingsPage(title: "会話のメモリ") {
            Section {
                if records.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(records, id: \.id) { record in
                    Text(record.body).font(.system(size: 15))
                }
                .onDelete { offsets in
                    for index in offsets {
                        if let id = records[index].id { try? store.memory.forget(id) }
                    }
                    records.remove(atOffsets: offsets)
                }
            } footer: {
                Text("通話で話したことを、このiPhoneの中に置いています。次の通話で、関係のあるものだけをキャラクターに渡します。左にスワイプで消せます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .onAppear { records = (try? store.memory.all()) ?? [] }
    }
}

private struct AgentSettings: View {
    @Environment(Store.self) private var store
    @State private var keys: [McpKeyRow] = []
    @State private var label = ""
    @State private var created: McpKeyCreated?

    var body: some View {
        SettingsPage(title: "AIエージェント") {
            Section {
                TextField("名前（例: Dots）", text: $label)
                Button("接続用のキーを発行") {
                    Task {
                        created = try? await store.api.send("POST", "/v1/mcp/keys", ["label": label])
                        label = ""
                        await reload()
                    }
                }
                .disabled(label.trimmingCharacters(in: .whitespaces).isEmpty)
            } footer: {
                Text("ほかの AI エージェントが、タスクの一覧・今日の余裕の段階・下ごしらえの依頼を読めるようにします。健康の数値は渡しません。")
            }
            .listRowBackground(Theme.surface2)
            if let created {
                Section {
                    LabeledContent("URL") { Text(created.endpoint).font(.footnote).textSelection(.enabled) }
                    LabeledContent("キー") { Text(created.key).font(.footnote.monospaced()).textSelection(.enabled) }
                    Button("キーをコピー") { UIPasteboard.general.string = created.key }
                } footer: {
                    Text("キーはいまだけ表示されます。エージェント側の MCP サーバー設定に、URL と Authorization: Bearer キー を入れてください。")
                }
                .listRowBackground(Theme.surface2)
            }
            Section("発行済み") {
                if keys.isEmpty { Text("まだありません").foregroundStyle(Theme.text3) }
                ForEach(keys) { key in
                    LabeledContent(key.label, value: key.lastUsedAt == nil ? "未使用" : "使用中")
                }
                .onDelete { offsets in
                    let removed = offsets.map { keys[$0] }
                    keys.remove(atOffsets: offsets)
                    Task {
                        for key in removed { try? await store.api.delete("/v1/mcp/keys/\(key.id.uuidString.lowercased())") }
                    }
                }
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
    }

    private func reload() async {
        let response: McpKeysResponse? = try? await store.api.get("/v1/mcp/keys")
        keys = response?.keys ?? []
    }
}
