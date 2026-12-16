import SwiftUI

struct TaskSwipeActions: ViewModifier {
    let id: UUID
    let isDone: Bool
    let enabled: Bool
    @Binding var swipe: TaskSwipe
    let perform: (TaskSwipe.Action) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var translation: CGFloat = 0

    private var offset: CGFloat {
        let limit = TaskSwipe.fullDistance + 16
        let distance = swipe.offset(for: id, translation: translation)
        return min(limit, max(-limit, distance))
    }

    private var reached: Bool { abs(offset) >= TaskSwipe.fullDistance }
    private var animation: Animation? { reduceMotion ? nil : .easeOut(duration: 0.22) }

    func body(content: Content) -> some View {
        if enabled {
            content
                .offset(x: reduceMotion ? 0 : offset)
                .overlay(alignment: offset < 0 ? .trailing : .leading) {
                    if let action = TaskSwipe.Action(offset: offset) {
                        button(action)
                            .frame(width: reduceMotion ? TaskSwipe.buttonWidth : abs(offset))
                            .clipped()
                            .allowsHitTesting(translation == 0)
                            .accessibilityHidden(true)
                    }
                }
                .clipped()
                .contentShape(Rectangle())
                .gesture(TaskPan(action: drag))
                .sensoryFeedback(.impact(weight: .medium), trigger: reached) { _, reached in reached }
                .accessibilityAction(named: Text(isDone ? "未完了に戻す" : "完了にする")) { perform(.completion) }
                .accessibilityAction(named: "削除") { perform(.confirmDeletion) }
                .onDisappear {
                    if swipe.action(for: id) != nil { swipe.close() }
                    translation = 0
                }
        } else {
            content
        }
    }

    private func button(_ action: TaskSwipe.Action) -> some View {
        let completion = action == .completion
        let icon = completion ? (isDone ? "arrow.uturn.backward" : "checkmark") : "trash"
        let tint = completion ? Theme.action : Theme.caution
        let fill = completion ? Theme.fill : Theme.caution
        return Button { perform(action) } label: {
            Image(systemName: icon)
                .font(.title3.bold())
                .foregroundStyle(reached ? (completion ? Color.white : Theme.bg) : tint)
                .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44, maxHeight: .infinity)
                .background(reached ? fill : Theme.surface2)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func drag(_ pan: UIPanGestureRecognizer) {
        let movement = pan.translation(in: nil)
        switch pan.state {
        case .began, .changed:
            if pan.state == .began { swipe.close(except: id) }
            translation = TaskSwipe.isHorizontal(movement) ? movement.x : 0
        default:
            let action = withAnimation(animation) {
                translation = 0
                return swipe.finish(on: id, translation: movement, cancelled: pan.state != .ended)
            }
            if let action { perform(action) }
        }
    }
}

private struct TaskPan: UIGestureRecognizerRepresentable {
    let action: (UIPanGestureRecognizer) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            return TaskSwipe.isHorizontal(pan.velocity(in: nil))
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) { action(pan) }
}
