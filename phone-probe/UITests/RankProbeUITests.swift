import XCTest

/// Opens the App Store on this iPhone, searches each keyword and prints where the app appears.
///
/// The Mac passes settings as TEST_RUNNER_<NAME> environment variables (xcodebuild strips the prefix):
///   KEYWORDS  keywords separated by "|"
///   APP_ID    the app's App Store id
///   DEPTH     how many organic (non-ad) results to read, default 30
///   DUMP      "1" prints the App Store's accessibility tree after the first search, to adjust the reader
///
/// Every keyword prints one line: RANKPROBE|{json}
final class RankProbeUITests: XCTestCase {
    private let store = XCUIApplication(bundleIdentifier: "com.apple.AppStore")

    override func setUp() {
        continueAfterFailure = true
    }

    func testRanks() {
        let env = ProcessInfo.processInfo.environment
        let keywords = (env["KEYWORDS"] ?? "celiac food scan")
            .split(separator: "|")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        let appId = env["APP_ID"] ?? "6673918941"
        let depth = Int(env["DEPTH"] ?? "") ?? 30
        var dumpPending = env["DUMP"] == "1"

        store.launch()
        for keyword in keywords {
            let result = search(keyword, appId: appId, depth: depth)
            if dumpPending {
                print("RANKPROBE_DUMP_BEGIN\n\(store.debugDescription)\nRANKPROBE_DUMP_END")
                dumpPending = false
            }
            print("RANKPROBE|" + json(result))
        }
    }

    // MARK: Navigation

    private func openSearch() {
        let candidates = [
            store.tabBars.buttons["Search"],
            store.buttons["Search"],
            store.tabBars.buttons["Ara"],
            store.buttons["Ara"],
        ]
        for button in candidates where button.exists && button.isHittable {
            button.tap()
            return
        }
        let tabs = store.tabBars.buttons
        if tabs.count > 0 { tabs.element(boundBy: tabs.count - 1).tap() }
    }

    private func type(_ keyword: String) -> Bool {
        openSearch()
        let field = store.searchFields.firstMatch
        guard field.waitForExistence(timeout: 10) else { return false }
        field.tap()
        let clear = store.buttons["Clear text"]
        if clear.exists && clear.isHittable { clear.tap() }
        if let current = field.value as? String, !current.isEmpty, current != field.placeholderValue {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        field.typeText(keyword + "\n")
        return true
    }

    // MARK: Reading results
    //
    // Each search result is a cell whose identifier carries the app's id and its place in the list, e.g.
    // AppStore.shelfItem.searchResult[id=1481914232,parentId=SearchResults.shelfId,...,index=2,...]
    // Sponsored results carry an "Advertisement" badge.

    private struct Row {
        let index: Int
        let id: String
        let name: String
        let isAd: Bool
    }

    /// Reads every result cell on screen from one snapshot of the list (one round trip instead of one per cell).
    private func readVisibleRows(in list: XCUIElement) -> [Row] {
        guard let snapshot = try? list.snapshot() else { return [] }
        var rows: [Row] = []
        func firstButton(in node: XCUIElementSnapshot) -> XCUIElementSnapshot? {
            for child in node.children {
                if child.elementType == .button && !child.label.isEmpty && child.identifier.isEmpty { return child }
                if let found = firstButton(in: child) { return found }
            }
            return nil
        }
        func hasAdBadge(_ node: XCUIElementSnapshot) -> Bool {
            node.identifier == "AppStore.shelfItemSubComponent.advertisement" || node.children.contains(where: hasAdBadge)
        }
        func walk(_ node: XCUIElementSnapshot) {
            if node.elementType == .cell && node.identifier.hasPrefix("AppStore.shelfItem.searchResult") {
                if let id = value(of: "id", in: node.identifier), let index = value(of: "index", in: node.identifier).flatMap(Int.init) {
                    var name = firstButton(in: node)?.label ?? node.label
                    let isAd = name.hasPrefix("Advertisement") || hasAdBadge(node)
                    if name.hasPrefix("Advertisement, ") { name.removeFirst("Advertisement, ".count) }
                    rows.append(Row(index: index, id: id, name: name, isAd: isAd))
                }
                return
            }
            node.children.forEach(walk)
        }
        walk(snapshot)
        return rows
    }

    private func value(of key: String, in identifier: String) -> String? {
        guard let range = identifier.range(of: key + "=") else { return nil }
        let rest = identifier[range.upperBound...]
        let end = rest.firstIndex(where: { $0 == "," || $0 == "]" }) ?? rest.endIndex
        return String(rest[..<end])
    }

    private func search(_ keyword: String, appId: String, depth: Int) -> [String: Any] {
        guard type(keyword) else { return ["keyword": keyword, "error": "Search field not found"] }
        let list = store.collectionViews["AppStore.searchResults"]
        guard list.waitForExistence(timeout: 15) else { return ["keyword": keyword, "error": "Results not found"] }
        sleep(2)

        var byIndex: [Int: Row] = [:]
        var stalls = 0
        while byIndex.values.filter({ !$0.isAd }).count < depth && stalls < 2 {
            let before = byIndex.count
            for row in readVisibleRows(in: list) { byIndex[row.index] = row }
            if byIndex.values.contains(where: { $0.id == appId && !$0.isAd }) && byIndex.count >= 6 { break }
            stalls = byIndex.count == before ? stalls + 1 : 0
            list.swipeUp()
            usleep(700_000)
        }

        let rows = byIndex.keys.sorted().compactMap { byIndex[$0] }
        let indices = byIndex.keys.sorted()
        let gaps = indices.isEmpty ? 0 : (indices.first!...indices.last!).filter { byIndex[$0] == nil }.count
        let organic = rows.filter { !$0.isAd }
        let organicPosition = organic.firstIndex(where: { $0.id == appId }).map { $0 + 1 }
        let screenPosition = rows.firstIndex(where: { $0.id == appId && !$0.isAd }).map { $0 + 1 }
        let shown = organic.prefix(max(organicPosition ?? 5, 5))
        return [
            "keyword": keyword,
            "position": organicPosition.map { $0 as Any } ?? NSNull(),
            "screenPosition": screenPosition.map { $0 as Any } ?? NSNull(),
            "ads": rows.filter(\.isAd).count,
            "read": organic.count,
            "gaps": gaps,
            "top": shown.map { ["id": $0.id, "name": $0.name] },
        ]
    }

    private func json(_ value: [String: Any]) -> String {
        guard JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }
}
