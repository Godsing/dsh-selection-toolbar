// dsh-selection-helper: the macOS side of the DeepSeek Harness selection toolbar.
//
// Two jobs:
//   1. watch the session for "the user just selected text" (a mouse drag, a
//      double click, or shift-arrow / ⌘A) in *any* application, and read the
//      selection through the Accessibility API;
//   2. float a small toolbar next to the selection with the enabled skills
//      (翻译 / 查词 / 解释) and, on the far right, a 复制 button that copies
//      the selected text to the pasteboard. Clicking a skill reports its id to
//      the Host and dismisses the toolbar; clicking 复制 copies locally.
//
// The toolbar is a non-activating NSPanel, so clicking it does not move focus
// away from the app whose text is selected.
//
// Protocol (line-delimited JSON on stdout/stdin):
//   argv:    (none; configuration arrives on stdin)
//   stdout:  {"type":"ready","permission":true}
//            {"type":"permission","trusted":false,"prompted":true}
//            {"type":"monitor","active":true}
//            {"type":"selection","text":"…","preview":false,"app":"Chrome","source":"ax"}
//            {"type":"shown","preview":false,"anchor":{...}}
//            {"type":"hidden","reason":"…"}
//            {"type":"action","id":"translate","label":"翻译","text":"…","preview":false}
//            {"type":"copied","text":"…","length":12}
//            {"type":"error","message":"…"}
//            {"type":"log","message":"…"}
//   stdin:   {"cmd":"configure","enabled":true,"minChars":1,"clipboardFallback":false,
//             "actions":[{"id":"translate","label":"翻译","symbol":"translate"}],
//             "more":false,"copy":true}
//            {"cmd":"preview","x":640,"y":480}   (screen point, top-left origin)
//            {"cmd":"hide"} {"cmd":"retry"} {"cmd":"quit"}

import AppKit
import ApplicationServices

// MARK: - stdout protocol

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          var line = String(data: data, encoding: .utf8) else { return }
    line += "\n"
    FileHandle.standardOutput.write(line.data(using: .utf8)!)
}

func log(_ message: String) {
    emit(["type": "log", "message": message])
}

func debugLog(_ message: @autoclosure () -> String) {
    guard config.debug else { return }
    log(message())
}

// MARK: - configuration

struct ToolbarAction: Decodable {
    let id: String
    let label: String
    let symbol: String
}

struct Config {
    var enabled = true
    var minChars = 1
    var clipboardFallback = false
    var showDelayMs = 90
    var more = false
    var copy = true
    var hideOnScroll = true
    var debug = false
    var actions: [ToolbarAction] = []

    static let fallback = Config(
        enabled: true,
        minChars: 1,
        clipboardFallback: false,
        showDelayMs: 90,
        more: false,
        copy: true,
        hideOnScroll: true,
        debug: false,
        actions: [
            ToolbarAction(id: "translate", label: "翻译", symbol: "translate"),
            ToolbarAction(id: "lookup", label: "查词", symbol: "character.book.closed"),
            ToolbarAction(id: "explain", label: "解释", symbol: "text.magnifyingglass"),
        ])
}

// MARK: - accessibility

func copyAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return error == .success ? value : nil
}

func stringAttribute(_ element: AXUIElement, _ name: String) -> String? {
    copyAttribute(element, name) as? String
}

func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let raw = copyAttribute(element, name) else { return nil }
    return (raw as! AXUIElement)
}

