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

type Props = NativeStackScreenProps<AuthStackParamList, 'ForgotPassword'>;

export const ForgotPasswordScreen: React.FC<Props> = ({ navigation }) => {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const requestReset = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const result = await authApi.requestPasswordReset(email.trim().toLowerCase());
      setSent(true);
      setMessage(result.message || 'If that email exists, a reset code is on the way.');
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const confirmReset = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await authApi.resetPassword(token.trim(), password);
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
        <Text style={styles.title}>Reset your password</Text>
        <Text style={styles.body}>
          Enter the email on your account. We send a reset token if it exists.
        </Text>
        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          keyboardType="email-address"
        />
        {sent && (
          <>
            <TextField label="Reset token" value={token} onChangeText={setToken} autoCapitalize="none" />
            <TextField
              label="New password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
            />
          </>
        )}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {message ? <Text style={styles.message}>{message}</Text> : null}
        <View style={styles.actions}>
          {!sent ? (
            <PrimaryButton
              title="Send reset email"
              onPress={requestReset}
              loading={submitting}
              disabled={!email.includes('@')}
            />
          ) : (
            <PrimaryButton
              title="Set new password"
              onPress={confirmReset}
              loading={submitting}
              disabled={!token || password.length < 8}
            />
          )}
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
  message: { ...Typography.body, color: AppColors.textSecondary },
  actions: { marginTop: Spacing.md },
});
