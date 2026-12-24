// Link to the Gaze Mouse helper app, which moves the real pointer.
export class MouseLink {
  constructor(onChange, onClick) {
    Object.assign(this, { onChange, onClick, state: { connected: false }, socket: null });
    this.connect();
  }
  connect() {
    const socket = this.socket = new WebSocket('ws://127.0.0.1:8124');
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.click) return this.onClick(m.click);
      this.update({ connected: true, ...m });
    };
    socket.onclose = () => {
      this.update({ connected: false });
      setTimeout(() => this.connect(), 2000);
    };
  }
  update(state) { this.state = state; this.onChange(state); }
  send(message) { if (this.socket.readyState === 1) this.socket.send(JSON.stringify(message)); }
  gaze([x, y]) { this.send({ type: 'gaze', x, y }); }
  control(on, { radius, centre: [x, y] }) { this.send({ type: 'control', on, radius, x, y }); }
}
