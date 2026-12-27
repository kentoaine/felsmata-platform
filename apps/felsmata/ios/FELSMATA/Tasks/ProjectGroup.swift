import SwiftUI

/// 用件を、属するプロジェクトごとにまとめたもの。どこにも属さない分は最後に置く。
struct ProjectGroup<Item>: Identifiable {
    let project: String?
    var items: [Item]

    var id: String { project ?? "" }

    static func grouped(_ items: [Item], by project: (Item) -> String?) -> [ProjectGroup] {
        var named: [ProjectGroup] = []
        var others: [Item] = []
        for item in items {
            guard let name = project(item)?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else {
                others.append(item)
                continue
            }
            if let index = named.firstIndex(where: { $0.project == name }) {
                named[index].items.append(item)
            } else {
                named.append(.init(project: name, items: [item]))
            }
        }
        return named + (others.isEmpty ? [] : [.init(project: nil, items: others)])
    }
}

/// プロジェクトごとに見出しを付けて並べる一覧。どの用件にもプロジェクトが無ければ、見出しを出さない。
struct ProjectList<Item: Identifiable, Row: View>: View {
    let groups: [ProjectGroup<Item>]
    let row: (Item) -> Row

    init(_ items: [Item], project: (Item) -> String?, @ViewBuilder row: @escaping (Item) -> Row) {
        groups = ProjectGroup.grouped(items, by: project)
        self.row = row
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(groups) { group in
                if group.id != groups.first?.id { Divider().overlay(Theme.line) }
                if groups.contains(where: { $0.project != nil }) {
                    Label(group.project ?? "そのほか", systemImage: group.project == nil ? "tray" : "square.stack.3d.up")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                        .padding(.top, 12)
                        .accessibilityAddTraits(.isHeader)
                }
                ForEach(group.items) { item in
                    if item.id != group.items.first?.id { Divider().overlay(Theme.line) }
                    row(item)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .card()
    }
}
