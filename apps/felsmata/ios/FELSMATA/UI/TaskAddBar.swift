import SwiftUI

/// タスク一覧の下に置く追加欄。題名だけの追加と、話して登録する入口。
struct TaskAddBar: View {
    @Environment(Store.self) private var store
    @Binding var draft: String
    let submit: () -> Void
    let openSheet: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: openSheet) {
                Image(systemName: "plus")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("詳しく追加")
            TextField("タスクを追加", text: $draft)
                .font(.system(size: 15))
                .submitLabel(.done)
                .onSubmit(submit)
            Button {
                store.startCall()
            } label: {
                Image(systemName: "mic.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(Theme.fill, in: Circle())
            }
            .accessibilityLabel("話して登録")
        }
        .padding(.leading, 4)
        .padding(.trailing, 6)
        .frame(height: 50)
        .background(Theme.surface2, in: Capsule())
        .overlay(Capsule().stroke(Theme.line))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }
}