func childrenAttribute(_ element: AXUIElement) -> [AXUIElement] {
    (copyAttribute(element, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

/// The focused element of whatever application is frontmost.
func focusedElement() -> AXUIElement? {
    let systemWide = AXUIElementCreateSystemWide()
    return elementAttribute(systemWide, kAXFocusedUIElementAttribute)
}

/// Chromium (Chrome, Electron) builds its accessibility tree lazily. Until an
/// AX client asks for it, the web area exposes no `AXSelectedTextAttribute`, so
/// a selection in Chrome is invisible to us. The switch lives on the
/// *application* AX element (not the focused node): `AXManualAccessibility`,
/// falling back to `AXEnhancedUserInterface` when the former is unsupported.
func wakeAccessibility(_ element: AXUIElement?) {
    guard let element else { return }
    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success, pid > 0 else { return }
    let app = AXUIElementCreateApplication(pid)
    var error = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    if error == .attributeUnsupported {
        error = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    }
    if error == .success { debugLog("woke accessibility for pid \(pid)") }
}

struct DetectedSelection {
    let text: String
    let rawText: String
    let element: AXUIElement?
    let axRect: CGRect?
    let appName: String
    let context: DocumentContext?
}

/// Drop invisible/format characters (zero-width spaces, BOM, joiners) so a
/// selection of an image or a bare control character cannot look like text.
func visibleText(_ text: String) -> String {
    var scalars = String.UnicodeScalarView()
    for scalar in text.unicodeScalars {
        switch scalar.properties.generalCategory {
        case .format, .control, .unassigned, .privateUse, .surrogate: continue
        default: scalars.append(scalar)
        }
    }
    return String(scalars)
}

/// True when a string carries something worth sending to a model: at least one
/// letter or digit.
func isMeaningfulSelection(_ text: String) -> Bool {
    let visible = visibleText(text).trimmingCharacters(in: .whitespacesAndNewlines)
    guard visible.isEmpty == false else { return false }
    return visible.unicodeScalars.contains { scalar in
        scalar.properties.isAlphabetic || scalar.properties.numericType != nil
    }
}

/// Characters that mean "there is no selection" in the apps we care about.
func selectionText(of element: AXUIElement) -> String? {
    guard let role = stringAttribute(element, kAXRoleAttribute) else { return nil }
    if role == "AXSecureTextField" || role == "AXImage" { return nil }
    guard let raw = stringAttribute(element, kAXSelectedTextAttribute) else { return nil }
    return isMeaningfulSelection(raw) ? raw : nil
}

/// The screen rectangle of the selection, in AX coordinates (origin: top-left
/// of the primary display, y grows downwards).
func selectionRect(of element: AXUIElement) -> CGRect? {
    guard let rawRange = copyAttribute(element, kAXSelectedTextRangeAttribute),
          CFGetTypeID(rawRange) == AXValueGetTypeID() else { return nil }
    let rangeValue = rawRange as! AXValue
    guard AXValueGetType(rangeValue) == .cfRange else { return nil }
    var range = CFRange()
    guard AXValueGetValue(rangeValue, .cfRange, &range), range.length > 0 else { return nil }
    var bounds: CFTypeRef?
    let error = AXUIElementCopyParameterizedAttributeValue(
        element, kAXBoundsForRangeParameterizedAttribute as CFString, rangeValue, &bounds)
    guard error == .success, let rawBounds = bounds, CFGetTypeID(rawBounds) == AXValueGetTypeID() else { return nil }
    let boundsValue = rawBounds as! AXValue
    guard AXValueGetType(boundsValue) == .cgRect else { return nil }
    var rect = CGRect.zero
    guard AXValueGetValue(boundsValue, .cgRect, &rect) else { return nil }
    guard rect.width.isFinite, rect.height.isFinite, rect.width > 0, rect.height > 0 else { return nil }
    guard rect.width < 4000, rect.height < 1200 else { return nil }
    return rect
}

/// The semantic unit around a selection. `paragraph` and `sentence` are
/// best-effort: Chromium exposes exact DOM ranges through text markers, Cocoa
/// text views expose their text through ranges, and everything else gives only
/// the selected words.
struct DocumentContext {
    var paragraph = ""
    var sentence = ""
    var line = ""
    var source = "none"
    var partial = false

    var isEmpty: Bool { paragraph.isEmpty && sentence.isEmpty && line.isEmpty }

    var payload: [String: Any] {
        ["source": source, "partial": partial,
         "paragraph": String(paragraph.prefix(2000)),
         "sentence": String(sentence.prefix(500)),
         "line": String(line.prefix(500))]
    }
}

func supportedParameterizedAttributes(_ element: AXUIElement) -> Set<String> {
    var value: CFArray?
    guard AXUIElementCopyParameterizedAttributeNames(element, &value) == .success,
          let names = value as? [String] else { return [] }
    return Set(names)
}

func parameterized(_ element: AXUIElement, _ name: String, _ argument: CFTypeRef) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyParameterizedAttributeValue(element, name as CFString, argument, &value) == .success else {
        return nil
    }
    return value
}

func parameterizedText(_ element: AXUIElement, _ name: String, _ argument: CFTypeRef) -> String? {
    parameterized(element, name, argument) as? String
}

func selectionRange(of element: AXUIElement) -> CFRange? {
    guard let raw = copyAttribute(element, kAXSelectedTextRangeAttribute),
          CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    var range = CFRange()
    guard AXValueGetValue(raw as! AXValue, .cfRange, &range), range.length > 0 else { return nil }
    return range
}

/// Collapse the block structure a text API hands back into one readable line.
func normalizedInline(_ text: String, limit: Int = Int.max) -> String {
    let compact = text
        .replacingOccurrences(of: "\u{2029}", with: " ")
        .replacingOccurrences(of: "\r\n", with: " ")
        .replacingOccurrences(of: "\r", with: " ")
        .replacingOccurrences(of: "\n", with: " ")
        .replacingOccurrences(of: "\t", with: " ")
    var out = ""
    var lastWasSpace = true
    for character in compact {
        if character == " " {
            if lastWasSpace == false { out.append(character) }
            lastWasSpace = true
        } else {
            out.append(character)
            lastWasSpace = false
        }
    }
    let trimmed = out.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.count <= limit ? trimmed : String(trimmed.prefix(limit))
}

/// Chromium (and other engines) implement the text-marker family, which yields
/// the exact DOM paragraph and sentence around a character index.
func markerContext(element: AXUIElement, range: CFRange) -> DocumentContext? {
    var index = range.location + 1
    guard let number = withUnsafePointer(to: &index, { pointer in
        CFNumberCreate(kCFAllocatorDefault, .sInt64Type, pointer)
    }) else { return nil }
    guard let marker = parameterized(element, "AXTextMarkerForIndex", number) else { return nil }

    var context = DocumentContext()
    context.source = "marker"
    if let paragraphRange = parameterized(element, "AXParagraphTextMarkerRangeForTextMarker", marker) {
        context.paragraph = normalizedInline(
            parameterizedText(element, "AXStringForTextMarkerRange", paragraphRange) ?? "", limit: 2000)
    }
    if let sentenceRange = parameterized(element, "AXSentenceTextMarkerRangeForTextMarker", marker) {
        context.sentence = normalizedInline(
            parameterizedText(element, "AXStringForTextMarkerRange", sentenceRange) ?? "", limit: 500)
    }
    if let lineRange = parameterized(element, "AXLineTextMarkerRangeForTextMarker", marker) {
        context.line = normalizedInline(
            parameterizedText(element, "AXStringForTextMarkerRange", lineRange) ?? "", limit: 500)
    }
    return context.isEmpty ? nil : context
}

/// The newline block containing [start, end) inside `text`, when one is found.
func paragraphRangeIn(_ text: NSString, _ start: Int, _ end: Int) -> (range: NSRange, reachedStart: Bool, reachedEnd: Bool) {
    var lower = 0
    var reachedStart = false
    var index = min(start, text.length) - 1
    while index >= 0 {
        if text.character(at: index) == 10 {
            lower = index + 1
            reachedStart = true
            break
        }
        index -= 1
    }
    var upper = text.length
    var reachedEnd = false
    var cursor = min(end, text.length)
    while cursor < text.length {
        if text.character(at: cursor) == 10 {
            upper = cursor
            reachedEnd = true
            break
        }
        cursor += 1
    }
    if upper < lower { return (NSRange(location: 0, length: 0), false, false) }
    return (NSRange(location: lower, length: upper - lower), reachedStart, reachedEnd)
}

/// The sentence containing [start, end), cut at punctuation or a line break.
func sentenceRangeIn(_ text: NSString, _ start: Int, _ end: Int) -> NSRange? {
    let terminators = Set("。！？!?；;…".map { $0 })
    func isTerminator(_ index: Int) -> Bool {
        guard index >= 0, index < text.length else { return false }
        let character = text.substring(with: NSRange(location: index, length: 1))
        if character == "\n" { return true }
        if terminators.contains(Character(character)) { return true }
        if character == "." {
            guard index + 1 < text.length else { return true }
            let next = text.substring(with: NSRange(location: index + 1, length: 1))
            return next == " " || next == "\n" || next == ")" || next == "\"" || next == "”"
        }
        return false
    }
    var lower = 0
    var index = min(start, text.length) - 1
    while index >= 0 {
        if isTerminator(index) { lower = index + 1; break }
        index -= 1
    }
    var upper = text.length
    var cursor = min(end, text.length)
    while cursor < text.length {
        if isTerminator(cursor) { upper = cursor + 1; break }
        cursor += 1
    }
    guard upper > lower else { return nil }
    if upper - lower > 600 {
        lower = max(lower, start - 150)
        upper = min(upper, end + 450)
    }
    guard upper > lower else { return nil }
    return NSRange(location: lower, length: upper - lower)
}

/// Fallback for elements that expose `AXStringForRange` but not text markers
/// (Cocoa text views): read a window around the selection and cut it up.
func rangeContext(element: AXUIElement, range: CFRange) -> DocumentContext? {
    func read(_ start: Int, _ length: Int) -> String? {
        var value = CFRange(location: start, length: length)
        guard let rangeValue = AXValueCreate(.cfRange, &value) else { return nil }
        return parameterizedText(element, kAXStringForRangeParameterizedAttribute, rangeValue)
    }

    var characterCount: Int?
    if let raw = copyAttribute(element, kAXNumberOfCharactersAttribute) as? Int, raw > 0 {
        characterCount = raw
    }

    let radius = 900
    var windowStart = max(0, range.location - radius)
    var windowLength = range.length + radius * 2
    if let characterCount {
        windowLength = min(windowLength, max(0, characterCount - windowStart))
    }
    var text = windowLength > 0 ? read(windowStart, windowLength) : nil
    // Asking past the end of a text can fail outright; retry close to the selection.
    if text == nil {
        windowStart = max(0, range.location - 60)
        windowLength = range.length + 120
        if let characterCount {
            windowLength = min(windowLength, max(0, characterCount - windowStart))
        }
        text = windowLength > 0 ? read(windowStart, windowLength) : nil
    }
    guard let text, !text.isEmpty else { return nil }

    var context = DocumentContext()
    context.source = "range"
    let ns = text as NSString
    let relativeStart = min(max(0, range.location - windowStart), ns.length)
    let relativeEnd = min(ns.length, relativeStart + range.length)

    // A paragraph is only trustworthy when both of its newline boundaries were
    // found (or the window already covered the start/end of the text). Flat
    // web text without block separators must not be reported as a paragraph.
    let hitEnd = text.count < windowLength
    let paragraph = paragraphRangeIn(ns, relativeStart, relativeEnd)
    let startKnown = paragraph.reachedStart || windowStart == 0
    let endKnown = paragraph.reachedEnd || hitEnd
    if paragraph.range.length > 0, paragraph.range.length <= 2000, startKnown, endKnown {
        context.paragraph = normalizedInline(ns.substring(with: paragraph.range), limit: 2000)
    } else if ns.length <= 200 {
        context.paragraph = normalizedInline(text, limit: 2000)
    } else {
        context.partial = true
    }

    if let sentence = sentenceRangeIn(ns, relativeStart, relativeEnd) {
        context.sentence = normalizedInline(ns.substring(with: sentence), limit: 500)
    }
    return context.isEmpty ? nil : context
}

/// A context is only usable when it actually contains the selected words; some
/// apps report a selection range that does not match the text they expose.
func contextContains(_ context: DocumentContext, _ selection: String) -> Bool {
    let needle = normalizedInline(selection)
    guard needle.isEmpty == false else { return false }
    return context.paragraph.contains(needle)
        || context.sentence.contains(needle)
        || context.line.contains(needle)
}

/// Best-effort context around the selection. Chromium does not advertise the
/// text-marker attributes on every element that answers them, and a nested
/// group's range can drift from the one its indexes are relative to, so the
/// element and its ancestors are tried in turn and the first context that
/// actually contains the selection wins.
func documentContext(of element: AXUIElement, selection: String) -> DocumentContext? {
    var chain: [AXUIElement] = []
    var node: AXUIElement? = element
    for _ in 0..<6 {
        guard let current = node else { break }
        chain.append(current)
        node = elementAttribute(current, kAXParentAttribute)
    }

    for candidate in chain {
        guard let range = selectionRange(of: candidate) else { continue }
        if let context = markerContext(element: candidate, range: range),
           contextContains(context, selection) {
            debugLog("context[marker] \(stringAttribute(candidate, kAXRoleAttribute) ?? "?") paragraph=\(context.paragraph.count) sentence=\(context.sentence.count)")
            return context
        }
    }
    for candidate in chain {
        guard let range = selectionRange(of: candidate) else { continue }
        if let context = rangeContext(element: candidate, range: range),
           contextContains(context, selection) {
            debugLog("context[range] \(stringAttribute(candidate, kAXRoleAttribute) ?? "?") paragraph=\(context.paragraph.count) sentence=\(context.sentence.count)")
            return context
        }
    }
    debugLog("context[none] \(stringAttribute(element, kAXRoleAttribute) ?? "?")")
    return nil
}

func appName(for element: AXUIElement) -> String {
    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success, pid > 0 else { return "" }
    return NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
}

/// Find the element that owns the current selection: the focused element, then
/// its ancestors (WebKit apps put the text on the web area), then a bounded
/// walk down from the focused element (Chromium exposes it on a descendant).
func detectSelection() -> DetectedSelection? {
    guard AXIsProcessTrusted() else { return nil }
    guard let focused = focusedElement() else { return nil }
    wakeAccessibility(focused)

    var candidates: [AXUIElement] = [focused]
    var cursor: AXUIElement? = focused
    for _ in 0..<3 {
        guard let current = cursor, let parent = elementAttribute(current, kAXParentAttribute) else { break }
        candidates.append(parent)
        cursor = parent
    }

    // Breadth-first, short and bounded: a web page's tree can be enormous and
    // this runs on every mouse-up.
    var queue: [(AXUIElement, Int)] = [(focused, 0)]
    var visited = 0
    while !queue.isEmpty, visited < 48 {
        let (node, depth) = queue.removeFirst()
        visited += 1
        if depth > 0 { candidates.append(node) }
        if depth < 3 {
            for child in childrenAttribute(node).prefix(12) {
                queue.append((child, depth + 1))
            }
        }
    }

    for element in candidates {
        guard let raw = selectionText(of: element) else { continue }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count < max(1, config.minChars) { continue }
        return DetectedSelection(
            text: String(raw.prefix(2000)),
            rawText: raw,
            element: element,
            axRect: selectionRect(of: element),
            appName: appName(for: element),
            context: documentContext(of: element, selection: raw))
    }
    return nil
}

// MARK: - geometry

/// CGEvent / AX coordinates use the top-left of the primary display; Cocoa
/// window frames use its bottom-left. Everything outside this function is Cocoa.
func primaryScreenHeight() -> CGFloat {
    NSScreen.screens.first?.frame.height ?? 0
}

func cocoaPoint(fromAX point: CGPoint) -> NSPoint {
    NSPoint(x: point.x, y: primaryScreenHeight() - point.y)
}

func cocoaRect(fromAX rect: CGRect) -> NSRect {
    NSRect(x: rect.origin.x,
           y: primaryScreenHeight() - rect.origin.y - rect.height,
           width: rect.width,
           height: rect.height)
}

func screen(containing point: NSPoint) -> NSScreen? {
    if let hit = NSScreen.screens.first(where: { $0.frame.contains(point) }) { return hit }
    return NSScreen.screens.first { $0.visibleFrame.contains(point) } ?? NSScreen.main
}

// MARK: - toolbar views

final class ItemView: NSView {
    let action: ToolbarAction
    var onActivate: ((ToolbarAction) -> Void)?
    private let iconView = NSImageView()
    private let label = NSTextField(labelWithString: "")
    private var hovered = false
    private var pressed = false
    private var tracking: NSTrackingArea?

    static let itemHeight: CGFloat = 30
    static let horizontalPadding: CGFloat = 10
    static let iconSize: CGFloat = 15
    static let iconGap: CGFloat = 5

    static func fontSize() -> NSFont { NSFont.systemFont(ofSize: 13, weight: .medium) }

    static func width(for action: ToolbarAction) -> CGFloat {
        let textWidth = action.label.isEmpty
            ? 0
            : (action.label as NSString).size(withAttributes: [.font: fontSize()]).width
        let gap = action.label.isEmpty ? 0 : iconGap
        return (horizontalPadding + iconSize + gap + textWidth + horizontalPadding).rounded(.up)
    }

    init(action: ToolbarAction) {
        self.action = action
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 7
        layer?.masksToBounds = true

        iconView.frame = NSRect(x: Self.horizontalPadding,
                                y: (Self.itemHeight - Self.iconSize) / 2,
                                width: Self.iconSize,
                                height: Self.iconSize)
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.contentTintColor = .labelColor
        if let image = NSImage(systemSymbolName: action.symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 13.5, weight: .medium)) {
            image.isTemplate = true
            iconView.image = image
        }

        label.isBezeled = false
        label.drawsBackground = false
        label.isEditable = false
        label.isSelectable = false
        label.font = Self.fontSize()
        label.textColor = .labelColor
        label.stringValue = action.label
        label.sizeToFit()
        let labelHeight = ceil(label.frame.height)
        label.frame = NSRect(x: Self.horizontalPadding + Self.iconSize + (action.label.isEmpty ? 0 : Self.iconGap),
                             y: (Self.itemHeight - labelHeight) / 2,
                             width: ceil(label.frame.width),
                             height: labelHeight)
        addSubview(iconView)
        addSubview(label)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: bounds,
                                  options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                  owner: self)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) { setHovered(true) }
    override func mouseExited(with event: NSEvent) {
        setHovered(false)
        setPressed(false)
    }

    private func setHovered(_ value: Bool) {
        guard hovered != value else { return }
        hovered = value
        applyBackground()
    }

    /// The pressed state is what makes a click feel like a click: the item
    /// darkens on mouse-down and only reports its action on mouse-up, so the
    /// panel no longer opens while the button is still held.
    private func setPressed(_ value: Bool) {
        guard pressed != value else { return }
        pressed = value
        applyBackground()
    }

    private func applyBackground() {
        // Pressed uses a noticeably stronger fill than hover so the click reads
        // clearly even during the short 120ms highlight before the panel hides.
        let alpha: CGFloat = pressed ? 0.32 : (hovered ? 0.09 : 0)
        layer?.backgroundColor = alpha == 0
            ? NSColor.clear.cgColor
            : NSColor.labelColor.withAlphaComponent(alpha).cgColor
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        // The panel is non-activating: consume the press so AppKit does not try
        // to make a window key that must not become key. The action is reported
        // on mouse-up instead, after a short pressed state.
        setPressed(true)
    }

    override func mouseDragged(with event: NSEvent) {
        let inside = bounds.contains(convert(event.locationInWindow, from: nil))
        setPressed(inside)
    }

    override func mouseUp(with event: NSEvent) {
        guard pressed else { return }
        let inside = bounds.contains(convert(event.locationInWindow, from: nil))
        guard inside else {
            setPressed(false)
            return
        }
        // Hold the highlight briefly so the press reads before the panel hides.
        let chosen = action
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
            self?.setPressed(false)
            self?.onActivate?(chosen)
        }
    }
}

