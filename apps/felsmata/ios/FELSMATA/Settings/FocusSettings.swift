import SwiftUI
#if FELSMATA_SCREEN_TIME
import FamilyControls
#endif

struct FocusSettings: View {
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
