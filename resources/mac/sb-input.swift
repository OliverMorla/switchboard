// Switchboard remote input on macOS: the remote screen's mouse and keyboard, as real events.
//
// One command per line on stdin (src/shared/mac-keys.ts writes them):
//   pos <x> <y>              put the pointer at a point (global display points, top-left origin)
//   move <dx> <dy>           move it by that much (raw deltas too, for games)
//   btn <name> <1|0>         a mouse button down or up: left, right, middle, back, forward
//   click <left|right> <n>   n clicks (2 = a double click)
//   scroll <dy> <dx>         scroll by pixels (positive dy: up, positive dx: left)
//   key <keycode> <1|0>      a key down or up, by macOS virtual key code; modifiers set the flags
//   text <base64>            type UTF-8 text as Unicode, whatever the keyboard layout
//   release                  let go of every button and key still held
// It writes `access 1` or `access 0` once: whether macOS lets Switchboard post events (Accessibility).
// When stdin closes (Switchboard quit or crashed) it lets go of everything and ends.
//
// It runs as Switchboard's child, so macOS checks Switchboard's own Accessibility permission.

import ApplicationServices
import CoreGraphics
import Foundation

let source = CGEventSource(stateID: .hidSystemState)
var heldButtons = Set<String>()
var heldKeys = [CGKeyCode]()
var flags: CGEventFlags = []
var last: (at: TimeInterval, button: String, count: Int64, spot: CGPoint) = (0, "", 0, .zero)

/** Modifier key codes and the flag each one sets. */
let modifierFlags: [CGKeyCode: CGEventFlags] = [
  0x37: .maskCommand, 0x36: .maskCommand,
  0x38: .maskShift, 0x3C: .maskShift,
  0x3A: .maskAlternate, 0x3D: .maskAlternate,
  0x3B: .maskControl, 0x3E: .maskControl,
  0x3F: .maskSecondaryFn,
]

func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

func pointer() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }

/** The point, kept on a display: the one it's on, else the nearest. */
func onScreen(_ p: CGPoint) -> CGPoint {
  var count: UInt32 = 0
  CGGetActiveDisplayList(0, nil, &count)
  var ids = [CGDirectDisplayID](repeating: 0, count: Int(max(count, 1)))
  CGGetActiveDisplayList(count, &ids, &count)
  let rects = ids.prefix(Int(count)).map { CGDisplayBounds($0) }
  if rects.isEmpty || rects.contains(where: { $0.contains(p) }) { return p }
  var best = p
  var bestDistance = CGFloat.infinity
  for r in rects {
    let q = CGPoint(x: min(max(p.x, r.minX), r.maxX - 1), y: min(max(p.y, r.minY), r.maxY - 1))
    let d = hypot(q.x - p.x, q.y - p.y)
    if d < bestDistance { (best, bestDistance) = (q, d) }
  }
  return best
}

func post(_ event: CGEvent?, flags f: CGEventFlags? = nil) {
  guard let e = event else { return }
  e.flags = f ?? flags
  e.post(tap: .cghidEventTap)
}

func buttonOf(_ name: String) -> (CGMouseButton, Int64) {
  switch name {
  case "right": return (.right, 1)
  case "middle": return (.center, 2)
  case "back": return (.center, 3)
  case "forward": return (.center, 4)
  default: return (.left, 0)
  }
}

func typesOf(_ button: CGMouseButton) -> (down: CGEventType, up: CGEventType, drag: CGEventType) {
  switch button {
  case .left: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged)
  case .right: return (.rightMouseDown, .rightMouseUp, .rightMouseDragged)
  default: return (.otherMouseDown, .otherMouseUp, .otherMouseDragged)
  }
}

/** A move: dragged while a button is down, so drags and selections work. */
func moveTo(_ to: CGPoint, dx: Int64 = 0, dy: Int64 = 0) {
  let p = onScreen(to)
  var type = CGEventType.mouseMoved
  var button = CGMouseButton.left
  var number: Int64 = 0
  if let held = ["left", "right", "middle", "back", "forward"].first(where: heldButtons.contains) {
    (button, number) = buttonOf(held)
    type = typesOf(button).drag
  }
  let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
  e?.setIntegerValueField(.mouseEventButtonNumber, value: number)
  e?.setIntegerValueField(.mouseEventDeltaX, value: dx)
  e?.setIntegerValueField(.mouseEventDeltaY, value: dy)
  post(e)
}

