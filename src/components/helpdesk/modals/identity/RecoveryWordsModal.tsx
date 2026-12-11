import React, { useEffect, useMemo, useState } from 'react';
import {
  AppState,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Key, X } from 'lucide-react-native';
import { useTranslation } from '../../../../services/i18nService';

interface RecoveryWordsModalProps {
  words: string[];
  onClose: () => void;
  /** The person typed the asked words correctly. */
  onVerified: () => void;
}

const pickTwo = (count: number): number[] => {
  const first = Math.floor(Math.random() * count);
  const second = (first + 1 + Math.floor(Math.random() * (count - 1))) % count;
  return [first, second].sort((a, b) => a - b);
};

/** Opened only after the screen lock was passed; closes as soon as the app leaves the foreground. */
export const RecoveryWordsModal: React.FC<RecoveryWordsModalProps> = ({ words, onClose, onVerified }) => {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(false);
  const [answers, setAnswers] = useState(['', '']);
  const [wrong, setWrong] = useState(false);
  const asked = useMemo(() => pickTwo(words.length), [words.length]);
  const incomplete = answers.some((value) => !value.trim());

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') onClose();
    });
    return () => subscription.remove();
  }, [onClose]);

  const handleVerify = () => {
    const correct = asked.every((index, i) => answers[i].trim().toLowerCase() === words[index]);
    if (correct) onVerified();
    else setWrong(true);
  };

  return (
    <Modal visible transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.headerRow}>
            <View style={styles.headerIconBox}>
              <Key size={21} color="#2563EB" strokeWidth={2} />
            </View>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {t('profile.recovery.title')}
            </Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              activeOpacity={0.7}
              accessibilityLabel={t('common.close')}
            >
              <X size={20} color="#64748B" strokeWidth={2} />
            </TouchableOpacity>
          </View>
          <View style={styles.divider} />

          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {!checking ? (
              <>
                <Text style={styles.text}>{t('profile.recovery.desc')}</Text>
                <View style={styles.grid}>
                  {words.map((word, index) => (
                    <View key={index} style={styles.word}>
                      <Text style={styles.wordIndex}>{index + 1}</Text>
                      <Text style={styles.wordText}>{word}</Text>
                    </View>
                  ))}
                </View>
                <TouchableOpacity style={styles.button} activeOpacity={0.8} onPress={() => setChecking(true)}>
                  <Text style={styles.buttonText}>{t('profile.recovery.verify_btn')}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <Text style={styles.text}>{t('auth.ceremony.verify_subtitle')}</Text>
                {asked.map((index, i) => (
                  <View key={index} style={[styles.answer, wrong && styles.answerWrong]}>
                    <Text style={styles.wordIndex}>{index + 1}</Text>
                    <TextInput
                      style={styles.answerInput}
                      placeholder={t('auth.ceremony.word_placeholder')}
                      placeholderTextColor="#94A3B8"
                      value={answers[i]}
                      onChangeText={(text) => {
                        setWrong(false);
                        setAnswers((prev) => prev.map((value, n) => (n === i ? text : value)));
                      }}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="off"
                    />
                  </View>
                ))}
                {wrong && <Text style={styles.wrongText}>{t('auth.ceremony.challenge_error')}</Text>}
                <TouchableOpacity
                  style={[styles.button, incomplete && styles.buttonDisabled]}
                  disabled={incomplete}
                  activeOpacity={0.8}
                  onPress={handleVerify}
                >
                  <Text style={styles.buttonText}>{t('common.ok')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.backBtn} activeOpacity={0.7} onPress={() => setChecking(false)}>
                  <Text style={styles.backText}>{t('common.back')}</Text>
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.48)',
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxHeight: '88%',
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 14,
  },
  headerIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    marginHorizontal: 12,
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F1F5F9',
  },
  divider: {
    height: 1,
    marginHorizontal: 22,
    backgroundColor: '#F1F5F9',
  },
  content: {
    paddingHorizontal: 22,
    paddingTop: 20,
    paddingBottom: 36,
  },
  text: {
    fontSize: 14,
    lineHeight: 20,
    color: '#475569',
    marginBottom: 16,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  word: {
    width: '48.5%',
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  wordIndex: {
    width: 26,
    fontSize: 15,
    color: '#64748B',
  },
  wordText: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    color: '#0F172A',
  },
  answer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    paddingHorizontal: 18,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  answerWrong: {
    borderColor: '#DC2626',
  },
  answerInput: {
    flex: 1,
    height: 50,
    paddingVertical: 0,
    fontSize: 16,
    color: '#0F172A',
  },
  wrongText: {
    fontSize: 13,
    color: '#DC2626',
  },
  button: {
    height: 50,
    marginTop: 10,
    borderRadius: 18,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonDisabled: {
    backgroundColor: '#CBD5E1',
  },
  buttonText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  backBtn: {
    height: 44,
    marginTop: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#64748B',
  },
});
