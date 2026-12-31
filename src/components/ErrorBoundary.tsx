import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home, Copy, Check, DownloadCloud } from 'lucide-react';
import { isChunkLoadError } from '../utils/startupRecovery';
import { reportClientError } from '../utils/clientErrorReporter';
import { safeSessionRemove } from '../utils/safeStorage';
import i18n from '../i18n/config';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
  errorId: string | null;
  copied: boolean;
}

function buildDetails(state: State): string {
  const lines = [
    `build: ${typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'unknown'}`,
    `errorId: ${state.errorId || 'n/a'}`,
    `route: ${typeof window !== 'undefined' ? window.location.pathname : ''}`,
    `userAgent: ${typeof navigator !== 'undefined' ? navigator.userAgent : ''}`,
    `message: ${state.error?.message || String(state.error || '')}`,
    '',
    state.error?.stack || '(no stack)',
  ];
  if (state.errorInfo?.componentStack) {
    lines.push('', 'componentStack:', state.errorInfo.componentStack);
  }
  return lines.join('\n');
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      errorId: null,
      copied: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      error,
      errorInfo: null,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);

    // Report once to the server log so a production failure is diagnosable
    // without asking the user to reproduce it later.
    const errorId = reportClientError({
      message: error?.message || String(error),
      stack: error?.stack,
      componentStack: errorInfo?.componentStack || undefined,
      source: isChunkLoadError(error) ? 'chunk-load' : 'error-boundary',
    });

    this.setState({
      error,
      errorInfo,
      errorId,
    });
  }

  handleReload = () => {
    // A chunk failure means the loaded build is stale. Allow the guarded
    // one-time reload to run again after the user explicitly asks for it.
    if (isChunkLoadError(this.state.error)) {
      safeSessionRemove('mte.chunkReloaded');
    }
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = '/';
  };

  handleCopy = async () => {
    const text = buildDetails(this.state);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      // Clipboard blocked (insecure context) — keep the button usable.
    }
  };

  render() {
    if (this.state.hasError) {
      const chunkFailure = isChunkLoadError(this.state.error);
      return (
        <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4">
          <div className="max-w-2xl w-full bg-white dark:bg-gray-800 rounded-2xl shadow-2xl p-8">
            {/* أيقونة */}
            <div
              className={`w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6 ${
                chunkFailure
                  ? 'bg-amber-100 dark:bg-amber-900'
                  : 'bg-red-100 dark:bg-red-900'
              }`}
            >
              {chunkFailure ? (
                <DownloadCloud className="w-12 h-12 text-amber-600 dark:text-amber-400" />
              ) : (
                <AlertTriangle className="w-12 h-12 text-red-600 dark:text-red-400" />
              )}
            </div>

            {/* العنوان */}
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 text-center mb-4">
              {chunkFailure ? i18n.t('errorBoundary.chunkTitle') : i18n.t('errorBoundary.genericTitle')}
            </h1>

            {/* الوصف */}
            <p className="text-gray-600 dark:text-gray-300 text-center mb-6 leading-relaxed">
              {chunkFailure ? i18n.t('errorBoundary.chunkDesc') : i18n.t('errorBoundary.genericDesc')}
            </p>

            {chunkFailure && (
              <p className="text-center text-sm text-gray-500 dark:text-gray-400 mb-6">
                {i18n.t('errorBoundary.noCache')}
              </p>
            )}

            {/* تفاصيل الخطأ (في وضع التطوير فقط) */}
            {import.meta.env.DEV && this.state.error && (
              <div className="bg-gray-100 dark:bg-gray-700 rounded-lg p-4 mb-6 text-start">
                <h3 className="text-sm font-bold text-gray-900 dark:text-gray-100 mb-2">
                  {i18n.t('errorBoundary.devDetails')}
                </h3>
                <pre className="text-xs text-red-600 dark:text-red-400 overflow-auto max-h-40 whitespace-pre-wrap">
                  {this.state.error.toString()}
                  {this.state.errorInfo && (
                    <>
                      {'\n\n'}
                      {this.state.errorInfo.componentStack}
                    </>
                  )}
                </pre>
              </div>
            )}

            {/* الأزرار */}
            <div className="flex gap-4">
              <button
                onClick={this.handleReload}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-3 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-medium transition-colors"
              >
                <RefreshCw className="w-5 h-5" />
                {chunkFailure ? i18n.t('errorBoundary.updateNow') : i18n.t('errorBoundary.reloadPage')}
              </button>
              <button
                onClick={this.handleGoHome}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-3 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 rounded-lg font-medium transition-colors"
              >
                <Home className="w-5 h-5" />
                {i18n.t('errorBoundary.goHome')}
              </button>
            </div>

            {/* معلومات إضافية: كود الخطأ للدعم + نسخ التفاصيل */}
            <div className="mt-6 pt-6 border-t border-gray-200 dark:border-gray-700">
              <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                <span>
                  {i18n.t('errorBoundary.errorCode')}{' '}
                  <span className="font-mono font-bold">{this.state.errorId || '—'}</span>
                </span>
                <span className="hidden sm:inline">•</span>
                <span>
                  {i18n.t('errorBoundary.version')}{' '}
                  <span className="font-mono">{typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : '—'}</span>
                </span>
              </div>
              <button
                onClick={this.handleCopy}
                className="mx-auto mt-3 flex items-center justify-center gap-2 px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-lg transition-colors"
              >
                {this.state.copied ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
                {this.state.copied ? i18n.t('errorBoundary.copied') : i18n.t('errorBoundary.copyDetails')}
              </button>
              <p className="text-sm text-gray-500 dark:text-gray-400 text-center mt-4">
                {i18n.t('errorBoundary.supportHint')}
              </p>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
