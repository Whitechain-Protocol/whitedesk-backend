import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, TextInput } from 'react-native';
import { helpDeskService } from '../../../../services/helpDeskService';
import { AdminBreakState, AdminSubStatus } from '../../../../services/helpdesk/adminRosterService';
import { useTranslation } from '../../../../services/i18nService';

const DEFAULT_MINUTES = 30;
const PRESETS = [15, 30, 60, 120, 240, 0];
const CUSTOM = -1;

const digits = (value: string): string => value.replace(/[^0-9]/g, '');

/** Aktif / Pasif: every choice takes effect at once. Shown to admins only. */
export const WorkStatusSection: React.FC = () => {
  const { t } = useTranslation();
  const [status, setStatus] = useState<AdminBreakState | null>(null);
  /** Chosen duration in minutes; 0 = until turned on by hand, CUSTOM = typed in, null = a break that was already running. */
  const [duration, setDuration] = useState<number | null>(null);
  const [days, setDays] = useState('');
  const [hours, setHours] = useState('');
  const [minutes, setMinutes] = useState('');
  const [reasonText, setReasonText] = useState('');
  const typed = useRef<{ timer: ReturnType<typeof setTimeout>; apply: () => void } | null>(null);

  useEffect(() => {
    let mounted = true;
    const show = (next: AdminBreakState) => {
      if (mounted) setStatus(next);
    };
    void helpDeskService
      .getAdminBreakStatus()
      .then((saved) => {
        show(saved);
        if (!mounted || saved.isActive) return;
        if (!saved.snoozeUntil) setDuration(0);
        setReasonText(saved.customReason || '');
      })
      .catch(() => {});
    const unsubscribe = helpDeskService.subscribeAdminBreakStatus(show);
    return () => {
      mounted = false;
      unsubscribe();
      // Closing the window right after typing must not lose the text
      if (typed.current) {
        clearTimeout(typed.current.timer);
        typed.current.apply();
        typed.current = null;
      }
    };
  }, []);

  if (!status) return null;

  const subStatus = status.subStatus || 'molada';

  const dropTyped = () => {
    if (typed.current) clearTimeout(typed.current.timer);
    typed.current = null;
  };

  const applyTyped = (apply: () => void) => {
    dropTyped();
    const timer = setTimeout(() => {
      typed.current = null;
      apply();
    }, 700);
    typed.current = { timer, apply };
  };

  const save = (minutesFromNow: number, reason: AdminSubStatus, text: string) => {
    dropTyped();
    void helpDeskService.setAdminBreakStatus(
      false,
      minutesFromNow,
      reason,
      reason === 'diger' ? text.trim() : undefined
    );
  };

  /** Changing the reason must not move the end of the break. */
  const minutesLeft = (): number =>
    status.snoozeUntil ? Math.max(1, Math.round((status.snoozeUntil - Date.now()) / 60000)) : 0;

  const goActive = () => {
    dropTyped();
    void helpDeskService.setAdminBreakStatus(true);
  };

  const goPassive = () => {
    if (!status.isActive) return;
    setDuration(DEFAULT_MINUTES);
    setReasonText('');
    save(DEFAULT_MINUTES, 'molada', '');
  };

  const chooseDuration = (value: number) => {
    setDuration(value);
    if (value === CUSTOM) {
      setDays('');
      setHours('');
      setMinutes('');
      return;
    }
    save(value, subStatus, reasonText);
  };

  const typeDuration = (d: string, h: string, m: string) => {
    setDays(d);
    setHours(h);
    setMinutes(m);
    const total = Number(d || 0) * 1440 + Number(h || 0) * 60 + Number(m || 0);
    if (total > 0) applyTyped(() => save(total, subStatus, reasonText));
    else dropTyped();
  };

  const typeReason = (text: string) => {
    setReasonText(text);
    applyTyped(() => save(minutesLeft(), 'diger', text));
  };

  const endText = (): string => {
    if (!status.snoozeUntil) return t('work_status.modal.indefinite_manual');
    const total = minutesLeft();
    const d = Math.floor(total / 1440);
    const h = Math.floor((total % 1440) / 60);
    const m = total % 60;
    const left = [
      d > 0 ? t('work_status.modal.unit_day_short', { count: d }) : '',
      h > 0 ? t('work_status.modal.unit_hour_short', { count: h }) : '',
      m > 0 ? t('work_status.modal.unit_min_short', { count: m }) : '',
    ].filter(Boolean);
    const end = new Date(status.snoozeUntil);
    const clock = end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sameDay = end.toDateString() === new Date().toDateString();
    const time = sameDay ? clock : `${end.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock}`;
    return t('work_status.modal.auto_active_at', { time, duration: left.join(' ') });
  };

  const presetLabel: Record<number, string> = {
    15: t('work_status.modal.preset_15m'),
    30: t('work_status.modal.preset_30m'),
    60: t('work_status.modal.preset_1h'),
    120: t('work_status.modal.preset_2h'),
    240: t('work_status.modal.preset_4h'),
    0: t('work_status.modal.preset_indefinite'),
  };

  const chip = (key: string, label: string, selected: boolean, onPress: () => void, wide = false) => (
    <TouchableOpacity
      key={key}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={[styles.chip, wide && styles.chipWide, selected && styles.chipOn]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextOn]} numberOfLines={1} adjustsFontSizeToFit>
        {label}
      </Text>
    </TouchableOpacity>
  );

  const timeBox = (label: string, value: string, maxLength: number, onChange: (next: string) => void) => (
    <View style={styles.timeBox}>
      <TextInput
        style={styles.timeInput}
        value={value}
        onChangeText={(text) => onChange(digits(text))}
        keyboardType="number-pad"
        maxLength={maxLength}
        accessibilityLabel={label}
      />
      <Text style={styles.timeLabel} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );

  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <TouchableOpacity
          onPress={goActive}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityState={{ selected: status.isActive }}
          style={[styles.mainBtn, status.isActive && styles.mainBtnActive]}
        >
          <Text style={[styles.mainText, status.isActive && styles.mainTextActive]}>
            {t('work_status.modal.status_active')}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={goPassive}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityState={{ selected: !status.isActive }}
          style={[styles.mainBtn, !status.isActive && styles.mainBtnPassive]}
        >
          <Text style={[styles.mainText, !status.isActive && styles.mainTextPassive]}>
            {t('work_status.modal.status_passive')}
          </Text>
        </TouchableOpacity>
      </View>

      {!status.isActive && (
        <>
          <View style={styles.chips}>
            {chip('molada', t('work_status.modal.reason_break'), subStatus === 'molada', () =>
              save(minutesLeft(), 'molada', '')
            )}
            {chip('izinde', t('work_status.modal.reason_leave'), subStatus === 'izinde', () =>
              save(minutesLeft(), 'izinde', '')
            )}
            {chip('diger', t('work_status.modal.reason_other'), subStatus === 'diger', () =>
              save(minutesLeft(), 'diger', reasonText)
            )}
          </View>

          {subStatus === 'diger' && (
            <TextInput
              style={styles.reasonInput}
              placeholder={t('work_status.modal.custom_reason_placeholder')}
              placeholderTextColor="#94A3B8"
              value={reasonText}
              onChangeText={typeReason}
              maxLength={120}
            />
          )}

          <View style={styles.chips}>
            {PRESETS.map((value) =>
              chip(`d${value}`, presetLabel[value], duration === value, () => chooseDuration(value))
            )}
            {chip('custom', t('work_status.modal.preset_custom'), duration === CUSTOM, () => chooseDuration(CUSTOM), true)}
          </View>

          {duration === CUSTOM && (
            <View style={[styles.row, styles.timeRow]}>
              {timeBox(t('work_status.modal.unit_day'), days, 3, (v) => typeDuration(v, hours, minutes))}
              {timeBox(t('work_status.modal.unit_hour'), hours, 2, (v) => typeDuration(days, v, minutes))}
              {timeBox(t('work_status.modal.unit_minute'), minutes, 2, (v) => typeDuration(days, hours, v))}
            </View>
          )}

          <Text style={styles.endText}>{endText()}</Text>
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  section: {
    width: '100%',
    marginTop: 16,
  },
  row: {
    flexDirection: 'row',
    gap: 8,
  },
  mainBtn: {
    flex: 1,
    height: 50,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainBtnActive: {
    backgroundColor: '#ECFDF5',
    borderColor: '#10B981',
  },
  mainBtnPassive: {
    backgroundColor: '#FFFBEB',
    borderColor: '#F59E0B',
  },
  mainText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#475569',
  },
  mainTextActive: {
    color: '#047857',
  },
  mainTextPassive: {
    color: '#B45309',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  chip: {
    width: '32%',
    height: 40,
    marginTop: 8,
    paddingHorizontal: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipWide: {
    width: '100%',
  },
  chipOn: {
    backgroundColor: '#EFF6FF',
    borderColor: '#2563EB',
  },
  chipText: {
    fontSize: 14,
    fontWeight: '500',
    color: '#475569',
  },
  chipTextOn: {
    color: '#2563EB',
  },
  reasonInput: {
    marginTop: 8,
    height: 44,
    paddingHorizontal: 14,
    paddingVertical: 0,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    fontSize: 14,
    color: '#0F172A',
  },
  timeRow: {
    marginTop: 8,
  },
  timeBox: {
    flex: 1,
    alignItems: 'center',
  },
  timeInput: {
    width: '100%',
    height: 44,
    paddingVertical: 0,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
    color: '#0F172A',
  },
  timeLabel: {
    marginTop: 4,
    fontSize: 12,
    color: '#64748B',
  },
  endText: {
    marginTop: 8,
    fontSize: 13,
    color: '#64748B',
  },
});
