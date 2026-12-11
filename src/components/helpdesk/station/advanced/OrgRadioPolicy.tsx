import React from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Switch } from 'react-native';
import { Radio, Check } from 'lucide-react-native';
import { AdvancedFeaturesConfig } from '../../types';
import { useTranslation } from '../../../../services/i18nService';

interface OrgRadioPolicyProps {
  config: AdvancedFeaturesConfig;
  onChange: (updater: (prev: AdvancedFeaturesConfig) => AdvancedFeaturesConfig) => void;
  getLabel?: (a: string, b?: string, c?: string) => string;
  orgList: Array<{ unit_id: string; name: string }>;
  language?: string;
  hasLiveLicense?: boolean;
  onRequireLiveLicense?: () => void;
}

export const OrgRadioPolicy: React.FC<OrgRadioPolicyProps> = ({
  config,
  onChange,
  orgList,
  hasLiveLicense = true,
  onRequireLiveLicense,
}) => {
  const { t } = useTranslation();
  const radioEnabled = hasLiveLicense && (config.pushToTalk.radioEnabled ?? true);
  const allowUserControl = config.pushToTalk.allowUserRadioToggle ?? true;
  const allowGroupBroadcast = config.pushToTalk.allowGroupBroadcast ?? true;

  const handleToggleRadio = (val: boolean) => {
    if (!hasLiveLicense) {
      onRequireLiveLicense?.();
      return;
    }
    onChange((prev) => ({
      ...prev,
      pushToTalk: {
        ...prev.pushToTalk,
        radioEnabled: val,
      },
    }));
  };

  const handleToggleUserControl = (val: boolean) => {
    onChange((prev) => ({
      ...prev,
      pushToTalk: {
        ...prev.pushToTalk,
        allowUserRadioToggle: val,
      },
    }));
  };

  const handleToggleGroupBroadcast = (val: boolean) => {
    onChange((prev) => ({
      ...prev,
      pushToTalk: {
        ...prev.pushToTalk,
        allowGroupBroadcast: val,
      },
    }));
  };

  const handleToggleRadioOrg = (orgId: string) => {
    onChange((prev) => {
      const current = prev.pushToTalk.allowedOrgs || [];
      const updated = current.includes(orgId)
        ? current.filter((id: string) => id !== orgId)
        : [...current, orgId];
      return {
        ...prev,
        pushToTalk: {
          ...prev.pushToTalk,
          allowedOrgs: updated,
        },
      };
    });
  };

  return (
    <View style={[styles.cardItem, !hasLiveLicense && styles.cardPassive]}>
      <TouchableOpacity
        style={styles.cardHeaderRow}
        activeOpacity={hasLiveLicense ? 1 : 0.75}
        disabled={hasLiveLicense}
        onPress={() => onRequireLiveLicense?.()}
      >
        <View style={[styles.iconBox, { backgroundColor: hasLiveLicense ? '#F0FDF4' : '#F1F5F9' }]}>
          <Radio size={18} color={hasLiveLicense ? '#16A34A' : '#94A3B8'} strokeWidth={2.2} />
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={styles.cardTitle}>
            {t('settings.advanced_features.radio.title')}
          </Text>
          <Text style={styles.cardDesc}>
            {t('settings.advanced_features.radio.description')}
          </Text>
        </View>
        <View pointerEvents={hasLiveLicense ? 'auto' : 'none'}>
          <Switch
            value={radioEnabled}
            onValueChange={handleToggleRadio}
            trackColor={
              hasLiveLicense
                ? { false: '#CBD5E1', true: '#86EFAC' }
                : { false: '#E2E8F0', true: '#CBD5E1' }
            }
            thumbColor={!hasLiveLicense ? '#94A3B8' : radioEnabled ? '#16A34A' : '#FFFFFF'}
          />
        </View>
      </TouchableOpacity>

      {radioEnabled && (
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
              trackColor={{ false: '#CBD5E1', true: '#86EFAC' }}
              thumbColor={allowUserControl ? '#16A34A' : '#FFFFFF'}
            />
          </View>

          <View style={styles.subRow}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.subRowTitle}>
                {t('settings.advanced_features.common.user_initiate_short')}
              </Text>
              <Text style={styles.subRowDesc}>
                {t('settings.advanced_features.radio.user_permission_desc')}
              </Text>
            </View>
            <Switch
              value={allowGroupBroadcast}
              onValueChange={handleToggleGroupBroadcast}
              trackColor={{ false: '#CBD5E1', true: '#86EFAC' }}
              thumbColor={allowGroupBroadcast ? '#16A34A' : '#FFFFFF'}
            />
          </View>

          {orgList && orgList.length > 0 && (
            <View style={styles.channelsBox}>
              <Text style={styles.subOptionLabel}>
                {t('settings.advanced_features.radio.allowed_channels_label')}
              </Text>
              <View style={styles.pillWrap}>
                {orgList.map((org) => {
                  const isSelected = (config.pushToTalk.allowedOrgs || []).includes(org.unit_id);
                  const orgDisplayName =
                    org.unit_id === 'default' || org.name === 'default'
                      ? t('settings.advanced_features.radio.default_org_name')
                      : org.name || t('settings.advanced_features.radio.department_fallback');
                  return (
                    <TouchableOpacity
                      key={`radio_${org.unit_id}`}
                      style={[styles.orgPill, isSelected && styles.orgPillActive]}
                      onPress={() => handleToggleRadioOrg(org.unit_id)}
                      activeOpacity={0.7}
                    >
                      {isSelected && <Check size={12} color="#16A34A" style={{ marginRight: 4 }} />}
                      <Text style={[styles.orgPillText, isSelected && styles.orgPillTextActive]}>
                        {orgDisplayName}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}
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
  channelsBox: {
    marginTop: 10,
    paddingTop: 8,
  },
  subOptionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
  },
  pillWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  orgPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
  },
  orgPillActive: {
    borderColor: '#16A34A',
    backgroundColor: '#F0FDF4',
  },
  orgPillText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#475569',
  },
  orgPillTextActive: {
    color: '#15803D',
  },
});