/// Runs the toolbar: builds the item strip, positions it, and dismisses it.
final class ToolbarController: NSObject, NSWindowDelegate {
    private let panel: ToolbarPanel
    private let effect: NSVisualEffectView
    private var items: [ItemView] = []
    private var separators: [NSView] = []
    /// Item indexes that have a vertical divider immediately before them.
    private var separatorBeforeItem: Set<Int> = []
    private(set) var isVisible = false
    var currentText = ""
    var currentRawText = ""
    var currentSource = ""
    var currentApp = ""
    var currentPreview = false
    var currentContext: DocumentContext?
    var onAction: ((ToolbarAction) -> Void)?
    var onHidden: ((String) -> Void)?
    /// Retained so dismissal can notice that the selection went away.
    var sourceElement: AXUIElement?

    static let height: CGFloat = 42
    static let innerHeight: CGFloat = 30
    static let padding: CGFloat = 8

    override init() {
        panel = ToolbarPanel(
            contentRect: NSRect(x: 0, y: 0, width: 200, height: Self.height),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false)
        effect = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 200, height: Self.height))
        super.init()

        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovable = false
        panel.isReleasedWhenClosed = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.animationBehavior = .none
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.delegate = self

        let container = NSView(frame: NSRect(x: 0, y: 0, width: 200, height: Self.height))
        container.autoresizingMask = [.width, .height]
        container.wantsLayer = true
        panel.contentView = container

        effect.material = .menu
        effect.blendingMode = .behindWindow
        effect.state = .active
        effect.autoresizingMask = [.width, .height]
        effect.wantsLayer = true
        effect.layer?.cornerRadius = 12
        effect.layer?.masksToBounds = true
        effect.layer?.borderWidth = 0.5
        effect.layer?.borderColor = NSColor.separatorColor.withAlphaComponent(0.55).cgColor
        container.addSubview(effect)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    /// Rebuild the item strip for the current configuration. The copy button is
    /// a built-in utility appended on the far right after a divider; `more` is
    /// the legacy trailing ⋯ item, placed before copy when both are on.
    func configure(actions: [ToolbarAction], more: Bool, copy: Bool) {
        for view in items { view.removeFromSuperview() }
        items = []
        for line in separators { line.removeFromSuperview() }
        separators = []
        separatorBeforeItem = []

        var entries: [(action: ToolbarAction, separated: Bool)] = actions.map { ($0, false) }
        if more {
            entries.append((ToolbarAction(id: "more", label: "", symbol: "ellipsis"), true))
        }
        if copy {
            entries.append((ToolbarAction(id: "copy", label: "复制", symbol: "doc.on.doc"), true))
        }

        for (action, separated) in entries {
            let view = ItemView(action: action)
            view.onActivate = { [weak self] tapped in
                guard let self else { return }
                self.onAction?(tapped)
                self.hide(reason: "action")
            }
            if separated { separatorBeforeItem.insert(items.count) }
            items.append(view)
        }
        for (index, view) in items.enumerated() {
            if separatorBeforeItem.contains(index) {
                let line = NSView(frame: NSRect(x: 0, y: 0, width: 1, height: 16))
                line.wantsLayer = true
                line.layer?.backgroundColor = NSColor.separatorColor.withAlphaComponent(0.6).cgColor
                separators.append(line)
                panel.contentView?.addSubview(line)
            }
            panel.contentView?.addSubview(view)
        }
    }

    /// Place the strip near an anchor rectangle (AX coordinates) or point.
    func show(text: String, rawText: String, source: String, app: String,
              preview: Bool, element: AXUIElement?, anchorAXRect: CGRect?, anchorAXPoint: CGPoint?,
              context: DocumentContext? = nil) {
        // Every toolbar button is switched off: there is nothing to show.
        guard !items.isEmpty else {
            debugLog("show skipped: no enabled toolbar items")
            return
        }
        currentText = text
        currentRawText = rawText
        currentSource = source
        currentApp = app
        currentPreview = preview
        currentContext = context
        sourceElement = element

        let height = Self.height
        let probe = NSSize(width: 0, height: height)
        let width = ceil(layout(place: false, size: probe))
        let size = NSSize(width: width, height: height)
        let origin = origin(for: size, anchorRect: anchorAXRect, anchorPoint: anchorAXPoint)
        panel.setFrame(NSRect(origin: origin, size: size), display: false)
        _ = layout(place: true, size: size)

        panel.alphaValue = 1
        panel.orderFrontRegardless()
        isVisible = true
        emit(["type": "shown", "preview": preview, "source": source,
              "frame": framePayload(panel.frame)])
    }

    func hide(reason: String) {
        guard isVisible else { return }
        isVisible = false
        sourceElement = nil
        panel.orderOut(nil)
        onHidden?(reason)
    }

    func contains(cocoaPoint: NSPoint) -> Bool {
        isVisible && panel.frame.insetBy(dx: -2, dy: -2).contains(cocoaPoint)
    }

    // MARK: layout

    /// Lay the strip out from the left edge; without `place` it only measures.
    @discardableResult
    private func layout(place: Bool, size: NSSize) -> CGFloat {
        var x = Self.padding
        var separatorCursor = 0
        for (index, view) in items.enumerated() {
            if separatorBeforeItem.contains(index) {
                x += 8
                if place, separatorCursor < separators.count {
                    separators[separatorCursor].frame = NSRect(
                        x: x, y: (size.height - 16) / 2, width: 1, height: 16)
                }
                separatorCursor += 1
                x += 1 + 8
            } else if index > 0 {
                x += 6
            }
            let itemWidth = ItemView.width(for: view.action)
            if place {
                view.frame = NSRect(x: x, y: (size.height - Self.innerHeight) / 2,
                                    width: itemWidth, height: Self.innerHeight)
            }
            x += itemWidth
        }
        return x + Self.padding
    }

    private func origin(for size: NSSize, anchorRect: CGRect?, anchorPoint: CGPoint?) -> NSPoint {
        var anchor: NSRect
        if let rect = anchorRect {
            anchor = cocoaRect(fromAX: rect)
        } else if let point = anchorPoint {
            let p = cocoaPoint(fromAX: point)
            anchor = NSRect(x: p.x - 1, y: p.y - 1, width: 2, height: 2)
        } else {
            let mouse = NSEvent.mouseLocation
            anchor = NSRect(x: mouse.x, y: mouse.y, width: 1, height: 1)
        }

        let target = screen(containing: NSPoint(x: anchor.midX, y: anchor.midY))
            ?? screen(containing: anchor.origin)
            ?? NSScreen.main
        let visible = target?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        var x = anchor.midX - size.width / 2
        x = min(max(x, visible.minX + 6), visible.maxX - size.width - 6)

        // Prefer just below the selection; flip above when the screen ends.
        let gap: CGFloat = 7
        var y = anchor.minY - gap - size.height
        if y < visible.minY + 6 {
            y = anchor.maxY + gap
        }
        y = min(max(y, visible.minY + 6), visible.maxY - size.height - 6)
        return NSPoint(x: x.rounded(), y: y.rounded())
    }

    private func framePayload(_ frame: NSRect) -> [String: Any] {
        ["x": Double(frame.origin.x), "y": Double(frame.origin.y),
         "width": Double(frame.width), "height": Double(frame.height)]
    }
}

