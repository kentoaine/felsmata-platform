import SwiftUI

struct CalendarSettings: View {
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
                Text("Google カレンダーは、iPhone の「設定 › アプリ › カレンダー › カレンダーアカウント」に Google アカウントを追加すると読めます。\(SettingsCopy.calendarWindows)「AI の利用」で\(SettingsCopy.calendarSharing)")
            }
            .listRowBackground(Theme.surface2)
        }
    }
}
