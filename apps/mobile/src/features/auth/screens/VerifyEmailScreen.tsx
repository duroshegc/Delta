import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { AppColors, Spacing, Typography } from '../../../core/theme';
import { PrimaryButton } from '../../../shared/components/PrimaryButton';
import { TextField } from '../../../shared/components/TextField';
import { ScreenBackdrop } from '../../../shared/components/ScreenBackdrop';
import { AuthStackParamList } from '../../../navigation/types';
import { authApi } from '../api';
import { getApiErrorMessage } from '../../../core/api/errors';

type Props = NativeStackScreenProps<AuthStackParamList, 'VerifyEmail'>;

export const VerifyEmailScreen: React.FC<Props> = ({ navigation }) => {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await authApi.verifyEmail(token.trim());
      navigation.navigate('SignIn');
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ScreenBackdrop tone="mixed">
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Text style={styles.title}>Verify your email</Text>
        <Text style={styles.body}>Paste the verification token from your inbox.</Text>
        <TextField label="Verification token" value={token} onChangeText={setToken} autoCapitalize="none" />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <PrimaryButton title="Verify email" onPress={onSubmit} loading={submitting} disabled={!token} />
        </View>
      </KeyboardAvoidingView>
    </ScreenBackdrop>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, padding: Spacing.xl, gap: Spacing.md },
  title: { ...Typography.h1, color: AppColors.textPrimary, marginTop: Spacing.lg },
  body: { ...Typography.body, color: AppColors.textSecondary },
  error: { ...Typography.body, color: AppColors.danger },
  actions: { marginTop: Spacing.md },
});