/// A borderless panel that never becomes key or main: clicking a toolbar item
/// must leave the keyboard focus — and therefore the selection — where it is.
final class ToolbarPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// MARK: - monitor

final class Monitor {
    private let controller = ToolbarController()
    private var tap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var pendingDetection: DispatchWorkItem?
    private var pendingClipboard: DispatchWorkItem?
    private var dismissalTimer: Timer?
    private var workspaceObserver: NSObjectProtocol?
    private var lastMouseAX = CGPoint.zero
    private var lastShowAt = Date(timeIntervalSince1970: 0)
    private var lastPreviewAt = Date(timeIntervalSince1970: 0)
    /// Clicks intended for the toolbar must not immediately re-open it.
    private var suppressDetectionUntil = Date(timeIntervalSince1970: 0)
    /// Whether the last gesture could plausibly have selected text; only then
    /// is it worth simulating ⌘C (which is destructive in a terminal).
    private var gestureQualifies = false
    private var dragStartAX = CGPoint.zero
    /// True while a wake-and-retry is already scheduled, so one mouse-up never
    /// fans out into several overlapping retries.
    private var accessibilityWakeInFlight = false

    var onAction: ((ToolbarAction, String, String, Bool) -> Void)?

    init() {
        controller.onAction = { [weak self] action in
            guard let self else { return }
            if action.id == "copy" {
                let text = self.controller.currentRawText.isEmpty
                    ? self.controller.currentText
                    : self.controller.currentRawText
                let pasteboard = NSPasteboard.general
                pasteboard.clearContents()
                pasteboard.setString(text, forType: .string)
                emit(["type": "copied", "text": String(text.prefix(200)), "length": text.count])
                return
            }
            self.onAction?(action, self.controller.currentText, self.controller.currentSource,
                           self.controller.currentPreview)
            let context = self.controller.currentContext
            emit(["type": "action",
                  "id": action.id,
                  "label": action.label,
                  "text": String(self.controller.currentText.prefix(200)),
                  "preview": self.controller.currentPreview,
                  "source": self.controller.currentSource,
                  "context": ["source": context?.source ?? "none",
                              "paragraphLength": context?.paragraph.count ?? 0,
                              "sentenceLength": context?.sentence.count ?? 0]])
        }
        controller.onHidden = { [weak self] reason in
            self?.dismissalTimer?.invalidate()
            self?.dismissalTimer = nil
            emit(["type": "hidden", "reason": reason])
        }
        controller.configure(actions: config.actions, more: config.more, copy: config.copy)
    }

