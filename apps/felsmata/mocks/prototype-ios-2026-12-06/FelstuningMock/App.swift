import SwiftUI

@main
struct FelstuningMockApp: App {
    @State private var store = Store()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .preferredColorScheme(.dark)
                .tint(Theme.action)
        }
    }
}

struct RootView: View {
    @Environment(Store.self) private var store

    var body: some View {
        @Bindable var store = store
        TabView(selection: $store.tab) {
            HomeView()
                .tabItem { Label("ホーム", systemImage: "house") }
                .tag(AppTab.home)
            ConditionView()
                .tabItem { Label("コンディション", systemImage: "waveform.path.ecg") }
                .tag(AppTab.condition)
            TasksView()
                .tabItem { Label("タスク", systemImage: "checklist") }
                .tag(AppTab.tasks)
            CallView()
                .tabItem { Label("通話", systemImage: "phone") }
                .tag(AppTab.call)
        }
        .fullScreenCover(item: $store.focus) { target in
            FocusView(target: target)
        }
        .sheet(isPresented: $store.showsSettings) {
            SettingsView()
        }
    }
}
