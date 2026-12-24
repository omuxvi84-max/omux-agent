import { Component, type ReactNode } from 'react';
import Logo from './Logo';

/** One broken screen must not leave a blank app. */
export default class Crash extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="auth"><div className="crash" role="alert">
        <Logo size={52} />
        <h1>Muxi hit a problem</h1>
        <p>Your chats are saved. Reload to carry on.</p>
        <button className="primary" onClick={() => location.reload()}>Reload</button>
      </div></div>
    );
  }
}