    func configureToolbar() {
        controller.configure(actions: config.actions, more: config.more, copy: config.copy)
    }

    // MARK: event tap

    func startMonitoring() -> Bool {
        guard tap == nil else { return true }
        guard AXIsProcessTrusted() else { return false }
        var mask: CGEventMask = 0
        for type in [CGEventType.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp,
                     .keyDown, .scrollWheel, .tapDisabledByTimeout, .tapDisabledByUserInput] {
            mask |= (1 << type.rawValue)
        }
        let opaque = Unmanaged.passUnretained(self).toOpaque()
        guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
                                           options: .listenOnly,
                                           eventsOfInterest: mask,
                                           callback: { _, type, event, refcon in
            guard let refcon else { return Unmanaged.passUnretained(event) }
            let monitor = Unmanaged<Monitor>.fromOpaque(refcon).takeUnretainedValue()
            monitor.handle(type: type, event: event)
            return Unmanaged.passUnretained(event)
        }, userInfo: opaque) else {
            emit(["type": "error", "message": "could not create the event tap"])
            return false
        }
        tap = port
        guard let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0) else { return false }
        runLoopSource = source
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
        return true
    }

    func stopMonitoring() {
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        if let source = runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetCurrent(), source, .commonModes)
        }
        tap = nil
        runLoopSource = nil
    }

    private func handle(type: CGEventType, event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        let location = event.location
        switch type {
        case .leftMouseDown:
            lastMouseAX = location
            dragStartAX = location
            gestureQualifies = false
            if controller.contains(cocoaPoint: cocoaPoint(fromAX: location)) {
                // The click belongs to a toolbar item: let it report its action
                // and keep the mouse-up from re-opening the toolbar.
                suppressDetectionUntil = Date().addingTimeInterval(0.5)
                return
            }
            if controller.isVisible { controller.hide(reason: "click-elsewhere") }
        case .rightMouseDown:
            // A right-click may open a context menu; never touch it. Only hide
            // our own panel when the click lands elsewhere.
            lastMouseAX = location
            gestureQualifies = false
            if controller.isVisible, !controller.contains(cocoaPoint: cocoaPoint(fromAX: location)) {
                controller.hide(reason: "right-click")
            }
        case .rightMouseUp:
            // Deliberately ignored: no detection, so no synthetic keys while a
            // context menu is open.
            lastMouseAX = location
        case .leftMouseUp:
            lastMouseAX = location
            if controller.contains(cocoaPoint: cocoaPoint(fromAX: location)) { return }
            if Date() < suppressDetectionUntil { return }
            let clickCount = event.getIntegerValueField(.mouseEventClickState)
            let distance = hypot(location.x - dragStartAX.x, location.y - dragStartAX.y)
            gestureQualifies = clickCount >= 2 || distance >= 5
            debugLog("mouseup at \(Int(location.x)),\(Int(location.y)) clicks=\(clickCount) distance=\(Int(distance)) qualifies=\(gestureQualifies)")
            scheduleDetection()
        case .keyDown:
            let code = event.getIntegerValueField(.keyboardEventKeycode)
            if code == 53 { // Escape
                if controller.isVisible { controller.hide(reason: "escape") }
                return
            }
            let flags = event.flags
            let command = flags.contains(.maskCommand)
            let shift = flags.contains(.maskShift)
            let control = flags.contains(.maskControl)
            let option = flags.contains(.maskAlternate)
            let isArrow = code == 123 || code == 124 || code == 125 || code == 126
            // Exact modifiers only: Cmd+Shift+A and Ctrl+Cmd+A are screenshot
            // shortcuts in Feishu and WeChat, not text selections.
            let shiftArrow = isArrow && shift && !command && !control
            let selectAll = code == 0 && command && !shift && !control && !option
            if shiftArrow || selectAll {
                // Keyboard gestures read the accessibility selection only; never
                // simulate a copy for them.
                gestureQualifies = false
                scheduleDetection(delay: 0.18)
            }
        case .scrollWheel:
            let delta = event.getIntegerValueField(.scrollWheelEventDeltaAxis1) + event.getIntegerValueField(.scrollWheelEventDeltaAxis2)
            if controller.isVisible, config.hideOnScroll, delta != 0,
               Date().timeIntervalSince(lastShowAt) > 0.4 {
                let point = cocoaPoint(fromAX: event.location)
                if !controller.contains(cocoaPoint: point) { controller.hide(reason: "scroll") }
            }
        default:
            break
        }
    }

    // MARK: detection

    private func scheduleDetection(delay: TimeInterval? = nil) {
        guard config.enabled else { return }
        pendingDetection?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.detectAndShow()
        }
        pendingDetection = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (delay ?? Double(config.showDelayMs) / 1000.0), execute: work)
    }

    private func detectAndShow() {
        if Date() < suppressDetectionUntil { return }
        if screenIsLocked() { return }
        if let found = detectSelection() {
            presentFound(found)
            return
        }
        // Chromium builds its accessibility tree asynchronously: the first
        // read may see nothing even though text is selected. Wake it and read
        // again once before giving up.
        if !accessibilityWakeInFlight {
            accessibilityWakeInFlight = true
            wakeAccessibility(focusedElement())
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { [weak self] in
                guard let self else { return }
                self.accessibilityWakeInFlight = false
                self.detectAndShow()
            }
            return
        }
        if controller.isVisible {
            controller.hide(reason: "no-selection")
        }
        debugLog("no AX selection; fallback enabled=\(config.clipboardFallback) gesture=\(gestureQualifies) terminal=\(frontmostAppIsTerminal())")
        guard config.clipboardFallback, gestureQualifies else { return }
        guard !frontmostAppIsTerminal(), !frontmostAppIsSensitive(),
              !focusedElementIsSecure(), !screenIsLocked() else {
            debugLog("clipboard fallback skipped: sensitive context")
            return
        }
        // Only simulate a copy when the focused element actually looks like a
        // text surface; screenshot overlays and image viewers do not.
        guard focusedElementLooksTextual() else {
            debugLog("clipboard fallback skipped: the focus is not textual")
            return
        }
        clipboardSelection { [weak self] text in
            guard let self, let text, !text.isEmpty, !self.controller.isVisible else { return }
            guard text.trimmingCharacters(in: .whitespacesAndNewlines).count >= max(1, config.minChars) else { return }
            let app = NSWorkspace.shared.frontmostApplication?.localizedName ?? ""
            self.present(DetectedSelection(text: String(text.prefix(2000)), rawText: text,
                                           element: nil, axRect: nil, appName: app, context: nil),
                         source: "clipboard")
        }
    }

    /// Show the panel for a detected selection, reusing the last-show rate limit.
    private func presentFound(_ found: DetectedSelection) {
        if controller.isVisible {
            if controller.currentRawText == found.rawText, controller.sourceElement != nil {
                return
            }
            controller.hide(reason: "reselect")
        }
        let now = Date()
        if now.timeIntervalSince(lastShowAt) < 0.12 { return }
        lastShowAt = now
        present(found)
    }

    private func present(_ found: DetectedSelection, source: String = "ax") {
        emit(["type": "selection", "text": String(found.text.prefix(2000)), "app": found.appName,
              "preview": false, "source": source,
              "hasRect": found.axRect != nil,
              "context": found.context?.payload ?? ["source": "none"]])
        controller.show(text: found.text, rawText: found.rawText, source: source,
                        app: found.appName, preview: false,
                        element: found.element, anchorAXRect: found.axRect, anchorAXPoint: lastMouseAX,
                        context: found.context)
        watchSelection()
        lastShowAt = Date()
    }

    private func watchSelection() {
        stopWatching()
        guard let element = controller.sourceElement else { return }
        guard config.enabled else { return }
        let shownText = controller.currentRawText.trimmingCharacters(in: .whitespacesAndNewlines)
        let timer = Timer(timeInterval: 0.35, repeats: true) { [weak self] _ in
            guard let self, self.controller.isVisible else { return }
            let live = (stringAttribute(element, kAXSelectedTextAttribute) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if live.isEmpty || live != shownText {
                emit(["type": "log", "message": "selection moved: live=\(live.prefix(40)) shown=\(shownText.prefix(40))"])
                self.controller.hide(reason: "selection-changed")
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        dismissalTimer = timer
    }

    private func stopWatching() {
        dismissalTimer?.invalidate()
        dismissalTimer = nil
    }

    func startWorkspaceObserver() {
        guard workspaceObserver == nil else { return }
        workspaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] _ in
            guard let self, self.controller.isVisible else { return }
            self.controller.hide(reason: "app-activate")
        }
    }

    /// The login window and screen saver can hold a secure field; no toolbar
    /// and no simulated copy is acceptable there.
    private func screenIsLocked() -> Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return (session["CGSSessionScreenIsLocked"] as? Bool) == true
    }

    /// Password fields must never be read, copied, or surrounded by a toolbar.
    private func focusedElementIsSecure() -> Bool {
        guard let element = focusedElement() else { return false }
        return stringAttribute(element, kAXRoleAttribute) == "AXSecureTextField"
    }

    private func frontmostAppIsSensitive() -> Bool {
        guard let bundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier else { return false }
        let blocked: Set<String> = [
            "com.apple.loginwindow", "com.apple.SecurityAgent",
            "com.apple.ScreenSaver.Engine", "com.apple.ScreenSaver",
            "com.apple.loginwindow.lock", "com.apple.systempreferences",
        ]
        return blocked.contains(bundle)
    }

    /// ⌘C means "interrupt" in these apps; never simulate a copy in them.
    private func frontmostAppIsTerminal() -> Bool {
        guard let bundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier else { return false }
        let blocked: Set<String> = [
            "com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable",
            "io.alacritty", "net.kovidgoyal.kitty", "com.mitchellh.ghostty",
            "co.zeit.hyper", "com.github.wez.wezterm", "org.tabby", "com.raimondl.beam",
        ]
        return blocked.contains(bundle)
    }

    // MARK: clipboard fallback

    /// Whether the focused element looks like something that holds text.
    private func focusedElementLooksTextual() -> Bool {
        guard let element = focusedElement() else { return false }
        let role = stringAttribute(element, kAXRoleAttribute) ?? ""
        let textualRoles: Set<String> = [
            "AXWebArea", "AXTextArea", "AXTextField", "AXComboBox",
            "AXGroup", "AXStaticText", "AXScrollArea", "AXDocument", "AXList",
        ]
        return textualRoles.contains(role)
    }

    /// Image copies and bare URLs are not text selections.
    private func textFromPasteboard(_ pasteboard: NSPasteboard) -> String? {
        let imageTypes: Set<String> = [
            NSPasteboard.PasteboardType.png.rawValue,
            NSPasteboard.PasteboardType.tiff.rawValue,
            "public.jpeg", "public.heic", "com.compuserve.gif", "public.image",
        ]
        let types = pasteboard.types ?? []
        if types.contains(where: { imageTypes.contains($0.rawValue) }) { return nil }
        guard let text = pasteboard.string(forType: .string) else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        let lower = trimmed.lowercased()
        if lower.hasPrefix("http://") || lower.hasPrefix("https://") || lower.hasPrefix("file://") {
            return nil
        }
        return isMeaningfulSelection(trimmed) ? text : nil
    }

    private func clipboardSelection(completion: @escaping (String?) -> Void) {
        guard AXIsProcessTrusted(), !screenIsLocked(),
              !frontmostAppIsSensitive(), !focusedElementIsSecure() else {
            completion(nil)
            return
        }
        let pasteboard = NSPasteboard.general
        let before = pasteboard.changeCount
        var saved: [[NSPasteboard.PasteboardType: Data]] = []
        for item in pasteboard.pasteboardItems ?? [] {
            var entry: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types {
                if let data = item.data(forType: type) { entry[type] = data }
            }
            saved.append(entry)
        }

        let restore: () -> Void = {
            pasteboard.clearContents()
            let items: [NSPasteboardItem] = saved.map { entry in
                let item = NSPasteboardItem()
                for (type, data) in entry { item.setData(data, forType: type) }
                return item
            }
            if !items.isEmpty { pasteboard.writeObjects(items) }
        }

        debugLog("clipboard fallback: copying")
        postCopyKeystroke()
        var attempts = 0
        func poll() {
            attempts += 1
            if pasteboard.changeCount != before {
                let text = textFromPasteboard(pasteboard) ?? ""
                debugLog("clipboard copy gave \(text.count) chars")
                restore()
                completion(text.isEmpty ? nil : text)
                return
            }
            if attempts >= 12 {
                debugLog("clipboard fallback: no pasteboard change")
                restore()
                completion(nil)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { poll() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { poll() }
    }

    private func postCopyKeystroke() {
        guard let source = CGEventSource(stateID: .combinedSessionState) else { return }
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: 0x08, keyDown: down) else { continue }
            event.flags = .maskCommand
            event.post(tap: .cghidEventTap)
        }
    }

    // MARK: preview

    func showPreview(atAX point: CGPoint?) {
        guard !screenIsLocked() else {
            debugLog("preview skipped: screen is locked")
            return
        }
        let anchor = point ?? CGPoint(x: NSEvent.mouseLocation.x,
                                      y: primaryScreenHeight() - NSEvent.mouseLocation.y)
        stopWatching()
        lastPreviewAt = Date()
        controller.show(text: "示例选区文本 example selection", rawText: "", source: "preview",
                        app: "preview", preview: true, element: nil,
                        anchorAXRect: nil, anchorAXPoint: anchor)
        lastMouseAX = anchor
        emit(["type": "preview", "anchor": ["x": Double(anchor.x), "y": Double(anchor.y)]])
    }

    func hide() { controller.hide(reason: "command") }

    /// Debug helper: report what a selection in the current app yields, without
    /// showing the toolbar. Useful to check the context capability per app.
    func inspectSelection() {
        guard screenIsLocked() == false else {
            emit(["type": "inspect", "ok": false, "reason": "screen is locked"])
            return
        }
        guard let found = detectSelection() else {
            emit(["type": "inspect", "ok": false, "reason": "no selection in the focused app"])
            return
        }
        emit(["type": "inspect", "ok": true, "app": found.appName,
              "text": String(found.text.prefix(160)),
              "context": found.context?.payload ?? ["source": "none"]])
    }
}

