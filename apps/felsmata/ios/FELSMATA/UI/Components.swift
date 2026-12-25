import SwiftUI

extension View {
    func card() -> some View {
        background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.cardRadius))
            .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Theme.line))
    }

    func screenBackground() -> some View {
        background(Theme.bg.ignoresSafeArea())
    }

    func dimmedWhenDisabled(_ disabled: Bool) -> some View {
        self.disabled(disabled)
            .opacity(disabled ? Theme.disabledOpacity : 1)
    }
}

struct SettingsButton: View {
    @Environment(Store.self) private var store

    var body: some View {
        Button {
            store.showsSettings = true
        } label: {
            Image(systemName: "slider.horizontal.3")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Theme.text2)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("設定")
    }
}

struct ScreenHeader<Accessory: View>: View {
    let title: String
    let date: String?
    let character: String
    let accessory: Accessory

    init(title: String, date: String? = nil, character: String = "full_neutral",
         @ViewBuilder accessory: () -> Accessory = { EmptyView() }) {
        self.title = title
        self.date = date
        self.character = character
        self.accessory = accessory()
    }

    var body: some View {
        HStack(spacing: 12) {
            CharacterCallButton(character: character)
                .accessibilityIdentifier(date == nil ? "tasks-open-call" : "home-open-call")
            VStack(alignment: .leading, spacing: 4) {
                if let date {
                    Text(date)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                }
                Text(title)
                    .font(date == nil ? .title.bold() : .headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            Spacer(minLength: 0)
            accessory
            SettingsButton()
        }
        .padding(.vertical, 4)
    }
}

struct CharacterCallButton: View {
    @Environment(Store.self) private var store
    let character: String

    var body: some View {
        Button { store.startCall() } label: {
            Image(character)
                .resizable()
                .scaledToFit()
                .frame(width: 68, height: 68)
                .background(Theme.glow.frame(width: 112, height: 112).allowsHitTesting(false))
                .overlay(alignment: .bottomTrailing) {
                    Image(systemName: "phone.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.action)
                        .frame(width: 26, height: 26)
                        .background(Theme.surface, in: Circle())
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("通話を始める")
    }
}

struct RoundButton: View {
    let symbol: String
    let label: String
    var size: CGFloat = 56
    var background: Color = Theme.surface
    var foreground: Color = Theme.text2
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size * 0.38, weight: .semibold))
                .foregroundStyle(foreground)
                .frame(width: size, height: size)
                .background(background, in: Circle())
                .overlay(Circle().stroke(Theme.line))
        }
        .accessibilityLabel(label)
    }
}

struct TaskFieldLimit: View {
    let field: TaskField
    let text: String

    var body: some View {
        let length = text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
        if length > field.limit {
            let label = field == .title ? "題名" : "区分"
            Text("\(length) / \(field.limit)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(Theme.text2)
                .accessibilityLabel("\(label)は\(field.limit)文字以内にしてください")
        }
    }
}

struct CategoryBar: View {
    @Environment(Store.self) private var store
    @State private var adding = false
    let selection: String?
    let select: (TaskCategory?) -> Void

    var body: some View {
        HStack(spacing: 4) {
            ScrollViewReader { reader in
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(store.categories) { category in
                            chip(name: category.name, color: category.color, isOn: selection == category.name) {
                                select(category)
                            }
                        }
                    }
                    .padding(.horizontal, 4)
                }
                .scrollIndicators(.hidden)
                .onChange(of: selection, initial: true) { _, selected in
                    if let selected { reader.scrollTo(selected) }
                }
            }
            Button { adding = true } label: {
                Image(systemName: "plus")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("区分を追加")
            .sheet(isPresented: $adding) {
                CategoryNameEditor { category in
                    adding = false
                    select(category)
                }
            }
        }
    }

    private func chip(name: String, color: Color, isOn: Bool, action: @escaping () -> Void) -> some View {
        return Button(action: action) {
            HStack(spacing: 6) {
                Circle().fill(color).frame(width: 8, height: 8)
                Text(name)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(isOn ? .white : Theme.text2)
            }
            .padding(.horizontal, 12)
            .frame(height: 36)
            .background(isOn ? color.opacity(0.2) : .clear, in: Capsule())
            .overlay(Capsule().stroke(isOn ? color.opacity(0.9) : Theme.line))
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

private struct CategoryNameEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var name = ""
    @State private var saving = false
    @State private var failed = false
    let select: (TaskCategory) -> Void

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                TextField("区分の名前", text: $name)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit(save)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    .disabled(saving)
                    .onChange(of: name) { failed = false }
                TaskFieldLimit(field: .category, text: name)
                if failed {
                    Text("区分を追加できませんでした")
                }
            }
            .padding(.horizontal, 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .screenBackground()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() }
                    else { Button("選択", action: save).disabled(TaskField.category.validated(name) == nil) }
                }
            }
        }
        .presentationDetents([.height(172)])
        .interactiveDismissDisabled(saving)
        .onAppear { focused = true }
    }

    private func save() {
        guard !saving, let name = TaskField.category.validated(name) else { return }
        saving = true
        failed = false
        Task {
            defer { saving = false }
            do { select(try await store.createCategory(name)) }
            catch { failed = true }
        }
    }
}
