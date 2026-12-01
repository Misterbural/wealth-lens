import WidgetKit
import SwiftUI

/// Experimental WidgetKit "Today" widget for Wealth Lens.
/// Fetches daily % changes from https://<APP_HOST>/api/widget using X-Widget-Key
/// stored in the shared App Group UserDefaults (never displays euro amounts).
struct TodayEntry: TimelineEntry {
    let date: Date
    let total: Double?
    let lines: [QuoteLine]
    let status: String
    let paired: Bool
}

struct QuoteLine: Decodable, Identifiable {
    var id: String { name }
    let name: String
    let change: Double
}

struct WidgetResponse: Decodable {
    let total: Double?
    let lines: [QuoteLine]?
}

struct TodayProvider: TimelineProvider {
    private let serverUrlPref = "wealth_lens_server_url"
    private let keyPref = "wealth_lens_widget_key"
    private let cachePref = "wealth_lens_widget_cache"

    private var appGroupId: String {
        let v = (Bundle.main.object(forInfoDictionaryKey: "WealthLensAppGroup") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return v.isEmpty ? "group.app.wealthlens" : v
    }

    private func resolveServerBase(defaults: UserDefaults) -> String? {
        if let saved = defaults.string(forKey: serverUrlPref)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !saved.isEmpty {
            return saved.hasSuffix("/") ? String(saved.dropLast()) : saved
        }
        let buildHost = (Bundle.main.object(forInfoDictionaryKey: "WealthLensHost") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if buildHost.isEmpty || buildHost.lowercased() == "wealth.example.com" { return nil }
        return buildHost.contains("://") ? buildHost : "https://\(buildHost)"
    }

    func placeholder(in context: Context) -> TodayEntry {
        TodayEntry(
            date: Date(),
            total: 0.84,
            lines: [
                QuoteLine(name: "World", change: 0.72),
                QuoteLine(name: "USA", change: 1.05),
                QuoteLine(name: "BTC", change: 2.14),
                QuoteLine(name: "Europe", change: -0.18),
            ],
            status: "17:40",
            paired: true
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        fetchEntry { completion($0) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        fetchEntry { entry in
            let next = Calendar.current.date(byAdding: .minute, value: 15, to: Date()) ?? Date().addingTimeInterval(900)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func fetchEntry(completion: @escaping (TodayEntry) -> Void) {
        let defaults = UserDefaults(suiteName: appGroupId) ?? .standard
        guard let base = resolveServerBase(defaults: defaults) else {
            completion(TodayEntry(date: Date(), total: nil, lines: [], status: "set server in app", paired: false))
            return
        }
        guard let key = defaults.string(forKey: keyPref), !key.isEmpty else {
            completion(TodayEntry(date: Date(), total: nil, lines: [], status: "tap to pair", paired: false))
            return
        }
        guard let url = URL(string: "\(base)/api/widget") else {
            completion(TodayEntry(date: Date(), total: nil, lines: [], status: "bad host", paired: true))
            return
        }
        var req = URLRequest(url: url, timeoutInterval: 9)
        req.setValue(key, forHTTPHeaderField: "X-Widget-Key")
        req.setValue("application/json", forHTTPHeaderField: "Accept")

        URLSession.shared.dataTask(with: req) { data, response, _ in
            let http = response as? HTTPURLResponse
            let code = http?.statusCode ?? 0
            let mime = (http?.mimeType ?? "").lowercased()
            let now = Date()

            var decoded: WidgetResponse?
            var err: String?

            if code == 200, mime.contains("json"), let data = data,
               let parsed = try? JSONDecoder().decode(WidgetResponse.self, from: data) {
                decoded = parsed
                defaults.set(data, forKey: cachePref)
            } else if code == 401 {
                err = "key rejected"
            } else if code >= 300 && code < 400 || (code == 200 && !mime.contains("json")) {
                err = "Cloudflare Access"
            } else if code > 0 {
                err = "error \(code)"
            } else {
                err = "offline"
            }

            if decoded == nil, let cached = defaults.data(forKey: cachePref) {
                decoded = try? JSONDecoder().decode(WidgetResponse.self, from: cached)
            }

            let fmt = DateFormatter()
            fmt.dateFormat = "HH:mm"
            let status = err ?? "upd \(fmt.string(from: now))"
            completion(TodayEntry(
                date: now,
                total: decoded?.total,
                lines: Array((decoded?.lines ?? []).prefix(6)),
                status: status,
                paired: true
            ))
        }.resume()
    }
}

struct TodayWidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: TodayEntry

    private let bg = Color(red: 19 / 255, green: 18 / 255, blue: 33 / 255)
    private let green = Color(red: 38 / 255, green: 201 / 255, blue: 151 / 255)
    private let red = Color(red: 239 / 255, green: 99 / 255, blue: 104 / 255)
    private let muted = Color(red: 131 / 255, green: 135 / 255, blue: 163 / 255)

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Today")
                    .font(.caption.weight(.bold))
                    .foregroundColor(.white)
                Spacer()
                Text(entry.status)
                    .font(.caption2)
                    .foregroundColor(muted)
                    .lineLimit(1)
            }

            if let total = entry.total {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(signedPct(total))
                        .font(.title2.weight(.bold))
                        .foregroundColor(color(total))
                    if family != .systemSmall {
                        Text("quoted holdings")
                            .font(.caption2)
                            .foregroundColor(muted)
                            .lineLimit(1)
                    }
                }
            } else {
                Text("—")
                    .font(.title2.weight(.bold))
                    .foregroundColor(muted)
                Text(entry.paired ? "No quoted holdings" : "Settings › Mobile widget")
                    .font(.caption2)
                    .foregroundColor(muted)
                    .lineLimit(1)
            }

            let shown = Array(entry.lines.prefix(family == .systemSmall ? 3 : 6))
            if !shown.isEmpty {
                let cols = family == .systemSmall ? 1 : 2
                let grid = Array(repeating: GridItem(.flexible(), spacing: 10), count: cols)
                LazyVGrid(columns: grid, alignment: .leading, spacing: 4) {
                    ForEach(shown) { line in
                        HStack(spacing: 4) {
                            Text(line.name)
                                .font(.caption2)
                                .foregroundColor(Color(white: 0.78))
                                .lineLimit(1)
                            Spacer(minLength: 2)
                            Text(signedPct(line.change))
                                .font(.caption2.weight(.semibold))
                                .foregroundColor(color(line.change))
                                .lineLimit(1)
                        }
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(bg)
    }

    private func signedPct(_ v: Double) -> String {
        let prefix = v > 0.004 ? "+" : v < -0.004 ? "−" : ""
        return String(format: "%@%.2f%%", prefix, abs(v))
    }

    private func color(_ v: Double) -> Color {
        v > 0.004 ? green : v < -0.004 ? red : .white
    }
}

@main
struct WealthLensWidgetBundle: WidgetBundle {
    var body: some Widget {
        TodayWidget()
    }
}

struct TodayWidget: Widget {
    let kind: String = "WealthLensTodayWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TodayProvider()) { entry in
            TodayWidgetView(entry: entry)
        }
        .configurationDisplayName("Wealth Lens Today")
        .description("Daily % change of your quoted holdings, without amounts.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