// MARK: - application

final class AppDelegate: NSObject, NSApplicationDelegate {
    let monitor = Monitor()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let trusted = AXIsProcessTrusted()
        emit(["type": "ready", "permission": trusted])
        if !trusted {
            let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            let granted = AXIsProcessTrustedWithOptions(options)
            emit(["type": "permission", "trusted": granted, "prompted": true])
            return
        }
        monitor.startWorkspaceObserver()
        let active = monitor.startMonitoring()
        emit(["type": "monitor", "active": active])
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

// MARK: - configuration

var config = Config.fallback

func applyConfig(_ object: [String: Any]) {
    var next = config
    if let value = object["enabled"] as? Bool { next.enabled = value }
    if let value = object["minChars"] as? Int { next.minChars = max(1, value) }
    if let value = object["clipboardFallback"] as? Bool { next.clipboardFallback = value }
    if let value = object["showDelayMs"] as? Int { next.showDelayMs = min(max(0, value), 1000) }
    if let value = object["more"] as? Bool { next.more = value }
    if let value = object["copy"] as? Bool { next.copy = value }
    if let value = object["hideOnScroll"] as? Bool { next.hideOnScroll = value }
    if let value = object["debug"] as? Bool { next.debug = value }
    if let raw = object["actions"] as? [[String: Any]] {
        var actions: [ToolbarAction] = []
        for entry in raw {
            let id = (entry["id"] as? String) ?? ""
            let label = (entry["label"] as? String) ?? ""
            let symbol = (entry["symbol"] as? String) ?? "circle"
            if id.isEmpty { continue }
            actions.append(ToolbarAction(id: id, label: label, symbol: symbol))
        }
        if !actions.isEmpty { next.actions = actions }
    }
    config = next
}

// MARK: - main

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)

