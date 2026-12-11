import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, SafeAreaView } from 'react-native';
import { ShieldCheck, RefreshCw, Database } from 'lucide-react-native';
import { i18nService } from '../services/i18nService';
import { diagnosticRecorder, redactCryptographicSecrets } from '../services/diagnosticRecorder';
import { setOfflineLocalModeForced, initCoreServices } from '../services/coreInitService';

interface GlobalCrashBoundaryProps {
  children: React.ReactNode;
}

interface GlobalCrashBoundaryState {
  hasError: boolean;
  errorCode: string;
  mountGeneration: number;
}

function buildSafeErrorCode(error: unknown): string {
  const rawName =
    error && typeof error === 'object' && 'name' in error
      ? String((error as any).name || 'ERR')
      : 'ERR';
  const cleanName = rawName.replace(/[^A-Za-z0-9_]/g, '').toUpperCase().slice(0, 18) || 'RUNTIME';
  const stamp = (Date.now() % 100000).toString(36).toUpperCase();
  return `WD-${cleanName}-${stamp}`;
}

export class GlobalCrashBoundary extends React.Component<
  GlobalCrashBoundaryProps,
  GlobalCrashBoundaryState
> {
  private unsubscribeFatal: (() => void) | null = null;

  constructor(props: GlobalCrashBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorCode: '',
      mountGeneration: 0,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<GlobalCrashBoundaryState> {
    return {
      hasError: true,
      errorCode: buildSafeErrorCode(error),
    };
  }

  componentDidMount(): void {
    this.unsubscribeFatal = diagnosticRecorder.onFatalJsCrash((error) => {
      this.setState({
        hasError: true,
        errorCode: buildSafeErrorCode(error),
      });
    });
  }

  componentWillUnmount(): void {
    if (this.unsubscribeFatal) {
      this.unsubscribeFatal();
      this.unsubscribeFatal = null;
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    try {
      const safeMsg = redactCryptographicSecrets(error?.message || 'RenderError');
      const safeStack = redactCryptographicSecrets(
        `${error?.stack || ''}\n${errorInfo?.componentStack || ''}`
      ).slice(0, 600);
      diagnosticRecorder.recordError(`[GlobalCrashBoundary] ${safeMsg}`, safeStack);
    } catch {}
  }

  private handleRetry = (): void => {
    setOfflineLocalModeForced(false);
    void initCoreServices({ forceReinit: true }).finally(() => {
      this.setState((prev) => ({
        hasError: false,
        errorCode: '',
        mountGeneration: prev.mountGeneration + 1,
      }));
    });
  };

  private handleOpenLocalMode = (): void => {
    setOfflineLocalModeForced(true);
    void initCoreServices({ forceReinit: true }).finally(() => {
      this.setState((prev) => ({
        hasError: false,
        errorCode: '',
        mountGeneration: prev.mountGeneration + 1,
      }));
    });
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return (
        <React.Fragment key={`wd_root_${this.state.mountGeneration}`}>
          {this.props.children}
        </React.Fragment>
      );
    }

    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.card}>
          <View style={styles.iconCircle}>
            <ShieldCheck size={28} color="#2563EB" strokeWidth={2.2} />
          </View>

          <Text style={styles.title}>{i18nService.t('crash_guard.title')}</Text>
          <Text style={styles.subtitle}>{i18nService.t('crash_guard.subtitle')}</Text>

          {this.state.errorCode ? (
            <View style={styles.codePill}>
              <Text style={styles.codeLabel}>
                {i18nService.t('crash_guard.error_code_label')}
              </Text>
              <Text style={styles.codeValue}>{this.state.errorCode}</Text>
            </View>
          ) : null}

          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={this.handleRetry}
            activeOpacity={0.85}
          >
            <RefreshCw size={16} color="#FFFFFF" strokeWidth={2.2} />
            <Text style={styles.primaryBtnText}>{i18nService.t('common.retry')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={this.handleOpenLocalMode}
            activeOpacity={0.85}
          >
            <Database size={16} color="#1E293B" strokeWidth={2.1} />
            <Text style={styles.secondaryBtnText}>
              {i18nService.t('crash_guard.open_local_mode_btn')}
            </Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F4F7FA',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 24,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 8,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
    textAlign: 'center',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 19,
    color: '#475569',
    textAlign: 'center',
    marginBottom: 16,
  },
  codePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 18,
    gap: 6,
  },
  codeLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  codeValue: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#1E293B',
  },
  primaryBtn: {
    width: '100%',
    height: 44,
    borderRadius: 14,
    backgroundColor: '#2563EB',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 10,
  },
  primaryBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  secondaryBtn: {
    width: '100%',
    height: 44,
    borderRadius: 14,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E293B',
  },
});
