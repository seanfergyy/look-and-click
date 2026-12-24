import CoreGraphics
import Foundation

func distance(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }

/// Decides when gaze may move the pointer. The eyes make big jumps; the hand
/// does fine aiming and always wins.
struct JumpCore {
    var radius: CGFloat = 160          // gaze must travel this far to cause a jump
    let settle = 0.12                  // seconds of steady gaze before jumping
    let handHold = 0.5                 // seconds the eyes wait after a hand movement

    private var recent: [(t: Double, p: CGPoint)] = []
    private var anchor: CGPoint?       // where gaze was when the pointer was last placed
    private var lastHand = -Double.infinity
    private var correctAt: Double?     // one small follow-up once gaze has fully settled
    private(set) var refined = false   // hand has corrected the pointer since the last jump

    mutating func reset() { self = JumpCore(radius: radius) }

    init(radius: CGFloat = 160) { self.radius = radius }

    mutating func handMoved(at t: Double) {
        lastHand = t
        refined = true
        if let g = steady() ?? recent.last?.p { anchor = g }
    }

    /// Returns a new pointer position, or nil to leave the pointer alone.
    mutating func gaze(_ p: CGPoint, at t: Double, buttonDown: Bool) -> CGPoint? {
        recent.append((t, p))
        recent.removeAll { $0.t < t - 0.25 }
        guard let g = steady() else { return nil }
        if buttonDown || t - lastHand < handHold { anchor = g; correctAt = nil; return nil }
        if let a = anchor, distance(a, g) < radius {
            guard let due = correctAt, t >= due else { return nil }
            correctAt = nil
            guard distance(a, g) > radius * 0.15 else { return nil }
            anchor = g
            return g
        }
        anchor = g
        correctAt = t + 0.3
        refined = false
        return g
    }

    /// Average gaze over the settle window, if it has been steady for all of it.
    private func steady() -> CGPoint? {
        guard let last = recent.last, let first = recent.first, last.t - first.t >= settle else { return nil }
        let window = recent.filter { $0.t >= last.t - settle - 0.02 }
        guard window.count >= 3 else { return nil }
        let n = CGFloat(window.count)
        let c = CGPoint(x: window.reduce(0) { $0 + $1.p.x } / n, y: window.reduce(0) { $0 + $1.p.y } / n)
        return window.allSatisfy { distance($0.p, c) < radius * 0.4 } ? c : nil
    }
}

/// Right Option on its own: a tap clicks, a one-second hold pauses or resumes.
struct ClickKey {
    enum Action { case click, toggle }
    private var downAt: Double?
    private var spent = false

    mutating func update(down: Bool, otherInput: Bool, at t: Double) -> Action? {
        if down {
            if downAt == nil { downAt = t; spent = false }
            if otherInput { spent = true } // being used to type a symbol
            if !spent, t - downAt! >= 1 { spent = true; return .toggle }
            return nil
        }
        defer { downAt = nil }
        guard let start = downAt, !spent, !otherInput, t - start < 0.4 else { return nil }
        return .click
    }
}

func selfTest() -> Bool {
    var ok = true
    func check(_ name: String, _ pass: Bool) { print(pass ? "ok   \(name)" : "FAIL \(name)"); ok = ok && pass }
    func feed(_ c: inout JumpCore, _ p: CGPoint, from t: Double, _ n: Int, down: Bool = false) -> [CGPoint] {
        (0..<n).compactMap { c.gaze(p, at: t + Double($0) / 30, buttonDown: down) }
    }
    let a = CGPoint(x: 200, y: 200), b = CGPoint(x: 900, y: 600)

    var c = JumpCore()
    check("steady gaze jumps once", feed(&c, a, from: 0, 15) == [a])
    check("small drift is ignored", feed(&c, CGPoint(x: 290, y: 220), from: 1, 15).isEmpty)
    let jumps = feed(&c, b, from: 2, 15)
    check("a far look jumps again", jumps.count == 1 && distance(jumps[0], b) < 1)
    var d = JumpCore()
    _ = feed(&d, a, from: 0, 6)
    let settled = feed(&d, CGPoint(x: 240, y: 240), from: 0.2, 30)
    check("one correction after gaze settles", settled.count == 1 && distance(settled[0], CGPoint(x: 240, y: 240)) < 1)
    check("then small drift is ignored", feed(&d, CGPoint(x: 290, y: 260), from: 1.3, 20).isEmpty)
    c.handMoved(at: 3)
    check("hand correction is remembered", c.refined)
    check("eyes wait after the hand moves", feed(&c, a, from: 3.05, 12).isEmpty)
    check("staying put after a correction does not jump", feed(&c, a, from: 4, 15).isEmpty)
    check("looking elsewhere jumps again", feed(&c, b, from: 5, 15).count == 1 && !c.refined)
    check("no jump while dragging", feed(&c, a, from: 6, 15, down: true).isEmpty)
    var w = JumpCore()
    let wild = (0..<30).compactMap { w.gaze(CGPoint(x: $0 % 2 == 0 ? 100 : 900, y: 300), at: Double($0) / 30, buttonDown: false) }
    check("unsteady gaze never jumps", wild.isEmpty)

    var k = ClickKey()
    _ = k.update(down: true, otherInput: false, at: 0)
    check("tap clicks", k.update(down: false, otherInput: false, at: 0.15) == .click)
    _ = k.update(down: true, otherInput: false, at: 1)
    check("hold toggles", k.update(down: true, otherInput: false, at: 2.01) == .toggle)
    check("releasing a hold does not click", k.update(down: false, otherInput: false, at: 2.1) == nil)
    _ = k.update(down: true, otherInput: false, at: 3)
    _ = k.update(down: true, otherInput: true, at: 3.1)
    check("typing a symbol does not click", k.update(down: false, otherInput: false, at: 3.2) == nil)
    return ok
}