/** A button down or up where the pointer is, counting clicks so a double click is one. */
func press(_ name: String, down: Bool) {
  let (button, number) = buttonOf(name)
  let types = typesOf(button)
  let p = pointer()
  if down {
    let t = now()
    let near = hypot(p.x - last.spot.x, p.y - last.spot.y) < 5
    let count: Int64 = last.button == name && near && t - last.at < 0.5 ? min(last.count + 1, 3) : 1
    last = (t, name, count, p)
    heldButtons.insert(name)
  } else {
    heldButtons.remove(name)
  }
  let e = CGEvent(mouseEventSource: source, mouseType: down ? types.down : types.up, mouseCursorPosition: p, mouseButton: button)
  e?.setIntegerValueField(.mouseEventButtonNumber, value: number)
  e?.setIntegerValueField(.mouseEventClickState, value: last.button == name ? last.count : 1)
  post(e)
}

func key(_ code: CGKeyCode, down: Bool) {
  if let flag = modifierFlags[code] {
    if down { flags.insert(flag) } else if !heldKeys.contains(where: { $0 != code && modifierFlags[$0] == flag }) { flags.remove(flag) }
    let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    e?.type = .flagsChanged
    post(e)
  } else if code == 0x39 {
    // Caps Lock toggles on its press.
    if down { flags.formSymmetricDifference(.maskAlphaShift) }
    let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    e?.type = .flagsChanged
    post(e)
  } else {
    post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down))
  }
  if down { if !heldKeys.contains(code) { heldKeys.append(code) } } else { heldKeys.removeAll { $0 == code } }
}

/** Text as Unicode, a few characters per event; no modifiers, so it never turns into a shortcut. */
func typeText(_ text: String) {
  let units = Array(text.utf16)
  var i = 0
  while i < units.count {
    var chunk = Array(units[i..<min(i + 16, units.count)])
    // Don't split a surrogate pair.
    if chunk.count == 16, let lastUnit = chunk.last, UTF16.isLeadSurrogate(lastUnit) { chunk.removeLast() }
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      chunk.withUnsafeBufferPointer { e?.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress) }
      post(e, flags: [])
    }
    i += chunk.count
  }
}

func releaseAll() {
  for name in heldButtons { press(name, down: false) }
  for code in heldKeys.reversed() { key(code, down: false) }
  heldButtons.removeAll()
  heldKeys.removeAll()
  flags = []
}

print("access \(AXIsProcessTrusted() ? 1 : 0)")
fflush(stdout)

while let line = readLine() {
  let p = line.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
  guard let cmd = p.first else { continue }
  let n = { (i: Int) -> Double in i < p.count ? (Double(p[i]) ?? 0) : 0 }
  switch cmd {
  case "pos":
    moveTo(CGPoint(x: n(1), y: n(2)))
  case "move":
    let dx = Int64(n(1)), dy = Int64(n(2))
    let at = pointer()
    moveTo(CGPoint(x: at.x + CGFloat(dx), y: at.y + CGFloat(dy)), dx: dx, dy: dy)
  case "btn":
    if p.count >= 3 { press(p[1], down: p[2] == "1") }
  case "click":
    if p.count >= 2 {
      for _ in 0..<max(1, min(3, Int(n(2)))) {
        press(p[1], down: true)
        press(p[1], down: false)
      }
    }
  case "scroll":
    let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(n(1)), wheel2: Int32(n(2)), wheel3: 0)
    post(e)
  case "key":
    if p.count >= 3, let code = UInt16(p[1]), code < 0x80 { key(CGKeyCode(code), down: p[2] == "1") }
  case "text":
    if p.count >= 2, let data = Data(base64Encoded: p[1]), let s = String(data: data, encoding: .utf8) { typeText(s) }
  case "release":
    releaseAll()
  default:
    break
  }
}
releaseAll()
