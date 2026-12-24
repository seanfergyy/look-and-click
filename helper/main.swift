import AppKit
import ApplicationServices
import Network

let args = CommandLine.arguments
if args.contains("--self-test") { exit(selfTest() ? 0 : 1) }
let dryRun = args.contains("--dry-run") // log what would happen; never touch the pointer
let allowedOrigin = "http://localhost:8123"

func log(_ s: String) { if dryRun { print(s); fflush(stdout) } }
func now() -> Double { ProcessInfo.processInfo.systemUptime }

final class Helper: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var core = JumpCore()
    private var key = ClickKey()
    private var on = false { didSet { refresh() } }
    private var paused = false { didSet { refresh() } }
    private var bounds = CGDisplayBounds(CGMainDisplayID())
    private var pages: [NWConnection] = []
    private var owner: NWConnection? // the one tab whose gaze moves the pointer
    private var listener: NWListener?
    private var timer: Timer?
    private var item: NSStatusItem?
    private var pointer = CGPoint.zero
    private var buttonWasDown = false
    private var ignoreMovesUntil = 0.0
    private var lastClick = (t: 0.0, p: CGPoint.zero, count: 0)
    private var trusted = false

    func applicationDidFinishLaunching(_ note: Notification) {
        if !dryRun {
            let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            let menu = NSMenu()
            menu.delegate = self
            status.menu = menu
            item = status
        }
        refresh()
        listen()
    }

    // MARK: menu bar

    private func refresh() {
        let active = on && !paused
        item?.button?.image = NSImage(systemSymbolName: active ? "eye" : "eye.slash", accessibilityDescription: active ? "Eye control on" : "Eye control off")
        for c in pages { send(["trusted": trusted, "on": on && c === owner, "paused": paused], to: c) }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let state = !on ? "Eye control is off" : paused ? "Eye control is paused" : "Eye control is on"
        menu.addItem(withTitle: state, action: nil, keyEquivalent: "")
        if on { menu.addItem(withTitle: paused ? "Resume" : "Pause", action: #selector(togglePause), keyEquivalent: "").target = self }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Gaze Mouse", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    }

    @objc private func togglePause() {
        core.reset()
        paused.toggle()
        if !dryRun { NSSound(named: paused ? "Bottle" : "Pop")?.play() }
    }

    // MARK: connection to the page (this computer only, this page only)

    private func listen() {
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 4096
        ws.setClientRequestHandler(.main) { _, headers in
            let ok = headers.contains { $0.name.lowercased() == "origin" && $0.value == allowedOrigin }
            return NWProtocolWebSocket.Response(status: ok ? .accept : .reject, subprotocol: nil)
        }
        let params = NWParameters.tcp
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 8124)
        do {
            let l = try NWListener(using: params)
            l.stateUpdateHandler = { state in
                if case .failed(let e) = state { print("Could not listen on port 8124: \(e)"); exit(1) }
                if case .ready = state { log("ready") }
            }
            l.newConnectionHandler = { [weak self] c in self?.accept(c) }
            l.start(queue: .main)
            listener = l
        } catch { print("Could not start: \(error)"); exit(1) }
    }

    private func accept(_ c: NWConnection) {
        c.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready: // only connections that passed the origin check get here
                self.pages.append(c)
                self.refresh()
                self.receive(c)
            case .failed, .cancelled: self.dropped(c)
            default: break
            }
        }
        c.start(queue: .main)
    }

    private func dropped(_ c: NWConnection) {
        pages.removeAll { $0 === c }
        guard owner === c else { return }
        owner = nil
        setOn(false) // page closed: stop moving the pointer
    }

    private func receive(_ c: NWConnection) {
        c.receiveMessage { [weak self] data, context, _, error in
            guard let self, self.pages.contains(where: { $0 === c }) else { return }
            let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            if error != nil || meta?.opcode == .close { c.cancel(); self.dropped(c); return }
            if let data, let m = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { self.handle(m, from: c) }
            self.receive(c)
        }
    }

    private func send(_ m: [String: Any], to page: NWConnection?) {
        guard let page, let data = try? JSONSerialization.data(withJSONObject: m) else { return }
        let context = NWConnection.ContentContext(identifier: "m", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        page.send(content: data, contentContext: context, completion: .idempotent)
    }

    private func handle(_ m: [String: Any], from c: NWConnection) {
        func num(_ k: String) -> CGFloat? { (m[k] as? NSNumber).map { CGFloat($0.doubleValue) }.flatMap { $0.isFinite ? $0 : nil } }
        switch m["type"] as? String {
        case "control":
            let want = m["on"] as? Bool ?? false
            guard want || c === owner else { return } // only the tab in control can switch it off
            owner = want ? c : nil
            if let r = num("radius") { core.radius = max(110, min(400, r)) }
            if let x = num("x"), let y = num("y") {
                var id = CGDirectDisplayID(), n: UInt32 = 0
                if CGGetDisplaysWithPoint(CGPoint(x: x, y: y), 1, &id, &n) == .success, n > 0 { bounds = CGDisplayBounds(id) }
            }
            setOn(want)
        case "gaze":
            guard c === owner, on, !paused, trusted, let x = num("x"), let y = num("y") else { return }
            if let p = core.gaze(CGPoint(x: x, y: y), at: now(), buttonDown: buttonWasDown) { jump(to: p) }
        default: break
        }
    }

    // MARK: pointer

    private func setOn(_ want: Bool) {
        core.reset()
        paused = false
        if want {
            trusted = dryRun || AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
            pointer = position()
            buttonWasDown = false
            if timer == nil { timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.poll() } }
        } else {
            timer?.invalidate()
            timer = nil
        }
        on = want
        log("on \(want)")
    }

    private func position() -> CGPoint { dryRun ? pointer : CGEvent(source: nil)?.location ?? pointer }

    private func poll() {
        let t = now()
        if !trusted {
            guard AXIsProcessTrusted() else { return }
            trusted = true
            refresh()
        }
        if dryRun { return } // never react to the real mouse or keyboard

        let p = position()
        if t > ignoreMovesUntil, distance(p, pointer) > 1.5, !paused { core.handMoved(at: t) }
        pointer = p

        let down = CGEventSource.buttonState(.combinedSessionState, button: .left)
        if down && !buttonWasDown && !paused { reportClick(p) }
        buttonWasDown = down

        let typing = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown) < 0.05
        switch key.update(down: CGEventSource.keyState(.hidSystemState, key: 61), otherInput: typing, at: t) {
        case .click where !paused: click(at: p, t)
        case .toggle: togglePause()
        default: break
        }
    }

    /// A click after a hand correction shows where the eyes really were.
    private func reportClick(_ p: CGPoint) {
        if core.refined { send(["click": [p.x, p.y]], to: owner) }
    }

    private func jump(to p: CGPoint) {
        let q = CGPoint(x: min(max(p.x, bounds.minX + 2), bounds.maxX - 2), y: min(max(p.y, bounds.minY + 2), bounds.maxY - 2))
        log("jump \(Int(q.x)) \(Int(q.y))")
        pointer = q
        ignoreMovesUntil = now() + 0.05
        if dryRun { return }
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: q, mouseButton: .left)?.post(tap: .cghidEventTap)
    }

    private func click(at p: CGPoint, _ t: Double) {
        let again = t - lastClick.t < NSEvent.doubleClickInterval && distance(p, lastClick.p) < 5
        lastClick = (t, p, again ? lastClick.count + 1 : 1)
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
            e?.flags = [] // the Option key must not turn this into an Option-click
            e?.setIntegerValueField(.mouseEventClickState, value: Int64(lastClick.count))
            e?.post(tap: .cghidEventTap)
        }
        reportClick(p)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let helper = Helper()
app.delegate = helper
app.run()
