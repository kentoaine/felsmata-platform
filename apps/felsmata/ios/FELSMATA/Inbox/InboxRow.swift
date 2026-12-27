import SwiftUI

struct InboxRow: View {
    @Environment(Store.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var expanded = false
    let item: InboxItem

    private var animation: Animation? { reduceMotion ? nil : .easeOut(duration: 0.22) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                : AnyLayout(HStackLayout(spacing: 10))
            layout {
                if let origin = item.origin {
                    summary(origin)
                } else {
                    Image(systemName: item.symbol)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text3)
                        .frame(width: 20)
                    Text(verbatim: item.title)
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                actions
            }
            .frame(minHeight: 52)
            if expanded, let origin = item.origin {
                VStack(alignment: .leading, spacing: 4) {
                    if let excerpt = origin.excerpt {
                        Text(verbatim: excerpt)
                            .font(.footnote)
                            .foregroundStyle(Theme.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let link = origin.link, let host = link.host {
                        Link(destination: link) {
                            Label(host, systemImage: "arrow.up.right.square")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.action)
                                .frame(minHeight: 44)
                        }
                        .accessibilityLabel("元を開く、\(host)")
                    }
                }
                .padding(.trailing, 8)
                .padding(.bottom, 8)
            }
        }
    }

    @ViewBuilder private func summary(_ origin: InboxOrigin) -> some View {
        let hasDetails = origin.excerpt != nil || origin.link != nil
        let heading = VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: item.title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(hasDetails && !expanded ? 2 : nil)
            HStack(spacing: 4) {
                Image(systemName: origin.symbol).accessibilityLabel(origin.kindName)
                Text(verbatim: origin.label).lineLimit(hasDetails && !expanded ? 1 : nil)
                if hasDetails {
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .accessibilityHidden(true)
                }
            }
            .font(.caption)
            .foregroundStyle(Theme.text2)
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())

        if hasDetails {
            Button {
                withAnimation(animation) { expanded.toggle() }
            } label: { heading }
            .buttonStyle(.plain)
            .accessibilityValue(expanded ? "展開中" : "折りたたみ中")
            .accessibilityHint(expanded ? "出どころを閉じる" : "出どころを開く")
        } else {
            heading
        }
    }

    private var actions: some View {
        HStack(spacing: 4) {
            Button {
                withAnimation(animation) { store.drop(item) }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text3)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("捨てる")
            Button {
                withAnimation(animation) { store.accept(item) }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .frame(width: 36, height: 36)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("追加")
        }
    }
}
