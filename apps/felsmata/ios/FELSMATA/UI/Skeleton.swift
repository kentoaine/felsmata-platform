import SwiftUI

/// 読み込み中に、中身が入る場所の形だけを見せる。光の帯が左から右へ流れる。
struct SkeletonBlock: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var width: CGFloat?
    var height: CGFloat
    var radius: CGFloat = 8

    var body: some View {
        RoundedRectangle(cornerRadius: radius)
            .fill(Theme.surface2)
            .frame(width: width, height: height)
            .frame(maxWidth: width == nil ? .infinity : nil)
            .overlay {
                if !reduceMotion {
                    TimelineView(.animation) { context in
                        GeometryReader { proxy in
                            let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.4) / 1.4
                            LinearGradient(colors: [.clear, .white.opacity(0.08), .clear], startPoint: .leading, endPoint: .trailing)
                                .frame(width: proxy.size.width * 0.6)
                                .offset(x: proxy.size.width * (phase * 1.6 - 0.6))
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: radius))
                }
            }
            .accessibilityHidden(true)
    }
}

/// ホームと同じ並び（日付と余力・ひとこと・キャラクター・今やること・返事・このあと）の骨組み。
struct HomeSkeleton: View {
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Image("full_neutral")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 68, height: 68)
                    .opacity(0.35)
                VStack(alignment: .leading, spacing: 6) {
                    SkeletonBlock(width: 74, height: 12)
                    SkeletonBlock(width: 136, height: 18)
                }
                Spacer()
                SkeletonBlock(width: 28, height: 28, radius: 14)
            }
            .padding(.vertical, 4)
            SkeletonBlock(height: 48, radius: Theme.cardRadius)
                .padding(.top, 12)

            VStack(alignment: .leading, spacing: 12) {
                SkeletonBlock(width: 80, height: 14)
                SkeletonBlock(height: 26)
                SkeletonBlock(width: 150, height: 14)
                SkeletonBlock(height: 52, radius: Theme.buttonRadius)
            }
            .padding(20)
            .card()
            .padding(.top, 8)

            HStack(spacing: 8) {
                ForEach(0..<3, id: \.self) { _ in SkeletonBlock(height: 48, radius: Theme.buttonRadius) }
            }
            .padding(.top, 12)

            SkeletonRows(count: 2)
                .padding(.top, 24)

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .screenBackground()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("読み込み中")
    }
}

struct SkeletonRows: View {
    let count: Int

    var body: some View {
        VStack(spacing: 14) {
            ForEach(0..<count, id: \.self) { index in
                HStack(spacing: 12) {
                    SkeletonBlock(width: 44, height: 14)
                    SkeletonBlock(width: index.isMultiple(of: 2) ? 180 : 130, height: 14)
                    Spacer()
                }
            }
        }
    }
}
