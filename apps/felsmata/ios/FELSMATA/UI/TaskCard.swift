import SwiftUI

struct TaskCard: View {
    @Environment(Store.self) private var store
    let task: TaskItem
    let isOpen: Bool
    let undo: Set<UUID>?
    let toggle: () -> Void
    let retain: (Bool) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGFloat = 0
    private let threshold: CGFloat = 80

    private var canSwipe: Bool { !store.redecomposing.contains(task.id) && (!task.isDone || undo != nil) }

    private func changeCompletion() {
        guard canSwipe, store.complete(task.id, undo: undo) != nil else { return }
        retain(true)
    }

    private func swipe(_ pan: UIPanGestureRecognizer) {
        let distance = max(0, pan.translation(in: nil).x)
        if pan.state == .changed || pan.state == .began {
            offset = min(distance, threshold + 24)
        } else {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { offset = 0 }
            if pan.state == .ended && distance >= threshold { changeCompletion() }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Button(action: toggle) {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().stroke(Theme.ring, lineWidth: 2.5)
                        Circle()
                            .trim(from: 0, to: CGFloat(task.doneCount) / CGFloat(max(task.subs.count, 1)))
                            .stroke(Theme.action, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                        if task.isDone {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(Theme.action)
                        } else {
                            Text("\(task.doneCount)/\(task.subs.count)")
                                .font(.system(size: 10, weight: .bold))
                                .monospacedDigit()
                                .foregroundStyle(Theme.text2)
                        }
                    }
                    .frame(width: 30, height: 30)

                    VStack(alignment: .leading, spacing: 3) {
                        Text(task.title)
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(task.isDone ? Theme.text3 : .white)
                            .strikethrough(task.isDone)
                        HStack(spacing: 10) {
                            if let due = task.dueAt {
                                let timed = ClockTime.minutes(due) != 23 * 60 + 59
                                Label(TaskMapping.dueText(due, now: .now, includingTime: timed), systemImage: "flag")
                            } else if task.isDone || task.start == nil {
                                Label(task.due, systemImage: "flag")
                            }
                            if !task.isDone, let start = task.start {
                                Label(start, systemImage: "play.fill")
                                    .foregroundStyle(Theme.action)
                                    .accessibilityLabel("\(start)に始める")
                            }
                            if !task.isDone {
                                Label("\(task.minutesLeft)分", systemImage: "clock")
                            }
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .monospacedDigit()
                        if !task.phases.isEmpty && !task.isDone {
                            PhaseBandBar(segments: task.phaseBands)
                                .padding(.top, 3)
                        }
                        if !task.isDone, let spread = store.plan?.spread?.first(where: { $0.taskId == task.id }) {
                            SpreadStrip(spread: spread).padding(.top, 4)
                        }
                    }
                    Spacer(minLength: 0)
                    HStack(spacing: 5) {
                        Circle().fill(store.color(for: task.category)).frame(width: 7, height: 7)
                        Text(task.category)
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Theme.text2)
                    }
                    Image(systemName: "chevron.down")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .padding(.leading, 16)
                .padding([.vertical, .trailing], 14)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .offset(x: reduceMotion ? 0 : offset)
            .background(alignment: .leading) {
                if !reduceMotion && offset > 0 { swipeMark.frame(width: offset).clipped() }
            }
            .overlay(alignment: .leading) {
                if reduceMotion && offset > 0 { swipeMark.frame(width: 60).allowsHitTesting(false) }
            }
            .gesture(TaskSwipe(enabled: canSwipe, action: swipe))
            .sensoryFeedback(.impact(weight: .medium), trigger: offset >= threshold) { _, reached in reached }
            .accessibilityActions {
                if canSwipe { Button(task.isDone ? "完了を取り消す" : "完了にする", action: changeCompletion) }
            }

            if isOpen {
                Divider().overlay(Theme.line)
                TaskDetails(task: task) { retain(false) }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius))
        .card()
        .contextMenu {
            Button("削除", systemImage: "trash", role: .destructive) { store.delete(task.id) }
        }
    }

    private var swipeMark: some View {
        Image(systemName: task.isDone ? "arrow.uturn.backward" : "checkmark")
            .font(.title3.bold())
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(offset >= threshold ? Theme.fill : Theme.track)
            .accessibilityHidden(true)
    }
}

private struct TaskSwipe: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let action: (UIPanGestureRecognizer) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: nil)
            return velocity.x > abs(velocity.y)
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        pan.isEnabled = enabled
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) { pan.isEnabled = enabled }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) { action(pan) }
}
