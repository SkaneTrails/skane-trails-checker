import { Component, type ReactNode } from 'react';

/** Hides optional content that fails to render, instead of letting it close the app. */
export class RenderGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