// stdin: one JSON command per line
let stdinBuffer = NSMutableString()
FileHandle.standardInput.readabilityHandler = { handle in
    let data = handle.availableData
    guard !data.isEmpty else {
        DispatchQueue.main.async {
            delegate.monitor.hide()
            NSApp.terminate(nil)
        }
        return
    }
    guard let chunk = String(data: data, encoding: .utf8) else { return }
    stdinBuffer.append(chunk)
    while true {
        let range = stdinBuffer.range(of: "\n")
        if range.location == NSNotFound { break }
        let line = stdinBuffer.substring(to: range.location)
        stdinBuffer.deleteCharacters(in: NSRange(location: 0, length: range.location + 1))
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let parsed = try? JSONSerialization.jsonObject(with: Data(trimmed.utf8)) as? [String: Any]
        else { continue }
        DispatchQueue.main.async {
            switch parsed["cmd"] as? String {
            case "configure":
                applyConfig(parsed)
                delegate.monitor.configureToolbar()
            case "preview":
                let x = (parsed["x"] as? Double).map { CGFloat($0) }
                let y = (parsed["y"] as? Double).map { CGFloat($0) }
                if let x, let y {
                    delegate.monitor.showPreview(atAX: CGPoint(x: x, y: y))
                } else {
                    delegate.monitor.showPreview(atAX: nil)
                }
            case "hide":
                delegate.monitor.hide()
            case "inspect":
                delegate.monitor.inspectSelection()
            case "retry":
                if !delegate.monitor.startMonitoring() {
                    emit(["type": "monitor", "active": false])
                }
            case "quit":
                delegate.monitor.hide()
                exit(0)
            default:
                break
            }
        }
    }
}

app.run()
