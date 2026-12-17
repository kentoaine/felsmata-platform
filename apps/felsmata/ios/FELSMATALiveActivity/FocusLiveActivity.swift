import ActivityKit
import SwiftUI
import WidgetKit

@main
struct FELSMATALiveActivityBundle: WidgetBundle {
    var body: some Widget {
        FocusActivityWidget()
    }
}

struct FocusActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: FocusActivityAttributes.self) { context in
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(context.attributes.taskTitle)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.text2)
                        .lineLimit(1)
                    Text(headline(context))
                        .font(.system(size: 16, weight: .bold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    remaining(context.state)
                        .font(.system(size: 30, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(Theme.action)
                }
                Spacer(minLength: 0)
                if !context.state.resting {
                    Button(intent: CompleteFocusIntent(sessionID: context.attributes.sessionID)) {
                        Image(systemName: "checkmark")
                            .font(.system(size: 20, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 52, height: 52)
                            .background(Theme.fill, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("できた")
                }
            }
            .padding(16)
            .activityBackgroundTint(Theme.bg)
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: context.state.resting ? "cup.and.saucer" : "timer").foregroundStyle(Theme.action)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(headline(context)).font(.system(size: 15, weight: .bold)).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    remaining(context.state).monospacedDigit().foregroundStyle(Theme.action).frame(maxWidth: 64)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if !context.state.resting {
                        Button(intent: CompleteFocusIntent(sessionID: context.attributes.sessionID)) {
                            Label("できた", systemImage: "checkmark").frame(maxWidth: .infinity)
                        }
                        .tint(Theme.fill)
                    }
                }
            } compactLeading: {
                Image(systemName: context.state.resting ? "cup.and.saucer" : "timer").foregroundStyle(Theme.action)
            } compactTrailing: {
                remaining(context.state).monospacedDigit().foregroundStyle(Theme.action).frame(maxWidth: 52)
            } minimal: {
                Image(systemName: context.state.resting ? "cup.and.saucer" : "timer").foregroundStyle(Theme.action)
            }
        }
    }

    private func headline(_ context: ActivityViewContext<FocusActivityAttributes>) -> String {
        if context.state.resting { return context.isStale ? "休憩終了" : "休憩中" }
        return context.attributes.actionTitle
    }

    @ViewBuilder
    private func remaining(_ state: FocusActivityAttributes.ContentState) -> some View {
        if let paused = state.pausedSecondsLeft {
            Text(clock(paused))
        } else {
            Text(timerInterval: Date.now...max(Date.now, state.endsAt), countsDown: true)
        }
    }
}
