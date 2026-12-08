import SwiftUI

struct InboxRow: View {
    @Environment(Store.self) private var store
    let item: InboxItem

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: item.symbol)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text3)
                .frame(width: 20)
            Text(item.title)
                .font(.system(size: 15, weight: .semibold))
                .lineLimit(1)
            Spacer(minLength: 0)
            Button {
                withAnimation { store.drop(item) }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text3)
                    .frame(width: 40, height: 44)
            }
            .accessibilityLabel("捨てる")
            Button {
                withAnimation { store.accept(item) }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Theme.fill, in: RoundedRectangle(cornerRadius: 10))
            }
            .accessibilityLabel("追加")
        }
        .frame(height: 52)
    }
}
