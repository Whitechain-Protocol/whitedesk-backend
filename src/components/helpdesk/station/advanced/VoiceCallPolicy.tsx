import React from 'react';
import { StyleSheet, View, Text, Switch, TouchableOpacity } from 'react-native';
import { Phone } from 'lucide-react-native';
import { AdvancedFeaturesConfig } from '../../types';
import { useTranslation } from '../../../../services/i18nService';

interface VoiceCallPolicyProps {
  config: AdvancedFeaturesConfig;
  onChange: (updater: (prev: AdvancedFeaturesConfig) => AdvancedFeaturesConfig) => void;
  getLabel?: (a: string, b?: string, c?: string) => string;
  language?: string;
  hasLiveLicense?: boolean;
  onRequireLiveLicense?: () => void;
}

export const VoiceCallPolicy: React.FC<VoiceCallPolicyProps> = ({
  config,
  onChange,
  hasLiveLicense = true,
  onRequireLiveLicense,
}) => {
  const { t } = useTranslation();
  const voiceEnabled = hasLiveLicense && Boolean(config.voiceCall.enabled);
  const allowUserControl = config.voiceCall.allowUserToggle ?? true;
  const userInitiateEnabled = config.voiceCall.allowUserInitiate ?? true;

  const handleToggleVoice = (val: boolean) => {
    if (!hasLiveLicense) {
      onRequireLiveLicense?.();
      return;
    }
    onChange((prev) => ({
      ...prev,
      voiceCall: {
        ...prev.voiceCall,
        enabled: val,
        policy: val && prev.voiceCall.policy === 'disabled' ? 'mutual_consent' : prev.voiceCall.policy,
      },
    }));
  };

  const handleToggleUserControl = (val: boolean) => {
    onChange((prev) => ({
      ...prev,
      voiceCall: {
        ...prev.voiceCall,
        allowUserToggle: val,
      },
    }));
  };

  const handleToggleUserInitiate = (val: boolean) => {
    onChange((prev) => ({
      ...prev,
      voiceCall: {
        ...prev.voiceCall,
        allowUserInitiate: val,
      },
    }));
  };

  return (
    <View style={[styles.cardItem, !hasLiveLicense && styles.cardPassive]}>
      <TouchableOpacity
        style={styles.cardHeaderRow}
        activeOpacity={hasLiveLicense ? 1 : 0.75}
        disabled={hasLiveLicense}
        onPress={() => onRequireLiveLicense?.()}
      >
        <View style={styles.iconBox}>
          <Phone size={18} color={hasLiveLicense ? '#3B82F6' : '#94A3B8'} strokeWidth={2.2} />
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={styles.cardTitle}>
            {t('settings.advanced_features.voice_call.title')}
          </Text>
          <Text style={styles.cardDesc}>
            {t('settings.advanced_features.voice_call.description')}
          </Text>
        </View>
        <View pointerEvents={hasLiveLicense ? 'auto' : 'none'}>
          <Switch
            value={voiceEnabled}
            onValueChange={handleToggleVoice}
            trackColor={
              hasLiveLicense
                ? { false: '#CBD5E1', true: '#93C5FD' }
                : { false: '#E2E8F0', true: '#CBD5E1' }
            }
            thumbColor={!hasLiveLicense ? '#94A3B8' : voiceEnabled ? '#3B82F6' : '#FFFFFF'}
          />
        </View>
      </TouchableOpacity>

      {voiceEnabled && (
        <>
          <View style={styles.subRow}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.subRowTitle}>
                {t('settings.advanced_features.common.user_control_title')}
              </Text>
              <Text style={styles.subRowDesc}>
                {t('settings.advanced_features.common.user_control_desc')}
              </Text>
            </View>
            <Switch
              value={allowUserControl}
              onValueChange={handleToggleUserControl}
              trackColor={{ false: '#CBD5E1', true: '#93C5FD' }}
              thumbColor={allowUserControl ? '#3B82F6' : '#FFFFFF'}
            />
          </View>

          <View style={styles.subRow}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.subRowTitle}>
                {t('settings.advanced_features.common.user_initiate_short')}
              </Text>
              <Text style={styles.subRowDesc}>
                {t('settings.advanced_features.voice_call.user_initiate_desc')}
              </Text>
            </View>
            <Switch
              value={userInitiateEnabled}
              onValueChange={handleToggleUserInitiate}
              trackColor={{ false: '#CBD5E1', true: '#93C5FD' }}
              thumbColor={userInitiateEnabled ? '#3B82F6' : '#FFFFFF'}
            />
          </View>
        </>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  cardItem: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 14,
    marginBottom: 12,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 3,
    elevation: 1,
  },
  cardPassive: {
    opacity: 0.65,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  cardDesc: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 2,
    lineHeight: 16,
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 8,
  },
  subRowTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E293B',
  },
  subRowDesc: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 1,
    lineHeight: 15,
  },
});
