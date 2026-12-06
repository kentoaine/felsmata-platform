import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @State private var popped = false
    @State private var cheering = false

    private var today: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ja_JP")
        f.dateFormat = "M/d E"
        return f.string(from: .now)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ScreenHeader(title: today, isDate: true)

                Image(cheering || store.nowTask == nil ? "full_cheer" : "full_neutral")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 232, height: 232)
                    .scaleEffect(popped ? 1.05 : 1)
                    .offset(y: popped ? -10 : 0)
                    .onTapGesture(perform: cheer)
                    .accessibilityHidden(true)

                NowCard()
                    .padding(.top, 4)

                VStack(spacing: 0) {
                    ForEach(Array(store.timeline.enumerated()), id: \.element.id) { index, slot in
                        TimelineRow(slot: slot, isFirst: index == 0, isLast: index == store.timeline.count - 1)
                    }
                }
                .padding(.top, 20)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .screenBackground()
        .onChange(of: store.cheerCount) { cheer() }
    }

    private func cheer() {
        cheering = true
        withAnimation(.spring(duration: 0.32)) {
            popped = true
        } completion: {
            withAnimation(.easeOut(duration: 0.2)) {
                popped = false
            } completion: {
                withAnimation(.linear(duration: 0.1).delay(1.6)) { cheering = false }
            }
        }
    }
}

private struct NowCard: View {
    @Environment(Store.self) private var store

    var body: some View {
        HStack(spacing: 12) {
            if let task = store.nowTask, let sub = task.nextSub {
                VStack(alignment: .leading, spacing: 4) {
                    Text(task.title)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .lineLimit(1)
                    Text(sub.title)
                        .font(.system(size: 19, weight: .bold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    HStack(spacing: 12) {
                        Label("\(sub.minutes)分", systemImage: "clock")
                        Label(task.due, systemImage: "flag")
                    }
                    .labelStyle(.titleAndIcon)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text2)
                    .monospacedDigit()
                    .padding(.top, 4)
                }
                Spacer(minLength: 0)
                if store.openTasks.count > 1 {
                    Button {
                        store.nowIndex += 1
                    } label: {
                        Image(systemName: "shuffle")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Theme.text3)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("別のタスク")
                }
                Button {
                    store.startFocus(on: task.id)
                } label: {
                    Image(systemName: "play.fill")
                        .font(.system(size: 24))
                        .foregroundStyle(.white)
                        .frame(width: 60, height: 60)
                        .background(Theme.fill, in: Circle())
                }
                .accessibilityLabel("始める")
            } else {
                Image(systemName: "checkmark")
                    .font(.system(size: 22, weight: .bold))
                    .foregroundStyle(Theme.action)
                    .frame(maxWidth: .infinity, minHeight: 60)
                    .accessibilityLabel("今日の分は終わり")
            }
        }
        .padding(.leading, 18)
        .padding([.vertical, .trailing], 16)
        .card()
    }
}

private struct TimelineRow: View {
    let slot: Slot
    let isFirst: Bool
    let isLast: Bool

    private var accent: Color { slot.state == .current ? Theme.action : Theme.text3 }

    var body: some View {
        HStack(spacing: 0) {
            Text(slot.time)
                .font(.system(size: 13, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(slot.state == .current ? Theme.action : Theme.text2)
                .frame(width: 48, alignment: .leading)
            ZStack {
                VStack(spacing: 0) {
                    Rectangle().fill(isFirst ? .clear : Theme.line).frame(width: 1)
                    Rectangle().fill(isLast ? .clear : Theme.line).frame(width: 1)
                }
                Image(systemName: slot.kind.symbol)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(accent)
                    .padding(.vertical, 4)
                    .background(Theme.bg)
            }
            .frame(width: 28)
            Text(slot.name)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(slot.kind == .task ? .white : Theme.text2)
                .padding(.leading, 8)
            Spacer()
        }
        .frame(height: 46)
        .opacity(slot.state == .past ? 0.38 : 1)
        .accessibilityElement(children: .combine)
    }
}
