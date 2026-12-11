import React, { useEffect, useState } from 'react';
import { AppAlert, AppAlertRequest } from '../services/appAlert';
import { BottomConfirmationSheet } from './BottomConfirmationSheet';

/** Shows the notices sent with AppAlert. Mounted once, at the root of the app. */
export function AppAlertHost() {
  const [request, setRequest] = useState<AppAlertRequest | null>(null);

  useEffect(() => AppAlert.subscribe(setRequest), []);

  if (!request) return null;
  const { title, message, action, cancel } = request;
  return (
    <BottomConfirmationSheet
      visible
      title={title}
      description={message}
      actionText={action.text}
      actionColor={action.style === 'destructive' ? '#DC2626' : '#2563EB'}
      cancelText={cancel?.text}
      onAction={() => AppAlert.answer(request, action)}
      onCancel={cancel ? () => AppAlert.answer(request, cancel) : undefined}
      onDismiss={() => AppAlert.answer(request, cancel)}
    />
  );
}
