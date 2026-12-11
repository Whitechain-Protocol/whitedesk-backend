/**
 * Notices and questions in the app's own confirmation sheet instead of the phone's plain system alert.
 * Called like React Native's Alert: title, message and at most two buttons.
 */
import { i18nService } from './i18nService';

export interface AppAlertButton {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

export interface AppAlertRequest {
  title: string;
  message: string;
  action: AppAlertButton;
  cancel?: AppAlertButton;
}

type Listener = (current: AppAlertRequest | null) => void;

const waiting: AppAlertRequest[] = [];
let listener: Listener | null = null;

const show = () => listener?.(waiting[0] ?? null);

export const AppAlert = {
  alert(title: string, message = '', buttons: AppAlertButton[] = []): void {
    const cancel = buttons.length > 1 ? buttons.find((b) => b.style === 'cancel') : undefined;
    const action = buttons.find((b) => b !== cancel) ?? { text: i18nService.t('common.ok') };
    const same = waiting.some((w) => w.title === title && w.message === message);
    if (same) return;
    waiting.push({ title, message, action, cancel });
    if (waiting.length === 1) show();
  },

  /** Closes the notice on screen, shows the next one and then runs the pressed button. */
  answer(request: AppAlertRequest, button?: AppAlertButton): void {
    if (waiting[0] !== request) return;
    waiting.shift();
    show();
    button?.onPress?.();
  },

  subscribe(next: Listener): () => void {
    listener = next;
    show();
    return () => {
      if (listener === next) listener = null;
    };
  },
};
