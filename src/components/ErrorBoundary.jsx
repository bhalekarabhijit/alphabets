import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unexpected UI error' };
  }

  componentDidCatch(error, info) {
    console.error('UI ErrorBoundary caught:', error, info);
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="app" style={{ padding: '48px 24px', maxWidth: '640px', margin: '0 auto' }}>
          <div className="card">
            <div className="card-header">
              <div className="card-title">Something went wrong</div>
            </div>
            <p className="forecast-note" style={{ marginBottom: '16px' }}>{this.state.message}</p>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button className="btn btn-primary btn-sm" onClick={this.handleReset}>Try again</button>
              <button className="btn btn-secondary btn-sm" onClick={() => window.location.reload()}>Reload app</button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
